import SwiftUI
import AppKit
import UserNotifications
import TaktCore

// SDK 27 also exports a macro named State. Command Line Tools ship the
// SwiftUI property wrapper without the macro plugin. Select that same wrapper
// explicitly on every toolchain, retaining SwiftUI's storage and Binding.
typealias LocalState<Value> = SwiftUI.State<Value>

private final class SessionSlot: @unchecked Sendable {
    private let lock = NSLock()
    private var session: DeviceSession
    private var active = false
    init(_ session: DeviceSession) { self.session = session }
    func receive(_ value: DeviceSession) throws {
        lock.lock()
        defer { lock.unlock() }
        if active { try Keys.saveSession(value) }
        session = value
    }
    func install() throws {
        lock.lock()
        defer { lock.unlock() }
        try Keys.saveSession(session)
        active = true
    }
    func retire() {
        lock.lock()
        defer { lock.unlock() }
        active = false
    }
}

@MainActor final class AppState: ObservableObject {
    @Published var client: MacClient?
    @Published var capabilities: Value = .none
    @Published var signingIn = false
    @Published var launchNotice = ""
    @Published var starting = true
    @Published var loading = false
    @Published var deepLink: URL?
    let updates = UpdateCenter()
    private var currentSlot: SessionSlot?
    private var candidate = TaktAPI()
    private var slot = SessionSlot(DeviceSession())
    private var started = false
    private var entering = false
    private var attempt = 0
    private var pendingNotification: [String:Int]?
    fileprivate weak var mainWindow:NSWindow?
    fileprivate var openWindow:OpenWindowAction?
    private(set) var downloadCleanup:Task<Void,Never>?

    fileprivate var foreground:Bool {
        NotificationPolicy.foreground(active:NSApp.isActive,hidden:NSApp.isHidden,
            visible:mainWindow?.isVisible == true,minimized:mainWindow?.isMiniaturized == true)
    }
    fileprivate func refreshVisibility() {
        guard let client, client.active != foreground else { return }
        client.visibility(foreground)
    }
    fileprivate func showMainWindow() {
        if NSApp.isHidden { NSApp.unhide(nil) }
        NSApp.activate()
        if let window = mainWindow, window.isMiniaturized || window.isVisible {
            if window.isMiniaturized { window.deminiaturize(nil) }
            if !window.isKeyWindow { window.makeKeyAndOrderFront(nil) }
        } else {
            openWindow?(id:"takt-main")
        }
        refreshVisibility()
    }

    func drainDownloads(_ client:MacClient) {
        client.cancelDownloads { _ in true }
        let tasks = Array(client.downloadTasks.values)
        guard !tasks.isEmpty else { return }
        let previous = downloadCleanup
        downloadCleanup = Task {
            await previous?.value
            for task in tasks { await task.value }
        }
    }

    var loginAPI: TaktAPI { candidate }

    private func prepare(_ device: DeviceSession = DeviceSession()) {
        attempt += 1
        slot = SessionSlot(device)
        candidate = TaktAPI(credentials:device,persist:{ [slot] session in try slot.receive(session) })
    }

    func start() {
        guard !started else { return }
        started = true
        // Session startup belongs to the process and must survive closing the first window.
        Task { await self.launch() }
    }
    func launch() async {
        guard !entering else { return }
        entering = true
        defer { entering = false; starting = false }
        launchNotice = ""
        do {
            if let previous = try Keys.loadSession(), previous.owner > 0 {
                prepare(previous)
                try await connect(user:previous.owner)
            } else { try await loginScreen() }
        } catch {
            launchNotice = (error as? ServiceError)?.detail ?? ui("Не удалось восстановить сеанс. Проверьте соединение.")
        }
    }
    private func loginScreen() async throws {
        prepare()
        signingIn = true
        clearAlerts()
        capabilities = .none
        capabilities = try await candidate.send("session")
    }
    func requestSwitch() async {
        guard let active = client, active.currentRecipient, !loading else { return }
        guard !active.call.busy else { active.show(ui("Сначала завершите звонок")); return }
        do { try await active.saveForUserAction() }
        catch { if active.currentRecipient { active.handle(error) }; return }
        guard active.currentRecipient, !loading else { return }
        guard !active.call.busy else { active.show(ui("Сначала завершите звонок")); return }
        drainDownloads(active)
        active.panel = nil
        active.recorder.cancel()
        active.visibility(false)
        launchNotice = ""
        do {
            try await loginScreen()
        } catch { launchNotice = error.localizedDescription }
    }
    func cancelSwitch() {
        guard client != nil, !loading else { return }
        attempt += 1
        let expired = candidate
        Task { await expired.invalidate() }
        signingIn = false
        launchNotice = ""
        resumeClient()
    }

