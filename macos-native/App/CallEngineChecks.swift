import AppKit
import WebKit

/// Two local WebRTC peers with synthesized silent audio. No microphones,
/// cameras, account sessions or production calls are involved. STUN is opt-in.
@MainActor final class CallEngineChecks: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    private var views: [WKWebView] = []
    private var loaded = Set<Int>()
    private var connected = Set<Int>()
    private var queue: Task<Void, Never>?
    private var failure: String?
    private var window: NSWindow?
    private var signals = 0
    func run(script: String) async throws {
        let store = WKWebsiteDataStore.nonPersistent()
        let stun = CommandLine.arguments.contains("--check-stun")
        for index in 0..<2 {
            let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = store; configuration.mediaTypesRequiringUserActionForPlayback = []
            configuration.userContentController.add(self, name: "call")
            let view = WKWebView(frame: NSRect(x: index * 300, y: 0, width: 300, height: 220), configuration: configuration); view.navigationDelegate = self; views.append(view)
            let synthetic = """
            const NativePeer = RTCPeerConnection;
            window.RTCPeerConnection = class extends NativePeer { constructor() { super({iceServers: \(stun ? "[{urls:'stun:stun.l.google.com:19302'}]" : "[]")}); window.testPeer = this; } };
            window.contexts = [];
            navigator.mediaDevices.getUserMedia = async () => {
              const context = new AudioContext(); window.contexts.push(context);
              const destination = context.createMediaStreamDestination();
              const oscillator = context.createOscillator(), gain = context.createGain(); gain.gain.value = 0;
              oscillator.connect(gain).connect(destination); oscillator.start(); await context.resume();
              window.testStream = destination.stream; return destination.stream;
            };
            """
            view.loadHTMLString("<html><body><video id='local' muted></video><video id='remote' muted autoplay></video><script>\(synthetic)\n\(script)</script></body></html>", baseURL: URL(string: "https://takt-call-fixture.invalid"))
        }
        let window = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 600, height: 220), styleMask: [.borderless], backing: .buffered, defer: false)
        let container = NSView(frame: NSRect(x: 0, y: 0, width: 600, height: 220)); views.forEach { container.addSubview($0) }; window.contentView = container; window.orderBack(nil); self.window = window
        defer { views.forEach { $0.configuration.userContentController.removeScriptMessageHandler(forName: "call"); $0.stopLoading() }; window.orderOut(nil) }
        for _ in 0..<100 { if loaded.count == 2 { break }; try await Task.sleep(nanoseconds: 100_000_000) }
        guard loaded.count == 2 else { throw NSError(domain: "CallChecks", code: 1, userInfo: [NSLocalizedDescriptionKey: "WebKit fixture did not load"]) }
        for view in views { _ = try await view.callAsyncJavaScript("return await window.takt.start(false)", arguments: [:], in: nil, contentWorld: .page) }
        _ = try await views[0].callAsyncJavaScript("return await window.takt.offer()", arguments: [:], in: nil, contentWorld: .page)
        for _ in 0..<200 { if connected.count == 2 || failure != nil { break }; try await Task.sleep(nanoseconds: 100_000_000) }
        guard connected.count == 2, failure == nil else {
            var diagnostics: [String] = []
            for view in views {
                let value = try? await view.callAsyncJavaScript("return [window.testPeer?.iceGatheringState,window.testPeer?.iceConnectionState,window.testPeer?.signalingState,(window.testPeer?.localDescription?.sdp.match(/a=candidate:/g)||[]).length].join('/')", arguments: [:], in: nil, contentWorld: .page)
                diagnostics.append(String(describing: value ?? "unknown"))
            }
            throw NSError(domain: "CallChecks", code: 2, userInfo: [NSLocalizedDescriptionKey: failure ?? "Local WebRTC peers did not connect: \(signals) signals; \(diagnostics)"])
        }
        for view in views {
            let stopped = try await view.callAsyncJavaScript("window.takt.stop(); await Promise.all(window.contexts.map(c => c.close())); return window.testStream.getTracks().every(t => t.readyState === 'ended')", arguments: [:], in: nil, contentWorld: .page) as? Bool
            guard stopped == true else { throw NSError(domain: "CallChecks", code: 3) }
        }
        print("PASS: two real WebKit/WebRTC peers connected locally (\(signals) signals); all synthesized tracks stopped")
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { if let index = views.firstIndex(of: webView) { loaded.insert(index) } }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let view = message.webView, let index = views.firstIndex(of: view), let value = message.body as? [String: Any] else { return }
        if value["state"] as? String == "connected" { connected.insert(index) }
        if let payload = value["signal"] as? [String: Any] {
            signals += 1; let previous = queue
            queue = Task {
                await previous?.value
                do { _ = try await views[1 - index].callAsyncJavaScript("return await window.takt.signal(payload)", arguments: ["payload": payload], in: nil, contentWorld: .page) }
                catch { failure = error.localizedDescription }
            }
        }
    }
}
