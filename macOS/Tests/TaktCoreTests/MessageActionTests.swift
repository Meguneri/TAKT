import XCTest
@testable import TaktCore

final class MessageActionTests:XCTestCase {
    func testReadOnlyNewsSupportsReactionsWithoutUnlockingPublishing() {
        let feeds:[Value] = [
            ["id":4,"kind":"feed","read_only":true],
            ["id":4,"kind":"group","feed_key":"news","read_only":true,"current_role":"member"],
        ]
        for room in feeds {
            XCTAssertFalse(room.writable)
            XCTAssertTrue(room.canReact)
            XCTAssertFalse(room.updated(["current_role":"restricted"]).canReact)
            XCTAssertFalse(room.updated(["blocked_by_me":true]).canReact)
        }
    }
    func testReactionControlsRespectMembershipAndBlocks() {
        let room:Value = ["id":5,"kind":"group","current_role":"member","events_after":14]
        XCTAssertTrue(room.canReact)
        XCTAssertFalse(room.updated(["current_role":"restricted"]).canReact)
        XCTAssertFalse(room.updated(["read_only":true]).canReact)
        XCTAssertFalse(room.updated(["events_after":34]).sameAdmission(as:room))
        let dm:Value = ["id":3,"kind":"direct"]
        XCTAssertTrue(dm.canReact)
        for field in ["blocked_by_me","blocked_me","peer_deleted"] {
            XCTAssertFalse(dm.updated([field:true]).canReact)
        }
        XCTAssertFalse(Value.none.canReact)
    }
}
