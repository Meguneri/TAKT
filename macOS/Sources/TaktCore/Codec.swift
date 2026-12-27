import Foundation

public enum Catalog {
    public static func giphy(_ input:String) -> URL? {
        guard input.utf8.count <= 3000, let url = LinkPolicy.external(input), url.scheme == "https",
              let host = url.host?.lowercased(), (host == "giphy.com" || host.hasSuffix(".giphy.com")),
              url.port == nil, url.fragment == nil else { return nil }
        return url
    }
    public static func rendition(_ item:Value,kind:String) -> Value? {
        let id = item["id"].string, images = item["images"]
        guard ["sticker","gif"].contains(kind), (1...80).contains(id.count), id.allSatisfy({
            $0.isASCII && ($0.isNumber || $0.isLetter || "_-".contains($0))
        }) else { return nil }
        func choose(_ options:[String], limit:Int) -> Value? {
            for key in options {
                let data = images[key]
                if data["size"].int > limit || data["width"].int > 4096 || data["height"].int > 4096 { continue }
                if giphy(data["url"].string) != nil { return data }
            }
            return nil
        }
        let order = kind == "sticker" ? ["original","downsized","fixed_width"] : ["downsized_medium","downsized","original"]
        guard let main = choose(order,limit:kind == "sticker" ? 8388608 : 16777216) else { return nil }
        let preview = choose(["fixed_width_still","fixed_height_small_still","downsized_still","fixed_width_small"],limit:1048576)
        var value:Value = ["kind":.text(kind),"provider":"giphy","provider_id":.text(id),"url":main["url"],
                           "preview_url":preview?["url"] ?? main["url"],"title":.text(String(item["title"].string.prefix(160)))]
        for key in ["width","height"] where main[key].int > 0 { value[key] = .integer(main[key].int) }
        return value
    }

    public static func emoji(_ token:String, title:String = "") -> Value {
        ["provider":"emoji","provider_id":.text(token),"kind":"emoji","title":.text(title.isEmpty ? token : title)]
    }
    public static func pack(_ name:String,fragment:String,source:String) -> String? {
        guard !fragment.isEmpty, !name.contains("/"), fragment.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }),
              let first = source.range(of:"viewBox=\""),
              let end = source[first.upperBound...].firstIndex(of:"\""),
              let key = source.range(of:"<view id=\"\(fragment)\" viewBox=\""),
              let last = source[key.upperBound...].firstIndex(of:"\"") else { return nil }
        let box = source[key.upperBound..<last]
        let values = box.split(separator:" ").compactMap { Double($0) }
        guard values.count == 4, values.allSatisfy(\.isFinite), values[2] > 0, values[3] > 0 else { return nil }
        return source.replacingCharacters(in:first.upperBound..<end,with:box)
    }

    public struct Packs: Sendable {
        public let characters:[Value]
        public let stickers:[Value]
        public let emoticons:[Value]
        public let special:[Value]
        public let lookup:[String:Value]
        public init(emoji:Value,hots:Value,takt:Value) {
            var heroes:[Value] = [], icons:[Value] = [], own:[Value] = []
            for item in hots["heroes"].items {
                let code = item["id"].string
                let source = item["stickerPack"].string.nilIfEmpty ?? "stickers-v1.svg"
                let sprite = item["emojiPack"].string.nilIfEmpty ?? "emojis-v1.svg"
                let label = item["ru"].string + " · " + item["emotion"].string
                heroes.append(["provider":"takt","kind":"sticker","provider_id":.text("hots-"+code),
                               "title":.text(label),"asset":.text(source),"fragment":.text(code)])
                for (index,emotion) in hots["emotions"].items.enumerated() {
                    let info = emotion.items
                    guard info.count >= 2 else { continue }
                    let key = ":hots_\(code)_\(info[0].string):"
                    let name = "\(item["ru"].string) · \(info[1].string)"
                    icons.append(Catalog.emoji(key,title:name).updated(["asset":.text(sprite),"fragment":.text("\(code)-\(index)")]))
                }
            }
            for sheet in takt.items {
                let code = sheet["id"].string
                for entry in sheet["items"].items {
                    let vs = entry.items
                    guard vs.count >= 5 else { continue }
                    let icon = Catalog.emoji(":takt_\(code)_\(vs[0].string):",title:vs[1].string)
                    own.append(icon.updated(["asset":.text(code+"-v1.svg"),"fragment":vs[0],"fallback":vs[4],
                                             "hints":vs[3],"family":sheet["ru"]]))
                }
            }
            characters = emoji.items.map { Catalog.emoji($0.string) }
            stickers = heroes
            emoticons = icons
            special = own
            lookup = Dictionary((icons+own+heroes).map { ($0["provider_id"].string,$0) },uniquingKeysWith:{ old,_ in old })
        }
        public func entry(_ value:Value) -> Value {
            let key = value["provider_id"].string
            if ["emoji","takt"].contains(value["provider"].string), let local = lookup[key] { return local }
            return value
        }
    }
}

public enum PreviewLink:Equatable,Sendable {
    case youtube(String), spotify(String)
    public static func classify(_ url:URL) -> Self? {
        guard url.scheme == "https", url.user == nil, url.password == nil, url.port == nil, let host = url.host?.lowercased() else { return nil }
        let parts = url.path.split(separator:"/").map(String.init)
        var id = ""
        if ["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com","www.youtube-nocookie.com"].contains(host) {
            if parts == ["watch"] {
                id = URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first { $0.name == "v" }?.value ?? ""
            } else if parts.count == 2 && ["shorts","live","embed"].contains(parts[0]) { id = parts[1] }
        } else if host == "youtu.be" && parts.count == 1 { id = parts[0] }
        else if host == "open.spotify.com", parts.count >= 2, parts[parts.count-2] == "track", let track = parts.last,
                track.count == 22, track.allSatisfy({ $0.isASCII && ($0.isNumber || $0.isLetter) }) {
            return .spotify(track)
        }
        guard id.count == 11, id.allSatisfy({ $0.isASCII && ($0.isNumber || $0.isLetter || "-_".contains($0)) }) else { return nil }
        return .youtube(id)
    }
    public static func first(_ text:String) -> Self? {
        guard text.contains("https://") else { return nil }
        for run in RichText.runs(text) where !run.styles.contains(.hidden) && !run.styles.contains(.code) && !run.styles.contains(.pre) {
            if let link = run.link, let result = classify(link) { return result }
        }
        return nil
    }
}
