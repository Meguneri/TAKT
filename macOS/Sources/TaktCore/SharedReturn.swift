import Foundation

/// A one-session bookmark. Store the filters and visible range, never message
/// bodies, URLs, thumbnails or a previous response that may since be revoked.
public struct SharedReturn:Equatable,Sendable {
    public let kind:String
    public let query:String
    public let message:Int
    public var chat:Int { origin.chat }
    private let origin:MediaOrigin
    private let generation:Int
    private let role:String
    private let writable:Bool
    private let first:Int
    private let last:Int

    public init?(item:SearchItem,kind:String,query:String,rows:[SearchItem],owner:Int,generation:Int,rooms:[Value]) {
        let origin = item.origin
        guard ["media","photos","videos","gifs","stickers","files","links"].contains(kind),
              origin.visible(owner:owner,rooms:rooms),
              let room = rooms.first(where:{ $0.id == origin.chat }), Self.available(room),
              !item.row.deleted, rows.contains(where:{ $0.origin == origin }),
              let first = rows.first?.row.id, let last = rows.last?.row.id,
              first < 9_007_199_254_740_991, first >= item.row.id, item.row.id >= last, last > 0 else { return nil }
        self.kind = kind
        self.query = query
        self.origin = origin
        self.generation = generation
        self.first = first
        self.last = last
        message = item.row.id
        role = room["current_role"].string
        writable = room.writable
    }

    private static func available(_ room:Value) -> Bool {
        !room["removed_at"].present && !room["trashed_at"].present && !room["peer_deleted"].flag
    }

    public func visible(owner:Int,generation:Int,selected:Int,rooms:[Value],history:[Value],loading:Bool = false) -> Bool {
        guard self.generation == generation, selected == chat,
              origin.visible(owner:owner,rooms:rooms), let room = rooms.first(where:{ $0.id == chat }),
              Self.available(room), room["current_role"].string == role, room.writable == writable else { return false }
        guard let row = history.first(where:{ $0.id == message }) else { return loading }
        return row["chat_id"].int == chat && !row.deleted
    }

    /// Replay the loaded slice in descending order. New arrivals must not
    /// displace the anchor, and a later "Load more" must not skip any rows.
    @MainActor public func reload(fetch:(Int) async throws -> Value) async throws -> (rows:[Value],before:Int)? {
        var cursor = first+1
        var rows = [Value]()
        var seen = Set<Int>()
        while cursor > last {
            try Task.checkCancellation()
            let result = try await fetch(cursor)
            try Task.checkCancellation()
            let next = try SearchPreview.nextCursor(result,previous:cursor)
            var crossedEnd = false
            for row in result["messages"].items {
                guard row.id > 0, row.id < cursor, !row.deleted,
                      row["chat_id"].int == 0 || row["chat_id"].int == chat else { continue }
                if row.id < last { crossedEnd = true; continue }
                if seen.insert(row.id).inserted { rows.append(row) }
            }
            cursor = crossedEnd ? last : next
        }
        guard seen.contains(message) else { return nil }
        return (rows,cursor)
    }
}
