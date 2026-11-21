import Foundation
import CryptoKit

/// Private copies of queued files are encrypted; originals are never moved or deleted.
public final class EncryptedFileVault: Vault {
    private let root: URL
    private let key: SymmetricKey
    public init(root: URL, keyVault: Vault) throws {
        self.root = root
        let name = "swift-file-vault-key"
        if let bytes = try keyVault.read(name) {
            guard bytes.count == 32 else { throw ClientError.message("Ключ локального хранилища повреждён.") }
            key = SymmetricKey(data: bytes)
        } else {
            let generated = SymmetricKey(size: .bits256)
            try keyVault.write(generated.withUnsafeBytes { Data($0) }, key: name); key = generated
        }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }
    private func url(_ name: String) -> URL {
        let hash = SHA256.hash(data: Data(name.utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appendingPathComponent(hash + ".sealed")
    }
    public func read(_ name: String) throws -> Data? {
        let path = url(name)
        guard FileManager.default.fileExists(atPath: path.path) else { return nil }
        let bytes = try Data(contentsOf: path)
        return try AES.GCM.open(AES.GCM.SealedBox(combined: bytes), using: key, authenticating: Data(name.utf8))
    }
    public func write(_ data: Data?, key name: String) throws {
        guard let data else { return } // No automatic removal of locally stored user content.
        guard let sealed = try AES.GCM.seal(data, using: key, authenticating: Data(name.utf8)).combined else { throw ClientError.message("Не удалось зашифровать локальную копию.") }
        let path = url(name)
        try sealed.write(to: path, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
    }
}


/// Only the encryption key remains a routinely used Keychain item. Credentials
/// migrate lazily into the existing AES-GCM vault, never by enumerating legacy
/// accounts. A denial or corrupt ciphertext is an error, not a missing record.
public final class MigratingCredentialVault: Vault {
    private struct Record: Codable { let value: Data? }
    private let storage: Vault
    private let legacy: Vault
    public init(storage: Vault, legacy: Vault) { self.storage = storage; self.legacy = legacy }
    private func name(_ key: String) -> String { "credentials-v1:" + key }
    public func read(_ key: String) throws -> Data? {
        if let bytes = try storage.read(name(key)) { return try JSONDecoder().decode(Record.self, from: bytes).value }
        let value = try legacy.read(key)
        try write(value, key: key)
        return value
    }
    public func write(_ data: Data?, key: String) throws {
        // A durable encrypted tombstone prevents a logged-out session from
        // being resurrected from a retained legacy record on the next launch.
        try storage.write(JSONEncoder().encode(Record(value: data)), key: name(key))
    }
}
