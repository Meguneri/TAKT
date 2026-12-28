import Foundation

/// Per-account handoff of compressed preview bytes to the existing encrypted
/// cache. Reuse pending bytes for a second reader, including the avatar viewer.
public actor PreviewWriteBuffer {
    public enum Admission: Sendable { case queued, inline, expired }
    private struct Entry: Sendable {
        let key:String
        let bytes:Data
        let save:@Sendable (Data) async -> Void
    }
    private let maxBytes, maxEntries:Int
    private var entries:[Entry] = []
    private var retained = 0
    private var generation = 0
    private var clearing = false
    private var writer:Task<Void,Never>?

    public init(maxBytes:Int = 8 * 1024 * 1024,maxEntries:Int = 12) {
        self.maxBytes = max(0,maxBytes)
        self.maxEntries = max(0,maxEntries)
    }

    public func pending(_ key:String,generation token:Int) -> Data? {
        guard token == generation && !clearing else { return nil }
        return entries.first { $0.key == key }?.bytes
    }

    /// On pressure the caller keeps the original synchronous save, rather than
    /// spawning another task, retaining more bytes or dropping an offline copy.
    public func stage(_ bytes:Data,key:String,generation token:Int,
                      save:@escaping @Sendable (Data) async -> Void) -> Admission {
        guard token == generation && !clearing else { return .expired }
        if entries.contains(where:{ $0.key == key }) { return .queued }
        guard entries.count < maxEntries, bytes.count <= maxBytes - retained else { return .inline }
        entries.append(Entry(key:key,bytes:bytes,save:save))
        retained += bytes.count
        if writer == nil { writer = Task(priority:.utility) { await consume() } }
        return .queued
    }

    private func consume() async {
        while !Task.isCancelled, let entry = entries.first {
            await entry.save(entry.bytes)
            guard !Task.isCancelled else { break }
            retained -= entry.bytes.count
            entries.removeFirst()
        }
        writer = nil
    }

    func drain() async { await writer?.value }

    /// A file replacement already running on the vault actor may not be
    /// cancellable. Wait for it before the caller removes the encrypted files.
    public func invalidate(to next:Int) async {
        guard next > generation else { return }
        generation = next
        clearing = true
        entries.removeAll()
        retained = 0
        writer?.cancel()
        await drain()
        if next == generation { clearing = false }
    }
}
