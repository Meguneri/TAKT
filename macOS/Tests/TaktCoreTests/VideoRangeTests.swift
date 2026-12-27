import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import TaktCore

private let block = MediaPart.blockSize

private func reply(_ data:Data, status:Int = 206, range:Range<Int>?, header:String? = nil,
                   tag:String = "\"v1\"", mime:String = "video/mp4", encoding:String = "identity") throws -> MediaPart {
    var fields = ["Content-Type":mime,"Content-Length":String(data.count),"Content-Encoding":encoding,"ETag":tag]
    if let header { fields["Content-Range"] = header }
    let url = URL(string:"https://fixture.invalid/api/attachments/7")!
    let response = HTTPURLResponse(url:url,statusCode:status,httpVersion:"HTTP/1.1",headerFields:fields)!
    return try MediaPart(data,response:response,range:range)
}

private func slice(_ bytes:Data, range:Range<Int>, tag:String = "\"v1\"") throws -> MediaPart {
    let end = min(bytes.count,range.upperBound)
    return try reply(bytes.subdata(in:range.lowerBound..<end),range:range,
                     header:"bytes \(range.lowerBound)-\(end-1)/\(bytes.count)",tag:tag)
}

private actor Recorder {
    var authorized = true
    func revoke() { authorized = false }
    var requests:[Range<Int>] = []
    var saved:[Data] = []
    var validators:[String?] = []
    var gate:CheckedContinuation<Void,Never>?
    func request(_ bytes:Data,range:Range<Int>,validator:String?) throws -> MediaPart {
        requests.append(range)
        validators.append(validator)
        return try slice(bytes,range:range)
    }
    func save(_ data:Data) { saved.append(data) }
    func hold(_ started:XCTestExpectation) async {
        await withCheckedContinuation { gate = $0; started.fulfill() }
    }
    func release() { gate?.resume(); gate = nil }
}

final class VideoRangeTests:XCTestCase {
    func testForwardedAttachmentAccessFollowsItsMessageAndGroupAdmission() throws {
        let direct:Value = ["id":3,"kind":"direct"]
        let group:Value = ["id":42,"kind":"group","events_after":100,"history_after":10]
        let chats = [direct,group]
        let personal:Value = ["id":13,"chat_id":3,"attachments":[["id":7]]]
        let forwarded:Value = ["id":56,"chat_id":42,"attachments":[["id":7]],"saved_source":["chat_id":3]]
        let fromDirect = try XCTUnwrap(MediaOrigin(personal,sharedChat:0,owner:5,rooms:chats))
        let fromGroup = try XCTUnwrap(MediaOrigin(forwarded,sharedChat:0,owner:5,rooms:chats))
        let fromShared = try XCTUnwrap(MediaOrigin(forwarded,sharedChat:42,owner:5,rooms:chats))
        XCTAssertEqual(fromShared,fromGroup)
        XCTAssertEqual(fromShared.chat,42)
        XCTAssertNotEqual(fromDirect,fromGroup)
        XCTAssertTrue(fromDirect.visible(owner:5,rooms:[direct]))
        XCTAssertFalse(fromGroup.visible(owner:5,rooms:[direct]))
        XCTAssertTrue(fromGroup.visible(owner:5,rooms:[group]))
        XCTAssertFalse(fromDirect.visible(owner:5,rooms:[group]))
        XCTAssertFalse(fromGroup.visible(owner:6,rooms:chats))
        XCTAssertFalse(fromShared.visible(owner:5,rooms:[direct,group.updated(["events_after":200])]))
        XCTAssertFalse(fromShared.visible(owner:5,rooms:[direct,group.updated(["history_after":60])]))
        XCTAssertNil(MediaOrigin(personal,sharedChat:42,owner:5,rooms:chats))
        XCTAssertNil(MediaOrigin(forwarded.updated(["id":10]),sharedChat:42,owner:5,rooms:chats))
        XCTAssertNil(MediaOrigin(forwarded,sharedChat:42,owner:5,rooms:[direct]))
    }

