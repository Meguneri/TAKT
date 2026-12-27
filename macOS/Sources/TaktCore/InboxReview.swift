/// The summary counts active items across all filters. A confirmation belongs
/// to one session and the exact cards the user saw before the state refresh.
public struct InboxReview:Sendable {
    public let owner:Int
    public let generation:Int
    public let active:[Value]
    public let replies:[Value]
    public let later:[Value]
    private let rooms:[Value]

    public init(owner:Int,generation:Int,items:[Value],rooms:[Value]) {
        self.owner = owner
        self.generation = generation
        self.rooms = rooms
        active = items.filter { $0["status"].string == "active" }
        replies = active.filter { $0.kind == "reply" }
        later = items.filter { $0["status"].string == "later" }
    }

    public func belongs(to owner:Int,generation:Int) -> Bool {
        owner > 0 && self.owner == owner && self.generation == generation
    }

    public struct Dismissal:Sendable {
        public let id:Int
        public let payload:Value
    }

    public func confirmed(in fresh:InboxReview) -> [Dismissal] {
        guard belongs(to:fresh.owner,generation:fresh.generation) else { return [] }
        var cards = Dictionary(active.map { ($0.id,$0) },uniquingKeysWith:{ first,_ in first })
        let original = Dictionary(rooms.map { ($0.id,$0) },uniquingKeysWith:{ first,_ in first })
        let current = Dictionary(fresh.rooms.map { ($0.id,$0) },uniquingKeysWith:{ first,_ in first })
        return fresh.active.compactMap { row in
            let chat = row["chat_id"].int, message = row["message_id"]
            // The notification avatar is signed anew on every /state.
            // Only the card's identity and reviewed content must match.
            guard row.id > 0, let reviewed = cards.removeValue(forKey:row.id),
                  ["chat_id","message_id","kind","body","remind_at","note"].allSatisfy({ reviewed[$0] == row[$0] }),
                  let room = current[chat], let previous = original[chat], room.sameAdmission(as:previous),
                  !message.present || message.int > max(0,room["history_after"].int) else { return nil }
            // The server can reuse an active card ID when a newer message arrives.
            return Dismissal(id:row.id,payload:["status":"done","expected_status":"active",
                                                "expected_message_id":message.present ? .integer(message.int) : .none])
        }
    }
}
