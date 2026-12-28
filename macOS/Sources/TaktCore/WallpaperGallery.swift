import Foundation

/// Metadata and original bytes both live in the owner's Vault. Only a gallery
/// key may be used for reading or deleting a photo, never a caller-supplied path.
public struct WallpaperGallery:Codable,Equatable,Sendable {
    public enum Edit:Sendable {
        case add(Data), select(String?), remove(String)
    }
    public static let limit = 8
    public static let byteLimit = 20 * 1024 * 1024
    private static let index = "wallpaper-gallery"
    private static let legacyKey = "wallpaper"
    private static let prefix = "wallpaper-"
    private let owner:Int
    public private(set) var keys:[String]
    public private(set) var selected:String?

    private static func valid(_ key:String) -> Bool {
        if key == legacyKey { return true }
        guard key.hasPrefix(prefix) else { return false }
        let id = String(key.dropFirst(prefix.count))
        return UUID(uuidString:id)?.uuidString == id
    }

    static func ownsVaultKey(_ key:String) -> Bool { key == index || valid(key) }

    public static func restore(from disk:LocalStorage,owner:Int,legacy:Bool) async throws -> Self {
        try Task.checkCancellation()
        guard owner > 0 else { throw CocoaError(.fileReadCorruptFile) }
        if let data = try await disk.read(index) {
            let saved = try JSONDecoder().decode(Self.self,from:data)
            guard saved.owner == owner, saved.keys.count <= limit,
                  saved.keys.allSatisfy(valid), Set(saved.keys).count == saved.keys.count,
                  saved.selected.map(saved.keys.contains) ?? true
            else { throw CocoaError(.fileReadCorruptFile) }
            return saved
        }
        // Reuse the old encrypted photo in place. Once the user makes a
        // choice the new index takes precedence over the old preference.
        if legacy, try await disk.read(legacyKey) != nil {
            return Self(owner:owner,keys:[legacyKey],selected:legacyKey)
        }
        return Self(owner:owner,keys:[],selected:nil)
    }

    public func updating(_ edit:Edit,in disk:LocalStorage,owner:Int) async throws -> Self {
        guard self.owner == owner,
              try await Self.restore(from:disk,owner:owner,legacy:keys.contains(Self.legacyKey)) == self
        else { throw CocoaError(.fileWriteUnknown) }
        try Task.checkCancellation()
        var next = self
        switch edit {
        case .add(let data):
            guard keys.count < Self.limit, !data.isEmpty, data.count <= Self.byteLimit
            else { throw CocoaError(.fileWriteUnknown) }
            let key = Self.prefix + UUID().uuidString
            next.keys.insert(key,at:0)
            next.selected = key
            try await disk.write(data,to:key)
        case .select(let key):
            guard key.map(keys.contains) ?? true else { throw CocoaError(.fileWriteUnknown) }
            next.selected = key
        case .remove(let key):
            guard selected == key else { throw CocoaError(.fileWriteUnknown) }
            next.keys.removeAll { $0 == key }
            next.selected = nil
        }
        do {
            try Task.checkCancellation()
            try await disk.write(JSONEncoder().encode(next),to:Self.index)
        } catch {
            if case .add = edit, let key = next.selected { try? await disk.write(nil,to:key) }
            throw error
        }
        if case .remove(let key) = edit {
            do { try await disk.write(nil,to:key) }
            catch {
                // Atomic Vault writes preserve the old image on failure.
                try await disk.write(JSONEncoder().encode(self),to:Self.index)
                throw error
            }
        }
        return next
    }
}
