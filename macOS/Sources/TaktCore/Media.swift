import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Forwarded copies can share an attachment ID. The message being viewed,
/// not its file ID or the selected sidebar chat, identifies this access.
public struct MediaOrigin:Hashable,Sendable {
    public let chat:Int
    private let owner:Int
    private let message:Int
    private let admission:Int?
    private let floor:Int

    public init?(_ row:Value,sharedChat:Int,owner:Int,rooms:[Value]) {
        let id = row["chat_id"].int
        guard owner > 0, row.id > 0, sharedChat >= 0, id >= 0,
              id == 0 || sharedChat == 0 || id == sharedChat,
              let room = rooms.first(where:{ $0.id == (sharedChat > 0 ? sharedChat : id) }),
              room.id > 0, row.id > room["history_after"].int else { return nil }
        chat = room.id
        self.owner = owner
        message = row.id
        admission = room.admission
        floor = room["history_after"].int
    }

    public func visible(owner:Int,rooms:[Value]) -> Bool {
        guard owner == self.owner, let room = rooms.first(where:{ $0.id == chat }) else { return false }
        return room.admission == admission && room["history_after"].int == floor && message > floor
    }
    public func removed(in chatID:Int,ids:Set<Int>) -> Bool {
        chatID == chat && ids.contains(message)
    }
}

public extension Value {
    var videoFile:Bool { self["content_type"].string.hasPrefix("video/") || kind == "video" }
    var imageFile:Bool { self["content_type"].string.hasPrefix("image/") || ["photo","image"].contains(kind) }
    var audioFile:Bool { self["content_type"].string.hasPrefix("audio/") || kind == "voice" }

    // The server stores a generated body for captionless uploads, including
    // older filenames truncated to 240 Unicode scalars. Never alter the wire value.
    func suppliesBody(_ body:String,count:Int) -> Bool {
        if body.isEmpty { return true }
        if count > 1 {
            return ["Медиа","Media"].contains { body == $0 || body == $0 + " · \(count)" }
        }
        if kind == "voice", body == "Голосовое сообщение" || body == "Voice message" { return true }
        let name = first("name","original_name","filename")
        return body == name || (body.unicodeScalars.count == 240 && name.unicodeScalars.starts(with:body.unicodeScalars))
    }

    var displayBody:String {
        let body = self["body"].string
        let files = attachments
        guard let first = files.first else { return body }
        return first.suppliesBody(body,count:max(files.count,self["attachment_count"].int)) ? "" : body
    }

    func attachmentSummary(_ count:Int) -> String {
        if count > 1 { return ui("Медиа") + " · \(count)" }
        if imageFile { return ui("Фото") }
        if videoFile { return ui("Видео") }
        if kind == "voice" { return ui("Голосовое сообщение") }
        if audioFile { return ui("Аудио") }
        return ui("Файл")
    }
}

/// A tile can only ask for a preview. Original bytes belong to the viewer
/// or a download explicitly requested by the user.
public enum AttachmentPreview:String,Sendable {
    case thumb, display
    public var query:[String:String] { ["preview":rawValue] }
    public var pixelLimit:Int { self == .thumb ? 700 : 1140 }

    // Match applyAdaptiveMediaSize in static/js/message-media.js. For older
    // uploads prefer the decoded preview over an arbitrary square placeholder.
    public static func size(_ file:Value,limit:CGFloat,decoded:CGSize? = nil) -> CGSize {
        let width = CGFloat(file["width"].int), height = CGFloat(file["height"].int)
        let natural = width > 0 && height > 0 ? CGSize(width:width,height:height) : decoded ?? .zero
        let measured = natural.width.isFinite && natural.height.isFinite && natural.width > 0 && natural.height > 0
        let photo = file.imageFile && measured
        let maximum = min(max(1,limit),photo ? 380 : 340)
        guard measured else { return CGSize(width:maximum,height:file.videoFile ? maximum*9/16 : maximum) }
        let maxHeight:CGFloat = photo ? 380 : 420
        let aspect = natural.width / natural.height
        let w = min(maximum,natural.width,maxHeight*aspect)
        return CGSize(width:max(1,w),height:max(1,min(maxHeight,w/aspect)))
    }

