import CoreServices
import Darwin
import SwiftUI
import AppKit
import CryptoKit
import TaktCore
import UniformTypeIdentifiers
import ImageIO

enum Visuals {
    static func animatedGIF(_ data:Data) -> NSImage? {
        // NSImageView animates an NSBitmapImageRep. A CG thumbnail keeps only
        // frame zero, which is still appropriate for the scrolling strip.
        guard data.count <= GIFPlayback.maximumBytes, let source = CGImageSourceCreateWithData(data as CFData,nil),
              CGImageSourceGetType(source) as String? == UTType.gif.identifier else { return nil }
        let frames = CGImageSourceGetCount(source)
        guard let canvas = GIFPlayback.canvas(data,frames:frames),
              let rep = NSBitmapImageRep(data:data), (rep.value(forProperty:.frameCount) as? NSNumber)?.intValue == frames else { return nil }
        let image = NSImage(size:NSSize(width:canvas.width,height:canvas.height))
        image.addRepresentation(rep)
        return image
    }
    static func image(_ data:Data, limit:Int = 2048) -> NSImage? {
        guard !data.isEmpty, let source = CGImageSourceCreateWithData(data as CFData,nil),
              let raw = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let w = raw[kCGImagePropertyPixelWidth] as? Int, let h = raw[kCGImagePropertyPixelHeight] as? Int,
              (1...32000).contains(w), (1...32000).contains(h), w*h <= 100_000_000 else { return nil }
        let settings:[CFString:Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceCreateThumbnailWithTransform:true,
            kCGImageSourceThumbnailMaxPixelSize:limit,kCGImageSourceShouldCacheImmediately:true
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source,0,settings as CFDictionary) else { return nil }
        return NSImage(cgImage:cg,size:NSSize(width:cg.width,height:cg.height))
    }
    static func bundled(_ filename:String) -> NSImage? {
        guard !filename.contains("/"), let url = Bundle.main.url(forResource:filename,withExtension:nil) else { return nil }
        return NSImage(contentsOf:url)
    }
    static func data(_ url:URL, maximum:Int = 64 * 1024 * 1024) async throws -> Data {
        let params = try url.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey,.isSymbolicLinkKey])
        guard params.isRegularFile == true, params.isSymbolicLink != true, let n = params.fileSize, n > 0, n <= maximum
        else { throw ServiceError(ui("Выберите непустой файл до %@ МБ", maximum/1024/1024)) }
        let bytes = try Data(contentsOf:url)
        guard bytes.count <= maximum else { throw ServiceError(ui("Файл изменился при чтении")) }
        return bytes
    }
    static func key(_ value:String) -> String {
        SHA256.hash(data:Data(value.utf8)).map { String(format:"%02x",$0) }.joined()
    }
}

enum PlaybackContent:Sendable {
    case local(Data)
    case video(VideoSource)
    var count:Int {
        switch self {
        case .local(let data): return data.count
        case .video(let stream): return stream.count
        }
    }
}

struct ProfilePicture {
    let image:NSImage
    let original:Data
    let suffix:String
    let animated:Bool
}

