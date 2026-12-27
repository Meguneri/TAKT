import Foundation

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
}
