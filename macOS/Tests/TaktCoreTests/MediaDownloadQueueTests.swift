import XCTest
@testable import TaktCore

final class MediaDownloadQueueTests:XCTestCase {
    private let direct:Value = ["id":4,"kind":"direct"]
    private let group:Value = ["id":7,"kind":"group","events_after":21,"history_after":22]
    private func item(_ id:Int,chat:Int = 4) throws -> MediaSaveRequest {
        let row:Value = ["id":.integer(40+id),"chat_id":.integer(chat)]
        let origin = try XCTUnwrap(MediaOrigin(row,sharedChat:chat,owner:5,rooms:[direct,group]))
        return try XCTUnwrap(MediaSaveRequest(file:["id":.integer(id),"size":4],name:"Photo.jpg",
            origin:origin,owner:5,generation:8))
    }
    private func target() throws -> MediaDestination {
        try XCTUnwrap(MediaDestination(FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)))
    }
    private func queue(_ source:MediaSaveRequest,in downloads:inout MediaDownloadQueue) throws {
        XCTAssertTrue(downloads.begin(source))
        XCTAssertTrue(downloads.confirm(source,at:try target()))
    }

    func testTwoSlotsAndWaitingOrderSurviveChangingChatsAndViewer() throws {
        var downloads = MediaDownloadQueue()
        let photo = try item(1), video = try item(2,chat:7)
        let art = try XCTUnwrap(MediaSaveRequest(file:.none,name:"Art.jpg",path:"/api/appearance/aestryon/original/ticket",
                                              origin:nil,owner:5,generation:8))
        for source in [photo,video,art,try item(3)] { try queue(source,in:&downloads) }
        let a = try XCTUnwrap(downloads.next()), b = try XCTUnwrap(downloads.next())
        XCTAssertEqual(a.source,photo)
        XCTAssertEqual(b.source,video)
        XCTAssertNil(downloads.next())
        XCTAssertFalse(downloads.begin(photo))
        XCTAssertEqual(downloads.state(art.path),.queued)
        XCTAssertEqual(downloads.state(photo.path),.receiving(nil))
        downloads.progress(a,percent:45)
        downloads.progress(a,percent:12)
        XCTAssertEqual(downloads.state(photo.path),.receiving(45))
        XCTAssertNil(downloads.state("attachments/99"))
        XCTAssertTrue(photo.visible(owner:5,generation:8,rooms:[group,direct]))
        downloads.finish(b,retry:false)
        XCTAssertEqual(downloads.next()?.source,art)
        downloads.finish(a,retry:false)
        XCTAssertEqual(downloads.next()?.source,try item(3))
    }

    func testRetryRequiresNewDestinationAndIgnoresLateCallbacks() throws {
        var downloads = MediaDownloadQueue()
        let source = try item(1)
        try queue(source,in:&downloads)
        let failed = try XCTUnwrap(downloads.next())
        downloads.finish(failed,retry:true)
        XCTAssertEqual(downloads.failure,source)
        XCTAssertFalse(downloads.busy)
        try queue(source,in:&downloads)
        let retry = try XCTUnwrap(downloads.next())
        XCTAssertNotEqual(failed.destination.url,retry.destination.url)
        XCTAssertNil(downloads.failure)
        downloads.progress(failed,percent:100)
        downloads.finish(failed,retry:true)
        XCTAssertTrue(downloads.isActive(retry))
        XCTAssertEqual(downloads.state(source.path),.receiving(nil))
        XCTAssertNil(downloads.failure)
        XCTAssertTrue(MediaSaveRequest.canRetry(URLError(.networkConnectionLost)))
        XCTAssertTrue(MediaSaveRequest.canRetry(ServiceError("",status:503)))
        XCTAssertFalse(MediaSaveRequest.canRetry(ServiceError("",status:403)))
        XCTAssertFalse(MediaSaveRequest.canRetry(URLError(.cancelled)))
        XCTAssertFalse(MediaSaveRequest.canRetry(CancellationError()))
    }

    func testRevocationOnlyCancelsMatchingGrantAndLogoutDrainsWorkers() throws {
        var downloads = MediaDownloadQueue()
        let source = try item(1,chat:7), other = try item(2), waiting = try item(3), choosing = try item(4,chat:7)
        for request in [source,other,waiting] { try queue(request,in:&downloads) }
        let a = try XCTUnwrap(downloads.next()), b = try XCTUnwrap(downloads.next())
        XCTAssertTrue(downloads.begin(choosing))
        XCTAssertTrue(downloads.cancel { $0.origin?.removed(in:4,ids:[41]) == true }.isEmpty)
        let rooms = [direct,group.updated(["events_after":99])]
        XCTAssertEqual(downloads.cancel { !$0.visible(owner:5,generation:8,rooms:rooms) },[a.id])
        XCTAssertFalse(downloads.isActive(a))
        XCTAssertTrue(downloads.isActive(b))
        XCTAssertFalse(downloads.confirm(choosing,at:try target()))
        XCTAssertNil(downloads.next(),"An interrupted transfer holds its slot until cleanup")
        downloads.finish(a,retry:true)
        XCTAssertNil(downloads.failure)
        let c = try XCTUnwrap(downloads.next())
        XCTAssertEqual(c.source,waiting)
        downloads.finish(b,retry:true)
        XCTAssertEqual(downloads.failure,other)
        XCTAssertEqual(downloads.cancel { _ in true },[c.id])
        XCTAssertNil(downloads.failure)
        XCTAssertFalse(downloads.isActive(c))
        downloads.finish(c,retry:true)
        XCTAssertNil(downloads.failure)
        XCTAssertFalse(downloads.busy)
        XCTAssertFalse(other.visible(owner:5,generation:9,rooms:[direct]))
        XCTAssertFalse(other.visible(owner:6,generation:8,rooms:[direct]))
        XCTAssertFalse(source.visible(owner:5,generation:8,rooms:[direct,group.updated(["history_after":61])]))
    }

    func testNameUsesTheOriginalWallpaperRatherThanTheWebPPreview() {
        for ext in ["jpg","jpeg","png","webp"] {
            let original = "https://example.invalid/image." + ext.uppercased()
            XCTAssertEqual(MediaSaveRequest.wallpaperName(original),"Aestryon." + ext)
        }
        for invalid in ["","file:///image.png","https://example.invalid/image.app","https://example.invalid/file?next=.webp"] {
            XCTAssertEqual(MediaSaveRequest.wallpaperName(invalid),"Aestryon.jpg")
        }
    }

    func testDeletionClearsOnlyItsOwnRetriesAndPendingFiles() throws {
        var downloads = MediaDownloadQueue()
        let a = try item(1,chat:7), b = try item(2), c = try item(3,chat:7)
        for request in [a,b,c] { try queue(request,in:&downloads) }
        let first = try XCTUnwrap(downloads.next()), second = try XCTUnwrap(downloads.next())
        downloads.finish(first,retry:true)
        downloads.finish(second,retry:true)
        XCTAssertEqual(downloads.failure,a)
        _ = downloads.cancel { $0.origin?.removed(in:7,ids:[41,43]) == true }
        XCTAssertEqual(downloads.failure,b)
        XCTAssertNil(downloads.next())
        downloads.dismiss(b)
        XCTAssertTrue(downloads.empty)
    }

    func testUnrelatedCopyAndStaleFileTargetsAreNeverOverwritten() throws {
        let manager = FileManager.default
        let fresh = try target(), link = try target(), staging = try target()
        defer {
            for entry in [link,staging,fresh] { try? manager.removeItem(at:entry.url) }
        }
        XCTAssertNil(MediaDestination(URL(string:"https://example.invalid/file")!))
        XCTAssertNil(MediaDestination(URL(string:"file://example.invalid/file")!))
        XCTAssertNil(MediaDestination(manager.temporaryDirectory))
        try Data("original".utf8).write(to:fresh.url,options:.withoutOverwriting)
        try Data("staged".utf8).write(to:staging.url,options:.withoutOverwriting)
        try manager.createSymbolicLink(at:link.url,withDestinationURL:fresh.url)
        XCTAssertNil(MediaDestination(link.url))
        XCTAssertFalse(fresh.unchanged)
        XCTAssertThrowsError(try fresh.publish(staging.url))
        XCTAssertEqual(try Data(contentsOf:fresh.url),Data("original".utf8))
        let confirmed = try XCTUnwrap(MediaDestination(fresh.url))
        try Data("edited".utf8).write(to:fresh.url)
        XCTAssertFalse(confirmed.unchanged)
        XCTAssertThrowsError(try confirmed.publish(staging.url))
        XCTAssertEqual(try Data(contentsOf:fresh.url),Data("edited".utf8))
        let accepted = try XCTUnwrap(MediaDestination(fresh.url))
        try accepted.publish(staging.url)
        XCTAssertFalse(manager.fileExists(atPath:staging.url.path))
        XCTAssertEqual(try Data(contentsOf:fresh.url),Data("staged".utf8))
    }
}
