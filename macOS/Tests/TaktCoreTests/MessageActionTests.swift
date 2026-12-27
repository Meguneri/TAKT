import XCTest
@testable import TaktCore

private actor MessageActionStore:LocalStorage {
    func read(_ key:String) async throws -> Data? { nil }
    func write(_ data:Data?,to key:String) async throws {}
}

final class MessageActionTests:XCTestCase {
    func testDeleteMenuRequiresWriteAccessForEverySelectedMessage() {
        let room:Value = ["id":4,"kind":"group","history_after":20]
        let own:Value = ["chat_id":4,"id":25,"kind":"text","mine":true]
        let second = own.updated(["id":26])
        XCTAssertTrue(room.canDeleteMessages([own]))
        XCTAssertTrue(room.canDeleteMessages([own,second]))
        XCTAssertFalse(room.canDeleteMessages([]))
        for change:Value in [["mine":false],["deleted":true],["chat_id":3],["id":20],["kind":"system"]] {
            XCTAssertFalse(room.canDeleteMessages([own,second.updated(change)]))
        }
        for change:Value in [["current_role":"restricted"],["read_only":true],["blocked_me":true],["feed_key":"news"]] {
            let denied = room.updated(change)
            XCTAssertFalse(denied.canDeleteMessages([own]))
            XCTAssertFalse(denied.canDeleteMessages([own,second]))
        }
    }

    func testReportingDoesNotRequirePublishingAccess() {
        let post:Value = ["id":25,"chat_id":4,"kind":"text","mine":false]
        let room:Value = ["id":4,"kind":"group","read_only":true,"history_after":10]
        for chat in [room.updated(["feed_key":"news"]),room.updated(["kind":"feed"]),
                     room.updated(["current_role":"restricted"])] {
            XCTAssertTrue(chat.canReportMessage(post))
            for change:Value in [["mine":true],["deleted":true],["reported":true],
                                 ["kind":"system"],["id":10],["chat_id":9]] {
                XCTAssertFalse(chat.canReportMessage(post.updated(change)))
            }
        }
    }

    @MainActor func testReportAcknowledgementStaysWithinTheCurrentConversation() async {
        let client = Workspace(api:TaktAPI(),disk:MessageActionStore())
        defer { client.cancelJobs() }
        let room:Value = ["id":4,"kind":"group","feed_key":"news","events_after":18,"read_only":true]
        let post:Value = ["id":25,"chat_id":4,"kind":"text","mine":false]
        let page:Value = ["chat":room,"messages":[post]]
        client.account = ["id":3]
        client.state = ["chats":[room]]
        client.selected = room.id
        client.chat = Conversation(room.id)
        XCTAssertTrue(client.chat.apply(page,at:.latest))
        let token = client.generation
        let success:Value = ["ok":true,"report_id":88,"duplicate":true]
        XCTAssertFalse(client.acceptReport(["ok":false],for:post,in:room,owner:3,generation:token))
        XCTAssertFalse(client.acceptReport(success,for:post,in:room,owner:9,generation:token))
        XCTAssertFalse(client.acceptReport(success,for:post,in:room,owner:3,generation:token+1))
        XCTAssertFalse(client.acceptReport(success,for:post,in:room.updated(["events_after":30]),owner:3,generation:token))
        XCTAssertTrue(client.offersReport(for:post))
        XCTAssertTrue(client.acceptReport(success,for:post,in:room,owner:3,generation:token))
        XCTAssertFalse(client.offersReport(for:post))
        client.chat = client.chat.emptyPage()
        XCTAssertTrue(client.chat.apply(page,at:.focus(post.id)))
        XCTAssertFalse(client.offersReport(for:post))
        XCTAssertEqual(client.chat.messages,[post])
        client.chat = Conversation(room.id)
        XCTAssertTrue(client.chat.apply(page,at:.latest))
        XCTAssertTrue(client.offersReport(for:post))
        XCTAssertTrue(client.canSubmitReport(for:post))
        client.chat.removeMessages([post.id])
        XCTAssertFalse(client.canSubmitReport(for:post))
        XCTAssertFalse(client.acceptReport(success,for:post,in:room,owner:3,generation:token))
    }

    func testClipboardKeepsPlainLabelsCodeLinesAndFullSelection() {
        let a:Value = ["body":"**Текст** [сайт](https://example.org)\n> __ответ__\n`**код**`"]
        let b:Value = ["body":"```\nlet a = 3\nlet b = 7\n```\nhttps://example.org/path"]
        XCTAssertEqual(Value.copiedMessageText([a]),"Текст сайт\nответ\n**код**")
        XCTAssertEqual(Value.copiedMessageText([a,b]),
                       "Текст сайт\nответ\n**код**\nlet a = 3\nlet b = 7\nhttps://example.org/path")
        let long = String(repeating:"ш",count:11996)
        XCTAssertEqual(Value.copiedMessageText([["body":.text("**" + long + "**")]]),long)
        XCTAssertEqual(Value.copiedMessageText([["body":"*один"],["body":"два*"],["transcript":"**речь**"]]),
                       "*один\nдва*\n**речь**")
        XCTAssertEqual(Value.copiedMessageText([["body":#"\*звезда\* ~~текст~~ ||ещё||"#]]),"*звезда* текст ещё")
    }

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