actor MediaStore {
    let api:TaktAPI
    let vault:Vault
    private let images = NSCache<NSString,NSImage>()
    private let previews = PreviewWriteBuffer()
    private enum CacheUse { case file, preview, fullPortrait }
    private var loading:[String:Task<Data,Error>] = [:]
    private var generation = 0
    private var additions = 0
    private var cap = 512*1024*1024
    init(api:TaktAPI,vault:Vault) {
        self.api = api
        self.vault = vault
        images.totalCostLimit = 72 * 1024 * 1024
        images.countLimit = 190
    }
    func flush() async throws {
        generation += 1
        let token = generation
        additions = 0
        images.removeAllObjects()
        await previews.invalidate(to:token)
        try await vault.clearMedia(to:token)
    }
    func limit(_ bytes:Int) async throws -> Int {
        cap = max(0,bytes)
        return try await vault.mediaSize(limit:cap)
    }
    private func get(_ key:String,path:String,query:[String:String],playback:(Value,MediaVariant)? = nil,
                     use:CacheUse = .file) async throws -> Data {
        let cacheKey = "media-" + key
        let token = generation
        if let task = loading[key] { return try await task.value }
        if use != .file, let staged = await previews.pending(cacheKey,generation:token) { return staged }
        if let hit = try? await vault.read(cacheKey) { return hit }
        try Task.checkCancellation()
        if let task = loading[key] { return try await task.value }
        let task = Task { [api] in
            if let (file,variant) = playback { return try await api.rendition(file,variant:variant) }
            return try await api.bytes(path,query:query)
        }
        loading[key] = task
        defer { loading[key] = nil }
        let value = try await task.value
        if use == .preview {
            guard token == generation, cap > 0, value.count <= cap else { return value }
            let result = await previews.stage(value,key:cacheKey,generation:token) { [weak self] bytes in
                await self?.savePreview(bytes,to:cacheKey,token:token)
            }
            if result == .inline { await savePreview(value,to:cacheKey,token:token) }
        } else {
            await save(value,to:cacheKey,token:token)
        }
        return value
    }
    private func savePreview(_ value:Data,to key:String,token:Int) async {
        // On account switches the API may be invalidated before the last
        // profile snapshot is saved and its vault is closed.
        guard await api.mediaSession(owner:vault.owner) != nil else { return }
        await save(value,to:key,token:token)
    }
    private func save(_ value:Data,to cacheKey:String,token:Int) async {
        if token == generation, cap > 0, value.count <= min(cap,32*1024*1024) {
            do { try await vault.writeMedia(value,to:cacheKey,generation:token) }
            catch { return }
            guard token == generation else { return }
            additions += value.count
            if additions >= min(cap/8,16*1024*1024) {
                additions = 0
                _ = try? await vault.mediaSize(limit:cap)
            }
        }
    }
    private func decode(_ data:Data,key:String,limit:Int) -> NSImage? {
        // Multiple cells may await the same fetch. The first resumed cell
        // decoded the file on this actor; reuse that exact image in the others.
        if let hit = images.object(forKey:key as NSString) { return hit }
        guard let picture = Visuals.image(data,limit:limit) else { return nil }
        images.setObject(picture,forKey:key as NSString,cost:Int(picture.size.width * picture.size.height * 4))
        return picture
    }
    func portrait(_ profile:Value) async -> NSImage? {
        guard let request = profile.avatarPath else { return nil }
        if let picture = images.object(forKey:request.key as NSString) { return picture }
        let token = generation
        guard let data = try? await get(request.key,path:request.path,query:["v":request.version],use:.preview),
              token == generation, !Task.isCancelled else { return nil }
        return decode(data,key:request.key,limit:384)
    }
    func fullPortrait(_ request:AvatarRequest) async throws -> ProfilePicture {
        // The encrypted cache holds the original bytes. The in-memory portrait
        // is a 384-pixel thumbnail, unsuitable for viewing or export.
        let data = try await get(request.key,path:request.path,query:["v":request.version],use:.fullPortrait)
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithData(data as CFData,nil),
              let type = CGImageSourceGetType(source) as String?,
              let format = [UTType.jpeg,.png,.gif,.webP].first(where:{ $0.identifier == type }),
              let suffix = format.preferredFilenameExtension,
              let image = Visuals.animatedGIF(data) ?? Visuals.image(data,limit:5000) else {
            throw ServiceError(ui("Не удалось прочитать фотографию"))
        }
        return ProfilePicture(image:image,original:data,suffix:suffix,animated:format == .gif)
    }
    func picture(_ file:Value,preview:AttachmentPreview = .thumb) async throws -> NSImage {
        try await imageFrame(file,preview:preview)
    }
    private func imageFrame(_ file:Value,preview:AttachmentPreview?) async throws -> NSImage {
        let variant = preview?.rawValue ?? "original"
        let key = "a-\(file.id)-\(variant)"
        guard file.id > 0 else { throw ServiceError(ui("Файл недоступен")) }
        try Task.checkCancellation()
        if let image = images.object(forKey:key as NSString) { return image }
        let token = generation
        let data = try await get(key,path:"attachments/\(file.id)",query:preview?.query ?? [:],
                                 use:preview == nil ? .file : .preview)
        try Task.checkCancellation()
        guard token == generation else { throw CancellationError() }
        guard let picture = decode(data,key:key,limit:preview?.pixelLimit ?? 5000) else { throw ServiceError(ui("Формат изображения не поддерживается")) }
        return picture
    }
    func viewerPicture(_ file:Value) async throws -> NSImage {
        guard file.id > 0 else { throw ServiceError(ui("Файл недоступен")) }
        if file.animatedGIF {
            let data = try await get("a-\(file.id)-original",path:"attachments/\(file.id)",query:[:])
            try Task.checkCancellation()
            if let image = Visuals.animatedGIF(data) ?? Visuals.image(data,limit:5000) { return image }
            throw ServiceError(ui("Формат изображения не поддерживается"))
        }
        return try await imageFrame(file,preview:nil)
    }
    func playback(_ file:Value,variant:MediaVariant,owner:Int) async throws -> PlaybackContent {
        guard file.id > 0, owner > 0, owner == vault.owner, await api.ownerID == owner else { throw CancellationError() }
        let key = "play-\(file.id)-\(variant.rawValue)"
        guard file.videoFile else {
            return .local(try await get(key,path:"attachments/\(file.id)",query:[:],playback:(file,variant)))
        }
        let cacheKey = "media-" + key
        if let data = try? await vault.read(cacheKey), !data.isEmpty { return .local(data) }
        try Task.checkCancellation()
        let token = generation
        let stream = try await api.video(file,owner:owner,variant:variant,cacheLimit:min(cap,32*1024*1024)) { [weak self] data in
            guard !Task.isCancelled else { return }
            await self?.save(data,to:cacheKey,token:token)
        }
        return .video(stream)
    }
    func wallpaper(_ slot:Int) async throws -> (Value,NSImage) {
        let result = try await api.send("appearance/aestryon",query:["layout":"desktop","slot":String(slot)])
        guard let content = Data(base64Encoded:result["image"].string), let image = Visuals.image(content,limit:4096)
        else { throw ServiceError(ui("Не удалось загрузить иллюстрацию")) }
        try? await vault.write(content,to:"media-wallpaper")
        return (result.updated(["image":.none]),image)
    }
}

