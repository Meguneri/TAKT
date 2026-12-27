import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// The attachment can be shared by several messages. Keep the grant that
/// started this save, even when the visible chat or album selection changes.
public struct MediaSaveRequest:Equatable,Sendable {
    public let path:String, name:String, owner:Int, generation:Int
    public let origin:MediaOrigin?
    public let expectedSize:Int?

    public init?(file:Value,name:String,path:String? = nil,origin:MediaOrigin?,owner:Int,generation:Int) {
        guard owner > 0 else { return nil }
        if let path {
            guard origin == nil, path.hasPrefix("/api/appearance/aestryon/original/") else { return nil }
            self.path = path
            expectedSize = nil
        } else {
            guard file.id > 0, origin != nil else { return nil }
            self.path = "attachments/\(file.id)"
            expectedSize = file["size"].int > 0 ? file["size"].int : nil
        }
        self.name = name
        self.origin = origin
        self.owner = owner
        self.generation = generation
    }

    public func visible(owner:Int,generation:Int,rooms:[Value]) -> Bool {
        self.owner == owner && self.generation == generation && (origin?.visible(owner:owner,rooms:rooms) ?? true)
    }

    public static func wallpaperName(_ original:String) -> String {
        guard let url = URL(string:original), url.scheme == "https", url.host != nil,
              url.query == nil, url.fragment == nil,
              ["jpg","jpeg","png","webp"].contains(url.pathExtension.lowercased()) else { return "Aestryon.jpg" }
        return "Aestryon." + url.pathExtension.lowercased()
    }

    public static func canRetry(_ error:Error) -> Bool {
        if let error = error as? ServiceError { return error.transient }
        guard let error = error as? URLError else { return false }
        switch error.code {
        case .timedOut, .cannotFindHost, .cannotConnectToHost, .networkConnectionLost, .dnsLookupFailed,
             .notConnectedToInternet, .resourceUnavailable, .dataNotAllowed: return true
        default: return false
        }
    }
}

/// Only the selection confirmed by the current save panel may be replaced.
/// A retry always asks again and never retains the previous destination.
public struct MediaDestination:Equatable,Sendable {
    public let url:URL
    private struct Stamp:Equatable,Sendable {
        let device:UInt64, inode:UInt64, size:Int64, seconds:Int64, nanos:Int64

        init(_ info:stat) {
            device = UInt64(truncatingIfNeeded:info.st_dev)
            inode = UInt64(info.st_ino)
            size = Int64(info.st_size)
            #if canImport(Darwin)
            let time = info.st_ctimespec
            #else
            let time = info.st_ctim
            #endif
            seconds = Int64(time.tv_sec)
            nanos = Int64(time.tv_nsec)
        }
    }
    private let previous:Stamp?
    private let directoryDevice:UInt64, directoryInode:UInt64

    public init?(_ url:URL) {
        guard url.isFileURL, (url.host ?? "").isEmpty || url.host == "localhost",
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
              !url.hasDirectoryPath, !url.path.utf8.contains(0), !["",".",".."].contains(url.lastPathComponent)
        else { return nil }
        var info = stat()
        let parent = url.deletingLastPathComponent().resolvingSymlinksInPath()
        guard lstat(parent.path,&info) == 0, (info.st_mode & mode_t(S_IFMT)) == mode_t(S_IFDIR) else { return nil }
        directoryDevice = UInt64(truncatingIfNeeded:info.st_dev)
        directoryInode = UInt64(info.st_ino)
        if lstat(url.path,&info) == 0 {
            guard (info.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG) else { return nil }
            previous = Stamp(info)
        } else {
            guard errno == ENOENT else { return nil }
            previous = nil
        }
        self.url = url
    }

    public var unchanged:Bool { self == MediaDestination(url) }

    /// The replacement directory belongs to the destination volume. Publish
    /// by a single rename only after the entire transfer has been validated.
    public func publish(_ temporary:URL) throws {
        guard unchanged, let staged = MediaDestination(temporary),
              let file = staged.previous, file.device == directoryDevice, file != previous else {
            throw CocoaError(.fileWriteFileExists)
        }
        if previous == nil {
            try FileManager.default.moveItem(at:temporary,to:url)
        } else {
            guard rename(temporary.path,url.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
        }
    }
}

public struct MediaDownloadQueue:Sendable {
    public enum State:Equatable,Sendable { case queued, receiving(Int?) }
    public struct Job:Sendable {
        public let id = UUID()
        public let source:MediaSaveRequest
        public let destination:MediaDestination
    }
    private var pending:[Job] = []
    private var active:[UUID:Job] = [:]
    private var cancelled:Set<UUID> = []
    private var received:[UUID:Int] = [:]
    private var failed:[MediaSaveRequest] = []
    public private(set) var choosing:MediaSaveRequest?

    public init() {}
    public var busy:Bool { choosing != nil || !active.isEmpty || !pending.isEmpty }
    public var failure:MediaSaveRequest? { failed.first }
    public var empty:Bool { !busy && failed.isEmpty }

    public func state(_ path:String) -> State? {
        if let job = active.values.first(where:{ $0.source.path == path && isActive($0) }) {
            return .receiving(received[job.id])
        }
        return pending.contains(where:{ $0.source.path == path }) ? .queued : nil
    }
    public mutating func dismiss(_ source:MediaSaveRequest) { failed.removeAll { $0 == source } }
    public mutating func begin(_ source:MediaSaveRequest) -> Bool {
        guard choosing == nil, state(source.path) == nil else { return false }
        choosing = source
        failed.removeAll { $0.path == source.path }
        return true
    }
    public mutating func confirm(_ source:MediaSaveRequest,at destination:MediaDestination?) -> Bool {
        guard choosing == source else { return false }
        choosing = nil
        guard let destination else { return false }
        pending.append(Job(source:source,destination:destination))
        return true
    }
    public mutating func next() -> Job? {
        guard active.count < 2, !pending.isEmpty else { return nil }
        let job = pending.removeFirst()
        active[job.id] = job
        return job
    }
    public func isActive(_ job:Job) -> Bool { active[job.id] != nil && !cancelled.contains(job.id) }
    public mutating func progress(_ job:Job,percent:Int?) {
        guard isActive(job), let percent, (0...100).contains(percent), percent > (received[job.id] ?? -1) else { return }
        received[job.id] = percent
    }
    public mutating func finish(_ job:Job,retry:Bool) {
        guard active.removeValue(forKey:job.id) != nil else { return }
        received[job.id] = nil
        if cancelled.remove(job.id) == nil && retry { failed.append(job.source) }
    }
    // Cancelled transfers retain their slots until their file handles are closed.
    public mutating func cancel(where shouldCancel:(MediaSaveRequest) -> Bool) -> [UUID] {
        if let choosing, shouldCancel(choosing) { self.choosing = nil }
        failed.removeAll(where:shouldCancel)
        pending.removeAll { shouldCancel($0.source) }
        let ids = active.values.filter { isActive($0) && shouldCancel($0.source) }.map(\.id)
        cancelled.formUnion(ids)
        return ids
    }
}
