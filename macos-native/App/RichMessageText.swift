import SwiftUI
import TaktClient

struct HeroCatalog: Decodable {
    var heroes: [Hero]; var emotions: [[String]]
    struct Hero: Decodable { var id: String; var ru: String; var en: String; var emotion: String; var stickerPack: String?; var emojiPack: String? }
    func emoji(_ token: String) -> ProviderMedia? {
        for hero in heroes {
            for (index, emotion) in emotions.enumerated() where emotion.count > 1 {
                if token == ":hots_\(hero.id)_\(emotion[0]):" {
                    return ProviderMedia(provider: "emoji", providerId: token, kind: "emoji", url: "/api/packs/hots/\(hero.emojiPack ?? "emojis-v1.svg")#\(hero.id)-\(index)", title: hero.ru + " · " + emotion[1])
                }
            }
        }
        return nil
    }
}
struct RichMessageText: View {
    let api: TaktAPI
    let text: String
    var emojiScale: CGFloat = 1
    @ViewState private var icons: [String: NSImage] = [:]
    private var matches: [NSTextCheckingResult] { (try? NSRegularExpression(pattern: ":hots_[a-z0-9_]+:").matches(in: text, range: NSRange(text.startIndex..., in: text))) ?? [] }
    var body: some View {
        rendered.textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .task(id: text) {
                let tokens = Set(matches.compactMap { Range($0.range, in: text).map { String(text[$0]) } })
                guard !tokens.isEmpty else { icons = [:]; return }
                do {
                    let data = try await api.data("/static/packs/hots/catalog.json")
                    let catalog = try JSONDecoder().decode(HeroCatalog.self, from: data)
                    var images: [String: NSImage] = [:]
                    for token in tokens.prefix(100) {
                        guard !Task.isCancelled else { return }
                        if let media = catalog.emoji(token), let image = try? await HeroArtwork.image(api: api, reference: media.url) {
                            image.size = NSSize(width: 27 * emojiScale, height: 18 * emojiScale); images[token] = image
                        }
                    }
                    guard !Task.isCancelled else { return }; icons = images
                } catch { }
            }
    }
    private var rendered: Text {
        var result = Text(""); var start = text.startIndex
        for match in matches {
            guard let range = Range(match.range, in: text) else { continue }
            result = result + linked(String(text[start..<range.lowerBound]))
            let token = String(text[range]); result = result + (icons[token].map { Text(Image(nsImage: $0)) } ?? Text(token))
            start = range.upperBound
        }
        return result + linked(String(text[start...]))
    }
    private func linked(_ value: String) -> Text {
        var attributed = AttributedString(value)
        if let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
            for match in detector.matches(in: value, range: NSRange(value.startIndex..., in: value)) {
                guard let url = match.url, ["https", "http", "mailto"].contains(url.scheme ?? ""), let range = Range(match.range, in: value), let converted = Range(range, in: attributed) else { continue }
                attributed[converted].link = url
            }
        }
        return Text(attributed)
    }
}
