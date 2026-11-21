import Foundation
import Security
import LocalAuthentication

/// Separate service from Tauri and the design prototype. Passwords are never saved.
public protocol Vault: AnyObject {
    func read(_ key: String) throws -> Data?
    func write(_ data: Data?, key: String) throws
}
public final class KeychainVault: Vault {
    private let service: String
    private let keychain: SecKeychain?
    private var cached: [String: Data] = [:]
    private var absent = Set<String>()
    private static let accessLock = NSRecursiveLock()
    private static var interactive = false
    public init(service: String = "chat.meguneri.takt.swift-alpha", keychain: SecKeychain? = nil) {
        self.service = service; self.keychain = keychain
        // The app uses the legacy macOS keychain. LAContext alone does not
        // suppress legacy ACL dialogs; disable interaction for this process.
        Self.accessLock.lock(); defer { Self.accessLock.unlock() }
        SecKeychainSetUserInteractionAllowed(false)
    }
    private func query(_ key: String) -> [String: Any] {
        let context = LAContext(); context.interactionNotAllowed = !Self.interactive
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key, kSecUseAuthenticationContext as String: context]
        if let keychain { q[kSecMatchSearchList as String] = [keychain] }
        return q
    }
    /// Only call synchronously from an explicit user action. Never from polling,
    /// launch, retry timers or autosave. Restore silent access even after denial.
    public func authorizeExistingItem(_ key: String) throws {
        Self.accessLock.lock(); defer { Self.accessLock.unlock() }
        Self.interactive = true; SecKeychainSetUserInteractionAllowed(true)
        defer { Self.interactive = false; SecKeychainSetUserInteractionAllowed(false) }
        // Exactly one record. Never enumerate the service while UI is enabled.
        _ = try read(key)
    }
    public func read(_ key: String) throws -> Data? {
        Self.accessLock.lock(); defer { Self.accessLock.unlock() }
        if let value = cached[key] { return value }
        if absent.contains(key) { return nil }
        var q = query(key); q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?; let status = SecItemCopyMatching(q as CFDictionary, &result)
        if status == errSecItemNotFound { absent.insert(key); return nil }
        guard status == errSecSuccess else { throw KeychainAccessError(status: status, key: key) }
        let value = result as? Data; cached[key] = value; return value
    }
    public func write(_ data: Data?, key: String) throws {
        Self.accessLock.lock(); defer { Self.accessLock.unlock() }
        if let data, cached[key] == data { return }
        let q = query(key)
        guard let data else {
            let s = SecItemDelete(q as CFDictionary)
            guard s == errSecSuccess || s == errSecItemNotFound else { throw KeychainAccessError(status: s, key: key) }
            cached.removeValue(forKey: key); absent.insert(key); return
        }
        let values = [kSecValueData as String: data]
        var status = SecItemUpdate(q as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            var insert = q.merging(values) { _, new in new }
            insert.removeValue(forKey: kSecMatchSearchList as String)
            if let keychain { insert[kSecUseKeychain as String] = keychain }
            insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(insert as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw KeychainAccessError(status: status, key: key) }
        cached[key] = data; absent.remove(key)
    }
}
public struct KeychainAccessError: LocalizedError {
    public let status: OSStatus
    public let key: String
    public init(status: OSStatus, key: String) { self.status = status; self.key = key }
    public var purpose: String {
        if key == "swift-file-vault-key" { return "ключ зашифрованного хранилища" }
        if key == "device-id" { return "идентификатор этого устройства" }
        if key.hasPrefix("session:") { return "сохранённый сеанс" }
        if key.hasPrefix("offline-account:") { return "указатель локальной истории" }
        if key.hasPrefix("account:") { return "старые черновики выбранного аккаунта" }
        return "сохранённая запись ТАКТ"
    }
    public var errorDescription: String? { "macOS пока не разрешила этой сборке доступ к сохранённым данным (\(status)). Данные не удалены. Разрешение можно запросить вручную." }
}
public final class MemoryVault: Vault {
    private var values: [String: Data] = [:]
    public init() {}
    public func read(_ key: String) throws -> Data? { values[key] }
    public func write(_ data: Data?, key: String) throws { values[key] = data }
}
