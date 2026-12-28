import Foundation

/// The endpoint returns the most recent page, in descending registration ID.
/// A first read establishes the baseline, including when the list is empty.
public struct RegistrationUpdates:Sendable {
    private var newest:Int?
    public private(set) var sample:[Value] = []
    public private(set) var count = ""
    public init() {}

    @discardableResult public mutating func observe(_ result:Value, viewing:Bool) -> Bool {
        let entries = result["items"].items
        let current = entries.first?.id ?? 0
        let previous = newest
        guard current >= (previous ?? 0) else { return false }
        newest = current
        let arrived = previous.map { current > $0 } ?? false
        if viewing {
            sample = []
            count = ""
        } else if arrived, let previous {
            let fresh = entries.prefix { $0.id > previous }
            sample = Array(fresh.prefix(3))
            count = String(fresh.count) + (result["more"].flag && fresh.count == entries.count ? "+" : "")
        }
        return arrived
    }
}

/// A support ticket and a message report can have the same numeric ID.
public struct AdminEdit:Equatable,Sendable {
    private let original:String
    public var status:String
    public var note = ""
    public var answer = ""
    public init(_ row:Value) {
        original = row["status"].string
        status = original
    }
    /// Editing a note must not inadvertently revert another admin's status.
    public func refreshed(_ row:Value) -> Self {
        guard original != row["status"].string else { return self }
        var next = AdminEdit(row)
        if status != original && !row["reply"].present { next.status = status }
        next.note = note
        next.answer = answer
        return next
    }
    public static func key(_ row:Value) -> String { "\(row["source"].string)/\(row.id)" }
    public func changed(_ row:Value) -> Bool { status != row["status"].string || !note.trimmed.isEmpty }
    public func hasDraft(_ row:Value) -> Bool { changed(row) || !answer.isEmpty }
}

/// The public reply has its own confirmation and never serializes the private
/// note. An older queue that lacks the reply field cannot accept this action.
public struct SupportReply:Sendable {
    public let id:Int
    public let text:String
    let previous:String

    public init(row:Value, edit:AdminEdit, security:Value) throws {
        guard security["admin"].flag, security["support_replies"].flag,
              row["source"].string == "support", row.id > 0 else {
            throw ServiceError(ui("Требуются права администратора"),status:403)
        }
        guard row.fields.keys.contains("reply"), !row["reply"].present,
              ["open","in_progress","done"].contains(row["status"].string) else {
            throw ServiceError(ui("Обновите список обращений"),status:409)
        }
        guard !edit.changed(row) else { throw ServiceError(ui("Сначала сохраните заметку или статус")) }
        let answer = edit.answer.trimmed
        guard (1...1500).contains(answer.unicodeScalars.count) else {
            throw ServiceError(ui("Введите ответ длиной до 1500 символов"))
        }
        id = row.id
        previous = row["status"].string
        text = answer
    }
    // A v47 server ignores new fields on the status endpoint. A dedicated
    // action cannot inadvertently close a ticket when the server rolls back.
    var path:String { "admin/queue/support/\(id)/reply" }
    var payload:Value { ["previous":.text(previous),"status":"done","reply":.text(text)] }
    func accepts(_ result:Value) -> Bool { result["ok"].flag && result["reply_sent"].flag }
}

/// Use the server offset even if newer submissions have shifted page boundaries.
public struct SupportHistory:Sendable {
    public private(set) var entries:[Value] = []
    public private(set) var offset = 0
    public private(set) var more = false
    public init() {}

    public mutating func receive(_ page:Value) {
        let batch = page["items"].items
        offset += batch.count
        var seen = Set(entries.map(\.id))
        for item in batch where item.id > 0 && seen.insert(item.id).inserted {
            entries.append(item)
        }
        more = !batch.isEmpty && page["more"].flag
    }
}

public struct AdminReview:Sendable {
    public enum Action:String,Sendable,CaseIterable {
        case dismiss
        case remove = "remove_message"
    }
    public let id:Int
    public let action:Action
    public init(_ action:Action, row:Value, edit:AdminEdit, security:Value) throws {
        guard security["admin"].flag, security["service_moderator"].flag,
              row["source"].string == "message", row.id > 0 else {
            throw ServiceError(ui("Требуются права администратора"),status:403)
        }
        guard ["open","in_progress"].contains(row["status"].string) else {
            throw ServiceError(ui("Жалоба уже рассмотрена"),status:409)
        }
        guard !edit.changed(row) else { throw ServiceError(ui("Сначала сохраните заметку или статус")) }
        self.id = row.id
        self.action = action
    }
    var path:String { "reports/\(id)" }
    var payload:Value { ["action":.text(action.rawValue)] }
    func accepts(_ result:Value) -> Bool {
        result["ok"].flag && result["report_id"].int == id &&
            result["status"].string == (action == .dismiss ? "dismissed" : "actioned")
    }
}

public extension TaktAPI {
    func replyToSupport(_ decision:SupportReply) async throws {
        let result = try await send(decision.path,.post,decision.payload)
        guard decision.accepts(result) else { throw ServiceError(ui("Сервер не подтвердил ответ")) }
    }
    @discardableResult func review(_ decision:AdminReview) async throws -> Value {
        let result = try await send(decision.path,.patch,decision.payload)
        guard decision.accepts(result) else { throw ServiceError(ui("Сервер не подтвердил решение")) }
        return result
    }
}
