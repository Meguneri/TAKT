import AppKit
import SwiftUI
import TaktClient

/// No system authentication sheets at launch. If macOS rejects an old item's
/// ACL, leave it intact and present a recoverable application window.
@MainActor final class NativeBootstrap: NSObject, NSApplicationDelegate {
    private let origin: URL
    private let vault = KeychainVault()
    private var appDelegate: AppDelegate?
    private var recoveryWindow: NSWindow?
    init(origin: URL) { self.origin = origin }
    func applicationDidFinishLaunching(_ notification: Notification) { launch() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    private func launch(authorize key: String? = nil) {
        do {
            if let key { try vault.authorizeExistingItem(key) }
            let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            let mediaVault = try EncryptedFileVault(root: support.appendingPathComponent("chat.meguneri.takt.swift-alpha/Files"), keyVault: vault)
            let credentials = MigratingCredentialVault(storage: mediaVault, legacy: vault)
            let api = try TaktAPI(origin: origin, vault: credentials)
            let model = ClientModel(api: api, vault: credentials, mediaVault: mediaVault)
            model.authorizeStorageItem = { [vault] key in try vault.authorizeExistingItem(key) }
            let delegate = AppDelegate(model: model); appDelegate = delegate
            NSApp.delegate = delegate
            delegate.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
            recoveryWindow?.orderOut(nil); recoveryWindow = nil
        } catch { showRecovery(error) }
    }
    private func showRecovery(_ error: Error) {
        let window: NSWindow
        if let recoveryWindow { window = recoveryWindow }
        else {
            window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 330), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
            window.title = "ТАКТ"; window.isReleasedWhenClosed = false; window.center(); recoveryWindow = window
        }
        let access = error as? KeychainAccessError
        let needsAccess = access != nil
        RecoveryPanel.install(in: window, needsAccess: needsAccess, message: access.map { "Для продолжения нужен доступ: \($0.purpose). Данные сохранены." } ?? error.localizedDescription,
                              close: { NSApp.terminate(nil) }, retry: { self.launch() },
                              authorize: { if let key = access?.key { self.launch(authorize: key) } })
        window.center()
        window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
    }
}

private struct RecoveryButtonFrames: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) { value.merge(nextValue(), uniquingKeysWith: { _, new in new }) }
}

struct RecoveryPanel: View {
    static let size = NSSize(width: 520, height: 330)
    let needsAccess: Bool
    let message: String
    let close: () -> Void
    let retry: () -> Void
    let authorize: () -> Void
    var measured: (([String: CGRect]) -> Void)?
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Label(needsAccess ? "Сохранённые данные защищены" : "Не удалось запустить ТАКТ", systemImage: needsAccess ? "lock.shield" : "exclamationmark.circle")
                .font(.system(size: 19, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(message)
                    if needsAccess {
                        Text("Одно нажатие запрашивает только эту запись. Если появится системный запрос, «Разрешать всегда» сохранит разрешение. При переносе старого хранилища отдельные записи могут потребовать отдельного разрешения; автоматической цепочки запросов нет.")
                            .font(.system(size: 12)).foregroundColor(.secondary)
                    }
                }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 12) {
                Button("Закрыть", action: close).background(buttonFrame("close"))
                Spacer(minLength: 8)
                Button("Повторить", action: retry).help("Повторить без системного запроса").background(buttonFrame("retry"))
                if needsAccess {
                    Button("Разрешить эту запись…", action: authorize).buttonStyle(.borderedProminent).background(buttonFrame("authorize"))
                }
            }.controlSize(.large)
        }.padding(24).frame(width: Self.size.width, height: Self.size.height)
            .coordinateSpace(name: "recovery-panel")
            .onPreferenceChange(RecoveryButtonFrames.self) { measured?($0) }
    }
    private func buttonFrame(_ name: String) -> some View {
        GeometryReader { geometry in Color.clear.preference(key: RecoveryButtonFrames.self, value: [name: geometry.frame(in: .named("recovery-panel"))]) }
    }
    @MainActor static func install(in window: NSWindow, needsAccess: Bool, message: String,
                                  close: @escaping () -> Void, retry: @escaping () -> Void, authorize: @escaping () -> Void,
                                  measured: (([String: CGRect]) -> Void)? = nil) {
        let host = NSHostingView(rootView: RecoveryPanel(needsAccess: needsAccess, message: message, close: close, retry: retry, authorize: authorize, measured: measured))
        // AppKit owns this fixed-size window. Flexible SwiftUI fitting sizes
        // must not propagate into NSWindow constraints and push buttons offscreen.
        host.sizingOptions = []
        host.frame = NSRect(origin: .zero, size: size)
        host.autoresizingMask = [.width, .height]
        window.contentView = host
        window.contentMinSize = size; window.contentMaxSize = size
        window.setContentSize(size)
    }
}
