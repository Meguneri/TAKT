import Foundation
import Security
import CryptoKit
import TaktCore

/// This Keychain service is independent of the Tauri build. Never read the
/// legacy application's cookie files or import an unauthenticated identity.
enum Keys {
    #if PRIVATE_REVIEW
    static let namespace = "chat.meguneri.takt.swiftui.review"
    #else
    static let namespace = "chat.meguneri.takt.swiftui"
    #endif
    private static let service = namespace + ".local"
    private static func identifiers(_ account: String) -> [CFString:Any] {
        [kSecClass:kSecClassGenericPassword, kSecAttrService:service, kSecAttrAccount:account,
         kSecAttrSynchronizable:kCFBooleanFalse as Any]
    }
    private static func check(_ status: OSStatus) throws {
        guard status == errSecSuccess else {
            throw ServiceError(ui("Не удалось открыть Связку ключей. Код %@.", status))
        }
    }
    static func data(_ account: String) throws -> Data? {
        var query = identifiers(account)
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary,&found)
        if status == errSecItemNotFound { return nil }
        try check(status)
        guard let value = found as? Data else { throw ServiceError(ui("Нет доступа к сохранённым ключам")) }
        return value
    }
    static func put(_ value: Data, _ account: String) throws {
        var record = identifiers(account)
        let update: [CFString:Any] = [kSecValueData:value, kSecAttrAccessible:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(record as CFDictionary,update as CFDictionary)
        if status == errSecItemNotFound {
            record.merge(update,uniquingKeysWith:{ _,value in value })
            try check(SecItemAdd(record as CFDictionary,nil))
        } else { try check(status) }
    }
    static func forget(_ account: String) throws {
        let status = SecItemDelete(identifiers(account) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }
    static func loadSession() throws -> DeviceSession? {
        try data("active-session").map { try JSONDecoder().decode(DeviceSession.self,from:$0) }
    }
    static func saveSession(_ session: DeviceSession) throws {
        guard !session.cookie.isEmpty && session.owner > 0 else { throw ServiceError(ui("Сеанс нельзя сохранить")) }
        try put(try JSONEncoder().encode(session),"active-session")
    }
    static func storageKey(_ user: Int, existing: Bool) throws -> SymmetricKey {
        let id = "account-key-\(user)"
        if let bytes = try data(id), bytes.count == 32 { return SymmetricKey(data:bytes) }
        guard !existing else { throw ServiceError(ui("Связка ключей недоступна. Существующие черновики оставлены без изменений.")) }
        let key = SymmetricKey(size:.bits256)
        try put(key.withUnsafeBytes { Data($0) },id)
        return key
    }
}

actor Vault: LocalStorage {
    let root: URL
    let owner: Int
    private let key: SymmetricKey
    private var closed = false
    private var mediaGeneration = 0
    init(owner: Int) throws {
        guard owner > 0 else { throw ServiceError(ui("Нужно войти в Такт")) }
        self.owner = owner
        let files = FileManager.default
        let base = try files.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
        let directory = base.appendingPathComponent(Keys.namespace+"/accounts/\(owner)",isDirectory:true)
        try files.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let contents = try files.contentsOfDirectory(atPath:directory.path)
        key = try Keys.storageKey(owner,existing:contents.contains { $0.hasSuffix(".sealed") })
        root = directory
    }
    private func url(_ name: String) throws -> URL {
        guard !closed, !name.isEmpty, name.count <= 150, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") })
        else { throw ServiceError(ui("Неизвестное локальное хранилище")) }
        return root.appendingPathComponent(name + ".sealed")
    }
    private func label(_ name: String) -> Data { Data("takt-v1/\(owner)/\(name)".utf8) }
    func read(_ name: String) async throws -> Data? {
        let path = try url(name)
        guard FileManager.default.fileExists(atPath:path.path) else { return nil }
        let bytes = try Data(contentsOf:path,options:.mappedIfSafe)
        return try AES.GCM.open(try AES.GCM.SealedBox(combined:bytes),using:key,authenticating:label(name))
    }
    func write(_ data: Data?, to name: String) async throws {
        try store(data,to:name)
    }
    func writeMedia(_ data:Data,to name:String,generation:Int) throws {
        // Check on the actor that actually replaces the file. A queued save
        // cannot cross a purge, including the buffer's inline fallback.
        guard !closed, generation == mediaGeneration else { throw CancellationError() }
        try store(data,to:name)
    }
    private func store(_ data: Data?, to name: String) throws {
        let path = try url(name)
        guard let data else {
            if FileManager.default.fileExists(atPath:path.path) { try FileManager.default.removeItem(at:path) }
            return
        }
        let box = try AES.GCM.seal(data,using:key,authenticating:label(name))
        guard let bytes = box.combined else { throw ServiceError(ui("Не удалось защитить данные")) }
        try bytes.write(to:path, options:.atomic)
    }
    func close() { closed = true }
    func retire(_ removal:ProfileRemoval) -> Bool {
        guard owner == removal.owner else { return false }
        closed = true
        let id = "account-key-\(owner)"
        do {
            // Do not discard a newer key after an account or vault change.
            if let stored = try Keys.data(id) {
                guard SymmetricKey(data:stored) == key else { return false }
                try Keys.forget(id)
            }
        } catch { return false }
        return removal.clearVault(root,namespace:Keys.namespace)
    }
    func clearMedia(to generation:Int) throws {
        guard !closed, generation > mediaGeneration else { return }
        mediaGeneration = generation
        for path in try FileManager.default.contentsOfDirectory(at:root,includingPropertiesForKeys:nil)
        where path.lastPathComponent.hasPrefix("media-") && path.pathExtension == "sealed" {
            try FileManager.default.removeItem(at:path)
        }
    }
    func mediaSize(limit: Int? = nil) throws -> Int {
        guard !closed else { return 0 }
        let files = try FileManager.default.contentsOfDirectory(at:root,includingPropertiesForKeys:[.fileSizeKey,.contentModificationDateKey])
            .filter { $0.lastPathComponent.hasPrefix("media-") && $0.pathExtension == "sealed" }
            .map { ($0,try $0.resourceValues(forKeys:[.fileSizeKey,.contentModificationDateKey])) }
            .sorted { ($0.1.contentModificationDate ?? .distantPast) > ($1.1.contentModificationDate ?? .distantPast) }
        var total = 0
        for (path, values) in files {
            let size = values.fileSize ?? 0
            if let limit, total + size > limit { try FileManager.default.removeItem(at:path) }
            else { total += size }
        }
        return total
    }
}
