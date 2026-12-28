import Foundation
import XCTest
@testable import TaktCore

private actor SlowPreviewStorage {
    private var gate:CheckedContinuation<Void,Never>?
    private var open = false
    private(set) var saved:[Data] = []

    func save(_ data:Data,started:XCTestExpectation) async {
        started.fulfill()
        if !open { await withCheckedContinuation { gate = $0 } }
        // Deliberately ignore cancellation, like a synchronous file replacement.
        saved.append(data)
    }
    func resume() {
        open = true
        gate?.resume()
        gate = nil
    }
    func clear() { saved.removeAll() }
}

final class PreviewWriteBufferTests:XCTestCase {
    func testPreviewReturnsWhileStorageIsBlockedAndRemainsReadable() async {
        let storage = SlowPreviewStorage(), buffer = PreviewWriteBuffer()
        let bytes = Data([1,2,3])
        let started = expectation(description:"write reached storage")
        let displayed = expectation(description:"preview available before storage returns")
        let load = Task {
            let result = await buffer.stage(bytes,key:"portrait",generation:0) { value in
                await storage.save(value,started:started)
            }
            XCTAssertEqual(result,.queued)
            displayed.fulfill()
        }
        await fulfillment(of:[started,displayed],timeout:2)
        let pending = await buffer.pending("portrait",generation:0)
        let saved = await storage.saved
        XCTAssertEqual(pending,bytes)
        XCTAssertEqual(saved,[])
        let duplicate = await buffer.stage(bytes,key:"portrait",generation:0) { _ in XCTFail("duplicate write") }
        XCTAssertEqual(duplicate,.queued)
        await storage.resume()
        await load.value
        await buffer.drain()
        let persisted = await storage.saved
        let released = await buffer.pending("portrait",generation:0)
        XCTAssertEqual(persisted,[bytes])
        XCTAssertNil(released)
    }

    func testActiveAndQueuedBytesAndCountAreBounded() async {
        let storage = SlowPreviewStorage(), buffer = PreviewWriteBuffer(maxBytes:5,maxEntries:2)
        let started = expectation(description:"active write")
        let a = await buffer.stage(Data([1,2]),key:"a",generation:0) { value in
            await storage.save(value,started:started)
        }
        await fulfillment(of:[started],timeout:2)
        let tooBig = await buffer.stage(Data(count:4),key:"large",generation:0) { _ in XCTFail("over budget") }
        let b = await buffer.stage(Data([3]),key:"b",generation:0) { _ in }
        let tooMany = await buffer.stage(Data([4]),key:"c",generation:0) { _ in XCTFail("too many entries") }
        XCTAssertEqual([a,tooBig,b,tooMany],[.queued,.inline,.queued,.inline])
        await storage.resume()
        await buffer.drain()
        let available = await buffer.stage(Data(count:5),key:"new",generation:0) { _ in }
        XCTAssertEqual(available,.queued)
        await buffer.drain()
    }

    func testClearDropsWaitingWritesAndDrainsAnAlreadyStartedReplacement() async {
        let storage = SlowPreviewStorage(), buffer = PreviewWriteBuffer()
        let started = expectation(description:"active write")
        _ = await buffer.stage(Data([1]),key:"first",generation:0) { value in
            await storage.save(value,started:started)
        }
        await fulfillment(of:[started],timeout:2)
        _ = await buffer.stage(Data([2]),key:"waiting",generation:0) { _ in XCTFail("write after purge") }
        let purge = Task {
            await buffer.invalidate(to:1)
            await storage.clear()
        }
        let deadline = ContinuousClock.now.advanced(by:.seconds(2))
        while await buffer.pending("waiting",generation:0) != nil, ContinuousClock.now < deadline {
            await Task.yield()
        }
        let stale = await buffer.stage(Data([3]),key:"late",generation:0) { _ in XCTFail("late fetch") }
        XCTAssertEqual(stale,.expired)
        await storage.resume()
        await purge.value
        await buffer.drain()
        let persisted = await storage.saved
        XCTAssertEqual(persisted,[])
        let fresh = await buffer.stage(Data([4]),key:"first",generation:1) { _ in }
        XCTAssertEqual(fresh,.queued)
        await buffer.drain()
    }
}
