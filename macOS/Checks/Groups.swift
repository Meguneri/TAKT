import Foundation
import TaktCore

#if DEBUG
extension Contract {
    static func groups(owner:TaktAPI, member:TaktAPI, peer:Int, username:String) async throws {
        let group = try await owner.newChat(title:"Приватность группы",usernames:[username],group:true)
        let root = "chats/\(group.id)"
        let user = root+"/members/\(peer)"
        let first = try await member.history(group.id)["chat"]
        try require(group.id > 0 && first.admission != nil && first.writable,"Group initial rights")
        let text = Outgoing(owner:peer,chat:group.id,draft:Draft("До выхода")).bound(to:first)
        let post = try await member.sendMessage(text)
        try require(post.id > 0,"First group post")
        try await owner.send(user,.patch,["role":"restricted"])
        let guarded = try await member.history(group.id)["chat"]
        try require(guarded.readOnly && !guarded.writable,"Restricted group")
        do {
            _ = try await member.sendMessage(Outgoing(owner:peer,chat:group.id,draft:Draft("Нет прав")).bound(to:first))
            throw ServiceError("Restricted group accepted a post")
        } catch let error as ServiceError where error.status == 403 {}
        try await owner.send(user,.delete)
        try await owner.send(root+"/group-policy",.patch,["approval_required":true,"history":"from_join"])
        try await owner.send(root+"/members",.post,["username":.text(username)])
        let latest = try await member.history(group.id)
        let current = latest["chat"]
        try require(!first.sameAdmission(as:current) && current["history_after"].int >= post.id && current.writable,"New admission scope")
        try require(!latest["messages"].items.contains(where:{$0.id == post.id}),"History floor")
        do {
            try await member.draft(group.id,Draft("Старый черновик"),admission:first.admission)
            throw ServiceError("Old draft leaked")
        } catch let error as ServiceError where error.status == 409 && error.code == "CHAT_MEMBERSHIP_CHANGED" {}
        let valid = Outgoing(owner:peer,chat:group.id,draft:Draft("После возвращения")).bound(to:current)
        try require(try await member.sendMessage(valid).id > 0,"New admission can publish")
        let moved = try await owner.send(root+"/transfer",.post,["user_id":.integer(peer)])
        try require(moved["group_policy"]["owner_id"].int == peer && moved["current_role"] == "admin","Group owner")
        print("Group roles, stale draft refusal, history floor and ownership OK")
    }
}
#endif
