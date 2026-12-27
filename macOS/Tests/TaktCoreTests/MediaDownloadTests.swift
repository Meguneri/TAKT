import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import TaktCore

private final class DownloadProgressLog:@unchecked Sendable {
    private let lock = NSLock()
    private var events:[Int?] = []
    func record(_ value:Int?) { lock.lock(); defer { lock.unlock() }; events.append(value) }
    var values:[Int?] { lock.lock(); defer { lock.unlock() }; return events }
}

final class MediaDownloadTests:XCTestCase {
    private var target:URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("takt-save-test-\(UUID()).part")
    }
    private let url = URL(string:"http://127.0.0.1:1/api/attachments/8?download=1")!
    private func response(_ status:Int = 200,headers:[String:String] = [:],from origin:URL? = nil) -> HTTPURLResponse {
        let fields = ["Content-Type":"image/png","Content-Disposition":"attachment; filename=original.png"]
        return HTTPURLResponse(url:origin ?? url,statusCode:status,httpVersion:"HTTP/1.1",
                               headerFields:fields.merging(headers) { _,new in new })!
    }

    func testOnlyOriginalAttachmentsAndSignedWallpaperRoutes() throws {
        let query = ["download":"1"], original = "/api/appearance/aestryon/original/"
        XCTAssertEqual(try MediaDownloadSource(path:"attachments/8",query:query),.attachment)
        XCTAssertEqual(try MediaDownloadSource(path:original+".abc_d-9.A.B",query:[:]),.wallpaper)
        for path in ["attachments/0","attachments/01","attachments/-1","attachments/8?download=1",
                     "/api/attachments/8","https://example.invalid/api/attachments/8","attachments/8/preview"] {
            XCTAssertThrowsError(try MediaDownloadSource(path:path,query:query))
        }
        for ticket in ["",".","..","x/y","a%2Fb","x?y","a#b","a~b",String(repeating:"x",count:3073)] {
            XCTAssertThrowsError(try MediaDownloadSource(path:original+ticket,query:[:]))
        }
        XCTAssertThrowsError(try MediaDownloadSource(path:"attachments/8",query:[:]))
        XCTAssertThrowsError(try MediaDownloadSource(path:"attachments/8",query:["download":"1","playback":"1"]))
        XCTAssertThrowsError(try MediaDownloadSource(path:original+"token",query:query))
    }

    func testSessionChangesAndRollingRenewals() {
        let start = DeviceSession(deviceID:"first",cookie:".payload.time.signature",owner:7)
        var renewed = start
        renewed.cookie = ".payload.later.new"
        XCTAssertTrue(start.sameDownloadSession(as:renewed))
        renewed.owner = 8
        XCTAssertFalse(start.sameDownloadSession(as:renewed))
        renewed = start
        renewed.deviceID = "another"
        XCTAssertFalse(start.sameDownloadSession(as:renewed))
        renewed = start
        renewed.cookie = ".new.time.signature"
        XCTAssertFalse(start.sameDownloadSession(as:renewed))
    }

    func testNoLengthStillEnforcesOneHundredMiBWithoutAllocatingThePayload() throws {
        let limit = 100 * 1024 * 1024
        var count = try DownloadCount(expected:nil)
        XCTAssertNil(count.progress)
        XCTAssertFalse(count.complete)
        for _ in 0..<1600 { try count.advance(64 * 1024) }
        XCTAssertEqual(count.received,limit)
        XCTAssertTrue(count.complete)
        XCTAssertThrowsError(try count.advance(1))
        XCTAssertThrowsError(try count.advance(Int.max))
        XCTAssertThrowsError(try DownloadCount(expected:limit+1))
        XCTAssertThrowsError(try DownloadCount(expected:nil,length:limit+1))
    }

    func testStreamingIsIncrementalAndOnlyTheCallerCanReportCompletion() throws {
        let file = target, log = DownloadProgressLog()
        let stream = try MediaDownload(source:.attachment,expectedSize:6,temporary:file) { log.record($0) }
        defer { stream.discard() }
        try stream.start(response(headers:["Content-Length":"6"]),requested:url)
        try stream.append(Data("abc".utf8))
        XCTAssertEqual(try Data(contentsOf:file),Data("abc".utf8))
        XCTAssertEqual(log.values,[0,50])
        XCTAssertThrowsError(try stream.finish())
        try stream.append(Data("def".utf8))
        let saved = try stream.finish()
        XCTAssertEqual(saved.mime,"image/png")
        XCTAssertEqual(saved.size,6)
        XCTAssertTrue(saved.matches(file))
        XCTAssertFalse(saved.matches(target))
        XCTAssertEqual(try Data(contentsOf:file),Data("abcdef".utf8))
        XCTAssertEqual(log.values,[0,50,99])
        saved.removeIfOwned(file)
        XCTAssertFalse(FileManager.default.fileExists(atPath:file.path))
    }

    func testUnknownProgressAndRefusalOfAReplacedTemporaryFile() throws {
        let file = target, log = DownloadProgressLog()
        let stream = try MediaDownload(source:.wallpaper,expectedSize:nil,temporary:file) { log.record($0) }
        defer { stream.discard() }
        try stream.start(response(headers:["Content-Disposition":"attachment"]),requested:url)
        try stream.append(Data([1,2,3]))
        XCTAssertEqual(log.values,[nil])
        let saved = try stream.finish()
        XCTAssertTrue(saved.matches(file))
        let replacement = Data([4,5,6])
        try replacement.write(to:file,options:.atomic)
        defer { try? FileManager.default.removeItem(at:file) }
        XCTAssertFalse(saved.matches(file))
        saved.removeIfOwned(file)
        stream.discard()
        XCTAssertEqual(try Data(contentsOf:file),replacement)
        XCTAssertThrowsError(try MediaDownload(source:.attachment,expectedSize:nil,temporary:file) { _ in })
        XCTAssertEqual(try Data(contentsOf:file),replacement)
    }

    func testRedirectsErrorsPartialBodiesAndInvalidWallpaperAreNotDownloads() throws {
        let file = target
        for reply in [response(206),response(302),response(401),response(503),
                      response(from:URL(string:"https://example.invalid/api/attachments/8")),
                      response(headers:["Content-Disposition":"inline"]),
                      response(headers:["Content-Range":"bytes 0-2/3"]),
                      response(headers:["Content-Encoding":"gzip"]),
                      response(headers:["Content-Type":"text/html"]),
                      response(headers:["Content-Length":"104857601"]),
                      response(headers:["Content-Length":"4"])] {
            let stream = try MediaDownload(source:.wallpaper,expectedSize:3,temporary:file) { _ in }
            defer { stream.discard() }
            XCTAssertThrowsError(try stream.start(reply,requested:url))
            XCTAssertThrowsError(try stream.append(Data([1,2,3])))
            XCTAssertThrowsError(try stream.finish())
        }
    }

    func testIncompleteOrOverlongStreamDoesNotWriteTheUnexpectedChunk() throws {
        let file = target
        let stream = try MediaDownload(source:.attachment,expectedSize:nil,temporary:file) { _ in }
        defer { stream.discard() }
        try stream.start(response(headers:["Content-Length":"4"]),requested:url)
        try stream.append(Data([1,2]))
        XCTAssertThrowsError(try stream.append(Data([3,4,5])))
        XCTAssertThrowsError(try stream.finish())
        XCTAssertEqual(try Data(contentsOf:file),Data([1,2]))
        stream.discard()
        XCTAssertFalse(FileManager.default.fileExists(atPath:file.path))
    }

    func testEmptyFileRequiresExplicitZeroLengthAndCannotBeAWallpaper() throws {
        let file = target
        let stream = try MediaDownload(source:.attachment,expectedSize:nil,temporary:file) { _ in }
        defer { stream.discard() }
        try stream.start(response(headers:["Content-Length":"0"]),requested:url)
        let saved = try stream.finish()
        XCTAssertTrue(saved.matches(file))
        XCTAssertEqual(saved.size,0)
        saved.removeIfOwned(file)
        let wallpaper = try MediaDownload(source:.wallpaper,expectedSize:nil,temporary:file) { _ in }
        defer { wallpaper.discard() }
        try wallpaper.start(response(headers:["Content-Length":"0"]),requested:url)
        XCTAssertThrowsError(try wallpaper.finish())
    }
}
