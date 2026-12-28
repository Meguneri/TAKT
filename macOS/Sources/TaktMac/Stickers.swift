import SwiftUI
import AppKit
import TaktCore
import ImageIO

enum PackLibrary {
    private static func load(_ name:String) -> Value {
        guard let url = Bundle.main.url(forResource:name,withExtension:"json"), let data = try? Data(contentsOf:url),
              let result = try? Value.parse(data) else { return .none }
        return result
    }
    static let packs = Catalog.Packs(emoji:load("emoji"),hots:load("catalog-hots"),takt:load("catalog-takt"))
    static let icons = NSCache<NSString,NSImage>()
    static let sheets = NSCache<NSString,NSString>()
    static func picture(_ raw:Value) -> NSImage? {
        let value = packs.entry(raw)
        let asset = value["asset"].string, fragment = value["fragment"].string
        guard !asset.isEmpty, !asset.contains("/"), asset.hasSuffix(".svg"), !fragment.isEmpty else { return nil }
        let key = "\(asset)#\(fragment)" as NSString
        if let pic = icons.object(forKey:key) { return pic }
        var source = sheets.object(forKey:asset as NSString) as String?
        if source == nil, let url = Bundle.main.url(forResource:asset,withExtension:nil), let svg = try? String(contentsOf:url,encoding:.utf8) {
            sheets.totalCostLimit = 16*1024*1024
            sheets.setObject(svg as NSString,forKey:asset as NSString,cost:svg.utf8.count)
            source = svg
        }
        guard let source, let svg = Catalog.pack(asset,fragment:fragment,source:source),
              let pic = NSImage(data:Data(svg.utf8)) else { return nil }
        icons.totalCostLimit = 24*1024*1024
        icons.setObject(pic,forKey:key,cost:max(65536,source.utf8.count))
        return pic
    }
}

