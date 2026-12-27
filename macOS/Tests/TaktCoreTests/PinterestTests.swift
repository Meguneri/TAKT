import XCTest
@testable import TaktCore

private actor DraftStore: LocalStorage {
    var contents: [String:Data] = [:]
    func read(_ key:String) async throws -> Data? { contents[key] }
    func write(_ data:Data?, to key:String) async throws { contents[key] = data }
}

final class PinterestTests: XCTestCase {
    @MainActor func testPinIsOnlyAddedToTheCurrentAccountsAdmittedDraft() async throws {
        let store = DraftStore()
        let workspace = Workspace(api:TaktAPI(),disk:store)
        workspace.account = ["id":7]
        workspace.pending = DeliveryState(owner:7)
        let group:Value = ["id":42,"kind":"group","events_after":9,"history_after":80]
        workspace.state = ["chats":[group]]
        workspace.selected = 42
        let pin = "https://uk.pinterest.com/pin/12345/?tracking=private#fragment"
        let canonical = "https://www.pinterest.com/pin/12345/"
        try workspace.insertPin(pin,into:42)
        XCTAssertEqual(workspace.composer.text.body,canonical)
        XCTAssertEqual(workspace.composer.admission,9)
        let reply = Draft("Text  ",replyingTo:81,excerpt:"Quote")
        let file = LocalUpload(name:"test.jpg",mime:"image/jpeg")
        workspace.updateDraft(reply,files:[file])
        try workspace.insertPin(pin,into:42)
        try await workspace.waitForWrites()
        let bytes = try await store.read("delivery")
        let saved = try JSONDecoder().decode(DeliveryState.self,from:XCTUnwrap(bytes))
        XCTAssertTrue(saved.items.isEmpty)
        XCTAssertEqual(saved.drafts[42]?.text,Draft("Text  \n"+canonical,replyingTo:81,excerpt:"Quote"))
        XCTAssertEqual(saved.drafts[42]?.files,[file])
        XCTAssertEqual(saved.drafts[42]?.admission,9)
        for channel in [group.updated(["events_after":10]),group.updated(["history_after":81]),
                        group.updated(["read_only":true]),group.updated(["blocked_me":true])] {
            workspace.state = ["chats":[channel]]
            XCTAssertThrowsError(try workspace.insertPin(pin,into:42))
            XCTAssertEqual(workspace.pending,saved)
        }
        workspace.state = ["chats":[group]]
        workspace.account = ["id":8]
        XCTAssertThrowsError(try workspace.insertPin(pin,into:42))
        XCTAssertEqual(workspace.pending,saved)
    }
}
