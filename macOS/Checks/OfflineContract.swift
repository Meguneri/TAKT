#if DEBUG
import Foundation
import TaktCore

// Smoke checks for Command Line Tools installations without XCTest. Exercise
// public APIs with synthetic messages and an in-memory snapshot only.
extension Contract {
    static func checkOffline() throws {
        try checkQuotes()
        try checkHistory()
        try checkOutbox()
    }

    private static func checkQuotes() throws {
        let themes = Palette.themes, colors = Palette.colors
        try require(!themes.isEmpty && !colors.isEmpty, "Empty palette catalog")
        for (theme, _) in themes {
            for (color, _, _) in colors {
                let palette = Palette.make(theme, choice:color, custom:nil)
                try require(palette.quote(false) != palette.quote(true), "Reply sides indistinguishable in \(theme)/\(color)")
                for mine in [false, true] {
                    let surface = palette.swatch(mine), quote = palette.quote(mine)
                    try require(surface.contrast(with:quote) >= 1.25 && quote.contrast(with:quote.foreground) >= 4.5 &&
                                quote.contrast(with:quote.quoteRule) >= 3, "Reply contrast in \(theme)/\(color)")
                }
            }
        }
    }

    private static func checkHistory() throws {
        let first:Value = ["chat_id":7, "id":11, "sender_id":3, "body":"Привет", "created_at":"2026-10-10T23:58:00Z"]
        let second = first.updated(["id":12, "body":"На связи?", "created_at":"2026-10-10T23:59:00Z"])
        let nextDay = second.updated(["id":13, "created_at":"2026-10-11T00:00:00Z"])
        var utc = Calendar(identifier:.gregorian)
        utc.timeZone = .gmt
        try require(MessageLayout(row:first, previous:nil, calendar:utc).showsPortrait &&
                    !MessageLayout(row:second, previous:first, calendar:utc).showsPortrait, "Portrait grouping")
        let boundary = MessageLayout(row:nextDay, previous:second, calendar:utc)
        try require(boundary.startsDay && boundary.showsPortrait, "Grouping across midnight")

        var page = Conversation(7)
        let room:Value = ["id":7, "kind":"direct"]
        try require(page.apply(["chat":room, "messages":[second,first], "next_after":12], at:.focus(11)) &&
                    page.lastReadCandidate == nil, "Read receipt before history end")
        try require(!page.apply(["chat":room, "messages":[nextDay.updated(["chat_id":8])]], at:.after(12)),
                    "Accepted a foreign chat page")
        try require(page.apply(["chat":room, "messages":[second,nextDay]], at:.after(12)) &&
                    page.messages == [first,second,nextDay] && page.lastReadCandidate == 13, "Overlapping history")
        page.setPins([second])
        try require(page.pins == [second], "Pin missing")
        page.replace(second.updated(["deleted":true]))
        try require(page.pins.isEmpty && page.messages.contains { $0.id == second.id && $0.deleted }, "Deleted pin survived")
    }

    private static func checkOutbox() throws {
        var state = DeliveryState(owner:3)
        let sent = LocalDraft(Draft("Да 👋", replyingTo:11, excerpt:"Привет"))
        let next = LocalDraft(Draft("Ещё одно"))
        state.edit(chat:7, draft:sent)
        state.edit(chat:7, draft:next)
        let item = Outgoing(owner:3, chat:7, draft:sent.text)
        try state.enqueue(item, clearing:sent.revision)
        try state.enqueue(item)
        try state.enqueue(Outgoing(owner:3, chat:7, draft:next.text))
        let other = Outgoing(owner:3, chat:8, draft:Draft("Ок"))
        try state.enqueue(other)
        let now = Date(timeIntervalSince1970:1_700_000_000)
        state.fail(id:item.id, URLError(.notConnectedToInternet), now:now)
        let bytes = try JSONEncoder().encode(state)
        var restored = try JSONDecoder().decode(DeliveryState.self, from:bytes)
        try require(restored.items.count == 3 && restored.items.first?.draft == sent.text &&
                    restored.drafts[7] == next, "Lost draft or duplicated queued message")
        try require(restored.ready(now:now).map(\.id) == [other.id], "Retry order across chats")
        restored.retry(id:item.id)
        try require(restored.ready(now:now).map(\.id) == [item.id,other.id], "Manual retry order")
        let receipt:Value = ["chat_id":7, "sender_id":3, "id":19, "client_id":.text(item.id)]
        try require(restored.seenInHistory([receipt.updated(["sender_id":4]),receipt.updated(["chat_id":8])]).isEmpty &&
                    restored.seenInHistory([receipt]) == [item.id], "Wrong delivery acknowledgement")
    }
}
#endif
