import Foundation
import TaktCore

#if DEBUG
extension Contract {
    static func checkAdminActions(admin:TaktAPI,user:TaktAPI,chat:Int) async throws {
        let owner = try await admin.state()["current_user"].id
        let rights = try await admin.send("account/security")
        for action in AdminReview.Action.allCases {
            let message = try await admin.sendMessage(Outgoing(owner:owner,chat:chat,draft:Draft("Тест обращения")))
            let initial = try await user.history(chat)["messages"].items.first { $0.id == message.id }
            try require(initial?["body"].string == "Тест обращения","Report target visible before review")
            let report = try await user.send("messages/\(message.id)/reports",.post,["reason":"other"])
            let id = report["report_id"].int
            try require(id > 0 && report["status"].string == "open","Report submitted")
            let workflow:Value = ["previous":"open","status":"in_progress","note":"Private fixture note"]
            try await admin.send("admin/queue/message/\(id)",.patch,workflow)
            let query = ["kind":"message","status":"in_progress"]
            let items = try await admin.send("admin/queue",query:query)["items"].items
            guard let row = items.first(where:{ $0.id == id }) else { throw ServiceError("Reported item missing") }
            let review = try AdminReview(action,row:row,edit:AdminEdit(row),security:rights)
            let result = try await admin.review(review)
            let own = try await user.send("reports")["reports"].items.first { $0.id == id }
            try require(own?["status"] == result["status"] && own?["note"].present == false,"Public report resolution")
            let log = try await admin.send("admin/log",query:["source":"message","case_id":String(id)])["items"].items
            try require(log.contains { $0["action"].string == action.rawValue } &&
                log.contains { $0["note"].string == "Private fixture note" },"Moderation and private notes")
            let copy = try await user.history(chat)["messages"].items.first { $0.id == message.id }
            // The history endpoint omits removed messages. Live events can carry tombstones.
            if action == .remove {
                try require(copy == nil,"Removed message excluded from history")
            } else {
                try require(copy?.deleted == false && copy?["body"] == initial?["body"],"Dismissal preserves original message")
            }
            do {
                try await admin.review(review)
                throw ServiceError("A stale report decision was accepted")
            } catch let issue as ServiceError where issue.status == 409 {}
        }
        print("Admin report decisions, notes and stale actions OK")
    }
}
#endif
