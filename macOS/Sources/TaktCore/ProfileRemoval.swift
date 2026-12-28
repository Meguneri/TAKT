import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// Proof is deliberately stronger than a session ending. Logout, revocation,
/// an interrupted request or a generic successful response never qualify.
public struct ProfileRemoval:Sendable {
    public let owner:Int
    public init?(account:Value,confirmation:String,receipt:Value) {
        guard account.id > 0, !confirmation.isEmpty, confirmation == account["username"].string,
              receipt["ok"] == .bool(true), receipt["authenticated"] == .bool(false),
              receipt["shared_history_retained"] == .bool(true) else { return nil }
        owner = account.id
    }

    public func clearPreferences(_ defaults:UserDefaults) {
        let prefix = "takt.\(owner)."
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
            defaults.removeObject(forKey:key)
        }
    }

    private func owns(_ name:String) -> Bool {
        guard name.hasSuffix(".sealed"), name.count <= 157 else { return false }
        let key = name.dropLast(7)
        guard key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else { return false }
        return ["snapshot","last-chat","delivery"].contains(String(key)) ||
            WallpaperGallery.ownsVaultKey(String(key)) || key.hasPrefix("blob-") || key.hasPrefix("media-")
    }

    /// Remove regular files belonging to this SwiftUI vault, without traversing
    /// links, touching exports, or recursing into folders or private archives.
    public func clearVault(_ root:URL,namespace:String) -> Bool {
        guard root.isFileURL, ["chat.meguneri.takt.swiftui","chat.meguneri.takt.swiftui.review"].contains(namespace),
              Array(root.pathComponents.suffix(3)) == [namespace,"accounts",String(owner)] else { return false }
        let service = root.deletingLastPathComponent().deletingLastPathComponent()
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        let base = open(service.path,flags)
        guard base >= 0 else { return false }
        defer { close(base) }
        let accounts = openat(base,"accounts",flags)
        guard accounts >= 0 else { return false }
        defer { close(accounts) }
        let account = openat(accounts,String(owner),flags)
        guard account >= 0 else { return false }
        defer { close(account) }
        guard let names = try? FileManager.default.contentsOfDirectory(atPath:root.path) else { return false }
        var complete = true
        for name in names where owns(name) {
            var item = stat()
            guard fstatat(account,name,&item,AT_SYMLINK_NOFOLLOW) == 0 else {
                if errno != ENOENT { complete = false }
                continue
            }
            guard (item.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG) else { continue }
            if unlinkat(account,name,0) != 0 && errno != ENOENT { complete = false }
        }
        return complete
    }
}

public extension TaktAPI {
    func deleteProfile(account:Value,credentials:Value) async throws -> ProfileRemoval? {
        let name = credentials["confirmation"].string
        guard account.id > 0, account.id == ownerID, !name.isEmpty, name == account["username"].string else {
            throw ServiceError(ui("Данные профиля изменились. Откройте настройки заново."))
        }
        let result = try await send("account",.delete,credentials)
        return ProfileRemoval(account:account,confirmation:name,receipt:result)
    }
}
