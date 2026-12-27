import XCTest
@testable import TaktCore

final class MessageActionTests:XCTestCase {
    func testReadActionUsesTheLastMessageOfferedInTheMenu() throws {
        let chat:Value = ["id":42,"kind":"group","events_after":9,"history_after":5,
                          "unread_count":4,"last_message_id":70]
        let action = try XCTUnwrap(ChatReadAction(chat,owner:1))
        let newer = chat.updated(["unread_count":5,"last_message_id":73])
        XCTAssertTrue(action.marksRead)
        XCTAssertTrue(action.applies(to:newer,owner:1))
        XCTAssertEqual(action.through,70)
        XCTAssertFalse(action.applies(to:newer,owner:2))
        XCTAssertFalse(action.applies(to:newer.updated(["id":43]),owner:1))
        XCTAssertFalse(action.applies(to:newer.updated(["events_after":15]),owner:1))
        XCTAssertFalse(action.applies(to:newer.updated(["history_after":18]),owner:1))
        XCTAssertNil(ChatReadAction(chat.updated(["saved":true]),owner:1))
        XCTAssertNil(ChatReadAction(chat.updated(["last_message_id":5]),owner:1))
    }
    func testOldUnreadCommandCannotRewindAChangedChat() throws {
        let room:Value = ["id":12,"kind":"direct","last_message_id":31]
        let action = try XCTUnwrap(ChatReadAction(room,owner:1))
        XCTAssertFalse(action.marksRead)
        XCTAssertTrue(action.applies(to:room,owner:1))
        XCTAssertFalse(action.applies(to:room.updated(["last_message_id":32]),owner:1))
        XCTAssertFalse(action.applies(to:room.updated(["unread_count":1]),owner:1))
        XCTAssertFalse(action.applies(to:.none,owner:1))
    }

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
