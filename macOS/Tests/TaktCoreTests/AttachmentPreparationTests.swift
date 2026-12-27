import XCTest
@testable import TaktCore

private actor AttachmentStore:LocalStorage {
    private var bytes:[String:Data] = [:]
    func read(_ key:String) -> Data? { bytes[key] }
    private var onWrite:(@Sendable () async -> Void)?
    private var failOnce = false
    func failNextSnapshot() { failOnce = true }
    func pauseUpload(_ action:@escaping @Sendable () async -> Void) { onWrite = action }
    func write(_ data:Data?,to key:String) async throws {
        if key == "delivery" && failOnce {
            failOnce = false
            throw CocoaError(.fileWriteOutOfSpace)
        }
        bytes[key] = data
        if key.hasPrefix("blob-"), data != nil, let action = onWrite {
            onWrite = nil
            await action()
        }
    }
    func snapshot() throws -> DeliveryState {
        try JSONDecoder().decode(DeliveryState.self,from:XCTUnwrap(bytes["delivery"]))
    }
}

@MainActor final class AttachmentPreparationTests:XCTestCase {
    private let group:Value = ["id":42,"kind":"group","events_after":7,"history_after":8]
    private let direct:Value = ["id":9,"kind":"direct"]
    private let disk = AttachmentStore()
    private var resume:CheckedContinuation<Void,Never>?

    private func workspace() -> Workspace {
        let client = Workspace(api:TaktAPI(),disk:disk)
        client.account = ["id":5]
        client.pending = DeliveryState(owner:5)
        client.phase = .offline
        client.state = ["chats":[group,direct]]
        client.selected = 42
        return client
    }
    private func hold() async { await withCheckedContinuation { resume = $0 } }
    private func waitForRead() async throws {
        for _ in 0..<2000 {
            if resume != nil { return }
            try await Task.sleep(nanoseconds:1_000_000)
        }
        throw URLError(.timedOut)
    }
    private func release() { resume?.resume(); resume = nil }
    private func image(_ i:Int) -> (LocalUpload,Data) {
        (LocalUpload(id:"test-\(i)",name:"\(i).jpg",mime:"image/jpeg"),Data([UInt8(i)]))
    }

    func testEnterCannotSplitAnAlbumAndLeavingWaitsForTheOriginalDraft() async throws {
        let client = workspace()
        let caption = Draft("Caption",replyingTo:11,excerpt:"Reply")
        client.updateDraft(caption)
        let work = try XCTUnwrap(client.prepareAttachments(count:2) { index in
            if index == 1 { await self.hold() }
            return self.image(index)
        })
        XCTAssertTrue(client.preparingAttachments)
        client.sendComposer()
        XCTAssertTrue(client.pending.items.isEmpty)
        try await waitForRead()
        defer { release() }
        XCTAssertEqual(client.composer.files.map(\.id),["test-0"])
        client.sendComposer()
        XCTAssertTrue(client.pending.items.isEmpty)
        client.selected = 9
        XCTAssertFalse(client.preparingAttachments)
        client.updateDraft(Draft("Other"))
        client.sendComposer()
        XCTAssertEqual(client.pending.items.map(\.chat),[9])
        let leaving = Task {
            try await client.saveForUserAction()
            return try await disk.snapshot()
        }
        try await Task.sleep(nanoseconds:30_000_000)
        release()
        try await work.value
        let saved = try await leaving.value
        XCTAssertEqual(saved.drafts[42]?.files.map(\.id),["test-0","test-1"])
        XCTAssertEqual(saved.drafts[42]?.text,caption)
        XCTAssertTrue(client.composer.files.isEmpty)
        let bytes = await disk.read("blob-test-1")
        XCTAssertEqual(bytes,Data([1]))
        let reopened = workspace()
        reopened.pending = saved
        reopened.sendComposer()
        XCTAssertEqual(reopened.pending.items.last?.uploads.map(\.id),["test-0","test-1"])
        XCTAssertEqual(reopened.pending.items.last?.draft,caption)
    }