    public static func cropsToFill(_ files:[Value]) -> Bool {
        files.count > 1 && !files.contains(where:\.videoFile)
    }

    @MainActor public func load<Frame>(
        pause:(UInt64) async throws -> Void = { try await Task.sleep(nanoseconds:$0) },
        request:(AttachmentPreview) async throws -> Frame
    ) async throws -> Frame {
        try Task.checkCancellation()
        do {
            return try await request(self)
        } catch let issue as ServiceError where issue.status == 503 && issue.code == "PREVIEW_UNAVAILABLE"
                && (0...5).contains(issue.retryAfter) {
            // The server may still be preparing a frame. Honour its delay
            // once while visible. Leave longer outages to manual retry.
            try Task.checkCancellation()
            try await pause(UInt64(max(1,issue.retryAfter))*1_000_000_000)
            try Task.checkCancellation()
            return try await request(self)
        }
    }
}

public enum GIFPlayback {
    public static let maximumBytes = 32*1024*1024
    /// A GIF frame may cover only part of its logical screen. Bound the
    /// composited canvas rather than relying on the first frame's rectangle.
    public static func canvas(_ data:Data, frames:Int) -> (width:Int,height:Int)? {
        guard (13...maximumBytes).contains(data.count), (2...500).contains(frames) else { return nil }
        let header = Array(data.prefix(10))
        guard ["GIF87a","GIF89a"].contains(String(decoding:header.prefix(6),as:UTF8.self)) else { return nil }
        let w = Int(header[6]) + 256*Int(header[7])
        let h = Int(header[8]) + 256*Int(header[9])
        guard (1...8192).contains(w), (1...8192).contains(h), w*h*frames <= 32*1024*1024 else { return nil }
        return (w,h)
    }
}

public struct MediaPart:Sendable {
    static let maximum = 100 * 1024 * 1024
    static let blockSize = 256 * 1024
    public let bytes:Data
    public let total:Int
    public let mime:String
    public let partial:Bool
    let validator:String?

    init(_ data:Data, response:HTTPURLResponse, range:Range<Int>?) throws {
        let invalid = ServiceError(ui("Запись недоступна"))
        let encoding = response.value(forHTTPHeaderField:"Content-Encoding")?.lowercased() ?? "identity"
        guard !data.isEmpty, data.count <= Self.maximum, encoding == "identity",
              response.expectedContentLength < 0 || response.expectedContentLength == data.count else { throw invalid }
        let length:Int
        let value = response.value(forHTTPHeaderField:"Content-Range")
        switch response.statusCode {
        case 206:
            guard let range, let value, let delimiter = value.lastIndex(of:"/"),
                  let size = Int(value[value.index(after:delimiter)...]), (1...Self.maximum).contains(size),
                  range.lowerBound < size, range.lowerBound >= 0,
                  data.count == min(size,range.upperBound) - range.lowerBound,
                  value == "bytes \(range.lowerBound)-\(range.lowerBound+data.count-1)/\(size)" else { throw invalid }
            length = size
        case 200:
            guard (range?.lowerBound ?? 0) == 0, value == nil else { throw invalid }
            length = data.count
        default: throw invalid
        }
        let tag = response.value(forHTTPHeaderField:"ETag")
        validator = tag.flatMap { $0.hasPrefix("\"") && $0.hasSuffix("\"") && $0.utf8.count <= 256 &&
            $0.utf8.allSatisfy { (32...126).contains($0) } ? $0 : nil }
        partial = response.statusCode == 206
        bytes = data
        total = length
        mime = response.mimeType?.lowercased() ?? ""
    }
}

