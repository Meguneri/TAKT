/// A loaded portrait is tied to both the displayed user and the signed-in
/// session. A letter, a remote URL or another user's path is not a photo.
public struct AvatarRequest:Hashable,Sendable,Identifiable {
    public let owner:Int
    public let generation:Int
    public let path:String
    public let version:String
    public let key:String
    public var id:Self { self }

    public init?(_ person:Value,owner:Int,generation:Int) {
        guard owner > 0, person.id > 0, person.id == person.authorID, !person["peer_deleted"].flag,
              let avatar = person.avatarPath else { return nil }
        self.owner = owner
        self.generation = generation
        path = avatar.path
        version = avatar.version
        key = avatar.key
    }
}

public extension Value {
    func directContact(in rooms:[Value]) -> Value? {
        guard id > 0 else { return nil }
        return rooms.first { $0.kind == "direct" && !$0.isSaved && $0["peer_user_id"].int == id
            && !$0["trashed_at"].present && !$0["removed_at"].present }
    }

    /// A profile opened from a group points to that group's materials even
    /// when the sender also has a personal chat. Never treat a user ID as a room.
    func sharedRoom(owner:Int,rooms:[Value]) -> Value? {
        guard owner > 0, id > 0, id != owner else { return nil }
        let source = self["chat_id"].int
        guard source > 0 else { return directContact(in:rooms) }
        guard let room = rooms.first(where:{ $0.id == source }),
              !room.isSaved, !room.isFeed, !room["trashed_at"].present, !room["removed_at"].present,
              room.kind == "group" || (room.kind == "direct" && room["peer_user_id"].int == id) else { return nil }
        return room
    }
}
