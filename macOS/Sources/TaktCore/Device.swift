import Foundation

public struct SignInReturn: Sendable {
    public let path: String
    public let host: String
    public var target: String { "http://" + host + path }
    public init(port: UInt16) {
        host = "127.0.0.1:\(port)"
        var generator = SystemRandomNumberGenerator()
        path = "/takt/" + (0..<24).map { _ in String(format:"%02x",UInt8.random(in:0...255,using:&generator)) }.joined()
    }
    public enum Reply: Equatable, Sendable { case page, complete(String), reject }
    public func check(_ header: String) -> Reply {
        guard header.utf8.count <= 16384, header.hasSuffix("\r\n\r\n") else { return .reject }
        let lines = header.components(separatedBy:"\r\n")
        func values(_ key: String) -> [String] {
            lines.dropFirst().compactMap { line -> String? in
                guard let colon = line.firstIndex(of:":"), line[..<colon].lowercased() == key else { return nil }
                return String(line[line.index(after:colon)...]).trimmed
            }
        }
        guard values("host") == [host], let request = lines.first else { return .reject }
        if request == "GET \(path) HTTP/1.1" { return .page }
        let prefix = "POST \(path)/", suffix = " HTTP/1.1"
        guard values("origin") == ["http://" + host], request.hasPrefix(prefix),request.hasSuffix(suffix) else { return .reject }
        let proof = String(request.dropFirst(prefix.count).dropLast(suffix.count))
        guard proof == "cancel" || (proof.count == 32 &&
            proof.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })) else { return .reject }
        return .complete(proof)
    }
}

public enum AccessMode: String, CaseIterable, Identifiable {
    case login, register, recover
    public var id: String { rawValue }
}
public struct AccessForm: Sendable {
    public var username = ""
    public var name = ""
    public var password = ""
    public var recovery = ""
    public var otp = ""
    public private(set) var requiresOTP = false
    public var acceptRisk = false
    public var grant: Value = .none
    public init() {}
    public mutating func useGrant(_ next: Value) {
        grant = next
        requiresOTP = false
        otp = ""
    }
    public mutating func requestOTP() {
        // OTP_REQUIRED rolls back ticket consumption. Retry that same
        // authentication method and replace only the one-time code.
        requiresOTP = true
        otp = ""
    }
    public func endpoint(_ mode: AccessMode) -> String {
        mode == .login && grant.present ? "identity" : mode.rawValue
    }
    public func payload(_ mode: AccessMode) -> Value {
        var result: Value = ["username":.text(username.trimmed), "password":.text(password)]
        if mode == .recover {
            result = ["username":.text(username.trimmed),"new_password":.text(password),"recovery_code":.text(recovery.trimmed)]
        } else if mode == .register {
            result["display_name"] = .text(name.trimmed)
            result["source"] = "macos"
            if grant.present { result = result.updated(grant) }
        } else if grant.present { result = grant }
        if !otp.isEmpty { result["otp"] = .text(otp.trimmed) }
        if acceptRisk { result["accept_risk"] = true }
        return result
    }
}

public extension NotificationPolicy {
    static func foreground(active:Bool, hidden:Bool, visible:Bool, minimized:Bool) -> Bool {
        active && !hidden && visible && !minimized
    }
    static func shouldPresent(_ identifier:String, recipient:Int?, chat:Int?, account:Int?,
                              signingIn:Bool, enabled:Bool, foreground:Bool) -> Bool {
        if acceptsTest(identifier,account:account,signingIn:signingIn,enabled:enabled) { return true }
        return enabled && !foreground && (chat ?? 0) > 0 &&
            acceptsRecipient(recipient ?? 0,account:account,signingIn:signingIn)
    }
    static func acceptsRecipient(_ recipient:Int, account:Int?, signingIn:Bool) -> Bool {
        !signingIn && recipient > 0 && recipient == account
    }
    static func testIdentifier(for account:Int) -> String { "takt-notification-test-\(account)" }
    static func acceptsTest(_ identifier:String, account:Int?, signingIn:Bool, enabled:Bool) -> Bool {
        guard let account, account > 0, enabled, !signingIn else { return false }
        return identifier == testIdentifier(for:account)
    }
}

public extension TaktAPI {
    func authorize(_ mode: AccessMode, form: AccessForm) async throws -> Value {
        try await send("auth/" + form.endpoint(mode),.post,form.payload(mode))
        let identity = try await send("session")
        guard identity["authenticated"].flag, identity["user"].id > 0 else { throw ServiceError(ui("Вход не подтверждён")) }
        return identity
    }
    func identity(_ action: String, fields: Value = [:]) async throws -> Value {
        try await send("account/identity",.post,fields.updated(["action":.text(action)]))
    }
    func newChat(title: String = "", usernames: [String], group: Bool) async throws -> Value {
        let people = usernames.map { Value.text(String($0.trimmed.drop(while:{ $0 == "@" }))) }
        return try await send("chats",.post,["kind":.text(group ? "group" : "direct"),
                                             "usernames":.list(people),"title":.text(title.trimmed)])["chat"]
    }
}
