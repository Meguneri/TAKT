import AppKit
import SwiftUI
import Combine
import TaktClient

struct LoginView: View {
    @ObservedObject var model: ClientModel
    @ViewState private var username = ""
    @ViewState private var password = ""
    @ViewState private var mode = "login"
    @ViewState private var name = ""
    @ViewState private var recovery = ""
    var body: some View {
        ZStack {
            Atelier.paper
            HStack(spacing: 0) {
                LoginBrandPanel()
                VStack(alignment: .leading, spacing: 17) {
                    Spacer()
                    Text(mode == "login" ? "С возвращением" : mode == "register" ? "Ваш ТАКТ" : "Вернём доступ").font(.system(size: 25, weight: .semibold)).tracking(-0.6)
                    Picker("Действие", selection: $mode) { Text("Вход").tag("login"); Text("Регистрация").tag("register"); Text("Восстановить").tag("recover") }.pickerStyle(.segmented).labelsHidden().disabled(model.busy)
                    if mode == "register" { TextField("Ваше имя", text: $name).textFieldStyle(.roundedBorder).controlSize(.large) }
                    if mode == "recover" { SecureField("Код восстановления", text: $recovery).textFieldStyle(.roundedBorder).controlSize(.large) }
                    VStack(alignment: .leading, spacing: 7) {
                        Text("Логин").font(.system(size: 12, weight: .medium))
                        TextField("Ваш username", text: $username).textFieldStyle(.roundedBorder).controlSize(.large)
                    }
                    VStack(alignment: .leading, spacing: 7) {
                        Text(mode == "recover" ? "Новый пароль" : "Пароль").font(.system(size: 12, weight: .medium))
                        SecureField("Пароль", text: $password).textFieldStyle(.roundedBorder).controlSize(.large).onSubmit { login() }
                    }
                    if let error = model.error { Text(error).font(.system(size: 12)).foregroundColor(.red).fixedSize(horizontal: false, vertical: true) }
                    Button(action: login) {
                        HStack { Spacer(); if model.busy { ProgressView().controlSize(.small) } else { Text(mode == "register" ? "Создать аккаунт" : mode == "recover" ? "Восстановить доступ" : "Войти в ТАКТ").fontWeight(.semibold); Image(systemName: "arrow.right") }; Spacer() }.padding(.vertical, 11)
                    }.buttonStyle(.plain).foregroundColor(.white).background(Atelier.violet, in: RoundedRectangle(cornerRadius: 10))
                        .disabled(model.busy || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
                    Text("Сеанс хранится зашифрованным. Ключ защищён macOS.").font(.system(size: 11)).foregroundColor(Atelier.muted)
                    Button("Посмотреть оформление") { PreviewData.install(in: model) }.buttonStyle(.plain).font(.system(size: 12)).foregroundColor(Atelier.violet).disabled(model.busy)
                    Spacer()
                    Text("Swift alpha · \(model.api.origin.host ?? "")").font(.system(size: 10)).foregroundColor(Atelier.muted)
                }.padding(48).frame(maxWidth: 470)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }.foregroundColor(Atelier.ink)
    }
    private func login() {
        guard !username.isEmpty, !password.isEmpty else { return }
        let credential = password; password = ""
        let action = mode, code = recovery; recovery = ""
        Task {
            if action == "register" { await model.register(username: username, displayName: name, password: credential) }
            else if action == "recover" { await model.recover(username: username, code: code, password: credential) }
            else { await model.login(username: username, password: credential) }
        }
    }
}
struct RootView: View {
    @ObservedObject var model: ClientModel
    @ObservedObject var design = DesignSettings.shared
    var body: some View { Group { if model.user != nil { Workspace(model: model) } else { LoginView(model: model) } }.ignoresSafeArea()
            .onChange(of: model.appearance) { design.receive($0) }
            .sheet(isPresented: Binding(get: { model.storageAccessError != nil }, set: { if !$0 { model.storageAccessError = nil } })) {
                RecoveryPanel(needsAccess: true, message: "Для продолжения нужен доступ: \(model.storageAccessError?.purpose ?? "сохранённая запись"). Данные сохранены.",
                              close: { model.storageAccessError = nil }, retry: { Task { await model.retryStorageAccess(authorize: false) } },
                              authorize: { Task { await model.retryStorageAccess(authorize: true) } })
            }
    }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let model: ClientModel
    var window: NSWindow!
    private var keyMonitor: Any?
    private var notifications: NotificationCoordinator?
    private var badge: AnyCancellable?
    private let args = CommandLine.arguments
    init(model: ClientModel) { self.model = model }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let minimum = args.contains("--minimum")
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: minimum ? 880 : args.contains("--wide") ? 1470 : 1180, height: minimum ? 600 : args.contains("--wide") ? 956 : 780), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "ТАКТ · Swift alpha"; window.titleVisibility = .hidden; window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 880, height: 600); window.backgroundColor = .windowBackgroundColor
        window.isReleasedWhenClosed = false; window.delegate = self
        window.contentView = NSHostingView(rootView: RootView(model: model)); window.center()
        if let url = Bundle.main.url(forResource: "TaktSwift", withExtension: "icns"), let icon = NSImage(contentsOf: url) { NSApp.applicationIconImage = icon }
        if !args.contains("--snapshot"), !model.preview {
            window.setFrameAutosaveName("TaktSwiftAlpha.Live")
            if !NSScreen.screens.contains(where: { $0.visibleFrame.intersects(window.frame) }) { window.center() }
        }
        if args.contains("--dark") { NSApp.appearance = NSAppearance(named: .darkAqua) }
        if args.contains("--light") { NSApp.appearance = NSAppearance(named: .aqua) }
        if let index = args.firstIndex(of: "--theme"), args.indices.contains(index + 1) {
            let theme = args[index + 1]; DesignSettings.shared.theme = theme
            NSApp.appearance = NSAppearance(named: theme == "light" ? .aqua : .darkAqua)
        }
        if !args.contains("--snapshot"), !args.contains("--light"), !args.contains("--dark") { DesignSettings.shared.apply() }
        makeMenu()
        if !model.preview, !args.contains("--snapshot") { notifications = NotificationCoordinator(model: model) }
        if !model.preview, !args.contains("--snapshot") { CallController.shared.bind(model) }
        if !model.preview, !args.contains("--snapshot") {
            badge = model.$chats.sink { chats in
                let count = chats.reduce(0) { $0 + max(0, $1.unreadCount ?? 0) }
                NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
            }
        }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            if event.modifierFlags.contains(.control),
               (event.keyCode == 3 || event.charactersIgnoringModifiers?.lowercased() == "f"), self?.model.user != nil {
                NotificationCenter.default.post(name: .taktSearch, object: nil); return nil
            }
            return event
        }
        if args.contains("--snapshot") { window.setFrameOrigin(NSPoint(x: -10000, y: -10000)); window.orderBack(nil) }
        else { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
        if let index = args.firstIndex(of: "--snapshot"), args.indices.contains(index + 1) {
            let path = args[index + 1]
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [self] in
                let target = window.attachedSheet ?? window!
                guard let content = target.contentView?.superview, let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { exit(1) }
                content.cacheDisplay(in: content.bounds, to: bitmap)
                guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
                do { try png.write(to: URL(fileURLWithPath: path)) } catch { exit(1) }
                print("PASS: native Swift window rendered \(Int(window.frame.width))×\(Int(window.frame.height))")
                // AppKit can defer termination while a preview sheet is open.
                // Snapshot processes have isolated, in-memory state and no live session.
                exit(0)
            }
        } else if !model.preview { Task { await model.restoreSession() } }
    }
    func applicationDidBecomeActive(_ notification: Notification) { model.active = true; Task { await model.presence() } }
    func applicationDidResignActive(_ notification: Notification) { model.active = false; model.flush(); Task { await model.presence() } }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        NotificationCenter.default.post(name: .taktPrepareToQuit, object: nil)
        guard !args.contains("--snapshot"), CallController.shared.isOpen else { return .terminateNow }
        Task { await CallController.shared.finish(); sender.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }
    func applicationWillTerminate(_ notification: Notification) { model.stop(); if let keyMonitor { NSEvent.removeMonitor(keyMonitor) } }
    private func makeMenu() {
        let bar = NSMenu(); let appMenu = NSMenu(); let appItem = NSMenuItem(); appItem.submenu = appMenu; bar.addItem(appItem)
        appMenu.addItem(withTitle: "О ТАКТ для Mac", action: #selector(about), keyEquivalent: "").target = self
        appMenu.addItem(withTitle: "Настройки…", action: #selector(settings), keyEquivalent: ",").target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Скрыть ТАКТ", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Завершить ТАКТ", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "Правка"); let item = NSMenuItem(title: "Правка", action: nil, keyEquivalent: ""); item.submenu = edit; bar.addItem(item)
        for (label, selector, key) in [("Отменить", "undo:", "z"), ("Вырезать", "cut:", "x"), ("Копировать", "copy:", "c"), ("Вставить", "paste:", "v"), ("Выбрать всё", "selectAll:", "a")] { edit.addItem(withTitle: label, action: Selector(selector), keyEquivalent: key) }
        let redo = NSMenuItem(title: "Повторить", action: NSSelectorFromString("redo:"), keyEquivalent: "z"); redo.keyEquivalentModifierMask = [.command, .shift]; edit.insertItem(redo, at: 1)
        let view = NSMenu(title: "Вид"); let vItem = NSMenuItem(title: "Вид", action: nil, keyEquivalent: ""); vItem.submenu = view; bar.addItem(vItem)
        view.addItem(withTitle: "Поиск сообщений в диалоге", action: #selector(search), keyEquivalent: "f").target = self
        view.addItem(withTitle: "Найти диалог", action: #selector(findChat), keyEquivalent: "k").target = self
        view.addItem(withTitle: "Новый диалог", action: #selector(newChat), keyEquivalent: "n").target = self
        view.addItem(withTitle: "К вводу сообщения", action: #selector(compose), keyEquivalent: "l").target = self
        let windows = NSMenu(title: "Окно"); let wItem = NSMenuItem(title: "Окно", action: nil, keyEquivalent: ""); wItem.submenu = windows; bar.addItem(wItem)
        windows.addItem(withTitle: "Свернуть", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Закрыть", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar; NSApp.windowsMenu = windows
    }
    @objc private func search() { if model.user != nil { NotificationCenter.default.post(name: .taktSearch, object: nil) } }
    @objc private func findChat() { if model.user != nil { NotificationCenter.default.post(name: .taktFindChat, object: nil) } }
    @objc private func settings() { if model.user != nil { NotificationCenter.default.post(name: .taktSettings, object: nil) } }
    @objc private func newChat() { if model.user != nil { NotificationCenter.default.post(name: .taktNewChat, object: nil) } }
    @objc private func compose() { model.showSearch = false; model.focusToken += 1 }
    @objc private func about() { NSApp.orderFrontStandardAboutPanel(options: [.applicationName: "ТАКТ для Mac", .applicationVersion: "0.2.3 · Swift alpha", .credits: NSAttributedString(string: "Нативная переписка, медиа, группы и оформление.\nЗвонки WebRTC: требуется проверка связи между устройствами.")]) }
}

@main struct TaktMacApplication {
    @MainActor static func main() {
        let args = CommandLine.arguments
        if args.contains("--check-recovery") {
            let app = NSApplication.shared; app.setActivationPolicy(.accessory)
            if args.contains("--dark") { app.appearance = NSAppearance(named: .darkAqua) }
            let index = args.firstIndex(of: "--snapshot")
            let path = index.flatMap { args.indices.contains($0 + 1) ? args[$0 + 1] : nil }
            Task { @MainActor in
                do { try await LayoutChecks.recovery(snapshot: path); exit(0) }
                catch { fputs("FAIL: \(error.localizedDescription)\n", stderr); exit(1) }
            }
            app.run(); return
        }
        if args.contains("--check-layout") {
            let app = NSApplication.shared; app.setActivationPolicy(.accessory)
            Task { @MainActor in
                do { try await LayoutChecks.run(); exit(0) }
                catch { fputs("FAIL: \(error.localizedDescription)\n", stderr); exit(1) }
            }
            app.run(); return
        }
        if args.contains("--check-calls") {
            let app = NSApplication.shared; app.setActivationPolicy(.accessory)
            let source = Bundle.main.url(forResource: "call-engine", withExtension: "js") ?? URL(fileURLWithPath: "macos-native/Assets/call-engine.js")
            Task { @MainActor in
                do { try await CallEngineChecks().run(script: String(contentsOf: source)); exit(0) }
                catch { fputs("FAIL: \(error.localizedDescription)\n", stderr); exit(1) }
            }
            app.run(); return
        }
        if let index = args.firstIndex(of: "--check-artwork"), args.indices.contains(index + 1) {
            do { try HeroArtwork.checkBundledPacks(root: URL(fileURLWithPath: args[index + 1])) }
            catch { fputs("FAIL: \(error)\n", stderr); exit(1) }
            return
        }
        let fixture = args.contains("--preview")
        let snapshot = args.contains("--snapshot")
        // Snapshot mode is offline, even for the login screen.
        var origin = TaktAPI.production
        if let index = args.firstIndex(of: "--server"), args.indices.contains(index + 1), let custom = URL(string: args[index + 1]) { origin = custom }
        if !fixture && !snapshot {
            let app = NSApplication.shared; app.setActivationPolicy(.regular)
            let bootstrap = NativeBootstrap(origin: origin); app.delegate = bootstrap
            withExtendedLifetime(bootstrap) { app.run() }
            return
        }
        let vault: Vault = MemoryVault()
        let api: TaktAPI
        do { api = try TaktAPI(origin: origin, vault: vault) }
        catch { fputs("Не удалось запустить ТАКТ: \(error.localizedDescription)\n", stderr); return }
        let mediaVault: Vault
        do {
            if fixture || snapshot { mediaVault = MemoryVault() }
            else {
                let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                mediaVault = try EncryptedFileVault(root: support.appendingPathComponent("chat.meguneri.takt.swift-alpha/Files"), keyVault: vault)
            }
        } catch { fputs("Не удалось открыть локальное хранилище: \(error.localizedDescription)\n", stderr); return }
        let model = ClientModel(api: api, vault: vault, mediaVault: mediaVault)
        if fixture { PreviewData.install(in: model) }
        let app = NSApplication.shared; app.setActivationPolicy(snapshot ? .accessory : .regular)
        let delegate = AppDelegate(model: model); app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
