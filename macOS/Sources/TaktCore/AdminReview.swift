import Foundation

/// A support ticket and a message report can have the same numeric ID.
public struct AdminEdit:Equatable,Sendable {
    public var status:String
    public var note = ""
    public init(_ row:Value) { status = row["status"].string }
    public static func key(_ row:Value) -> String { "\(row["source"].string)/\(row.id)" }
    public func changed(_ row:Value) -> Bool { status != row["status"].string || !note.trimmed.isEmpty }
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
    @discardableResult func review(_ decision:AdminReview) async throws -> Value {
        let result = try await send(decision.path,.patch,decision.payload)
        guard decision.accepts(result) else { throw ServiceError(ui("Сервер не подтвердил решение")) }
        return result
    }
}
