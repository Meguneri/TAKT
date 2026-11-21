import AppKit
import SwiftUI
import TaktClient

@MainActor final class DesignSettings: ObservableObject {
    static let shared = DesignSettings()
    @Published var theme: String
    @Published var messageColor: String
    @Published var layout: String
    @Published var compact: Bool
    private init() {
        let defaults = UserDefaults.standard
        theme = defaults.string(forKey: "swift.theme") ?? "system"
        messageColor = defaults.string(forKey: "swift.messageColor") ?? "auto"
        layout = defaults.string(forKey: "swift.layout") ?? "atelier"
        compact = defaults.bool(forKey: "swift.compact")
    }
    func apply() {
        UserDefaults.standard.set(theme, forKey: "swift.theme")
        UserDefaults.standard.set(messageColor, forKey: "swift.messageColor")
        UserDefaults.standard.set(layout, forKey: "swift.layout")
        UserDefaults.standard.set(compact, forKey: "swift.compact")
        NSApp.appearance = theme == "system" ? nil : NSAppearance(named: theme == "light" ? .aqua : .darkAqua)
    }
    func receive(_ settings: AppearanceSettings?) {
        guard let settings else { return }
        if let color = settings.messageColor { messageColor = color }
        if let remote = settings.theme, theme != "system" || UserDefaults.standard.string(forKey: "swift.theme") == nil { theme = remote }
        apply()
    }
}

struct ConversationBackdrop: View {
    @ObservedObject var design = DesignSettings.shared
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Atelier.paper
                if design.theme == "cosmos", let url = Bundle.main.url(forResource: "cosmos-real-sky-fast", withExtension: "jpg"), let image = NSImage(contentsOf: url) {
                    Image(nsImage: image).resizable().scaledToFill().frame(width: geometry.size.width, height: geometry.size.height).clipped().opacity(0.55)
                    Color.black.opacity(0.2)
                }
            }
        }.allowsHitTesting(false).accessibilityHidden(true)
    }
}
