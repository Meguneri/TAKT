import AppKit
import SwiftUI

typealias ViewState<Value> = SwiftUI.State<Value>

@MainActor enum Atelier {
    static func color(_ light: UInt32, _ dark: UInt32, cosmos: UInt32? = nil, graphite: UInt32? = nil) -> Color {
        let theme = DesignSettings.shared.theme
        return Color(nsColor: NSColor(name: nil) { appearance in
            let night = theme == "cosmos" ? cosmos ?? dark : theme == "graphite" ? graphite ?? dark : dark
            let n = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? night : light
            return NSColor(red: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
        })
    }
    static var paper: Color { color(0xF8F7F5, 0x24232D, cosmos: 0x090611, graphite: 0x18191E) }
    static var sidebar: Color { color(0xE9E5EE, 0x191720, cosmos: 0x151027, graphite: 0x202027) }
    static var ink: Color { color(0x20222D, 0xF3F2F7) }
    static var muted: Color { color(0x6C7080, 0xA8ACBE) }
    static var violet: Color { color(0x7552D7, 0xB69AF8) }
    static var activeChat: Color { color(0x7356A1, 0x674B92, cosmos: 0x674B92, graphite: 0x674B92) }
    static var toolbar: Color { color(0xF0ECF3, 0x1C1926, cosmos: 0x151027, graphite: 0x202027) }
    static var selected: Color { color(0xDDD6F2, 0x35304D, cosmos: 0x39304F, graphite: 0x393244) }
    static var mint: Color {
        let colors: [String: (UInt32, UInt32)] = ["blue": (0xDFEAF9, 0x283F61), "violet": (0xEADFF5, 0x49355E), "teal": (0xDCEFEF, 0x244743), "green": (0xE1EFE7, 0x293D36), "coral": (0xFAE4DE, 0x52382D), "graphite": (0xE5E5E7, 0x37383E)]
        let pair = colors[DesignSettings.shared.messageColor] ?? (0xCBE8DA, 0x30594C)
        return color(pair.0, pair.1)
    }
    static var line: Color { color(0xDCD5E3, 0x3C3549, cosmos: 0x393049, graphite: 0x32323B) }
    static var surface: Color { color(0xFFFFFF, 0x34313F, cosmos: 0x21182F, graphite: 0x24252C) }
}
struct IconButton: View {
    let symbol: String
    let label: String
    var action: () -> Void
    @ViewState private var hovering = false
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 14, weight: .medium)).frame(width: 29, height: 29)
                .background(hovering ? Atelier.violet.opacity(0.1) : .clear, in: RoundedRectangle(cornerRadius: 8))
                .contentShape(RoundedRectangle(cornerRadius: 8))
        }.buttonStyle(.plain).foregroundColor(hovering ? Atelier.violet : Atelier.muted)
            .onHover { hovering = $0 }.help(label).accessibilityLabel(label)
    }
}
struct PersonAvatar: View {
    let name: String
    var saved = false
    var size: CGFloat = 38
    var highlighted = false
    private var tint: Color {
        if highlighted { return .white }
        let palette: [Color] = [Atelier.violet, Atelier.color(0x267D90, 0x75BFD0), Atelier.color(0xB56848, 0xDDA084), Atelier.color(0x5372B8, 0x91ACE3), Atelier.color(0x5D876A, 0x9AC7A7)]
        let hash = name.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        return palette[hash % palette.count]
    }
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.36).fill(LinearGradient(colors: saved ? [Atelier.violet.opacity(0.8), Atelier.violet] : [tint.opacity(0.12), tint.opacity(0.25)], startPoint: .topLeading, endPoint: .bottomTrailing))
            if saved { Image(systemName: "star.fill").foregroundColor(.white).font(.system(size: size * 0.39)) }
            else { Text(name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined()).font(.system(size: size * 0.34, weight: .semibold)).foregroundColor(tint) }
        }.frame(width: size, height: size).accessibilityHidden(true)
    }
}
struct DragRegion: NSViewRepresentable {
    final class Surface: NSView {
        override func mouseDown(with event: NSEvent) {
            if event.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: event) }
        }
    }
    func makeNSView(context: Context) -> NSView { Surface() }
    func updateNSView(_ nsView: NSView, context: Context) {}
}
func timeLabel(_ value: String) -> String {
    let parts = value.split(separator: "T")
    guard parts.count == 2 else { return "" }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let date = formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    guard let date else { return String(parts[1].prefix(5)) }
    let output = DateFormatter(); output.dateFormat = "HH:mm"; return output.string(from: date)
}
