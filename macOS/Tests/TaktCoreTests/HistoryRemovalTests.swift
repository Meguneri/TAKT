import XCTest
@testable import TaktCore

private actor RemovalStore:LocalStorage {
    func read(_ key:String) async throws -> Data? { nil }
    func write(_ data:Data?,to key:String) async throws {}
}

@MainActor private final class RemovalWorkspace:Workspace {
    var removals = [Int:Set<Int>]()
    var lost = [Int]()
    override func messagesDeleted(_ ids:Set<Int>,in chatID:Int) { removals[chatID,default:[]].formUnion(ids) }
    override func accessChanged(_ chatID:Int) { lost.append(chatID) }
}

final class HistoryRemovalTests:XCTestCase {
    private let room:Value = ["id":7,"kind":"group","events_after":100,"history_after":40,"current_role":"member",
                              "last_message_id":71,"last_message":"private body","last_media":["url":"private preview"]]
    private let direct:Value = ["id":9,"kind":"direct"]
    private let message:Value = ["chat_id":7,"id":71,"body":"private body","sender_id":8,
                                 "transcript":"private text","attachment":["id":12],"reactions":[["count":2]]]
    private var page:Value {
        let reply:Value = ["id":72,"chat_id":7,"body":"Reply","reply_to_id":71,"reply":message]
        return ["chat":room,"messages":[message,reply],"pinned_messages":[message,reply],
                "next_before":71,"next_after":72]
    }
    private func event(_ action:String = "message-deleted",chat:Int = 7,id:Int = 71,sequence:Int = 101) -> Value {
        ["id":.integer(sequence),"kind":"chat","chat_id":.integer(chat),
         "payload":["action":.text(action),"message_id":.integer(id)]]
    }
    @MainActor private func client() -> RemovalWorkspace {
        let client = RemovalWorkspace(api:TaktAPI(),disk:RemovalStore())
        client.account = ["id":3]
        client.phase = .ready
        client.state = ["current_user":client.account,"chats":[room,direct],
                        "inbox":[["chat_id":7,"message_id":71],["chat_id":9,"message_id":64]]]
        client.selected = 7
        client.chat = Conversation(7)
        XCTAssertTrue(client.chat.apply(page,at:.focus(71)))
        return client
    }

    @MainActor func testDeletionScrubsOlderWindowQuotesPinsAndSnapshotBeforeRefresh() async throws {
        let client = client()
        defer { client.snapshotJob?.cancel() }
        client.reconcileHistoryEvents([event()])
        XCTAssertEqual(client.removals,[7:[71]])
        XCTAssertEqual(client.chat.older,71)
        XCTAssertEqual(client.chat.newer,72)
        XCTAssertTrue(client.chat.messages[0].deleted)
        XCTAssertTrue(client.chat.messages[0].attachments.isEmpty)
        XCTAssertFalse(client.chat.messages[1]["reply"].present)
        XCTAssertEqual(client.chat.pins.map(\.id),[72])
        XCTAssertFalse(client.chat.pins[0]["reply"].present)
        XCTAssertEqual(client.inbox.map { $0["chat_id"].int },[9])
        let cache = Snapshot(owner:3,state:client.state,conversation:client.chat)
        let encoded = try JSONEncoder().encode(cache)
        XCTAssertFalse(String(decoding:encoded,as:UTF8.self).contains("private"))
    }

    @MainActor func testEarlierHistoryOrUploadResponseCannotResurrectDeletedContent() async {
        let client = client()
        defer { client.snapshotJob?.cancel() }
        client.reconcileHistoryEvents([event()])
        for var current in [client.chat,client.chat.emptyPage()] {
            XCTAssertTrue(current.apply(page,at:.focus(71)))
            current.replace(message)
            current.setPins([message])
            XCTAssertTrue(current.messages[0].deleted)
            XCTAssertFalse(current.messages[1]["reply"].present)
            XCTAssertTrue(current.pins.isEmpty)
        }
    }

    @MainActor func testRevocationInvalidatesLoadingAndOnlyItsOwnAdmission() async {
        let client = client()
        defer { client.snapshotJob?.cancel() }
        client.loading = true
        let ticket = client.selection
        client.reconcileHistoryEvents([event("access-revoked",sequence:100),event(sequence:99),
                                       event(id:40),event("message-edited"),event(chat:31)])
        XCTAssertEqual(client.selection,ticket)
        XCTAssertEqual(client.chat.messages[0],message)
        XCTAssertTrue(client.removals.isEmpty)
        client.reconcileHistoryEvents([event(chat:9,id:64)])
        XCTAssertEqual(client.removals,[9:[64]])
        XCTAssertEqual(client.chat.messages[0],message)
        XCTAssertEqual(client.selection,ticket)
        XCTAssertTrue(client.loading)
        XCTAssertTrue(client.lost.isEmpty)
        client.reconcileHistoryEvents([event("access-revoked")])
        XCTAssertGreaterThan(client.selection,ticket)
        XCTAssertEqual(client.lost,[7])
        XCTAssertEqual(client.selected,0)
        XCTAssertFalse(client.loading)
        XCTAssertTrue(client.chat.messages.isEmpty)
        XCTAssertEqual(client.chats.map(\.id),[9])
    }
}
