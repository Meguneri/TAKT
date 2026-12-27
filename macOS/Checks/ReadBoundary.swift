import Foundation
import TaktCore

#if DEBUG
extension Contract {
    @MainActor static func checkReadBoundary(_ workspace:Workspace,sender:TaktAPI,chat:Int) async throws {
        let viewer = workspace.account.id, initial = workspace.selected, author = await sender.ownerID
        let first = try await sender.sendMessage(Outgoing(owner:author,chat:chat,draft:Draft("До открытия меню")))
        try await workspace.refresh()
        guard let row = workspace.chats.first(where:{ $0.id == chat }),
              let action = ChatReadAction(row,owner:viewer), action.marksRead, action.through == first.id else {
            throw ServiceError("Missing mark-read action")
        }
        let second = try await sender.sendMessage(Outgoing(owner:author,chat:chat,draft:Draft("Пока меню открыто")))
        try await workspace.refresh()
        try await workspace.applyReadAction(action)
        let remaining = try await workspace.api.state()["chats"].items.first(where:{ $0.id == chat })
        try require(remaining?["unread_count"].int == 1 && remaining?["last_message_id"].int == second.id,
                    "A newer message must remain unread")
        try require(workspace.selected == initial,"Marking read must not navigate")
        let messages = try await sender.history(chat)["messages"].items
        try require(messages.first(where:{ $0.id == first.id })?["read_at"].present == true &&
                    messages.first(where:{ $0.id == second.id })?["read_at"].present == false,
                    "Read receipts must stop at the visible message")
        print("Menu read boundary and later unread message OK")
    }
}
#endif
