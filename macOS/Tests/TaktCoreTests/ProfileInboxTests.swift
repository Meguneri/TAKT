import XCTest
@testable import TaktCore

final class ProfileInboxTests:XCTestCase {
    private let direct:Value = ["id":17,"kind":"direct","peer_user_id":8]
    private let group:Value = ["id":44,"kind":"group","events_after":27,"history_after":11]
    private let reply:Value = ["id":6,"chat_id":17,"message_id":93,"status":"active","kind":"reply",
                               "notification_avatar":"/signed/one"]
    private let reminder:Value = ["id":7,"chat_id":44,"message_id":99,"status":"active",
                                  "kind":"reminder","note":"Private"]
    private func review(_ items:[Value],owner:Int = 5,generation:Int = 2,rooms:[Value]? = nil) -> InboxReview {
        InboxReview(owner:owner,generation:generation,items:items,rooms:rooms ?? [direct,group])
    }

    func testFiltersAndConfirmedCardsIgnoreVolatileAvatarsButNotFreshMessages() throws {
        let later = reply.updated(["id":8,"status":"later"])
        let original = review([reply,later,reminder])
        XCTAssertEqual(original.active,[reply,reminder])
        XCTAssertEqual(original.replies,[reply])
        XCTAssertEqual(original.later,[later])
        let updated = reply.updated(["notification_avatar":"/signed/two","title":"Changed name"])
        let fresh = review([updated,later.updated(["status":"active"]),reminder,reply.updated(["id":9])])
        let actions = original.confirmed(in:fresh)
        XCTAssertEqual(actions.map(\.id),[6,7])
        XCTAssertEqual(actions.first?.payload,["status":"done","expected_status":"active","expected_message_id":93])
        XCTAssertEqual(actions.last?.payload["expected_message_id"],99)
        XCTAssertFalse(try XCTUnwrap(actions.last).payload["note"].present)
        let event = reminder.updated(["message_id":.none])
        let payload = try XCTUnwrap(review([event]).confirmed(in:review([event])).first).payload
        XCTAssertTrue(payload.fields.keys.contains("expected_message_id"))
        XCTAssertEqual(payload["expected_message_id"],.none)
    }

    func testConfirmationDoesNotSurviveAccountSwitchRestartOrChangesToTheReviewedSource() {
        let original = review([reply,reminder])
        for stale in [
            review([reply,reminder],owner:12),review([reply,reminder],generation:3),
            review([reply.updated(["message_id":94])]),review([reminder.updated(["note":"Revised"])]),
            review([reminder.updated(["status":"later"])]),review([reminder],rooms:[]),
            review([reminder],rooms:[group.updated(["events_after":28])]),
            review([reminder],rooms:[group.updated(["history_after":100])]),
            review([reply.updated(["chat_id":44])]),review([])
        ] { XCTAssertTrue(original.confirmed(in:stale).isEmpty) }
        let old = reminder.updated(["message_id":11])
        XCTAssertTrue(review([old]).confirmed(in:review([old])).isEmpty)
    }

    func testAvatarRequestsAreVersionedAndBoundToTheProfileAndSession() throws {
        let person:Value = ["id":8,"avatar":"/api/users/8/avatar?v=beef"]
        let photo = try XCTUnwrap(AvatarRequest(person,owner:5,generation:3))
        XCTAssertEqual(photo.path,"/api/users/8/avatar")
        XCTAssertEqual(photo.version,"beef")
        XCTAssertNotEqual(photo,AvatarRequest(person,owner:7,generation:3))
        XCTAssertNotEqual(photo,AvatarRequest(person,owner:5,generation:4))
        XCTAssertNotEqual(photo,AvatarRequest(person.updated(["avatar":"/api/users/8/avatar?v=ab"]),owner:5,generation:3))
        for invalid in [person.updated(["id":7,"sender_id":8]),person.updated(["peer_deleted":true]),
                        person.updated(["avatar":"P"]),person.updated(["avatar":"/api/users/7/avatar?v=ab"]),
                        person.updated(["avatar":"https://example.invalid/api/users/8/avatar?v=ab"])] {
            XCTAssertNil(AvatarRequest(invalid,owner:5,generation:3))
        }
    }

    func testProfileMaterialsFollowTheRoomOfOriginAndNeverAUserIDCollision() {
        let peer:Value = ["id":8]
        let rooms:[Value] = [["id":8,"kind":"direct","peer_user_id":99],group,direct]
        XCTAssertEqual(peer.directContact(in:rooms),direct)
        XCTAssertEqual(peer.sharedRoom(owner:5,rooms:rooms),direct)
        XCTAssertEqual(peer.updated(["chat_id":44]).sharedRoom(owner:5,rooms:rooms),group)
        XCTAssertNil(peer.updated(["chat_id":44]).sharedRoom(owner:5,rooms:[direct]))
        XCTAssertNil(peer.updated(["chat_id":8]).sharedRoom(owner:5,rooms:rooms))
        XCTAssertNil(peer.sharedRoom(owner:8,rooms:rooms))
        XCTAssertNil(peer.sharedRoom(owner:5,rooms:[direct.updated(["trashed_at":"now"])]))
        XCTAssertNil(peer.sharedRoom(owner:5,rooms:[direct.updated(["removed_at":"now"])]))
    }
}