public enum MediaVariant:String,CaseIterable,Sendable {
    case original, audio, full, hd = "1", low = "compat"
    public static func order(_ file:Value, choice:String) -> [MediaVariant] {
        let mime = file["content_type"].string.components(separatedBy:";").first?.lowercased() ?? ""
        if ["audio/webm","audio/ogg"].contains(mime) { return [.original,.audio] }
        guard mime.hasPrefix("video/") else { return [.original] }
        switch choice {
        case "hd": return [.hd]
        case "low": return [.low]
        case "original": return [.original]
        case "full": return [.full]
        default: return [.original,.full,.hd,.low]
        }
    }
}

public extension TaktAPI {
    static func playbackDelay(_ state:Value,attempt:Int) -> Int {
        let hint = state["retry_after_ms"].int
        guard hint > 0 else { return 1000 * min(6,max(1,state["retry_after"].int)) }
        let delay = [250,500,1000,2000,3000][min(max(0,attempt),4)]
        return min(6000,max(hint,delay))
    }
    private func readyRendition<T>(_ file:Value,variant:MediaVariant,load:() async throws -> T) async throws -> T {
        guard file.id > 0, MediaVariant.order(file,choice:"auto").contains(variant) else { throw ServiceError(ui("Формат не поддерживается")) }
        if variant == .original { return try await load() }
        let pending = ["playback":variant.rawValue,"playback_status":"1"]
        // Older servers may return the original instead of an audio status.
        // Never label those bytes as AAC. Fetch the result only after "ready".
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by:.seconds(variant == .audio ? 55 : 125))
        var attempt = 0
        while clock.now < deadline {
            try Task.checkCancellation()
            let payload = try await mediaMetadata(file.id,query:pending)
            switch payload["state"].string {
            case "ready":
                do { return try await load() }
                catch let error as ServiceError where error.code == "PLAYBACK_PREPARING" {}
            case "queued","preparing": break
            default: throw ServiceError(ui("Сервер не смог подготовить запись"))
            }
            let ms = Self.playbackDelay(payload,attempt:attempt)
            try await Task.sleep(for:.milliseconds(ms))
            attempt += 1
        }
        throw ServiceError(ui("Запись ещё готовится. Попробуйте позже."))
    }

    func rendition(_ file:Value,variant:MediaVariant) async throws -> Data {
        try await readyRendition(file,variant:variant) {
            let query = variant == .original ? [:] : ["playback":variant.rawValue,"playback_ready":"1"]
            return try await bytes("attachments/\(file.id)",query:query)
        }
    }

    func attachmentPart(_ id:Int, owner:Int, range:Range<Int>) async throws -> MediaPart {
        try await part(id,owner:owner,range:range,variant:.original,validator:nil)
    }

    private func part(_ id:Int, owner:Int, range:Range<Int>, variant:MediaVariant, validator:String?) async throws -> MediaPart {
        guard id > 0, range.lowerBound >= 0, range.upperBound <= MediaPart.maximum,
              !range.isEmpty, range.count <= MediaPart.blockSize else { throw ServiceError(ui("Файл недоступен")) }
        let (data,response) = try await mediaResponse(id,owner:owner,variant:variant,range:range,validator:validator)
        return try MediaPart(data,response:response,range:range)
    }

    func video(_ file:Value, owner:Int, variant:MediaVariant, cacheLimit:Int,
               save:@escaping @Sendable (Data) async -> Void) async throws -> VideoSource {
        guard owner > 0, owner == ownerID, file["content_type"].string.lowercased().hasPrefix("video/") else {
            throw ServiceError(ui("Запись недоступна"))
        }
        let first:MediaPart = try await readyRendition(file,variant:variant) {
            do {
                return try await part(file.id,owner:owner,range:0..<MediaPart.blockSize,variant:variant,validator:nil)
            } catch let issue as ServiceError where [400,416,501].contains(issue.status) {
                // Only a server explicitly rejecting the first Range may be retried as a whole file.
                let (data,response) = try await mediaResponse(file.id,owner:owner,variant:variant,range:nil,validator:nil)
                return try MediaPart(data,response:response,range:nil)
            }
        }
        let expected = variant == .original ? file["size"].int : 0
        guard (first.mime.hasPrefix("video/") || first.mime == "application/octet-stream"),
              expected <= 0 || first.total == expected else { throw ServiceError(ui("Запись недоступна")) }
        let source = VideoSource(first:first,cacheLimit:cacheLimit,save:save,
                                 authorized:{ [self] in await ownsPlayback(owner) }) { [self] range,validator in
            try await part(file.id,owner:owner,range:range,variant:variant,validator:validator)
        }
        try Task.checkCancellation()
        if first.total == first.bytes.count && first.total <= cacheLimit { await save(first.bytes) }
        return source
    }
}