    func submit(_ mode: AccessMode, form: AccessForm) async throws {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        let token = attempt
        let result = try await candidate.authorize(mode,form:form)
        guard token == attempt else { return }
        do { try await connect(user:result["user"].id,after:result) }
        catch {
            let expired = candidate
            Task { try? await expired.send("auth/logout",.post,[:]); await expired.invalidate() }
            prepare()
            throw error
        }
    }
    private func connect(user: Int,after signIn:Value? = nil) async throws {
        let token = attempt
        let vault = try Vault(owner:user)
        let next = MacClient(api:candidate,vault:vault,user:user,coordinator:self)
        next.setActive(foreground)
        try await next.boot(after:signIn)
        guard token == attempt else { next.finish(revoked:false); return }
        if next.phase == .ended || next.phase == .login {
            // A rejected switch has never installed its candidate in Keychain.
            // The current account remains valid if the user goes back.
            next.finish(revoked:true)
            if currentSlot == nil { try Keys.forget("active-session") }
            try await loginScreen()
            launchNotice = ui("Сеанс завершён. Войдите снова.")
            return
        }
        let old = client, previous = currentSlot
        // The old session can still receive acknowledgements during sign-in.
        // Keep its Keychain slot until the last local snapshot is durable.
        if let old {
            do { try await old.saveForUserAction() }
            catch { next.finish(revoked:false); throw error }
            guard token == attempt, old === client else { next.finish(revoked:false); return }
        }
        previous?.retire()
        do { try slot.install() }
        catch {
            next.finish(revoked:false)
            try previous?.install()
            throw error
        }
        currentSlot = slot
        client = next
        signingIn = false
        launchNotice = ""
        if let old {
            old.coordinator = nil
            old.finish(revoked:false)
        }
        resumeClient()
        if let pendingNotification { openNotification(pendingNotification) }
        if let url = deepLink { route(url) }
    }

    func acceptsAlert(for account: Int) -> Bool {
        NotificationPolicy.acceptsRecipient(account,account:client?.account.id,signingIn:signingIn)
    }
    private func clearAlerts() {
        NSApp.dockTile.badgeLabel = nil
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }
    private func resumeClient() {
        guard let client else { return }
        client.visibility(foreground)
        NSApp.dockTile.badgeLabel = client.unread > 0 ? String(client.unread) : nil
        // State can have changed while we were validating the new account.
        if client.phase == .ready { client.incomingCall(client.state["incoming_call"]) }
    }

    func signOut() {
        guard let active = client else { return }
        active.confirm(ui("Выйти из Такта?"),detail:ui("Для повторного входа потребуется пароль или другой способ входа."),button:ui("Выйти")) {
            active.perform {
                guard active.currentRecipient else { return }
                try await active.saveForUserAction()
                guard active.currentRecipient else { return }
                active.coordinator?.drainDownloads(active)
                try await active.api.send("auth/logout",.post,[:])
                active.finish(revoked:false)
            }
        }
    }
    func disconnected(_ departing: MacClient, revoked: Bool) {
        guard client === departing else { return }
        currentSlot?.retire()
        currentSlot = nil
        client = nil
        clearAlerts()
        do { try Keys.forget("active-session") }
        catch { launchNotice = error.localizedDescription; return }
        launchNotice = revoked ? ui("Сеанс завершён на другом устройстве.") : ""
        Task { [weak self] in try? await self?.loginScreen() }
    }
    func openNotification(_ payload: [String:Int]) {
        guard let client else { pendingNotification = payload; return }
        pendingNotification = nil
        guard client.currentRecipient, acceptsAlert(for:payload["account"] ?? 0),
              let chat = payload["chat"], chat > 0 else { return }
        client.enter(chat,message:payload["message"] ?? 0)
        showMainWindow()
    }
    func route(_ link: URL) {
        guard let client, !signingIn else { deepLink = link; return }
        deepLink = nil
        if let token = LinkPolicy.invite(link) {
            client.panel = .sharedLink(token)
            showMainWindow()
        }
    }
}