extension Value {
    var animatedGIF:Bool { self["content_type"].string.lowercased().split(separator:";").first == "image/gif" }
    var safeName:String {
        let candidate = first("name","title","original_name").split(whereSeparator:{ $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        let safe = candidate.filter { !$0.isNewline && !$0.isBidiControl && !$0.isASCIIControl }
        return safe.hasPrefix(".") || safe.isEmpty ? ui("Файл-%@", id) : String(safe.prefix(180))
    }
    var prettySize:String { ByteCountFormatter.string(fromByteCount:Int64(self["size"].int),countStyle:.file) }
}
private extension Character {
    var isBidiControl:Bool { unicodeScalars.contains { $0.properties.isBidiControl } }
    var isASCIIControl:Bool { unicodeScalars.contains { $0.value < 32 || $0.value == 127 } }
}

@MainActor extension MacClient {
    func copy(_ text:String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text,forType:.string)
    }
    func exportFile(name:String,data:Data) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        if panel.runModal() == .OK, let url = panel.url {
            do { try data.write(to:url,options:.atomic) }
            catch { show(ui("Не удалось сохранить файл")) }
        }
    }
    private func permitsSave(_ source:MediaSaveRequest) -> Bool {
        currentRecipient && source.visible(owner:account.id,generation:generation,rooms:chats)
    }

    func download(_ source:MediaSaveRequest) {
        guard permitsSave(source), downloads.begin(source) else { return }
        let panel = NSSavePanel()
        downloadPanel = panel
        panel.nameFieldStringValue = source.name
        let result = panel.runModal()
        downloadPanel = nil
        guard downloads.choosing == source, permitsSave(source), result == .OK, let url = panel.url else {
            _ = downloads.confirm(source,at:nil)
            return
        }
        guard downloads.confirm(source,at:MediaDestination(url)) else {
            show(ui("Не удалось сохранить файл"))
            return
        }
        runDownloads()
    }

    func cancelDownloads(where shouldCancel:(MediaSaveRequest) -> Bool) {
        guard !downloads.empty else { return }
        let choosing = downloads.choosing
        for id in downloads.cancel(where:shouldCancel) { downloadTasks[id]?.cancel() }
        if choosing != nil && downloads.choosing == nil { downloadPanel?.cancel(nil) }
    }