    func testPreparingReservesCapacityAndPreservesTheOrderOfAnotherPaste() async throws {
        let client = workspace()
        let first = try XCTUnwrap(client.prepareAttachments(count:1) { _ in
            await self.hold()
            return self.image(1)
        })
        let paste = try XCTUnwrap(client.prepareAttachments(count:1) { _ in self.image(2) })
        XCTAssertNil(client.prepareAttachments(count:19) { i in self.image(i) })
        try await waitForRead()
        client.updateDraft(Draft("New caption"))
        release()
        try await first.value
        try await paste.value
        XCTAssertEqual(client.composer.files.map(\.id),["test-1","test-2"])
        XCTAssertEqual(client.composer.text.body,"New caption")
        XCTAssertFalse(client.preparingAttachments)
    }

    func testOldImportCannotEnterANewAdmissionOrAnotherAccount() async throws {
        enum Change:CaseIterable { case rejoin, revoke, owner, logout }
        for action in Change.allCases {
            let client = workspace()
            let work = try XCTUnwrap(client.prepareAttachments(count:1) { _ in
                await self.hold()
                return self.image(3)
            })
            try await waitForRead()
            switch action {
            case .logout: client.finish(revoked:true)
            case .owner:
                client.account = ["id":6]
                client.pending = DeliveryState(owner:6)
            case .rejoin: client.state = ["chats":[group.updated(["events_after":70]),direct]]
            case .revoke:
                client.selected = 9
                client.applyState(["current_user":client.account,"chats":[direct]],mergeDrafts:false)
                client.applyState(["current_user":client.account,"chats":[direct,group]],mergeDrafts:false)
            }
            release()
            do { try await work.value; XCTFail("A revoked import completed") } catch is CancellationError {}
            XCTAssertTrue(client.composer.files.isEmpty)
            let bytes = await disk.read("blob-test-3")
            XCTAssertNil(bytes)
        }
    }

    func testQuitRetriesTheFinalSnapshotAfterImportWithoutSending() async throws {
        let client = workspace()
        await disk.failNextSnapshot()
        let work = try XCTUnwrap(client.prepareAttachments(count:1) { _ in
            await self.hold()
            return self.image(4)
        })
        try await waitForRead()
        let leaving = Task { try await client.saveForUserAction() }
        await Task.yield()
        release()
        try await work.value
        try await leaving.value
        let saved = try await disk.snapshot()
        XCTAssertEqual(saved.drafts[42]?.files.map(\.id),["test-4"])
        XCTAssertTrue(saved.items.isEmpty)
        XCTAssertFalse(client.deliveryWriteFailed)
    }

    func testVoiceMemoStillRequiresTheOriginalChatToStayOpen() async throws {
        let client = workspace()
        await disk.pauseUpload { await self.hold() }
        let work = try XCTUnwrap(client.prepareAttachments(count:1) { _ in
            (LocalUpload(id:"voice",name:"Voice.m4a",mime:"audio/mp4",voice:true),Data([1]))
        })
        try await waitForRead()
        client.selected = 9
        release()
        do { try await work.value; XCTFail("Left the recording chat") } catch is CancellationError {}
        let orphan = await disk.read("blob-voice")
        XCTAssertNil(orphan)
        XCTAssertTrue(client.pending.drafts.isEmpty)
    }

    func testCancelAfterWritingBytesKeepsOnlyTheAlreadyAcceptedFiles() async throws {
        let client = workspace()
        try await client.stage(image(1).0,bytes:image(1).1,for:42)
        await disk.pauseUpload { await self.hold() }
        let next = try XCTUnwrap(client.prepareAttachments(count:1) { _ in self.image(2) })
        try await waitForRead()
        client.cancelPreparation()
        XCTAssertFalse(client.preparingAttachments)
        release()
        do { try await next.value; XCTFail("A cancelled file was accepted") } catch is CancellationError {}
        try await client.saveForUserAction()
        let orphan = await disk.read("blob-test-2"), retained = await disk.read("blob-test-1")
        XCTAssertNil(orphan)
        XCTAssertEqual(retained,Data([1]))
        let saved = try await disk.snapshot()
        XCTAssertEqual(saved.drafts[42]?.files.map(\.id),["test-1"])
    }
}
