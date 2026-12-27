import Foundation

public extension Value {
    // Even a group with full history may represent a new admission.
    var admission:Int? { kind == "group" ? self["events_after"].int : nil }
    var pendingGroupRequests:Int {
        guard kind == "group", !isSaved, !isFeed, self["current_role"].string == "admin" else { return 0 }
        return max(0,self["pending_requests"].int)
    }
    func sameAdmission(as other:Value) -> Bool {
        id > 0 && id == other.id && admission == other.admission
            && self["history_after"].int == other["history_after"].int
    }
    func accepts(_ reply:Int,from epoch:Int?) -> Bool {
        (admission ?? 0) == (epoch ?? 0) && (reply == 0 || reply > self["history_after"].int)
    }
}

public extension Outgoing {
    func visible(in chat:Value) -> Bool {
        self.chat == chat.id && chat.accepts(draft.replyingTo,from:admission)
    }
    func bound(to chat:Value) -> Outgoing {
        var item = self
        item.admission = chat.admission
        return item
    }
}

public extension LocalDraft {
    func visible(in chat:Value) -> Bool { chat.accepts(text.replyingTo,from:admission) }
}

extension Workspace {
    func maySend(_ item:Outgoing) -> Bool {
        guard let channel = chats.first(where:{$0.id == item.chat}) else { return false }
        return item.owner == account.id && channel.writable && item.visible(in:channel)
    }
    func maySyncDraft(_ key:Int, _ draft:LocalDraft) -> Bool {
        guard let channel = chats.first(where:{$0.id == key}) else { return false }
        return channel.writable && draft.visible(in:channel)
    }
}
