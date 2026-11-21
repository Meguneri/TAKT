import AppKit
import SwiftUI

@MainActor final class ApplicationDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let state = PrototypeState()
    var window: NSWindow!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let arguments = CommandLine.arguments
        let compact = arguments.contains("--compact")
        let minimum = arguments.contains("--minimum")
        let snapshotOnly = arguments.contains("--snapshot")
        if arguments.contains("--clean") { state.cosmos = false }
        // Deterministic, in-memory fixtures for rendering our own native surfaces.
        // These flags never connect to an account or inspect another application's window.
        if arguments.contains("--return-fixture") {
            let mira = state.store.chats.first { $0.id == "mira" }!
            let olga = state.store.chats.first { $0.id == "olya" }!
            let message = mira.messages[2]
            state.store.saveMessage(message.id, in: mira.id)
            state.store.updateNote(message.id, note: "Вернуться к фотографии и обсудить настроение интерфейса")
            state.store.saveMessage(olga.messages[0].id, in: olga.id)
            state.openSection(.returnLater)
        }
        if arguments.contains("--source-fixture") {
            let message = state.selected.messages.first!
            state.store.saveMessage(message.id, in: state.selected.id)
            state.reveal(message.id, in: state.selected.id)
        }
        if arguments.contains("--groups") { state.openSection(.groups) }
        if arguments.contains("--calls") { state.openSection(.calls) }
        if arguments.contains("--focus") { state.focused = true }
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: minimum ? 880 : compact ? 920 : 1240, height: minimum ? 600 : compact ? 660 : 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Такт · нативный прототип"
        window.titleVisibility = .hidden; window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(red: 0.055, green: 0.044, blue: 0.10, alpha: 1)
        window.appearance = NSAppearance(named: .darkAqua)
        window.minSize = NSSize(width: 880, height: 600)
        window.isReleasedWhenClosed = false; window.delegate = self
        window.contentView = NSHostingView(rootView: Workspace(state: state))
        window.center(); makeMenu()
        if snapshotOnly {
            // Render our own fixture off-screen; don't activate, inspect or capture other apps.
            window.setFrameOrigin(NSPoint(x: -10000, y: -10000)); window.orderBack(nil)
        } else {
            window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        }
        if let index = arguments.firstIndex(of: "--snapshot"), arguments.indices.contains(index + 1) {
            let path = arguments[index + 1]
            // Capture the actual composited AppKit window, after layout and SwiftUI rendering.
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [self] in
                guard let content = window.contentView?.superview,
                      let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { exit(1) }
                content.cacheDisplay(in: content.bounds, to: bitmap)
                guard let png = bitmap.representation(using: .png, properties: [:]) else { exit(1) }
                do { try png.write(to: URL(fileURLWithPath: path)) } catch { exit(1) }
                print("PASS: native fixture snapshot \(Int(window.frame.width))×\(Int(window.frame.height))")
                NSApp.terminate(nil)
            }
        }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    private func makeMenu() {
        let bar = NSMenu()
        let app = NSMenu(); let appItem = NSMenuItem(); appItem.submenu = app; bar.addItem(appItem)
        add(app, "О нативном прототипе", #selector(info), "")
        app.addItem(.separator()); add(app, "Скрыть прототип", #selector(NSApplication.hide(_:)), "h", target: NSApp)
        app.addItem(.separator()); add(app, "Завершить прототип", #selector(NSApplication.terminate(_:)), "q", target: NSApp)
        let edit = NSMenu(title: "Правка"); let editItem = NSMenuItem(title: "Правка", action: nil, keyEquivalent: ""); editItem.submenu = edit; bar.addItem(editItem)
        add(edit, "Отменить", Selector(("undo:")), "z", target: nil)
        add(edit, "Вырезать", #selector(NSText.cut(_:)), "x", target: nil)
        add(edit, "Копировать", #selector(NSText.copy(_:)), "c", target: nil)
        add(edit, "Вставить", #selector(NSText.paste(_:)), "v", target: nil)
        add(edit, "Выбрать всё", #selector(NSText.selectAll(_:)), "a", target: nil)
        let view = NSMenu(title: "Вид"); let viewItem = NSMenuItem(title: "Вид", action: nil, keyEquivalent: ""); viewItem.submenu = view; bar.addItem(viewItem)
        add(view, "Чаты", #selector(chats), "1"); add(view, "Группы", #selector(groups), "2"); add(view, "Звонки", #selector(calls), "3")
        add(view, "Личное · Вернуться", #selector(returnLater), "4")
        view.addItem(.separator()); add(view, "Поиск диалога или личной заметки", #selector(search), "f"); add(view, "Перейти к вводу", #selector(compose), "l")
        add(view, "Сосредоточиться / вернуть список", #selector(toggleFocus), "0")
        let windows = NSMenu(title: "Окно"); let windowsItem = NSMenuItem(title: "Окно", action: nil, keyEquivalent: ""); windowsItem.submenu = windows; bar.addItem(windowsItem)
        add(windows, "Свернуть", #selector(NSWindow.performMiniaturize(_:)), "m", target: nil)
        add(windows, "Закрыть", #selector(NSWindow.performClose(_:)), "w", target: nil)
        NSApp.mainMenu = bar; NSApp.windowsMenu = windows
    }
    private func add(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String, target: AnyObject? = nil) {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = target ?? (key == "z" || key == "x" || key == "c" || key == "v" || key == "a" || key == "m" || key == "w" ? nil : self)
        menu.addItem(item)
    }
    @objc private func info() { state.showInfo = true }
    @objc private func chats() { state.openSection(.chats) }
    @objc private func groups() { state.openSection(.groups) }
    @objc private func calls() { state.openSection(.calls) }
    @objc private func returnLater() { state.openSection(.returnLater) }
    @objc private func toggleFocus() { state.toggleFocus() }
    @objc private func compose() {
        if state.section == .calls { state.openSection(.chats) }
        state.focusToken += 1
    }
    @objc private func search() {
        state.focused = false
        // Native text-field focus; only the list search is an NSTextField in this window.
        func find(_ view: NSView) -> NSTextField? {
            if let field = view as? NSTextField, field.isEditable { return field }
            return view.subviews.lazy.compactMap { find($0) }.first
        }
        // Let SwiftUI restore a hidden list before finding its native search field.
        DispatchQueue.main.async { [self] in
            if let root = window.contentView, let field = find(root) { window.makeFirstResponder(field) }
        }
    }
}

@main struct TaktPrototypeApplication {
    @MainActor static func main() {
        let app = NSApplication.shared
        if CommandLine.arguments.contains("--interaction-checks") {
            app.setActivationPolicy(.prohibited)
            InteractionChecks.run()
            return
        }
        let delegate = ApplicationDelegate()
        app.setActivationPolicy(CommandLine.arguments.contains("--snapshot") ? .accessory : .regular); app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