// Track the chat window itself. A preferences sheet or a media panel may also be key.
private struct MainWindowAnchor:NSViewRepresentable {
    let owner:AppState
    final class Anchor:NSView {
        weak var owner:AppState?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard let owner, let window else { return }
            owner.mainWindow = window
            DispatchQueue.main.async { [weak owner] in owner?.refreshVisibility() }
        }
    }
    func makeNSView(context:Context) -> Anchor {
        let anchor = Anchor(frame:.zero)
        anchor.owner = owner
        return anchor
    }
    func updateNSView(_ view:Anchor,context:Context) {}
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var launchResponse:[String:Int]?
    weak var state: AppState? {
        didSet {
            guard let state, let launchResponse else { return }
            self.launchResponse = nil
            state.openNotification(launchResponse)
        }
    }
    func applicationWillFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
        for name in [NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification,
                     NSWindow.didBecomeKeyNotification, NSWindow.didChangeOcclusionStateNotification,
                     NSWindow.willCloseNotification] {
            NotificationCenter.default.addObserver(self,selector:#selector(windowChanged(_:)),name:name,object:nil)
        }
    }
    @objc private func windowChanged(_ notification:Notification) {
        guard let state, let window = notification.object as? NSWindow, window === state.mainWindow else { return }
        if notification.name == NSWindow.willCloseNotification {
            // willClose precedes isVisible changing. SwiftUI can reuse this window on reopen.
            state.client?.visibility(false)
            return
        }
        state.refreshVisibility()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool) -> Bool {
        guard let state, !flag || state.mainWindow?.isVisible != true || state.mainWindow?.isMiniaturized == true else { return true }
        state.showMainWindow()
        return false
    }
    func applicationDidBecomeActive(_ notification: Notification) { state?.refreshVisibility() }
    func applicationDidUnhide(_ notification: Notification) { state?.refreshVisibility() }
    func applicationDidResignActive(_ notification: Notification) { state?.client?.visibility(false) }
    func applicationWillHide(_ notification: Notification) { state?.client?.visibility(false) }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let state else { return .terminateNow }
        let client = state.client
        if client?.downloads.busy == true {
            let alert = NSAlert()
            alert.messageText = ui("Прервать загрузки и выйти?")
            alert.addButton(withTitle:ui("Остаться"))
            alert.addButton(withTitle:ui("Прервать и выйти"))
            guard alert.runModal() == .alertSecondButtonReturn else { return .terminateCancel }
        }
        Task {
            do {
                try await client?.saveForUserAction()
                guard state.client === client else {
                    sender.reply(toApplicationShouldTerminate:false)
                    return
                }
                if let client { state.drainDownloads(client) }
                await state.downloadCleanup?.value
                guard state.client === client else {
                    sender.reply(toApplicationShouldTerminate:false)
                    return
                }
                if let client, client.call.busy { client.call.end() }
                sender.reply(toApplicationShouldTerminate:true)
            } catch {
                client?.show(ui("Черновик пока не сохранён. Проверьте место на диске."))
                sender.reply(toApplicationShouldTerminate:false)
            }
        }
        return .terminateLater
    }
    // The process can be active while the chat window is minimized or closed.
    // In a visible active window only an explicit delivery check may show a banner.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let identifier = notification.request.identifier
        let recipient = notification.request.content.userInfo["account"] as? Int
        let chat = notification.request.content.userInfo["chat"] as? Int
        let requestedSound = notification.request.content.sound != nil
        Task { @MainActor [weak self] in
            guard let state = self?.state, let client = state.client, client.currentRecipient,
                  NotificationPolicy.shouldPresent(identifier,recipient:recipient,chat:chat,account:client.account.id,
                      signingIn:state.signingIn,enabled:client.settings.notifications,foreground:state.foreground) else {
                completionHandler([])
                return
            }
            completionHandler(requestedSound && client.settings.sound ? [.banner,.list,.sound] : [.banner,.list])
        }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let values = response.notification.request.content.userInfo
        guard values["account"] != nil else { completionHandler(); return }
        let info = ["account":values["account"] as? Int ?? 0, "chat":values["chat"] as? Int ?? 0,
                    "message":values["message"] as? Int ?? 0]
        Task { @MainActor [weak self] in
            defer { completionHandler() }
            if let state = self?.state { state.openNotification(info) }
            else { self?.launchResponse = info }
        }
    }
}

