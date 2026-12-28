import XCTest
@testable import TaktCore

final class AdminReviewTests:XCTestCase {
    private let row:Value = ["id":42,"source":"message","status":"open"]
    private let rights:Value = ["admin":true,"service_moderator":true]

    func testSupportReplyNeverSendsANoteOrEditsAnotherReport() throws {
        let admin = rights.updated(["support_replies":true])
        let ticket:Value = ["id":42,"source":"support","status":"in_progress","reply":.none]
        var edit = AdminEdit(ticket)
        edit.answer = "  Sent  "
        XCTAssertTrue(edit.hasDraft(ticket))
        XCTAssertFalse(edit.changed(ticket))
        let decision = try SupportReply(row:ticket,edit:edit,security:admin)
        XCTAssertEqual(decision.path,"admin/queue/support/42/reply")
        XCTAssertTrue(decision.accepts(["ok":true,"reply_sent":true]))
        XCTAssertFalse(decision.accepts(["ok":true]))
        XCTAssertFalse(decision.accepts(["ok":false,"reply_sent":true]))
        XCTAssertEqual(decision.payload,["previous":"in_progress","status":"done","reply":"Sent"])
        for unsupported in [rights,.none,admin.updated(["admin":false])] {
            XCTAssertThrowsError(try SupportReply(row:ticket,edit:edit,security:unsupported))
        }
        let legacy:Value = ["id":42,"source":"support","status":"in_progress"]
        for invalid in [row,legacy,ticket.updated(["reply":"Answered"]),ticket.updated(["id":0])] {
            XCTAssertThrowsError(try SupportReply(row:invalid,edit:edit,security:admin))
        }
        edit.note = "internal"
        XCTAssertThrowsError(try SupportReply(row:ticket,edit:edit,security:admin))
        let done = ticket.updated(["status":"done"])
        var after = edit.refreshed(done)
        XCTAssertEqual(after.answer,edit.answer)
        XCTAssertEqual(after.note,"internal")
        after.note = ""
        XCTAssertEqual(try SupportReply(row:done,edit:after,security:admin).previous,"done")
        for bad in ["   ",String(repeating:"a",count:1501)] {
            after.answer = bad
            XCTAssertThrowsError(try SupportReply(row:done,edit:after,security:admin))
        }
    }

    func testSupportHistorySkipsDuplicatesAndStopsOnEmptyPage() {
        var history = SupportHistory()
        history.receive(["items":[["id":7],["id":6]],"more":true])
        XCTAssertTrue(history.more)
        history.receive(["items":[["id":6],["id":5]],"more":true])
        XCTAssertEqual(history.offset,4)
        XCTAssertEqual(history.entries.map(\.id),[7,6,5])
        history.receive(["items":[],"more":true])
        XCTAssertFalse(history.more)
    }

    func testRegistrationNoticeSkipsTheBaselineAndStalePages() {
        var updates = RegistrationUpdates()
        let first:Value = ["items":[["id":8],["id":7]]]
        let latest:Value = ["items":[["id":12],["id":11],["id":10],["id":9],["id":8]],"more":true]
        XCTAssertFalse(updates.observe(first,viewing:false))
        XCTAssertTrue(updates.sample.isEmpty)
        XCTAssertTrue(updates.observe(latest,viewing:false))
        XCTAssertEqual(updates.sample.map(\.id),[12,11,10])
        XCTAssertEqual(updates.count,"4")
        XCTAssertFalse(updates.observe(first,viewing:true))
        XCTAssertFalse(updates.observe(latest,viewing:false))
        XCTAssertEqual(updates.count,"4")
        XCTAssertFalse(updates.observe(latest,viewing:true))
        XCTAssertTrue(updates.sample.isEmpty)
        XCTAssertTrue(updates.observe(["items":[["id":13]]],viewing:true))
        XCTAssertTrue(updates.sample.isEmpty)
    }

    func testFirstNewRegistrationsAfterEmptyPageMayBeTruncated() {
        var updates = RegistrationUpdates()
        updates.observe(["items":[]],viewing:false)
        XCTAssertTrue(updates.observe(["items":[["id":3],["id":2]],"more":true],viewing:false))
        XCTAssertEqual(updates.count,"2+")
        XCTAssertEqual(updates.sample.map(\.id),[3,2])
    }

    func testDecisionUsesOnlyTheCurrentMessageReport() throws {
        for action in AdminReview.Action.allCases {
            for status in ["open","in_progress"] {
                let item = row.updated(["status":.text(status)])
                let request = try AdminReview(action,row:item,edit:AdminEdit(item),security:rights)
                XCTAssertEqual(request.path,"reports/42")
                XCTAssertEqual(request.payload,["action":.text(action.rawValue)])
                let reply:Value = ["ok":true,"report_id":42,"status":action == .dismiss ? "dismissed" : "actioned"]
                XCTAssertTrue(request.accepts(reply))
                XCTAssertFalse(request.accepts(reply.updated(["report_id":100])))
                XCTAssertFalse(request.accepts(reply.updated(["status":"open"])))
                XCTAssertFalse(request.accepts(reply.updated(["ok":false])))
            }
        }
    }

    func testDraftAndPermissionChangesBlockAConfirmedDecision() {
        var edit = AdminEdit(row)
        edit.note = "For moderators only"
        XCTAssertThrowsError(try AdminReview(.dismiss,row:row,edit:edit,security:rights))
        let refreshed = edit.refreshed(row.updated(["status":"in_progress"]))
        XCTAssertEqual(refreshed.note,edit.note)
        XCTAssertEqual(refreshed.status,"in_progress")
        edit.note = ""
        edit.status = "in_progress"
        XCTAssertThrowsError(try AdminReview(.remove,row:row,edit:edit,security:rights))
        let ticket = row.updated(["source":"support"])
        XCTAssertNotEqual(AdminEdit.key(row),AdminEdit.key(ticket))
        for item in [ticket,row.updated(["id":0]),row.updated(["status":"done"])] {
            XCTAssertThrowsError(try AdminReview(.remove,row:item,edit:AdminEdit(item),security:rights))
        }
        for denied in [rights.updated(["admin":false]),rights.updated(["service_moderator":false]),.none] {
            XCTAssertThrowsError(try AdminReview(.remove,row:row,edit:AdminEdit(row),security:denied))
        }
    }

    func testForegroundBannersOnlyForAnExplicitTestOnTheCurrentAccount() {
        let id = NotificationPolicy.testIdentifier(for:7)
        XCTAssertTrue(NotificationPolicy.acceptsTest(id,account:7,signingIn:false,enabled:true))
        XCTAssertFalse(NotificationPolicy.acceptsTest("7-12",account:7,signingIn:false,enabled:true))
        XCTAssertFalse(NotificationPolicy.acceptsTest(id,account:8,signingIn:false,enabled:true))
        XCTAssertFalse(NotificationPolicy.acceptsTest(id,account:nil,signingIn:false,enabled:true))
        XCTAssertFalse(NotificationPolicy.acceptsTest(id,account:7,signingIn:true,enabled:true))
        XCTAssertFalse(NotificationPolicy.acceptsTest(id,account:7,signingIn:false,enabled:false))
    }
}
