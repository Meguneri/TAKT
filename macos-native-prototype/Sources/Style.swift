import AppKit
import SwiftUI
import ImageIO
import PrototypeCore

// Explicit legacy property-wrapper spelling avoids the macOS 27 State macro,
// whose compiler plugin is absent from Command Line Tools. Supports macOS 13+.
typealias ViewState<Value> = SwiftUI.State<Value>

enum TaktImages {
    private static let cache: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 24; cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()
    private static func source(_ path: String) -> CGImageSource? {
        let url = URL(fileURLWithPath: path)
        guard let values = try? url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
              values.isRegularFile == true,
              let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              ImageSafety.allows(bytes: values.fileSize,
                width: dimension(properties[kCGImagePropertyPixelWidth]),
                height: dimension(properties[kCGImagePropertyPixelHeight]),
                frames: CGImageSourceGetCount(source)) else { return nil }
        return source
    }
    private static func dimension(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber else { return nil }
        let value = number.doubleValue
        guard value.isFinite, value > 0, value <= Double(ImageSafety.maxDimension), value.rounded(.down) == value else { return nil }
        return Int(value)
    }
    static func canOpen(_ path: String) -> Bool { source(path) != nil }
    static func load(_ path: String, maxPixelSize: Int = 1024) -> NSImage? {
        let pixels = min(max(64, maxPixelSize), 1600)
        let key = "\(path)#\(pixels)" as NSString
        if let image = cache.object(forKey: key) { return image }
        guard let source = source(path), let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
            kCGImageSourceShouldCacheImmediately: true
        ] as CFDictionary) else { return nil }
        let image = NSImage(cgImage: cg, size: .zero)
        cache.setObject(image, forKey: key, cost: cg.bytesPerRow * cg.height)
        return image
    }
    /// Decodes the original only in the viewer, after the same metadata gate.
    /// The source is never rewritten or transcoded. No original is retained by the thumbnail cache.
    static func original(_ path: String) -> NSImage? {
        guard let source = source(path),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = dimension(properties[kCGImagePropertyPixelWidth]),
              let height = dimension(properties[kCGImagePropertyPixelHeight]),
              let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: max(width, height),
                kCGImageSourceShouldCacheImmediately: true
              ] as CFDictionary),
              ImageSafety.allows(bytes: 1, width: cg.width, height: cg.height, frames: 1) else { return nil }
        return NSImage(cgImage: cg, size: .zero)
    }
}

enum TaktStyle {
    static let ink = Color(red: 0.055, green: 0.044, blue: 0.10)
    static let panel = Color(red: 0.085, green: 0.069, blue: 0.14)
    static let violet = Color(red: 0.64, green: 0.51, blue: 1)
    static let mint = Color(red: 0.44, green: 0.87, blue: 0.83)
    static let secondary = Color(red: 0.64, green: 0.61, blue: 0.72)
    static let border = Color.white.opacity(0.085)
    static let colors: [Color] = [Color(red: 0.37, green: 0.29, blue: 0.59), Color(red: 0.20, green: 0.43, blue: 0.48), Color(red: 0.51, green: 0.30, blue: 0.39), violet]

    static func resource(_ name: String) -> String? {
        Bundle.main.path(forResource: name, ofType: nil)
    }
}

struct Avatar: View {
    let initials: String
    let color: Int
    var size: CGFloat = 44
    var online = false
    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Circle().fill(LinearGradient(colors: [TaktStyle.colors[color % 4].opacity(0.95), TaktStyle.colors[color % 4].opacity(0.40)], startPoint: .topLeading, endPoint: .bottomTrailing))
                .overlay(Circle().strokeBorder(.white.opacity(0.12)))
                .overlay(Text(initials).font(.system(size: size * 0.40, weight: .semibold, design: .rounded)).foregroundStyle(.white.opacity(0.95)))
            if online {
                Circle().fill(TaktStyle.mint).frame(width: size * 0.23, height: size * 0.23)
                    .overlay(Circle().stroke(TaktStyle.panel, lineWidth: 2.5))
            }
        }.frame(width: size, height: size).accessibilityHidden(true)
    }
}

struct ChromeButton: View {
    let symbol: String
    let label: String
    var active = false
    let action: () -> Void
    @ViewState private var hovered = false
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).frame(width: 34, height: 34)
                .foregroundStyle(active ? TaktStyle.violet : Color.white.opacity(0.76))
                .background(RoundedRectangle(cornerRadius: 11).fill(.white.opacity(hovered ? 0.10 : active ? 0.06 : 0)))
        }.buttonStyle(.plain).help(label).accessibilityLabel(label)
            .onHover { hovered = $0 }
    }
}

struct DragSurface: NSViewRepresentable {
    final class Surface: NSView {
        override var mouseDownCanMoveWindow: Bool { true }
        override func mouseDown(with event: NSEvent) {
            if event.clickCount == 2 { window?.zoom(nil) }
            else { window?.performDrag(with: event) }
        }
    }
    func makeNSView(context: Context) -> Surface { Surface() }
    func updateNSView(_ nsView: Surface, context: Context) {}
}

struct ChatBackground: View {
    let cosmos: Bool
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                TaktStyle.ink
                if cosmos, let path = TaktStyle.resource("cosmos-real-sky.jpg"), let image = TaktImages.load(path, maxPixelSize: 1600) {
                    Image(nsImage: image).resizable().scaledToFill()
                        .frame(width: geometry.size.width, height: geometry.size.height).clipped().opacity(0.14)
                }
                LinearGradient(colors: [TaktStyle.ink.opacity(0.2), TaktStyle.panel.opacity(0.50)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [TaktStyle.violet.opacity(0.08), .clear], center: .topTrailing, startRadius: 0, endRadius: 500)
            }
        }.allowsHitTesting(false)
    }
}

struct TypingLabel: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        HStack(spacing: 5) {
            Text("печатает").font(.system(size: 12, weight: .medium))
            if reduceMotion { Text("···") }
            else {
                TimelineView(.animation(minimumInterval: 0.15, paused: false)) { context in
                    let phase = context.date.timeIntervalSinceReferenceDate
                    HStack(spacing: 3) {
                        ForEach(0..<3) { index in
                            Circle().fill(TaktStyle.violet.opacity(0.35 + 0.5 * (1 + sin(phase * 3 - Double(index))) / 2)).frame(width: 3, height: 3)
                        }
                    }
                }
            }
        }.foregroundStyle(TaktStyle.violet).accessibilityElement(children: .ignore).accessibilityLabel("Печатает, демонстрация")
    }
}