    private func runDownloads() {
        while let job = downloads.next() {
            downloadTasks[job.id] = Task { [self] in
                var retry = false
                defer {
                    downloadTasks[job.id] = nil
                    downloads.finish(job,retry:retry)
                    runDownloads()
                }
                do { try await saveDownload(job) }
                catch {
                    guard !Task.isCancelled, downloads.isActive(job), permitsSave(job.source),
                          !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return }
                    if MediaSaveRequest.canRetry(error) { retry = true }
                    else if error is ServiceError { handle(error) }
                    else { show(ui("Не удалось сохранить файл")) }
                }
            }
        }
    }

    private func saveDownload(_ job:MediaDownloadQueue.Job) async throws {
        let source = job.source, url = job.destination.url
        guard let token = await api.mediaSession(owner:source.owner) else {
            if phase == .offline { throw URLError(.notConnectedToInternet) }
            throw ServiceError(ui("Не удалось сохранить файл"))
        }
        guard !Task.isCancelled, downloads.isActive(job), permitsSave(source) else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard job.destination.unchanged else { throw CocoaError(.fileWriteFileExists) }
        let folder = try FileManager.default.url(for:.itemReplacementDirectory,in:.userDomainMask,
                                                 appropriateFor:url,create:true)
        var staged = folder.appendingPathComponent(UUID().uuidString)
        let empty = MediaDestination(staged)
        defer {
            // Remove only our empty staging directory, never its contents.
            if empty?.unchanged == true { _ = rmdir(folder.path) }
        }
        let saved = try await api.saveMedia(source.path,query:source.origin == nil ? [:] : ["download":"1"],
                                            owner:source.owner,expectedSize:source.expectedSize,to:staged) { [weak self] amount in
            Task { @MainActor in
                guard let self, self.downloads.isActive(job) else { return }
                self.downloads.progress(job,percent:amount)
            }
        }
        defer { saved.removeIfOwned(staged) }
        // This is the last suspension before publication. An old session or
        // revoked source must never touch the user's selected destination.
        guard await api.mediaSession(owner:source.owner) == token,
              !Task.isCancelled, downloads.isActive(job), permitsSave(source) else { return }
        guard saved.matches(staged) else { throw CocoaError(.fileWriteUnknown) }
        var values = URLResourceValues()
        values.quarantineProperties = [kLSQuarantineTypeKey as String:kLSQuarantineTypeOtherDownload as String,
                                       kLSQuarantineAgentNameKey as String:ui("Такт")]
        try staged.setResourceValues(values)
        guard saved.matches(staged) else { throw CocoaError(.fileWriteUnknown) }
        try job.destination.publish(staged)
    }
    func follow(_ url:URL) {
        if let key = LinkPolicy.invite(url) { panel = .sharedLink(key); return }
        guard let link = LinkPolicy.external(url.absoluteString) else { show(ui("Не удалось открыть ссылку")); return }
        confirm(ui("Открыть ссылку в браузере?"),detail:String(link.absoluteString.prefix(800)),button:ui("Открыть")) {
            NSWorkspace.shared.open(link)
        }
    }
}

struct DownloadButton:View {
    @EnvironmentObject var client:MacClient
    let file:Value
    var path:String? = nil
    var origin:MediaOrigin? = nil
    var body:some View {
        let source = MediaSaveRequest(file:file,name:file.safeName,path:path,origin:origin,
                                   owner:client.account.id,generation:client.generation)
        let state = source.flatMap { client.downloads.state($0.path) }
        Button { if let source { client.download(source) } } label: {
            Group {
                switch state {
                case .queued: Image(systemName:"clock")
                case .receiving(let value?): Text(verbatim:"\(value)%").font(.caption2.monospacedDigit())
                case .receiving(nil): ProgressView().controlSize(.small)
                case nil: Image(systemName:"arrow.down.to.line")
                }
            }.frame(width:36,height:30)
        }.buttonStyle(.plain).disabled(state != nil || source == nil)
            .help("Сохранить как…").accessibilityLabel("Сохранить файл")
            .accessibilityValue(Text(verbatim:description(state)))
    }
    private func description(_ state:MediaDownloadQueue.State?) -> String {
        switch state {
        case .queued: return ui("В очереди")
        case .receiving(100): return ui("Сохраняем…")
        case .receiving(let value?): return "\(value)%"
        case .receiving(nil): return ui("Скачивание")
        case nil: return ""
        }
    }
}
