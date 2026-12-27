import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

extension DeviceSession {
    // Match the desktop client: a renewal can replace the timestamp and
    // signature without changing the signed session payload.
    func sameDownloadSession(as other:DeviceSession) -> Bool {
        func payload(_ cookie:String) -> Substring {
            guard let last = cookie.lastIndex(of:"."),
                  let previous = cookie[..<last].lastIndex(of:"."), previous != cookie.startIndex
            else { return cookie[...] }
            return cookie[..<previous]
        }
        return owner == other.owner && deviceID == other.deviceID && payload(cookie) == payload(other.cookie)
    }
}

enum MediaDownloadSource:Sendable,Equatable {
    case attachment, wallpaper

    init(path:String,query:[String:String]) throws {
        let prefix = "attachments/", original = "/api/appearance/aestryon/original/"
        if path.hasPrefix(prefix), query == ["download":"1"],
           let id = Int(path.dropFirst(prefix.count)), id > 0, path == prefix + String(id) {
            self = .attachment
        } else if path.hasPrefix(original), query.isEmpty {
            let ticket = path.dropFirst(original.count)
            guard (1...3072).contains(ticket.utf8.count), ticket != ".", ticket != "..",
                  ticket.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0)
                      || (97...122).contains($0) || [45,46,95].contains($0) }) else {
                throw ServiceError(ui("Некорректный путь запроса"))
            }
            self = .wallpaper
        } else { throw ServiceError(ui("Некорректный путь запроса")) }
    }
}

/// Keep the original descriptors alive until the final rename. In particular,
/// unlinking and recreating the path cannot recycle the open file's inode.
private final class DownloadFile:Sendable {
    private let directory:Int32
    private let descriptor:Int32
    private let path:String
    private let name:String
    private static var failure:ServiceError { ServiceError(ui("Не удалось сохранить файл")) }

    init(_ url:URL) throws {
        guard url.isFileURL, (url.host ?? "").isEmpty, !url.hasDirectoryPath,
              !url.path.utf8.contains(0), !["",".",".."].contains(url.lastPathComponent) else { throw Self.failure }
        let parent = open(url.deletingLastPathComponent().path,O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard parent >= 0 else { throw Self.failure }
        let file = openat(parent,url.lastPathComponent,O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC,mode_t(0o600))
        guard file >= 0 else { close(parent); throw Self.failure }
        directory = parent
        descriptor = file
        path = url.path
        name = url.lastPathComponent
    }

    deinit { close(descriptor); close(directory) }

    func append(_ bytes:Data) throws {
        try bytes.withUnsafeBytes { (buffer:UnsafeRawBufferPointer) in
            guard let base = buffer.baseAddress else { return }
            var offset = 0
            while offset < buffer.count {
                let written = write(descriptor,base.advanced(by:offset),min(64 * 1024,buffer.count - offset))
                if written < 0 && errno == EINTR { continue }
                guard written > 0 else { throw Self.failure }
                offset += written
            }
        }
    }

    func synchronize() throws {
        guard fsync(descriptor) == 0 else { throw Self.failure }
    }
    private func isCurrent(size:Int?) -> Bool {
        var original = stat(), current = stat()
        guard fstat(descriptor,&original) == 0, original.st_nlink == 1,
              (original.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG),
              fstatat(directory,name,&current,AT_SYMLINK_NOFOLLOW) == 0,
              current.st_dev == original.st_dev, current.st_ino == original.st_ino else { return false }
        return size == nil || size == Int(original.st_size)
    }
    func matches(_ url:URL,size:Int) -> Bool {
        var parent = stat(), current = stat()
        return url.isFileURL && url.path == path && isCurrent(size:size)
            && fstat(directory,&parent) == 0 && lstat(url.deletingLastPathComponent().path,&current) == 0
            && parent.st_dev == current.st_dev && parent.st_ino == current.st_ino
    }
    func discard(_ url:URL) {
        guard url.isFileURL, url.path == path, isCurrent(size:nil) else { return }
        _ = unlinkat(directory,name,0)
    }
}

public struct SavedMedia:Sendable {
    public let mime:String
    public let size:Int
    fileprivate let file:DownloadFile