@main struct TaktApplication: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.openWindow) private var openWindow
    @StateObject private var app = AppState()
    @AppStorage(InterfaceLanguage.key) private var language = "ru"
    init() { TaktFonts.register() }
    var body: some Scene {
        Window("Такт",id:"takt-main") {
            Group {
                if app.starting {
                    ProgressView("Открываем Такт…").padding()
                } else if app.signingIn {
                    SignInView(app:app)
                } else if let client = app.client {
                    MainWindow(client:client)
                        .id(ObjectIdentifier(client))
                        .environmentObject(client)
                        .environmentObject(app)
                } else {
                    ContentUnavailableView {
                        Label("Сеанс не открыт",systemImage:"network.slash")
                    } description: {
                        Text(app.launchNotice)
                    } actions: {
                        Button("Повторить") { Task { await app.launch() } }
                    }
                }
            }
            .environment(\.locale,Locale(identifier:language))
            .frame(minWidth:860,minHeight:560)
            .background(MainWindowAnchor(owner:app).allowsHitTesting(false))
            .onAppear {
                app.openWindow = openWindow
                delegate.state = app
                app.start()
            }
            .onOpenURL { app.route($0) }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width:1280,height:820)
        .commands { TaktCommands(app:app,language:language) }
    }
}

struct TaktCommands: Commands {
    @ObservedObject var app: AppState
    let language: String
    var body: some Commands {
        CommandGroup(after:.appInfo) {
            Button(ui("Проверить обновления…")) { app.updates.check() }.disabled(!app.updates.configured)
        }
        CommandGroup(replacing:.appSettings) {
            Button(ui("Настройки…")) { app.client?.panel = .settings(.appearance) }.keyboardShortcut(",")
                .disabled(app.client == nil || app.signingIn)
        }
        CommandGroup(after:.toolbar) {
            Button(ui("Увеличить текст")) { app.client?.resize(0.1) }.keyboardShortcut("+")
            Button(ui("Уменьшить текст")) { app.client?.resize(-0.1) }.keyboardShortcut("-")
            Button(ui("Исходный размер")) { app.client?.resize(0) }.keyboardShortcut("0")
        }
        CommandMenu(ui("Переписка")) {
            Group {
                Button(ui("Новый диалог")) { app.client?.panel = .create(false) }.keyboardShortcut("n")
                Button(ui("Новая группа")) { app.client?.panel = .create(true) }.keyboardShortcut("n",modifiers:[.command,.shift])
                Button(ui("Искать в диалоге")) { app.client?.panel = .search(app.client?.selected ?? 0) }.keyboardShortcut("f")
                Button(ui("Искать везде")) { app.client?.panel = .search(0) }.keyboardShortcut("f",modifiers:[.command,.shift])
                Button(ui("Избранное")) { if let client = app.client { client.enter(client.savedID) } }.keyboardShortcut("s",modifiers:[.command,.shift])
                Button(ui("Перейти к сообщению")) { app.client?.composerFocus += 1 }.keyboardShortcut("l")
                Divider()
                Button(ui("Сменить аккаунт")) { Task { await app.requestSwitch() } }
                Button(ui("Выйти из аккаунта")) { app.signOut() }
            }.disabled(app.client == nil || app.signingIn)
        }
    }
}
