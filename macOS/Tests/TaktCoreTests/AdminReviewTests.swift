import XCTest
@testable import TaktCore

final class AdminReviewTests:XCTestCase {
    private let row:Value = ["id":42,"source":"message","status":"open"]
    private let rights:Value = ["admin":true,"service_moderator":true]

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
