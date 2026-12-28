import XCTest
@testable import TaktCore

final class AttachmentPreviewTests:XCTestCase {
    func testSingleMediaMatchesWebBoundsWithoutWideSideBarsOrCropping() {
        let picture:Value = ["width":800,"height":1280,"content_type":"image/jpeg"]
        XCTAssertEqual(AttachmentPreview.size(picture,limit:420),CGSize(width:237.5,height:380))
        XCTAssertEqual(AttachmentPreview.size(picture,limit:200),CGSize(width:200,height:320))
        XCTAssertEqual(AttachmentPreview.size(picture.updated(["width":3000,"height":1500]),limit:420),
                       CGSize(width:380,height:190))
        XCTAssertEqual(AttachmentPreview.size(picture.updated(["width":88,"height":100]),limit:420),
                       CGSize(width:88,height:100))
        let movie:Value = ["content_type":"video/mp4"]
        XCTAssertEqual(AttachmentPreview.size(movie,limit:420),CGSize(width:340,height:191.25))
        XCTAssertEqual(AttachmentPreview.size(movie,limit:420,decoded:CGSize(width:500,height:1000)),
                       CGSize(width:210,height:420))
        XCTAssertEqual(AttachmentPreview.size(picture.updated(["height":0]),limit:248),CGSize(width:248,height:248))
        XCTAssertEqual(AttachmentPreview.display.pixelLimit,1140)
        XCTAssertEqual(AttachmentPreview.thumb.pixelLimit,700)
    }
    func testTileCropsOnlyPhotoAlbums() {
        let photo:Value = ["id":1,"content_type":"image/jpeg"]
        let second:Value = ["id":2,"content_type":"image/webp"]
        XCTAssertFalse(AttachmentPreview.cropsToFill([photo]))
        XCTAssertTrue(AttachmentPreview.cropsToFill([photo,second]))
        XCTAssertFalse(AttachmentPreview.cropsToFill([photo,["id":3,"content_type":"video/mp4"]]))
        XCTAssertFalse(AttachmentPreview.cropsToFill([["id":4,"kind":"video"],photo]))
    }

    @MainActor func testPreparingFrameRetriesTheSamePreviewAfterRequestedDelay() async throws {
        for preview in [AttachmentPreview.thumb,.display] {
            var requests:[String] = [], waits:[UInt64] = []
            let frame = try await preview.load(pause:{ waits.append($0) }) { size -> String in
                requests.append(size.rawValue)
                if requests.count == 1 {
                    throw ServiceError("Preparing",status:503,code:"PREVIEW_UNAVAILABLE",retryAfter:2)
                }
                return "frame"
            }
            XCTAssertEqual(frame,"frame")
            XCTAssertEqual(requests,[preview.rawValue,preview.rawValue])
            XCTAssertEqual(waits,[2_000_000_000])
        }
    }

    @MainActor func testUnavailablePreviewNeverRequestsOriginalOrRetriesForever() async {
        for (status,delay,retries) in [(401,2,0),(403,2,0),(404,2,0),(415,2,0),(422,2,0),
                                      (429,2,0),(503,11,0),(503,0,1),(503,3,1)] {
            var requests:[String] = []
            do {
                let _:Int = try await AttachmentPreview.display.load(pause:{ _ in }) { size in
                    requests.append(size.rawValue)
                    throw ServiceError("Unavailable",status:status,code:"PREVIEW_UNAVAILABLE",retryAfter:delay)
                }
                XCTFail("A failed preview must not claim success")
            } catch { XCTAssertEqual((error as? ServiceError)?.status,status) }
            XCTAssertEqual(requests,Array(repeating:"display",count:1+retries))
        }
    }

    @MainActor func testLeavingTheTileDuringBackoffCancelsTheSecondRequest() async {
        var attempts = 0
        let task = Task { @MainActor in
            let _:Int = try await AttachmentPreview.thumb.load(pause:{ _ in
                withUnsafeCurrentTask { $0?.cancel() }
            }) { _ in
                attempts += 1
                throw ServiceError("Preparing",status:503,code:"PREVIEW_UNAVAILABLE",retryAfter:2)
            }
        }
        do { try await task.value; XCTFail("Expected cancellation") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(attempts,1)
    }
}
