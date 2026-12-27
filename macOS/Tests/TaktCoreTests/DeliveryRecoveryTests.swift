import XCTest
@testable import TaktCore

private actor RecoverableDisk:LocalStorage {
    enum Failure:Error { case full, timeout }
    private var bytes:Data?
    private var full = true
    private var pause = false
    private var suspended:CheckedContinuation<Void,Never>?
    private(set) var attempts = 0

    func read(_ key:String) throws -> Data? { key == "delivery" ? bytes : nil }
    func write(_ data:Data?,to key:String) async throws {
        guard key == "delivery" else { return }
        attempts += 1
        guard !full else { throw Failure.full }
        if pause {
            pause = false
            await withCheckedContinuation { suspended = $0 }
        }
        bytes = data
    }
    func recover(hold:Bool = false) { full = false; pause = hold }
    func waitForWrite() async throws {
        for _ in 0..<2000 {
            if suspended != nil { return }
            try await Task.sleep(nanoseconds:1_000_000)
        }
        pause = false
        throw Failure.timeout
    }
    func release() { suspended?.resume(); suspended = nil }
}

@MainActor final class DeliveryRecoveryTests:XCTestCase {
    private func workspace(_ disk:RecoverableDisk) -> Workspace {
        let client = Workspace(api:TaktAPI(),disk:disk)
        client.phase = .offline
        client.account = ["id":7]
        client.pending = DeliveryState(owner:7)
        client.state = ["chats":[["id":41,"kind":"direct"]]]
        client.selected = 41
        return client
    }
    private func failWrite(_ client:Workspace) async throws {
        client.updateDraft(Draft("Draft",replyingTo:3,excerpt:"Quote"))
        do {
            try await client.waitForWrites()
            XCTFail("The disk should have rejected the snapshot")
        } catch RecoverableDisk.Failure.full {}
        XCTAssertTrue(client.deliveryWriteFailed)
    }
    private func snapshot(_ disk:RecoverableDisk) async throws -> DeliveryState {
        let bytes = try await disk.read("delivery")
        return try JSONDecoder().decode(DeliveryState.self,from:XCTUnwrap(bytes))
    }

    func testUserRetryOnlyPersistsAndDoesNotRestartAnUnsentMessage() async throws {
        let disk = RecoverableDisk(), client = workspace(disk)
        let item = Outgoing(owner:7,chat:41,draft:Draft("Keep unsent"))
        try client.pending.enqueue(item)
        client.pending.fail(id:item.id,ServiceError("Rejected",status:403))
        try await failWrite(client)
        let expected = client.pending
        client.sendComposer()
        XCTAssertEqual(client.pending,expected)
        do {
            try await client.saveForUserAction()
            XCTFail("The disk is still full")
        } catch let error as ServiceError { XCTAssertEqual(error.code,"DELIVERY_NOT_SAVED") }
        let failedAttempts = await disk.attempts
        XCTAssertEqual(failedAttempts,2)
        XCTAssertTrue(client.deliveryWriteFailed)
        await disk.recover()
        try await client.saveForUserAction()
        try await client.saveForUserAction()
        let total = await disk.attempts
        XCTAssertEqual(total,3)
        XCTAssertFalse(client.deliveryWriteFailed)
        let saved = try await snapshot(disk)
        XCTAssertEqual(saved,expected)
        XCTAssertEqual(saved.items.first?.error,"Rejected")
        XCTAssertTrue(saved.ready().isEmpty)
        XCTAssertTrue(client.sending.isEmpty)
        XCTAssertNil(client.flushJob)
        let restarted = workspace(disk)
        restarted.pending = saved
        XCTAssertEqual(restarted.composer.text,client.composer.text)
        XCTAssertTrue(restarted.pending.ready().isEmpty)
    }

    func testLeaveWaitsForTheNewestEditDuringRecovery() async throws {
        let disk = RecoverableDisk(), client = workspace(disk)
        try await failWrite(client)
        await disk.recover(hold:true)
        let leaving = Task { try await client.saveForUserAction() }
        try await disk.waitForWrite()
        client.updateDraft(Draft("Edited while saving"))
        await disk.release()
        try await leaving.value
        let saved = try await snapshot(disk)
        XCTAssertEqual(saved.drafts[41]?.text.body,"Edited while saving")
        XCTAssertEqual(saved,client.pending)
        XCTAssertFalse(client.deliveryWriteFailed)
    }

    func testOldSessionCannotRetryOrCompleteAProfileChange() async throws {
        let disk = RecoverableDisk(), client = workspace(disk)
        try await failWrite(client)
        await disk.recover(hold:true)
        client.account = ["id":8]
        do {
            try await client.saveForUserAction()
            XCTFail("The pending queue belongs to another account")
        } catch is CancellationError {}
        let count = await disk.attempts
        XCTAssertEqual(count,1)
        client.account = ["id":7]
        let leaving = Task { try await client.saveForUserAction() }
        try await disk.waitForWrite()
        client.finish(revoked:true)
        await disk.release()
        do {
            try await leaving.value
            XCTFail("An old write cannot approve leaving a replacement session")
        } catch is CancellationError {}
        XCTAssertFalse(client.deliveryWriteFailed)
        XCTAssertEqual(client.pending.owner,0)
        XCTAssertEqual(client.phase,.ended)
    }
}