    func testGIFBudgetUsesTheEntireLogicalCanvas() throws {
        let header = Data("GIF89a".utf8) + Data([0x40,1,0xf0,0,0,0,0])
        let canvas = try XCTUnwrap(GIFPlayback.canvas(header,frames:12))
        XCTAssertEqual(canvas.width,320)
        XCTAssertEqual(canvas.height,240)
        XCTAssertNil(GIFPlayback.canvas(header,frames:1))
        XCTAssertNil(GIFPlayback.canvas(header,frames:500))
        XCTAssertNil(GIFPlayback.canvas(header,frames:501))
        XCTAssertNil(GIFPlayback.canvas(Data(header.prefix(9)),frames:2))
        XCTAssertNil(GIFPlayback.canvas(Data(repeating:7,count:13),frames:2))
        XCTAssertNil(GIFPlayback.canvas(Data("GIF87a".utf8)+Data([1,32,2,0,0,0,0]),frames:2))
    }

    func testResourceLoaderOffsetsAreBoundedBeforeArithmetic() throws {
        XCTAssertEqual(try VideoSource.requested(10,current:14,length:10,toEnd:false,count:99),14..<20)
        XCTAssertEqual(try VideoSource.requested(10,current:0,length:1,toEnd:true,count:99),10..<99)
        XCTAssertEqual(try VideoSource.requested(98,current:0,length:Int.max,toEnd:false,count:99),98..<99)
        XCTAssertEqual(try VideoSource.requested(99,current:0,length:0,toEnd:true,count:99),99..<99)
        XCTAssertThrowsError(try VideoSource.requested(-1,current:0,length:1,toEnd:true,count:10))
        XCTAssertThrowsError(try VideoSource.requested(0,current:-1,length:1,toEnd:true,count:10))
        XCTAssertThrowsError(try VideoSource.requested(0,current:6,length:5,toEnd:false,count:10))
        XCTAssertThrowsError(try VideoSource.requested(Int64.max,current:0,length:Int.max,toEnd:false,count:10))
        XCTAssertThrowsError(try VideoSource.requested(1,current:1,length:-1,toEnd:false,count:10))
    }

    func testRangeRequiresTheExactOffsetLengthAndSafeTotal() throws {
        let data = Data([3,4,5])
        let last = try reply(data,range:3..<100,header:"bytes 3-5/6")
        XCTAssertEqual(last.total,6)
        XCTAssertTrue(last.partial)
        for header in ["bytes 0-2/6","bytes 3-5/9","bytes 3-4/6","bytes 3-5/*",
                       "bytes 3-5/0","bytes 3-5/\(MediaPart.maximum+1)","bytes 3-5/6, 7-8/9"] {
            XCTAssertThrowsError(try reply(data,range:3..<100,header:header))
        }
        XCTAssertThrowsError(try reply(data,range:3..<6))
        XCTAssertThrowsError(try reply(data,range:3..<6,header:"bytes 3-5/6",encoding:"gzip"))
        XCTAssertThrowsError(try reply(data,status:200,range:3..<6))
        XCTAssertThrowsError(try reply(data,status:200,range:0..<3,header:"bytes 0-2/3"))
        XCTAssertThrowsError(try reply(data,status:404,range:0..<3))
    }

    func testInitialFullResponseSupportsOldServersWithoutSubsequentNetworkReads() async throws {
        let bytes = Data(repeating:42,count:block+17)
        for requested:Range<Int>? in [0..<block,nil] {
            let first = try reply(bytes,status:200,range:requested)
            XCTAssertFalse(first.partial)
            let source = VideoSource(first:first,cacheLimit:0,save:{ _ in XCTFail("Cache disabled") }) { _,_ in
                throw ServiceError("Unexpected network read")
            }
            let head = try await source.next(0..<bytes.count)
            let tail = try await source.next(block..<bytes.count)
            XCTAssertEqual(head.count,block)
            XCTAssertEqual(head+tail,bytes)
        }
    }

