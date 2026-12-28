import Foundation

/// Logical points, matching the macOS breakpoints and drag limits of the
/// desktop client. Keep the preferred width intact when the window shrinks.
public struct DesktopSplit:Sendable {
    public let rail,initial,maximum:CGFloat
    public init(size:CGSize) {
        let wide = size.width >= 1800 && size.height >= 900
        let narrow = size.width <= 1180
        rail = wide ? 100 : 88
        initial = wide ? min(420,max(340,size.width*0.165)) : (narrow ? 268 : 304)
        let minimumChat:CGFloat = wide ? 720 : (narrow ? 400 : 500)
        maximum = max(240,min(560,(size.width-rail-minimumChat).rounded(.down)))
    }
    public func width(preferred:CGFloat?) -> CGFloat {
        min(maximum,max(240,preferred ?? initial)).rounded()
    }
}

/// Geometry changes each frame. Publish only transitions that affect the
/// visible marks, read receipts, page boundaries or the jump-to-latest button.
public struct MessageViewport:Equatable,Sendable {
    public private(set) var visible = Set<Int>()
    public private(set) var through = 0
    public private(set) var nearTail = false
    public private(set) var marker:PageMarker?

    /// ScrollViewProxy aligns the same relative point of a row and the viewport.
    /// Leave the first row out as it can lose its day header on prepend.
    public struct PageMarker:Equatable,Sendable {
        public let row:Int
        public let y:CGFloat

        init?(id:Int,top:CGFloat,bottom:CGFloat,height:CGFloat) {
            guard height.isFinite, height > 0, top.isFinite, bottom.isFinite, bottom > top else { return nil }
            let free = height-(bottom-top)
            let ratio = free == 0 && top == 0 ? 0.5 : top/free
            guard ratio.isFinite, (0...1).contains(ratio) else { return nil }
            row = id
            y = ratio
        }
    }

    public init() {}
    public init(id:Int,top:CGFloat,bottom:CGFloat,height:CGFloat,prependingTo first:Int? = nil) {
        if id == -1 { nearTail = top < height+38; return }
        guard id > 0, bottom >= 8, top < height-8 else { return }
        visible.insert(id)
        if bottom <= height+2 { through = id }
        if let first, id > first { marker = PageMarker(id:id,top:top,bottom:bottom,height:height) }
    }
    public mutating func merge(_ other:Self) {
        visible.formUnion(other.visible)
        through = max(through,other.through)
        nearTail = nearTail || other.nearTail
        if let next = other.marker, next.row < (marker?.row ?? .max) { marker = next }
    }

    /// A quote or time mark tapped during a fetch wins over its scroll anchor.
    /// Only restore the old top row when the reader has stayed there.
    public enum PageLanding:Equatable,Sendable {
        case keep, requested, anchor(Int)
        public init(previousTop:Int?,visible:Set<Int>,target:Int?) {
            if target != nil { self = .requested }
            else if let previousTop, previousTop == visible.min() { self = .anchor(previousTop) }
            else { self = .keep }
        }
    }

    public static func followQueue(from previous:[String],to next:[String],busy:Bool,target:Int?,newer:Int?) -> Bool {
        guard !busy, target == nil, newer == nil, !next.isEmpty else { return false }
        let known = Set(previous)
        return next.contains { !known.contains($0) }
    }
}

/// Index a single immutable history snapshot without allocating the entire
/// enumerated tuple array on every SwiftUI update.
public struct TimelineRows:RandomAccessCollection,Sendable {
    private let rows:[Value]
    public init(_ rows:[Value]) { self.rows = rows }
    public var startIndex:Int { rows.startIndex }
    public var endIndex:Int { rows.endIndex }
    public subscript(index:Int) -> (offset:Int,element:Value) { (index,rows[index]) }
}

/// Derive the day separator and portrait from the same snapshot and local date.
public struct MessageLayout:Sendable {
    public let date:Date?
    public let startsDay:Bool
    public let showsPortrait:Bool

    public init(row:Value,previous:Value?,calendar:Calendar = .current) {
        let current = row["created_at"].string
        let prior = previous?["created_at"].string ?? ""
        let created = current.taktDate
        date = created
        let before = prior.taktDate
        startsDay = previous == nil || (created.map { !calendar.isDate($0,inSameDayAs:before ?? .distantPast) } ?? false)
        guard let previous, !startsDay, row["sender_id"].int > 0, row["sender_id"] == previous["sender_id"],
              row.kind != "system", previous.kind != "system", !row.deleted, !previous.deleted else {
            showsPortrait = true
            return
        }
        if let created, let before { showsPortrait = created.timeIntervalSince(before) > 300 }
        else { showsPortrait = !current.isEmpty || !prior.isEmpty }
    }

    public static func pendingPortrait(_ item:Outgoing,previous:Outgoing?,last:Value?,calendar:Calendar = .current) -> Bool {
        let before:Date
        if let previous {
            guard previous.owner == item.owner, previous.chat == item.chat,
                  previous.admission == item.admission else { return true }
            before = previous.created
        } else {
            guard let last, last["chat_id"].int == item.chat, last["sender_id"].int == item.owner,
                  !last.deleted, last.kind != "system", let date = last["created_at"].string.taktDate else { return true }
            before = date
        }
        return !calendar.isDate(item.created,inSameDayAs:before) || item.created.timeIntervalSince(before) > 300
    }

    public static func compactQuote(_ preview:MessageExcerpt,in chat:Value) -> Bool {
        chat.kind == "direct" && !chat.isSaved && !chat.isFeed && preview.host == nil
    }

    public static func inlineStamp(_ row:Value,in chat:Value) -> Bool {
        guard (chat.kind == "direct" || chat.kind == "group"), !chat.isFeed, !row.deleted,
              row.attachments.isEmpty, !row["media"].present, !row["forward"].present,
              !row["reply"].present, row["reply_to_id"].int == 0, row["transcript"].string.isEmpty else { return false }
        let body = row["body"].string
        return !body.isEmpty && body.utf16.count <= 72 && !body.contains(where:\.isNewline) && !body.contains("://")
    }

    public static func showsTimeMarks(window:CGSize,conversationWidth:CGFloat) -> Bool {
        window.width >= 1100 && window.height >= 570 && conversationWidth >= 660
    }

    public struct TimeMark:Identifiable,Sendable {
        public let id:Int
        public let date:Date
        public let mine:Bool
        public let length:CGFloat
    }

    /// Only sample the loaded slice. A mark never stores a message or its text.
    public static func timeMarks(_ rows:[Value],in chat:Value,height:CGFloat) -> [TimeMark] {
        guard chat.id > 0, !chat.isFeed, rows.count >= 4, height >= 156 else { return [] }
        let count = min(rows.count,Int(min(11,(height-108)/18)))
        guard count >= 2 else { return [] }
        var points:[TimeMark] = []
        for k in 0..<count {
            let index = Int((Double(k * (rows.count-1))/Double(count-1)).rounded())
            let row = rows[index]
            guard row.id > 0, row["chat_id"].int == chat.id, !row.deleted,
                  !row["pending"].flag, !row["failed"].flag, !row["provisional"].flag,
                  let date = row["created_at"].string.taktDate else { continue }
            let width = row.attachments.isEmpty && !row["media"].present
                ? 10 + (row["body"].string.utf16.prefix(66).count+1)/3 : 32
            points.append(TimeMark(id:row.id,date:date,mine:row.mine,length:CGFloat(width)))
        }
        return points.count > 1 ? points : []
    }
}
