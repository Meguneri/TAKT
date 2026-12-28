import XCTest
@testable import TaktCore

final class MessageLayoutTests:XCTestCase {
    func testPrependKeepsPartiallyVisiblePhotoAndAccountsForContinuingScroll() throws {
        // A separator may disappear from row 42 when older messages arrive.
        // Use an unchanged row to keep the visible portion of that photo.
        func frame(_ offset:CGFloat) throws -> MessageViewport.PageMarker {
            var page = MessageViewport(id:42,top:-180+offset,bottom:200+offset,height:600,prependingTo:42)
            page.merge(MessageViewport(id:44,top:252+offset,bottom:312+offset,height:600,prependingTo:42))
            page.merge(MessageViewport(id:43,top:204+offset,bottom:248+offset,height:600,prependingTo:42))
            return try XCTUnwrap(page.marker)
        }
        let first = try frame(0)
        let moved = try frame(45)
        XCTAssertEqual(first.row,43)
        XCTAssertEqual(moved.row,43)
        XCTAssertEqual(first.y*(600-44),204,accuracy:0.001)
        XCTAssertEqual(moved.y*(600-44),249,accuracy:0.001)
        XCTAssertNotEqual(first,moved)
    }

    func testPageMarkersNeverForceAClippedPhotoToTheTop() throws {
        func measure(_ id:Int,_ top:CGFloat,_ bottom:CGFloat) -> MessageViewport.PageMarker? {
            MessageViewport(id:id,top:top,bottom:bottom,height:600,prependingTo:42).marker
        }
        XCTAssertNil(measure(42,12,352))
        XCTAssertNil(measure(43,-180,200))
        XCTAssertNil(measure(43,204,680))
        XCTAssertNil(measure(43,20,20))
        XCTAssertNil(measure(43,0,.infinity))
        XCTAssertNil(measure(-1,100,101))
        XCTAssertEqual(try XCTUnwrap(measure(43,-200,800)).y,0.5,accuracy:0.001)
        XCTAssertNil(MessageViewport(id:43,top:120,bottom:160,height:600).marker)
    }

    func testRequestWhilePagingTakesPriorityOverRestoringOlderRows() {
        typealias Landing = MessageViewport.PageLanding
        XCTAssertEqual(Landing(previousTop:42,visible:[42,43],target:17),.requested)
        XCTAssertEqual(Landing(previousTop:nil,visible:[42,43],target:17),.requested)
        XCTAssertEqual(Landing(previousTop:42,visible:[42,43],target:nil),.anchor(42))
        XCTAssertEqual(Landing(previousTop:42,visible:[43,44],target:nil),.keep)
        XCTAssertEqual(Landing(previousTop:42,visible:[41,42],target:nil),.keep)
        XCTAssertEqual(Landing(previousTop:nil,visible:[42,43],target:nil),.keep)
    }

    func testQueueAcknowledgementsNeverOverrideReadingOrExplicitJumps() {
        func follow(_ old:[String],_ new:[String],busy:Bool = false,target:Int? = nil,newer:Int? = nil) -> Bool {
            MessageViewport.followQueue(from:old,to:new,busy:busy,target:target,newer:newer)
        }
        XCTAssertFalse(follow(["a","b"],["b"]))
        XCTAssertFalse(follow(["a"],[]))
        XCTAssertFalse(follow(["a","b"],["b","a"]))
        XCTAssertTrue(follow([],["a"]))
        XCTAssertTrue(follow(["a"],["b"]))
        XCTAssertFalse(follow([],["a"],busy:true))
        XCTAssertFalse(follow([],["a"],target:42))
        XCTAssertFalse(follow([],["a"],newer:90))
    }

    func testVisibilityChangesOnlyAtMessageAndTailBoundaries() {
        func sample(_ id:Int,_ top:CGFloat,_ bottom:CGFloat) -> MessageViewport {
            MessageViewport(id:id,top:top,bottom:bottom,height:600)
        }
        XCTAssertEqual(sample(1,12,50),sample(1,18,56))
        XCTAssertEqual(sample(1,591,611).visible,[1])
        XCTAssertEqual(sample(1,591,611).through,0)
        XCTAssertEqual(sample(1,592,612).visible,[])
        XCTAssertEqual(sample(2,-35,7).visible,[])
        XCTAssertEqual(sample(2,-35,8).through,2)
        XCTAssertEqual(sample(3,580,602).through,3)
        XCTAssertEqual(sample(3,580,603).through,0)
        var viewport = sample(2,10,85)
        viewport.merge(sample(4,500,612))
        viewport.merge(sample(3,140,273))
        viewport.merge(sample(-1,637,638))
        XCTAssertEqual(viewport.visible,[2,3,4])
        XCTAssertEqual(viewport.through,3)
        XCTAssertTrue(viewport.nearTail)
        XCTAssertFalse(sample(-1,638,639).nearTail)
        XCTAssertEqual(sample(-1,390,391).through,0)
    }

    func testIndexedTimelineRetainsItsOwnSnapshotAndOrdering() {
        var rows:[Value] = [["id":1],["id":11],["id":12]]
        let entries = TimelineRows(rows)
        rows.removeFirst()
        XCTAssertEqual(entries.map(\.element.id), [1,11,12])
        XCTAssertEqual(entries.reversed().map(\.offset),[2,1,0])
        XCTAssertTrue(TimelineRows([]).isEmpty)
    }

    func testTimelineDatesWithAndWithoutSubsecondsAndOffsets() throws {
        let utc = try XCTUnwrap("2026-12-28T06:15:33Z".taktDate)
        XCTAssertEqual(utc,"2026-12-28T09:15:33+03:00".taktDate)
        let fraction = try XCTUnwrap("2026-12-28T06:15:33.125+00:00".taktDate)
        XCTAssertEqual(fraction.timeIntervalSince(utc),0.125,accuracy:0.001)
        XCTAssertNil("".taktDate)
        XCTAssertNil("missing".taktDate)
        XCTAssertEqual(utc,"2026-12-28T06:15:33Z".taktDate)
    }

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
