import XCTest
@testable import TaktCore

final class NotificationDeliveryTests: XCTestCase {
    private let chats:[Value] = [
        ["id":1, "title":"One"],
        ["id":2, "muted":true],
        ["id":3, "notification_mode":"mentions"],
        ["id":4, "kind":"group", "events_after":20, "history_after":10]
    ]

    func testOneLatestEligibleMessageAcrossTheWholeBatch() {
        let batch:[(Int,Int,Value)] = [
            (1,1,["message_id":1, "sender_id":8]),
            (3,2,["message_id":2, "sender_id":8, "mentioned":true, "body":"Second"]),
            (2,3,["message_id":3, "sender_id":8]),
            (3,4,["message_id":4, "sender_id":8]),
            (9,5,["message_id":5, "sender_id":8]),
            (1,6,["message_id":6, "sender_id":7]),
            (1,7,["message_id":0, "sender_id":8])
        ]
        let notice = NotificationPolicy.latest(batch,chats:chats,account:7,settings:[:])
        XCTAssertEqual(notice?.id,2)
        XCTAssertEqual(notice?.chat,3)
        XCTAssertEqual(notice?.text,"Second")
        XCTAssertEqual(notice?.mention,true)
        XCTAssertNil(NotificationPolicy.latest(batch,chats:chats,account:0,settings:[:]))
        XCTAssertNil(NotificationPolicy.latest(batch,chats:chats,account:7,settings:.none))
        let quiet:Value = ["quiet_enabled":true, "quiet_start":"22:00", "quiet_end":"07:00", "timezone":"UTC"]
        XCTAssertNil(NotificationPolicy.latest(batch,chats:chats,account:7,settings:quiet,now:Date(timeIntervalSince1970:0)))
    }

    func testBatchRespectsCurrentMembershipAndHistory() {
        var batch:[(Int,Int,Value)] = [
            (4,20,["message_id":12, "sender_id":8]),
            (4,21,["message_id":10, "sender_id":8])
        ]
        XCTAssertNil(NotificationPolicy.latest(batch,chats:chats,account:7,settings:[:]))
        batch.append((4,22,["message_id":13, "sender_id":8]))
        XCTAssertEqual(NotificationPolicy.latest(batch,chats:chats,account:7,settings:[:])?.id,13)
    }

    func testOnlyVisibleActiveMainWindowIsForeground() {
        XCTAssertFalse(NotificationPolicy.foreground(active:true,hidden:false,visible:false,minimized:false))
        XCTAssertFalse(NotificationPolicy.foreground(active:true,hidden:false,visible:true,minimized:true))
        XCTAssertFalse(NotificationPolicy.foreground(active:true,hidden:true,visible:true,minimized:false))
        XCTAssertFalse(NotificationPolicy.foreground(active:false,hidden:false,visible:true,minimized:false))
        XCTAssertTrue(NotificationPolicy.foreground(active:true,hidden:false,visible:true,minimized:false))
    }

    func testPresentationAfterVisibilityOrAccountChanged() {
        func presents(_ identifier:String = "7-42", recipient:Int? = 7, chat:Int? = 1,
                      signingIn:Bool = false, enabled:Bool = true, foreground:Bool = false) -> Bool {
            NotificationPolicy.shouldPresent(identifier,recipient:recipient,chat:chat,account:7,
                                             signingIn:signingIn,enabled:enabled,foreground:foreground)
        }
        XCTAssertTrue(presents())
        XCTAssertTrue(presents("call-42"))
        XCTAssertFalse(presents(foreground:true))
        XCTAssertFalse(presents(recipient:8))
        XCTAssertFalse(presents(chat:nil))
        XCTAssertFalse(presents(signingIn:true))
        XCTAssertFalse(presents(enabled:false))
        XCTAssertTrue(presents(NotificationPolicy.testIdentifier(for:7),recipient:nil,chat:nil,foreground:true))
        XCTAssertFalse(presents(NotificationPolicy.testIdentifier(for:8),recipient:nil,chat:nil,foreground:true))
    }
}
