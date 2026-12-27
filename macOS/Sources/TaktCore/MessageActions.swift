import Foundation

public extension Value {
    /// News feeds are read-only for publishing, but support reactions.
    var canReact:Bool {
        guard id > 0, self["current_role"].string != "restricted",
              !self["blocked_by_me"].flag, !self["blocked_me"].flag, !self["peer_deleted"].flag else { return false }
        return isFeed || !readOnly
    }
}

/// Keep the menu's last visible ID across asynchronous updates. An incoming
/// message must not be acknowledged by an older "Mark read" command.
public struct ChatReadAction:Sendable {
    public let chat:Int
    public let through:Int
    public let marksRead:Bool
    private let owner:Int
    private let admission:Int?
    private let floor:Int

    public init?(_ row:Value,owner:Int) {
        guard owner > 0, row.id > 0, !row.isSaved,
              row["last_message_id"].int > max(0,row["history_after"].int) else { return nil }
        chat = row.id
        through = row["last_message_id"].int
        marksRead = row["unread_count"].int > 0
        self.owner = owner
        admission = row.admission
        floor = row["history_after"].int
    }
    public func applies(to row:Value,owner:Int) -> Bool {
        guard self.owner == owner, chat == row.id, !row.isSaved,
              admission == row.admission, floor == row["history_after"].int else { return false }
        if marksRead { return row["last_message_id"].int >= through && row["unread_count"].int > 0 }
        return row["last_message_id"].int == through && row["unread_count"].int == 0
    }
}

public extension Workspace {
    func applyReadAction(_ action:ChatReadAction) async throws {
        let token = generation, key = action.chat
        guard phase != .ended, let room = chats.first(where:{ $0.id == key }),
              action.applies(to:room,owner:account.id) else { return }
        if action.marksRead {
            try await api.read(key,through:action.through)
        } else {
            try await api.send("chats/\(key)/unread",.post,[:])
        }
        guard generation == token, phase != .ended else { return }
        if let currentRoom = chats.first(where:{ $0.id == key }), room.sameAdmission(as:currentRoom) {
            if action.marksRead || selected == key {
                readMarks[key] = max(readMarks[key,default:0],action.through)
            } else { readMarks.removeValue(forKey:key) }
        }
        try await refresh()
    }
}