    public func matches(_ url:URL) -> Bool { file.matches(url,size:size) }
    public func removeIfOwned(_ url:URL) { file.discard(url) }
}

/// A missing Content-Length never disables the byte budget.
struct DownloadCount {
    private(set) var received = 0
    let expected:Int?

    init(expected:Int?,length:Int? = nil) throws {
        guard [expected,length].compactMap({ $0 }).allSatisfy({ (0...MediaPart.maximum).contains($0) }),
              expected == nil || length == nil || expected == length else {
            throw ServiceError(ui("Файл недоступен"),code:"DOWNLOAD_SIZE")
        }
        self.expected = expected ?? length
    }
    mutating func advance(_ count:Int) throws {
        guard count >= 0, count <= (expected ?? MediaPart.maximum) - received else {
            throw ServiceError(ui("Файл недоступен"),code:"DOWNLOAD_SIZE")
        }
        received += count
    }
    var progress:Int? { expected.map { $0 > 0 ? min(99,received * 100 / $0) : 0 } }
    var complete:Bool { expected.map { received == $0 } ?? (received > 0) }
}

/// Only the serial URLSession delegate mutates the stream. The caller takes
/// it back after didCompleteWithError and flushes the file off the actor.
final class MediaDownload:@unchecked Sendable {
    private let file:DownloadFile
    private let temporary:URL
    private let source:MediaDownloadSource
    private var count:DownloadCount
    private var mime:String?
    private let progress:@Sendable (Int?) -> Void
    private var lastProgress:Int?

    init(source:MediaDownloadSource,expectedSize:Int?,temporary:URL,progress:@escaping @Sendable (Int?) -> Void) throws {
        self.source = source
        self.count = try DownloadCount(expected:expectedSize)
        self.temporary = temporary
        self.progress = progress
        file = try DownloadFile(temporary)
    }
    func start(_ reply:URLResponse,requested:URL?) throws {
        guard mime == nil, let response = reply as? HTTPURLResponse, let requested, response.url == requested else {
            throw URLError(.badServerResponse)
        }
        let invalid = ServiceError(ui("Файл недоступен"),status:response.statusCode)
        let disposition = response.value(forHTTPHeaderField:"Content-Disposition")?.prefix(while:{ $0 != ";" })
        guard response.statusCode == 200, disposition?.trimmingCharacters(in:.whitespaces).lowercased() == "attachment",
              response.value(forHTTPHeaderField:"Content-Range") == nil,
              (response.value(forHTTPHeaderField:"Content-Encoding") ?? "identity").lowercased() == "identity" else {
            throw invalid
        }
        let type = response.mimeType?.lowercased() ?? "application/octet-stream"
        if source == .wallpaper && !["image/jpeg","image/png","image/webp"].contains(type) { throw invalid }
        if let raw = response.value(forHTTPHeaderField:"Content-Length")?.trimmed {
            guard raw.utf8.allSatisfy({ (48...57).contains($0) }), let length = Int(raw) else { throw invalid }
            count = try DownloadCount(expected:count.expected,length:length)
        }
        mime = type
        lastProgress = count.progress
        progress(lastProgress)
    }
    func append(_ chunk:Data) throws {
        guard mime != nil else { throw URLError(.badServerResponse) }
        try count.advance(chunk.count)
        try file.append(chunk)
        if count.progress != lastProgress {
            lastProgress = count.progress
            progress(lastProgress)
        }
    }
    func finish() throws -> SavedMedia {
        guard let mime, count.complete, source != .wallpaper || count.received > 0 else {
            throw URLError(.networkConnectionLost)
        }
        try file.synchronize()
        let result = SavedMedia(mime:mime,size:count.received,file:file)
        guard result.matches(temporary) else { throw ServiceError(ui("Не удалось сохранить файл")) }
        return result
    }
    func discard() { file.discard(temporary) }
}
