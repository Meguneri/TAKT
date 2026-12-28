import Foundation

/// Optional capabilities differ across older servers. Keep new fields when
/// merging a partial live event, without force casting the entire response.
public enum Value: Codable, Equatable, Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral,
                   ExpressibleByBooleanLiteral, ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral {
    case none, text(String), integer(Int), real(Double), bool(Bool), list([Value]), object([String: Value])

    public init(stringLiteral value: String) { self = .text(value) }
    public init(integerLiteral value: Int) { self = .integer(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(dictionaryLiteral elements: (String, Value)...) { self = .object(Dictionary(elements, uniquingKeysWith: { _, last in last })) }
    public init(arrayLiteral elements: Value...) { self = .list(elements) }

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .none }
        else if let s = try? c.decode(String.self) { self = .text(s) }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let i = try? c.decode(Int.self) { self = .integer(i) }
        else if let f = try? c.decode(Double.self) { self = .real(f) }
        else if let a = try? c.decode([Value].self) { self = .list(a) }
        else { self = .object(try c.decode([String: Value].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .none: try c.encodeNil()
        case .text(let s): try c.encode(s)
        case .integer(let i): try c.encode(i)
        case .real(let f): try c.encode(f)
        case .bool(let b): try c.encode(b)
        case .list(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    public var fields: [String: Value] { if case .object(let v) = self { return v }; return [:] }
    public var items: [Value] { if case .list(let v) = self { return v }; return [] }
    public var string: String {
        switch self {
        case .integer(let v): return String(v)
        case .text(let v): return v
        case .real(let v): return String(v)
        default: return ""
        }
    }
    public var int: Int { if case .integer(let v) = self { return v }; return Int(string) ?? 0 }
    public var flag: Bool { self == .bool(true) || self == .integer(1) || self == .text("1") }
    public var present: Bool { self != .none }
    public var id: Int { self["id"].int }
    public var kind: String { self["kind"].string }
    public var title: String { first("title", "display_name", "sender", "username", "label") }
    public var mine: Bool { self["mine"].flag }
    public var deleted: Bool { self["deleted"].flag || self["deleted_at"].present }
    public subscript(key: String) -> Value {
        get { fields[key] ?? .none }
        set { var o = fields; o[key] = newValue; self = .object(o) }
    }
    public func first(_ keys: String...) -> String {
        for k in keys where !self[k].string.isEmpty { return self[k].string }
        return ""
    }
    public func updated(_ changes: Value) -> Value {
        .object(fields.merging(changes.fields, uniquingKeysWith: { _, value in value }))
    }
    public func encoded() throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try e.encode(self)
    }
    public static func parse(_ bytes: Data) throws -> Value { try JSONDecoder().decode(Self.self, from: bytes) }
    public var attachments: [Value] {
        if !self["attachments"].items.isEmpty { return self["attachments"].items }
        return self["attachment"].present ? [self["attachment"]] : []
    }
    public var isSaved: Bool { self["saved"].flag || self["saved_owner_id"].int > 0 }
    public var isFeed: Bool { kind == "feed" || !self["feed_key"].string.isEmpty }
    public var readOnly: Bool { self["read_only"].flag || self["current_role"].string == "restricted" }
    public var writable: Bool { !isFeed && !readOnly && !self["blocked_by_me"].flag && !self["blocked_me"].flag && !self["peer_deleted"].flag }
}

public struct ServiceError: LocalizedError, Sendable {
    public let status: Int
    public let code: String
    public let detail: String
    public let retryAfter: Int
    public var errorDescription: String? { detail }
    public var transient: Bool { status == 429 || status == 408 || (500...599).contains(status) }
    public init(_ detail: String, status: Int = 0, code: String = "", retryAfter: Int = 0) {
        self.status = status
        self.code = code
        self.detail = detail
        self.retryAfter = retryAfter
    }
}

public extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var initial: String {
        guard let first = first(where: { $0.isLetter || $0.isNumber }) else { return "•" }
        return String(first).uppercased()
    }
    var nilIfEmpty: String? { isEmpty ? nil : self }
    static var newID: String { UUID().uuidString.lowercased() }
    // Rows, the day separator, delivery stamps and the time ruler all parse
    // the same wire format. These immutable styles are safe on any executor.
    private static let seconds = Date.ISO8601FormatStyle()
    private static let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds:true)
    var taktDate: Date? {
        guard !isEmpty else { return nil }
        return try? (utf8.contains(46) ? Self.fractional : Self.seconds).parse(self)
    }
}