    func testSeekLoadsOnlyTheRequestedBlocksAndCommitsOneCompleteOfflineCopy() async throws {
        let bytes = Data(repeating:1,count:block) + Data(repeating:2,count:block) + Data([3,4,5])
        let recorder = Recorder()
        let first = try slice(bytes,range:0..<block)
        let source = VideoSource(first:first,cacheLimit:bytes.count,save:{ await recorder.save($0) }) { range,tag in
            try await recorder.request(bytes,range:range,validator:tag)
        }
        let head = try await source.next(0..<bytes.count)
        XCTAssertEqual(head,bytes.prefix(block))
        let tail = try await source.next((bytes.count-2)..<bytes.count)
        XCTAssertEqual(tail,Data([4,5]))
        let partial = await recorder.saved
        XCTAssertTrue(partial.isEmpty)
        let middle = try await source.next((block+5)..<(block+9))
        XCTAssertEqual(middle,Data(repeating:2,count:4))
        _ = try await source.next((block+100)..<bytes.count)
        let requests = await recorder.requests, saved = await recorder.saved, tags = await recorder.validators
        XCTAssertEqual(requests,[(2*block)..<bytes.count,block..<(2*block)])
        XCTAssertEqual(tags,["\"v1\"","\"v1\""])
        XCTAssertEqual(saved,[bytes])
    }

    func testChangedEntityAndDeniedRangeNeverCompleteAnOfflineFile() async throws {
        let bytes = Data(repeating:7,count:block+5)
        for status in [0,401,403,404] {
            let source = VideoSource(first:try slice(bytes,range:0..<block),cacheLimit:bytes.count,
                                     save:{ _ in XCTFail("Unexpected cache write") }) { range,_ in
                if status != 0 { throw ServiceError("Denied",status:status) }
                return try slice(bytes,range:range,tag:"\"v2\"")
            }
            for range in [block..<bytes.count,0..<1] {
                do {
                    _ = try await source.next(range)
                    XCTFail("Must not splice a different or denied entity, or replay earlier data")
                } catch let error as ServiceError {
                    XCTAssertEqual(error.status,status)
                }
            }
        }
    }

    func testOwnerCheckAlsoAppliesToTheInitialAndCompleteInMemoryData() async throws {
        let bytes = Data(repeating:7,count:block+5)
        for first in [try slice(bytes,range:0..<block),try reply(bytes,status:200,range:0..<block)] {
            let recorder = Recorder()
            let source = VideoSource(first:first,cacheLimit:0,save:{ _ in },
                                     authorized:{ await recorder.authorized }) { _,_ in
                throw ServiceError("Unexpected network read")
            }
            let head = try await source.next(0..<8)
            XCTAssertEqual(head,bytes.prefix(8))
            await recorder.revoke()
            do {
                _ = try await source.next(0..<8)
                XCTFail("A closed account must not supply cached blocks")
            } catch is CancellationError {}
        }
    }

    func testLateNetworkReplyAfterCancellationIsNotDeliveredOrCached() async throws {
        let bytes = Data(repeating:9,count:block+3)
        let started = expectation(description:"Blocked range")
        let recorder = Recorder()
        let source = VideoSource(first:try slice(bytes,range:0..<block),cacheLimit:bytes.count,
                                 save:{ _ in XCTFail("Cancelled cache write") }) { range,_ in
            await recorder.hold(started)
            return try slice(bytes,range:range)
        }
        let reader = Task { try await source.next(block..<bytes.count) }
        await fulfillment(of:[started],timeout:3)
        reader.cancel()
        await recorder.release()
        do {
            _ = try await reader.value
            XCTFail("Delivered after cancellation")
        } catch is CancellationError {}
    }

    func testUncachedMovieKeepsOnlyAWorkingSet() async throws {
        let bytes = Data(repeating:2,count:6*block)
        let recorder = Recorder()
        let source = VideoSource(first:try slice(bytes,range:0..<block),cacheLimit:bytes.count-1,
                                 save:{ _ in XCTFail("Over cache limit") }) { range,tag in
            try await recorder.request(bytes,range:range,validator:tag)
        }
        for index in [1,2,3,4,5,5,1] { _ = try await source.next((index*block)..<bytes.count) }
        let requests = await recorder.requests
        XCTAssertEqual(requests.map(\.lowerBound),[1,2,3,4,5,1].map { $0*block })
    }
}
