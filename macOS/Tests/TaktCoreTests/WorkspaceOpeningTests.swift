import XCTest
@testable import TaktCore

private actor OpeningStore:LocalStorage {
    func read(_ key:String) async throws -> Data? { nil }
    func write(_ data:Data?,to key:String) async throws {}
}

final class WorkspaceOpeningTests:XCTestCase {
    private let identity:Value = ["authenticated":true,"user":["id":7],"csrf_token":"fresh","session_id":"first"]
    private let room:Value = ["id":3,"kind":"group","current_role":"member","history_after":15,"events_after":12,
                              "last_message_id":19,"last_message":"Hello ||hidden||"]

    func testFreshSignInCanOnlyBeReusedByItsConfirmedSession() async {
        let device = DeviceSession(deviceID:"first",cookie:"fixture",owner:7)
        XCTAssertTrue(device.matchesSignIn(identity,csrf:"fresh"))
        XCTAssertFalse(device.matchesSignIn(identity,csrf:"changed"))
        XCTAssertFalse(device.matchesSignIn(identity.updated(["session_id":"another"]),csrf:"fresh"))
        XCTAssertFalse(device.matchesSignIn(identity.updated(["user":["id":8]]),csrf:"fresh"))
        XCTAssertFalse(device.matchesSignIn(identity.updated(["authenticated":false]),csrf:"fresh"))
        XCTAssertFalse(device.matchesSignIn(identity.updated(["csrf_token":""]),csrf:""))
        let unconfirmed = TaktAPI(credentials:device)
        do {
            _ = try await unconfirmed.sessionForBoot(after:identity)
            XCTFail("Restoring credentials must still require a session check")
        } catch let error as ServiceError { XCTAssertEqual(error.status,401) }
        catch { XCTFail("Expected a local session rejection") }
        await unconfirmed.invalidate()
    }

    @MainActor private func opening() -> Workspace {
        let client = Workspace(api:TaktAPI(),disk:OpeningStore())
        client.account = identity["user"]
        client.session = identity
        client.phase = .ready
        client.applyState(["current_user":client.account,"chats":[room]],mergeDrafts:false,verified:true)
        client.selected = room.id
        client.chat = Conversation(room.id)
        client.loading = true
        return client
    }

    @MainActor func testOpeningSummaryIsTransientAndNeverAcknowledgesOrPersistsMessages() async {
        let client = opening()
        defer { client.snapshotJob?.cancel() }
        XCTAssertEqual(client.openingPreview,"Hello ▰▰▰")
        XCTAssertTrue(client.chat.messages.isEmpty)
        XCTAssertNil(client.chat.lastReadCandidate)
        XCTAssertTrue(client.pending.nextReceipts.isEmpty)
        let snapshot = Snapshot(owner:7,state:client.state,conversation:client.chat)
        XCTAssertTrue(snapshot.page["messages"].items.isEmpty)
        client.focus = 19
        XCTAssertNil(client.openingPreview)
        client.focus = 0
        client.loading = false
        XCTAssertNil(client.openingPreview)
        client.loading = true
        client.chat.replace(["id":20,"chat_id":3,"body":"More recent"])
        XCTAssertNil(client.openingPreview)
    }

    @MainActor func testOpeningDoesNotEchoMediaNamesBeforeHistoryArrives() async {
        let client = opening()
        defer { client.snapshotJob?.cancel() }
        let file:Value = ["id":15,"name":"private-file.jpg","content_type":"image/jpeg"]
        client.state["chats"] = [room.updated(["last_message":file["name"],"last_attachment":file])]
        XCTAssertEqual(client.openingPreview, "Фото")
        client.state["chats"] = [room.updated(["last_message":file["name"],"last_attachment":file.updated(["spoiler":true])])]
        XCTAssertEqual(client.openingPreview, "Вложение под спойлером")
    }

    @MainActor func testFailedHistoryCheckInvalidatesPreviewBeforeRetry() async {
        let client = opening()
        defer { client.snapshotJob?.cancel() }
        XCTAssertNotNil(client.openingPreview)
        // The fixture has no authenticated transport, so the request fails locally.
        do {
            try await client.loadPage(at:.latest)
            XCTFail("An unconfirmed transport must not open history")
        } catch let error as ServiceError { XCTAssertEqual(error.code,"SESSION_PENDING") }
        catch { XCTFail("Expected a local session rejection") }
        XCTAssertNil(client.openingPreview)
    }

    @MainActor func testOpeningRequiresLiveStateAndTheCurrentAdmission() async {
        let client = opening()
        defer { client.snapshotJob?.cancel() }
        client.previewUntil = ContinuousClock().now.advanced(by:.seconds(-1))
        XCTAssertNil(client.openingPreview)
        client.applyState(client.state,mergeDrafts:false)
        XCTAssertNil(client.openingPreview)
        client.applyState(client.state,mergeDrafts:false,verified:true)
        client.phase = .offline
        XCTAssertNil(client.openingPreview)
        client.phase = .ready
        client.session = identity.updated(["user":["id":8]])
        XCTAssertNil(client.openingPreview)
        client.session = identity
        client.state["chats"] = [room.updated(["history_after":19])]
        XCTAssertNil(client.openingPreview)
        client.state["chats"] = [room]
        XCTAssertNotNil(client.openingPreview)
        client.reconcileHistoryEvents([["id":13,"chat_id":3,"kind":"chat",
                                         "payload":["action":"message-deleted","message_id":19]]])
        XCTAssertNil(client.openingPreview)
        client.reconcileHistoryEvents([["id":14,"chat_id":3,"kind":"chat","payload":["action":"access-revoked"]]])
        XCTAssertEqual(client.selected,0)
        XCTAssertNil(client.openingPreview)
    }
}
