import XCTest
@testable import TaktCore

final class MessageLayoutTests:XCTestCase {
    private let direct:Value = ["id":1,"kind":"direct"]
    private let group:Value = ["id":2,"kind":"group"]

    func testCompactQuoteKeepsAuthorOnCardsAndOutsideDirectChats() {
        let plain = MessageExcerpt(["body":"Yes"])
        let card = MessageExcerpt(["body":"https://example.org/a-post"])
        XCTAssertTrue(MessageLayout.compactQuote(plain,in:direct))
        XCTAssertFalse(MessageLayout.compactQuote(card,in:direct))
        XCTAssertFalse(MessageLayout.compactQuote(plain,in:group))
        XCTAssertFalse(MessageLayout.compactQuote(plain,in:direct.updated(["saved":true])))
        XCTAssertFalse(MessageLayout.compactQuote(plain,in:direct.updated(["feed_key":"updates"])))
    }

    func testOnlyShortSingleLineMessagesMayShareTheTimeRow() {
        let plain:Value = ["body":.text(String(repeating:"x",count:72))]
        XCTAssertTrue(MessageLayout.inlineStamp(plain,in:direct))
        XCTAssertTrue(MessageLayout.inlineStamp(plain,in:group))
        for row:Value in [
            ["body":.text(String(repeating:"x",count:73))], ["body":"a\nb"],
            ["body":"https://example.org"], ["body":"Hi","reply_to_id":1],
            ["body":"Hi","reply":["id":1]], ["body":"Hi","forward":["id":2]],
            ["body":"Hi","attachment":["id":3]], ["body":"Hi","media":["id":4]],
            ["body":"Hi","transcript":"Hi"], ["body":"Hi","deleted":true]
        ] { XCTAssertFalse(MessageLayout.inlineStamp(row,in:direct)) }
    }

    func testTimeMarksRequireBothWideWindowAndWideConversation() {
        let window = CGSize(width:1100,height:570)
        XCTAssertTrue(MessageLayout.showsTimeMarks(window:window,conversationWidth:660))
        XCTAssertFalse(MessageLayout.showsTimeMarks(window:window,conversationWidth:486))
        XCTAssertFalse(MessageLayout.showsTimeMarks(window:.init(width:1099,height:720),conversationWidth:760))
        XCTAssertFalse(MessageLayout.showsTimeMarks(window:.init(width:1300,height:560),conversationWidth:760))
    }

    func testTimeMarksSampleBothEndsOfLoadedHistoryWithoutTextPreviews() {
        let rows:[Value] = (1...21).map {
            ["id":.integer($0),"chat_id":1,"created_at":"2024-05-02T12:00:00Z","body":"Hi"]
        }
        let marks = MessageLayout.timeMarks(rows,in:direct,height:400)
        XCTAssertEqual(marks.map(\.id),Array(stride(from:1,through:21,by:2)))
        XCTAssertEqual(marks.first?.length,11)
        XCTAssertTrue(MessageLayout.timeMarks(Array(rows.prefix(3)),in:direct,height:400).isEmpty)
        XCTAssertEqual(MessageLayout.timeMarks(Array(rows.prefix(4)),in:direct,height:400).count,4)
        XCTAssertTrue(MessageLayout.timeMarks(rows,in:direct.updated(["feed_key":"updates"]),height:400).isEmpty)
        XCTAssertTrue(MessageLayout.timeMarks(rows,in:direct,height:120).isEmpty)
        XCTAssertEqual(MessageLayout.timeMarks(rows,in:direct,height:180).map(\.id),[1,8,14,21])
    }

    func testTimeMarksSkipOtherChatsAndUnavailableTargets() {
        let row:Value = ["chat_id":1,"created_at":"2024-05-02T12:00:00Z"]
        let patches:[Value] = [["id":1,"deleted":true],["id":2,"mine":true,"attachment":["id":4]],
                               ["id":3,"pending":true],["id":4,"failed":true],["id":5,"provisional":true],
                               ["id":6,"chat_id":2],["id":7,"created_at":"invalid"],["id":8,"body":"Here"]]
        let rows = patches.map { row.updated($0) }
        let marks = MessageLayout.timeMarks(rows,in:direct,height:460)
        XCTAssertEqual(marks.map(\.id),[2,8])
        XCTAssertEqual(marks.first?.mine,true)
        XCTAssertEqual(marks.first?.length,32)
        XCTAssertTrue(MessageLayout.timeMarks(Array(rows.dropLast()),in:direct,height:460).isEmpty)
    }

    func testPortraitRunsFollowLocalDaysAndFiveMinuteLimit() {
        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT:7200)!
        let previous:Value = ["sender_id":8,"created_at":"2024-05-01T23:59:59Z"]
        let current = previous.updated(["created_at":"2024-05-02T00:04:59Z"])
        let same = MessageLayout(row:current,previous:previous,calendar:calendar)
        XCTAssertFalse(same.startsDay)
        XCTAssertFalse(same.showsPortrait)
        XCTAssertTrue(MessageLayout(row:current.updated(["created_at":"2024-05-02T00:05:00Z"]),
                                    previous:previous,calendar:calendar).showsPortrait)
        for before:Value in [["sender_id":9],["kind":"system"],["deleted":true]] {
            XCTAssertTrue(MessageLayout(row:current,previous:previous.updated(before),calendar:calendar).showsPortrait)
        }
        calendar.timeZone = TimeZone(secondsFromGMT:0)!
        let nextDay = MessageLayout(row:current,previous:previous,calendar:calendar)
        XCTAssertTrue(nextDay.startsDay)
        XCTAssertTrue(nextDay.showsPortrait)
    }

    func testQueueContinuesOnlySameAuthorAndChat() {
        let item = Outgoing(owner:8,chat:1)
        let iso = ISO8601DateFormatter().string(from:item.created)
        let row:Value = ["chat_id":1,"sender_id":8,"created_at":.text(iso)]
        XCTAssertFalse(MessageLayout.pendingPortrait(item,previous:nil,last:row))
        XCTAssertFalse(MessageLayout.pendingPortrait(item,previous:item,last:nil))
        XCTAssertTrue(MessageLayout.pendingPortrait(item,previous:nil,last:row.updated(["sender_id":7])))
        XCTAssertTrue(MessageLayout.pendingPortrait(item,previous:nil,last:row.updated(["deleted":true])))
        XCTAssertTrue(MessageLayout.pendingPortrait(item,previous:Outgoing(owner:8,chat:2),last:nil))
        XCTAssertTrue(MessageLayout.pendingPortrait(item,previous:nil,last:nil))
    }
}