/// AVFoundation asks for arbitrary offsets, including the end of a movie.
/// Keep aligned blocks only while available for playback. A partial transfer
/// never replaces an encrypted, complete offline copy.
public actor VideoSource {
    public nonisolated let count:Int
    private let first:MediaPart
    private let cacheable:Bool
    private let save:@Sendable (Data) async -> Void
    private let authorized:@Sendable () async -> Bool
    private let fetch:@Sendable (Range<Int>,String?) async throws -> MediaPart
    private var unavailable:ServiceError?
    private var blocks:[Int:Data] = [:]
    private var complete:Data?
    private var recent:[Int] = []

    init(first:MediaPart, cacheLimit:Int, save:@escaping @Sendable (Data) async -> Void,
         authorized:@escaping @Sendable () async -> Bool = { true },
         fetch:@escaping @Sendable (Range<Int>,String?) async throws -> MediaPart) {
        count = first.total
        self.first = first
        self.save = save
        self.authorized = authorized
        self.fetch = fetch
        cacheable = count <= min(cacheLimit,32*1024*1024)
        if first.bytes.count == count { complete = first.bytes }
        else { blocks[0] = first.bytes; recent = [0] }
    }

    public static func requested(_ offset:Int64,current:Int64,length:Int,toEnd:Bool,count:Int) throws -> Range<Int> {
        let start = max(offset,current)
        guard offset >= 0, current >= 0, length >= 0, start <= count else { throw ServiceError(ui("Запись недоступна")) }
        let end = toEnd ? count : Int(offset) + min(length,count-Int(offset))
        guard start <= end else { throw ServiceError(ui("Запись недоступна")) }
        return Int(start)..<end
    }

    private func validate() async throws {
        guard await authorized() else { throw CancellationError() }
        try Task.checkCancellation()
        if let unavailable { throw unavailable }
    }

    /// Return at most one block, even for requests to the end of the asset.
    public func next(_ range:Range<Int>) async throws -> Data {
        try await validate()
        let start = range.lowerBound
        guard start >= 0, !range.isEmpty, range.upperBound <= count else { throw ServiceError(ui("Запись недоступна")) }
        let block = MediaPart.blockSize, base = start - start % MediaPart.blockSize
        let stop = min(range.upperBound,base+block)
        if let complete { return complete.subdata(in:start..<stop) }
        if let hit = blocks[base] { return hit.subdata(in:(start-base)..<(stop-base)) }
        let part:MediaPart
        do {
            part = try await fetch(base..<min(count,base+block),first.validator)
        } catch let issue as ServiceError where [401,403,404].contains(issue.status) {
            unavailable = issue
            throw issue
        }
        try await validate()
        guard part.partial, part.total == count, part.mime == first.mime, part.validator == first.validator,
              part.bytes.count == min(count-base,block) else {
            let issue = ServiceError(ui("Запись недоступна"))
            unavailable = issue
            throw issue
        }
        if complete == nil && blocks[base] == nil {
            blocks[base] = part.bytes
            recent.append(base)
            if !cacheable && recent.count > 4 { blocks.removeValue(forKey:recent.removeFirst()) }
            if cacheable && blocks.count == (count+block-1)/block {
                var data = Data(capacity:count)
                for index in stride(from:0,to:count,by:block) {
                    guard let chunk = blocks[index] else { throw ServiceError(ui("Запись недоступна")) }
                    data.append(chunk)
                }
                complete = data
                blocks.removeAll()
                await save(data)
                try await validate()
            }
        }
        return part.bytes.subdata(in:(start-base)..<(stop-base))
    }
}
