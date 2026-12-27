import Foundation

/// The label and the subsequent command must refer to the same private
/// copy. Never resolve an old removal intent to a newer copy on another device.
public struct SavedMessageAction:Equatable,Sendable {
    let owner:Int
    let source:Int
    public let copyID:Int?
    public var removes:Bool { copyID != nil }

    init?(owner:Int,source:Int,response:Value) {
        guard owner > 0, source > 0, let value = response.fields["copy_id"] else { return nil }
        self.owner = owner
        self.source = source
        switch value {
        case .none: copyID = nil
        case .integer(let id) where id > 0: copyID = id
        default: return nil
        }
    }
    public func matches(owner:Int,source:Int) -> Bool { owner == self.owner && source == self.source }
}

public extension TaktAPI {
    func savedAction(_ source:Int,owner:Int) async throws -> SavedMessageAction {
        guard source > 0, owner > 0, ownerID == owner else { throw CancellationError() }
        let response = try await send("messages/\(source)/saved")
        guard let action = SavedMessageAction(owner:owner,source:source,response:response) else {
            throw ServiceError(ui("Не удалось завершить действие. Попробуйте ещё раз."))
        }
        return action
    }

    func removeSaved(_ displayed:SavedMessageAction) async throws {
        guard ownerID == displayed.owner, let copy = displayed.copyID else { throw CancellationError() }
        try await send("messages/\(displayed.source)/saved",.delete,query:["copy_id":String(copy)])
    }
}