private final class ImagesOnly:NSObject,URLSessionTaskDelegate,@unchecked Sendable {
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,
                    newRequest request:URLRequest,completionHandler:@escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Public GIF fetches are entirely separate from the signed-in API.
private actor Artwork {
    static let shared = Artwork()
    let session:URLSession
    let memory = NSCache<NSString,NSImage>()
    init() {
        let options = URLSessionConfiguration.ephemeral
        options.urlCache = nil
        options.httpCookieStorage = nil
        options.httpShouldSetCookies = false
        options.urlCredentialStorage = nil
        options.httpMaximumConnectionsPerHost = 4
        options.timeoutIntervalForResource = 18
        session = URLSession(configuration:options,delegate:ImagesOnly(),delegateQueue:nil)
        memory.totalCostLimit = 32*1024*1024
    }
    func render(_ item:Value,animated:Bool) async throws -> NSImage? {
        guard item["provider"].string == "giphy" else { return PackLibrary.picture(item) }
        let address = animated ? item["url"].string : item.first("preview_url","url")
        guard let url = Catalog.giphy(address) else { throw ServiceError(ui("Недоступный GIF")) }
        let key = address as NSString
        if let image = memory.object(forKey:key) { return image }
        let (stream,reply) = try await session.bytes(from:url)
        guard (reply as? HTTPURLResponse)?.statusCode == 200, reply.url == url, reply.expectedContentLength <= 16777216,
              ["image/gif","image/webp","image/png","image/jpeg"].contains(reply.mimeType ?? "") else {
            throw ServiceError(ui("Неподдерживаемый формат"))
        }
        var data = Data()
        for try await byte in stream {
            if data.count >= 16777216 { throw ServiceError(ui("Слишком большой файл")) }
            data.append(byte)
        }
        guard let source = CGImageSourceCreateWithData(data as CFData,nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
              (1...4096).contains(w), (1...4096).contains(h), CGImageSourceGetCount(source) <= 360 else { return nil }
        let pixels = w*h*max(1,CGImageSourceGetCount(source))
        let image = pixels <= 24000000 ? NSImage(data:data) : Visuals.image(data,limit:1024)
        if let image { memory.setObject(image,forKey:key,cost:data.count+min(pixels,24000000)*4) }
        return image
    }
}

struct AnimatedImage:NSViewRepresentable {
    let image:NSImage
    let motion:Bool
    func makeNSView(context:Context) -> NSImageView {
        let view = NSImageView()
        view.imageScaling = .scaleProportionallyUpOrDown
        view.setContentHuggingPriority(.defaultLow,for:.horizontal)
        view.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
        view.setContentCompressionResistancePriority(.defaultLow,for:.vertical)
        return view
    }
    func updateNSView(_ view:NSImageView,context:Context) {
        if view.image !== image { view.image = image }
        view.animates = motion
    }
    static func dismantleNSView(_ view:NSImageView,coordinator:()) {
        view.animates = false
        view.image = nil
    }
}

struct SymbolTile:View {
    @EnvironmentObject var client:MacClient
    @Environment(\.accessibilityReduceMotion) var reduced
    let item:Value
    let edge:CGFloat
    var active = false
    @LocalState private var picture:NSImage?
    @LocalState private var failed = false
    var animate:Bool { active && client.active && !client.settings.reduceMotion && !reduced }
    var body:some View {
        Group {
            if item.kind == "emoji" && item["asset"].string.isEmpty {
                Text(verbatim:item["provider_id"].string).font(.system(size:edge*0.72))
            } else if let picture {
                AnimatedImage(image:picture,motion:animate)
            } else if failed {
                Text(verbatim:item.first("fallback","title")).lineLimit(2).font(.caption2)
            } else { ProgressView().controlSize(.mini) }
        }.frame(width:edge,height:edge)
            .help(item.title).accessibilityLabel(item.title)
            .task(id:"\(item.mediaKey)-\(animate)") {
                picture = nil
                if item.kind == "emoji" && item["asset"].string.isEmpty { return }
                failed = false
                let result = try? await Artwork.shared.render(item,animated:animate)
                guard !Task.isCancelled else { return }
                picture = result
                failed = result == nil
            }
    }
}

extension Value {
    var mediaKey:String { self["provider"].string+"-"+self["provider_id"].string }
}

@MainActor extension MacClient {
    func favoriteList() async throws {
        let latest = try await api.send("media/favorites",query:["include":"takt","emoji":"1"])
        favorites = latest["favorites"].items.map(PackLibrary.packs.entry)
    }
    func favorite(_ item:Value) {
        let provider = item["provider"].string, id = item["provider_id"].string
        guard !id.isEmpty && ["emoji","giphy","takt"].contains(provider) && !favoriteChanges.contains(item.mediaKey) else { return }
        favoriteChanges.insert(item.mediaKey)
        perform { [self] in
            defer { favoriteChanges.remove(item.mediaKey) }
            if !favoritesReady { try await favoriteList(); favoritesReady = true }
            let exists = favorites.contains { $0.mediaKey == item.mediaKey }
            let path = provider == "emoji" ? "emoji/favorites" : "media/favorites/\(provider)/\(id)"
            let payload:Value = provider == "emoji" ? ["emoji":.text(id)] :
                ["kind":item["kind"],"url":item["url"],"preview_url":item["preview_url"],"title":item["title"]]
            try await api.send(path,exists ? .delete : .put,payload)
            try await favoriteList()
        }
    }
    func sendMedia(_ item:Value) {
        if item.kind == "emoji" {
            addText(item["provider_id"].string)
        } else {
            let payload:Value = item["provider"].string == "takt"
                ? ["provider":"takt","provider_id":item["provider_id"],"kind":"sticker"] : item
            do { try enqueue(Outgoing(owner:account.id,chat:selected,media:payload)) }
            catch { handle(error); return }
        }
        panel = nil
        composerFocus += 1
    }
}

struct StickerMessage:View {
    @EnvironmentObject var client:MacClient
    let media:Value
    @LocalState private var enlarged = false
    var body:some View {
        let entry = PackLibrary.packs.entry(media)
        Button { enlarged.toggle() } label: {
            SymbolTile(item:entry,edge:media.kind == "sticker" ? 152 : 224,active:true)
        }.buttonStyle(.plain)
            .contextMenu {
                Button("Избранные медиа",systemImage:"star") { client.favorite(media) }
                if let external = Catalog.giphy(media["url"].string) {
                    Button("Открыть GIF",systemImage:"safari") { client.follow(external) }
                }
            }
            .popover(isPresented:$enlarged) {
                VStack {
                    SymbolTile(item:entry,edge:336,active:true)
                    Text(verbatim:media.title).lineLimit(2)
                    HStack {
                        Button("Повторить") { enlarged = false; client.sendMedia(entry) }
                        Button("Избранное",systemImage:"star") { client.favorite(media) }
                    }
                }.padding()
            }
    }
}

struct EmojiPanel:View {
    @EnvironmentObject var client:MacClient
    @LocalState var source = "emoji"
    @LocalState private var filter = ""
    @LocalState private var remote:[Value] = []
    @LocalState private var error = ""
    @LocalState private var loading = false
    @LocalState private var hovered = ""
    private var groups: [String: String] { ["emoji":ui("Эмодзи"),"special":ui("Такт"),"hots":ui("Герои"),"sticker":ui("Стикеры"),"gif":"GIF","giphy":"GIPHY","favorite":ui("Избранное")] }
    private var external:Bool { ["gif","giphy"].contains(source) }
    private var selected:[Value] {
        let options:[Value]
        switch source {
        case "emoji": options = PackLibrary.packs.characters
        case "special": options = PackLibrary.packs.special
        case "hots": options = PackLibrary.packs.emoticons
        case "sticker": options = PackLibrary.packs.stickers
        case "favorite": options = client.favorites
        default: return remote
        }
        if filter.trimmed.isEmpty { return options }
        return options.filter { item in ["title","provider_id","hints","family"].contains {
            item[$0].string.localizedCaseInsensitiveContains(filter.trimmed)
        }}
    }
    var body:some View {
        let tiles = selected
        let edge:CGFloat = ["emoji","special","hots"].contains(source) ? 44 : 98
        VStack {
            Picker("Раздел",selection:$source) {
                ForEach(["emoji","special","hots","sticker","gif","giphy","favorite"],id:\.self) { key in
                    Text(groups[key] ?? "").tag(key)
                }
            }.pickerStyle(.segmented).labelsHidden()
            TextField("Поиск",text:$filter)
            if !error.isEmpty { Text(error).foregroundStyle(.secondary).font(.callout) }
            if loading { ProgressView().controlSize(.small) }
            if !loading && tiles.isEmpty && error.isEmpty { ContentUnavailableView("Ничего не найдено",systemImage:"magnifyingglass") }
            ScrollView {
                LazyVGrid(columns:[GridItem(.adaptive(minimum:edge+8),spacing:6)],spacing:7) {
                    ForEach(tiles,id:\.mediaKey) { item in
                        let favorite = client.favorites.contains { $0.mediaKey == item.mediaKey }
                        Button { client.sendMedia(item) } label: {
                            SymbolTile(item:item,edge:edge,active:item.mediaKey == hovered)
                                .background(item.mediaKey == hovered ? client.palette.primary.opacity(0.12) : Color.clear,in:RoundedRectangle(cornerRadius:10))
                                .overlay(alignment:.topTrailing) { if favorite { Image(systemName:"star.fill").foregroundStyle(.yellow).font(.caption2) } }
                        }.buttonStyle(.plain).onHover { hovered = $0 ? item.mediaKey : "" }
                            .contextMenu {
                                Button(favorite ? ui("Убрать из избранного") : ui("В избранное"),systemImage:"star") { client.favorite(item) }
                            }
                    }
                }.padding(5)
            }.id(source)
            if external { Text("Powered by GIPHY").font(.caption2).foregroundStyle(.secondary) }
        }.frame(minHeight:350)
            .task {
                do { try await client.favoriteList(); client.favoritesReady = true }
                catch { client.handle(error) }
            }
            .onChange(of:source) { _,_ in filter = ""; hovered = "" }
            .task(id:"\(source)/\(filter)") {
                error = ""
                remote = []
                loading = false
                guard external else { return }
                loading = true
                defer { if !Task.isCancelled { loading = false } }
                do {
                    try await Task.sleep(for:.milliseconds(400))
                    let info = try await client.api.send("media/config")
                    guard info["enabled"].flag else { throw ServiceError(ui("Каталог GIPHY пока не подключён")) }
                    let kind = source == "gif" ? "gif" : "sticker"
                    let result = try await client.api.send("media/giphy",query:["kind":kind,"q":String(filter.trimmed.prefix(50)),"lang":client.settings.language])
                    try Task.checkCancellation()
                    remote = result["data"].items.compactMap { Catalog.rendition($0,kind:kind) }
                } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
    }
}
