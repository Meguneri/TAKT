import AppKit
import ImageIO
import TaktClient

/// The bundled SVG packs contain named crop rectangles and embedded rasters.
/// Parse that small vocabulary without executing SVG scripts or fetching URLs.
@MainActor enum HeroArtwork {
    private struct Piece { var bytes: Data; var rect: CGRect }
    private final class Sheet: NSObject { let pieces: [Piece]; let frames: [String: CGRect]; init(_ pieces: [Piece], _ frames: [String: CGRect]) { self.pieces = pieces; self.frames = frames } }
    private static let cache = NSCache<NSString, Sheet>()
    private final class Parser: NSObject, XMLParserDelegate {
        var frames: [String: CGRect] = [:]
        var pieces: [Piece] = []
        func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName qName: String?, attributes: [String: String]) {
            if elementName == "view", let id = attributes["id"], let rect = attributes["viewBox"] {
                let values = rect.split(whereSeparator: { $0.isWhitespace || $0 == "," }).compactMap { Double($0) }
                if values.count == 4, values.allSatisfy({ $0.isFinite && $0 >= 0 }) { frames[id] = CGRect(x: values[0], y: values[1], width: values[2], height: values[3]) }
            }
            if elementName == "image", let value = attributes["href"] ?? attributes["xlink:href"], value.hasPrefix("data:image/"), let comma = value.firstIndex(of: ",") {
                if let bytes = Data(base64Encoded: String(value[value.index(after: comma)...])), let width = Double(attributes["width"] ?? ""), let height = Double(attributes["height"] ?? ""), width > 0, height > 0, width <= 10000, height <= 10000 {
                    pieces.append(Piece(bytes: bytes, rect: CGRect(x: Double(attributes["x"] ?? "0") ?? 0, y: Double(attributes["y"] ?? "0") ?? 0, width: width, height: height)))
                }
            }
        }
    }
    static func image(api: TaktAPI, reference: String) async throws -> NSImage {
        guard var parts = URLComponents(string: reference), parts.scheme == nil, parts.host == nil,
              parts.path.hasPrefix("/api/packs/hots/"), let frame = parts.fragment else { throw ClientError.message("Неизвестный набор стикеров.") }
        parts.fragment = nil; let key = parts.string! as NSString
        if cache.object(forKey: key) == nil {
            let data = try await api.imageData(parts.string!)
            try parse(data, key: key)
        }
        return try render(key: key, frame: frame)
    }
    private static func parse(_ data: Data, key: NSString) throws {
        let parser = XMLParser(data: data); let delegate = Parser(); parser.delegate = delegate; parser.shouldResolveExternalEntities = false
        guard data.count <= 20 * 1024 * 1024, parser.parse(), !delegate.pieces.isEmpty, delegate.pieces.count <= 1500 else { throw ClientError.message("Не удалось прочитать набор стикеров.") }
        cache.totalCostLimit = 80 * 1024 * 1024
        cache.setObject(Sheet(delegate.pieces, delegate.frames), forKey: key, cost: data.count)
    }
    private static func render(key: NSString, frame: String) throws -> NSImage {
        guard let sheet = cache.object(forKey: key), let rect = sheet.frames[frame], rect.width > 0, rect.height > 0, rect.width <= 2048, rect.height <= 2048,
              let context = CGContext(data: nil, width: Int(ceil(rect.width)), height: Int(ceil(rect.height)), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw ClientError.message("Этот стикер отсутствует в наборе.") }
        var drawn = false
        for piece in sheet.pieces where piece.rect.intersects(rect) {
            guard let source = CGImageSourceCreateWithData(piece.bytes as CFData, nil),
                  let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let width = props[kCGImagePropertyPixelWidth] as? Int, let height = props[kCGImagePropertyPixelHeight] as? Int,
                  width > 0, height > 0, width <= 10000, height <= 10000, width * height <= 24_000_000,
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { continue }
            context.draw(image, in: CGRect(x: piece.rect.minX - rect.minX, y: rect.maxY - piece.rect.maxY, width: piece.rect.width, height: piece.rect.height)); drawn = true
        }
        guard drawn, let image = context.makeImage() else { throw ClientError.message("Изображение стикера недоступно.") }
        return NSImage(cgImage: image, size: rect.size)
    }
    static func checkBundledPacks(root: URL) throws {
        let catalog = try JSONDecoder().decode(HeroCatalog.self, from: Data(contentsOf: root.appendingPathComponent("catalog.json")))
        var count = 0
        for hero in catalog.heroes {
            for (file, frame) in [(hero.stickerPack ?? "stickers-v1.svg", hero.id), (hero.emojiPack ?? "emojis-v1.svg", hero.id + "-0"), (hero.emojiPack ?? "emojis-v1.svg", hero.id + "-9")] {
                let key = file as NSString
                if cache.object(forKey: key) == nil { try parse(Data(contentsOf: root.appendingPathComponent(file)), key: key) }
                let image = try render(key: key, frame: frame)
                guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil), let data = cg.dataProvider?.data, CFDataGetLength(data) > 0 else { throw ClientError.message("Пустой ресурс: " + frame) }
                let bytes = CFDataGetBytePtr(data)!
                guard stride(from: 3, to: CFDataGetLength(data), by: 4).contains(where: { bytes[$0] > 0 }) else { throw ClientError.message("Прозрачный ресурс: " + frame) }
                count += 1
            }
        }
        print("PASS: \(count) native HoTS sticker/emoji renders")
    }
}
