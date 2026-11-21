import AppKit
import SwiftUI
import WebKit
import AVFoundation
import TaktClient

@MainActor final class CallController: NSObject, ObservableObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate {
    static let shared = CallController()
    weak var model: ClientModel?
    @Published var title = ""
    @Published var status = ""
    @Published var incoming = false
    @Published var preparing = false
    @Published var started = false
    @Published var muted = false
    @Published var camera = true
    @Published var video = false
    @Published var error: String?
    private(set) var web: WKWebView?
    private var window: NSWindow?
    private var call: CallRecord?
    private var owner: Int?
    private var chatId = 0
    private var ready = false
    private var permitted = false
    private var generation = UUID()
    private var poll: Task<Void, Never>?
    private var signalTail: Task<Void, Never>?
    private var dismissed: Set<String> = []
    var isOpen: Bool { window != nil }
    func bind(_ model: ClientModel) {
        self.model = model; model.onIncomingCall = { [weak self] in self?.receive($0) }
    }
    func receive(_ call: CallRecord) {
        guard window == nil, !dismissed.contains(call.id), let model, !model.preview else { return }
        self.call = call; chatId = call.chatId; owner = model.user?.id; video = call.mode == "video"
        incoming = true; title = model.chats.first(where: { $0.id == call.chatId })?.title ?? "Входящий звонок"
        show(); status = "Входящий \(video ? "видеозвонок" : "звонок")"; startPolling()
        NSApp.requestUserAttention(.informationalRequest)
    }
    func start(chat: Chat, video: Bool) {
        guard let model, !model.preview, model.user != nil, window == nil, chat.writable, chat.kind == "direct", chat.saved != true else { return }
        self.video = video; incoming = false; chatId = chat.id; title = chat.title; owner = model.user?.id
        show(); Task { await prepare() }
    }
    private func show() {
        generation = UUID(); error = nil; muted = false; camera = true; started = false; ready = false
        let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = .nonPersistent()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(self, name: "call")
        let web = WKWebView(frame: .zero, configuration: configuration); self.web = web; web.uiDelegate = self; web.navigationDelegate = self
        let script = Bundle.main.url(forResource: "call-engine", withExtension: "js").flatMap { try? String(contentsOf: $0) } ?? ""
        let html = "<html><head><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src blob:; connect-src 'none'\"><style>body{margin:0;background:#15141d}video{width:100%;height:100%;object-fit:contain}#local{position:absolute;width:130px;height:90px;right:12px;bottom:12px;border-radius:12px}</style></head><body><video id='remote' autoplay playsinline controls></video><video id='local' autoplay playsinline muted></video><script>\(script)</script></body></html>"
        web.loadHTMLString(html, baseURL: model?.api.origin)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 650, height: 520), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = "ТАКТ · Звонок"; window.minSize = NSSize(width: 520, height: 440); window.isReleasedWhenClosed = false; window.delegate = self
        window.contentView = NSHostingView(rootView: CallView(controller: self)); window.center(); window.makeKeyAndOrderFront(nil); self.window = window
        if script.isEmpty { error = "Компонент звонков отсутствует в сборке." }
    }
    func prepare() async {
        guard !preparing, !started, let model, owner == model.user?.id else { return }
        preparing = true; let token = generation; defer { if generation == token { preparing = false } }
        do {
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw ClientError.message("Разрешите микрофон в настройках macOS.") }
            if video, !(await AVCaptureDevice.requestAccess(for: .video)) { throw ClientError.message("Разрешите камеру в настройках macOS.") }
            guard generation == token, owner == model.user?.id else { return }
            for _ in 0..<50 { if ready { break }; try await Task.sleep(nanoseconds: 100_000_000) }
            guard ready, generation == token else { throw ClientError.message("Не удалось запустить компонент звонков.") }
            permitted = true; status = "Подключение…"
            try await command("return await window.takt.start(video)", ["video": video])
            guard generation == token, owner == model.user?.id else { return }
            started = true
            if !incoming {
                struct Response: Decodable { var call: CallRecord }
                let response: Response = try await model.api.request("/api/chats/\(chatId)/calls", method: "POST", body: ["mode": video ? "video" : "audio"])
                guard generation == token, owner == model.user?.id else {
                    let _: OKResponse? = try? await model.api.request("/api/calls/\(response.call.id)", method: "PATCH", body: ["status": "ended"]); return
                }
                call = response.call; try await command("return await window.takt.offer()")
                status = "Ждём ответа…"; startPolling()
            }
        } catch { if generation == token { self.error = error.localizedDescription; await finish(close: false) } }
    }
    private func command(_ script: String, _ arguments: [String: Any] = [:]) async throws {
        guard let web else { throw CancellationError() }
        _ = try await web.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page)
    }
    private func startPolling() {
        poll?.cancel(); let token = generation
        poll = Task { [weak self] in
            var cursor = 0
            while !Task.isCancelled {
                guard let self, generation == token, let call, let model else { return }
                guard owner == model.user?.id else { await finish(); return }
                do {
                    struct State: Decodable { var call: CallRecord }
                    let response: State = try await model.api.request("/api/calls/\(call.id)")
                    guard generation == token else { return }
                    if ["ended", "declined"].contains(response.call.status) { await finish(notify: false); return }
                    if started {
                        let data = try await model.api.data("/api/calls/\(call.id)/signals", query: ["after": String(cursor)])
                        let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
                        for signal in json?["signals"] as? [[String: Any]] ?? [] {
                            guard generation == token else { return }
                            if let payload = signal["payload"] as? [String: Any], let id = signal["id"] as? Int {
                                try await command("return await window.takt.signal(payload)", ["payload": payload]); cursor = max(cursor, id)
                            }
                        }
                    }
                } catch { if generation == token { self.error = error.localizedDescription } }
                try? await Task.sleep(nanoseconds: 800_000_000)
            }
        }
    }
    func finish(notify: Bool = true, close: Bool = true) async {
        let previous = call, previousOwner = owner, wasStarted = started; generation = UUID(); permitted = false; poll?.cancel(); signalTail?.cancel()
        try? await command("window.takt?.stop()")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "call"); web?.stopLoading(); web = nil
        if let previous { dismissed.insert(previous.id) }; call = nil; started = false; preparing = false
        if close { window?.orderOut(nil); window?.delegate = nil; window = nil }
        if notify, let previous, let model, model.user?.id == previousOwner {
            do { let _: OKResponse = try await model.api.request("/api/calls/\(previous.id)", method: "PATCH", body: ["status": incoming && !wasStarted ? "declined" : "ended"]) }
            catch { model.error = "Звонок остановлен на Mac; сервер не подтвердил завершение: \(error.localizedDescription)" }
        }
    }
    func toggleMute() { muted.toggle(); Task { try? await command("window.takt.mute(value)", ["value": muted]) } }
    func toggleCamera() { camera.toggle(); Task { try? await command("window.takt.camera(value)", ["value": camera]) } }
    func windowShouldClose(_ sender: NSWindow) -> Bool { Task { await finish() }; return false }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { ready = true }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) { decisionHandler(!ready && navigationAction.navigationType == .other ? .allow : .cancel) }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let expectedPort = model?.api.origin.port ?? (model?.api.origin.scheme == "https" ? 443 : 80)
        decisionHandler(permitted && frame.isMainFrame && origin.host == model?.api.origin.host && origin.protocol == model?.api.origin.scheme && (origin.port == 0 || origin.port == expectedPort) && (video || type == .microphone) ? .grant : .deny)
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === web, message.frameInfo.isMainFrame, let value = message.body as? [String: Any] else { return }
        if let state = value["state"] as? String { status = state == "connected" ? "Соединение установлено" : state == "failed" || state == "disconnected" ? "Связь прервалась. Если не восстановится, повторите звонок." : "Подключение…" }
        if let error = value["error"] as? String { self.error = error }
        guard let payload = value["signal"] as? [String: Any], let call, let model, owner == model.user?.id else { return }
        let token = generation, previous = signalTail
        signalTail = Task {
            await previous?.value
            guard !Task.isCancelled, generation == token else { return }
            do {
                let _: OKResponse = try await model.api.request("/api/calls/\(call.id)/signals", method: "POST", body: payload)
                if payload["type"] as? String == "answer", generation == token {
                    let _: OKResponse = try await model.api.request("/api/calls/\(call.id)", method: "PATCH", body: ["status": "active"])
                }
            } catch { if generation == token { self.error = error.localizedDescription } }
        }
    }
}
private struct CallSurface: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
private struct CallView: View {
    @ObservedObject var controller: CallController
    var body: some View {
        VStack(spacing: 14) {
            Text(controller.title).font(.system(size: 23, weight: .semibold)); Text(controller.status).foregroundColor(Atelier.muted)
            if let web = controller.web { CallSurface(web: web).frame(minHeight: 230).clipShape(RoundedRectangle(cornerRadius: 16)) }
            if let error = controller.error { Text(error).font(.system(size: 12)).foregroundColor(.red) }
            HStack(spacing: 16) {
                if controller.incoming && !controller.started { Button("Принять") { Task { await controller.prepare() } }.buttonStyle(.borderedProminent).disabled(controller.preparing || controller.error != nil) }
                if controller.started {
                    Button(controller.muted ? "Включить микрофон" : "Выключить микрофон", action: controller.toggleMute)
                    if controller.video { Button(controller.camera ? "Выключить камеру" : "Включить камеру", action: controller.toggleCamera) }
                }
                Button(controller.incoming && !controller.started ? "Отклонить" : "Завершить", role: .destructive) { Task { await controller.finish() } }
            }
        }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity).background(Atelier.paper).foregroundColor(Atelier.ink)
    }
}
