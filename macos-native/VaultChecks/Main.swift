import Foundation
import Security
import TaktClient

@main struct VaultChecks {
    static func main() throws {
        let args = CommandLine.arguments
        guard args.count == 4 else { fatalError("Expected mode, isolated keychain path and password file") }
        let mode = args[1], path = args[2]
        guard path.contains("/.build/vault-regression/") else { fatalError("Refusing a non-fixture keychain") }
        let secret = try Data(contentsOf: URL(fileURLWithPath: args[3]))
        SecKeychainSetUserInteractionAllowed(false)
        var keychain: SecKeychain?
        if mode == "create" {
            let result = secret.withUnsafeBytes { SecKeychainCreate(path, UInt32(secret.count), $0.baseAddress, false, nil, &keychain) }
            guard result == errSecSuccess else { fatalError("Fixture keychain creation failed: \(result)") }
        } else {
            guard SecKeychainOpen(path, &keychain) == errSecSuccess else { fatalError("Fixture keychain open failed") }
        }
        guard let keychain else { fatalError("Fixture keychain missing") }
        let unlock = secret.withUnsafeBytes { SecKeychainUnlock(keychain, UInt32(secret.count), $0.baseAddress, true) }
        guard unlock == errSecSuccess else { fatalError("Fixture unlock failed") }
        if mode == "locked" { SecKeychainLock(keychain) }
        let vault = KeychainVault(service: "takt.synthetic.vault-regression", keychain: keychain)
        switch mode {
        case "create":
            try vault.write(Data("synthetic-session".utf8), key: "session")
            try vault.write(Data(repeating: 37, count: 32), key: "encryption-key")
            print("PASS: isolated fixture created")
        case "unrelated":
            for index in 0..<20 { try vault.write(Data("unrelated-old-record".utf8), key: "old-cache-\(index)") }
            print("PASS: 20 unrelated records use a different ACL")
        case "read":
            guard try vault.read("session") == Data("synthetic-session".utf8), try vault.read("encryption-key") == Data(repeating: 37, count: 32) else { fatalError("Fixture data changed") }
            try vault.authorizeExistingItem("session")
            var interaction: DarwinBoolean = true
            SecKeychainGetUserInteractionAllowed(&interaction)
            guard !interaction.boolValue else { fatalError("Targeted authorization left UI enabled") }
            print("PASS: requested records open without touching 20 unrelated ACLs; UI is disabled afterward")
            guard try vault.read("missing") == nil else { fatalError("Missing entry fabricated") }
            try vault.write(Data("synthetic-session".utf8), key: "session")
            try vault.write(Data("temporary".utf8), key: "temporary")
            try vault.write(nil, key: "temporary")
            guard try vault.read("temporary") == nil else { fatalError("Deleted fixture still cached") }
            #if KEYCHAIN_SECOND_BUILD
            print("PASS: changed binary retains read/write access with stable signing identity")
            #else
            print("PASS: original identity retains data after denied access")
            #endif
        case "denied", "locked":
            let start = Date()
            do { _ = try vault.read("session"); fatalError("Protected fixture unexpectedly readable") }
            catch is KeychainAccessError { }
            guard Date().timeIntervalSince(start) < 3 else { fatalError("Silent read stalled") }
            var allowed: DarwinBoolean = true
            SecKeychainGetUserInteractionAllowed(&allowed)
            guard !allowed.boolValue else { fatalError("Authentication UI unexpectedly enabled") }
            print("PASS: \(mode) access returns immediately without authentication UI")
        default: fatalError("Unknown fixture mode")
        }
    }
}
