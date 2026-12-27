import XCTest
@testable import TaktCore

final class SupportTimingsTests: XCTestCase {
    func testLastMinuteHasOnlyCountsAndMaximumsByOperation() {
        var window = SupportTimings()
        let sec: UInt64 = 1_000_000_000
        let first = window.begin(.history,now:0)
        window.finish(first,now:12_000_000)
        let second = window.begin(.history,now:sec)
        window.finish(second,now:sec+7_000_000)
        let send = window.begin(.acknowledgement,now:sec)
        window.finish(send,now:2*sec)
        let results = window.summary(now:59*sec)
        XCTAssertEqual(results[.history],.init(count:2,maximumMS:12))
        XCTAssertEqual(results[.acknowledgement],.init(count:1,maximumMS:1000))
        XCTAssertEqual(window.summary(now:60*sec)[.history],.init(count:1,maximumMS:7))
        XCTAssertTrue(window.summary(now:62*sec).isEmpty)
    }
    func testSpanningBackgroundAndOldSessionRequestsAreDiscarded() {
        var window = SupportTimings()
        let foreground = window.begin(.history,now:0)
        window.setForeground(false)
        XCTAssertNil(window.begin(.history,now:1))
        window.setForeground(true)
        window.finish(foreground,now:2)
        XCTAssertTrue(window.summary(now:3).isEmpty)
        let old = window.begin(.history,now:4)
        let completed = window.begin(.history,now:5)
        window.finish(completed,now:6)
        window.clear()
        window.finish(old,now:7)
        XCTAssertTrue(window.summary(now:8).isEmpty)
    }
    func testOnlyOptedInBugReportsIncludeReviewedSnapshotWithoutTruncating() {
        func body(_ kind:String,_ include:Bool,_ raw:String = " hello ") -> String {
            SupportDetails.compose(raw,kind:kind,snapshot:"max 42 ms",include:include)
        }
        XCTAssertEqual(body("bug",true),"hello\n\nmax 42 ms")
        XCTAssertEqual(body("bug",false),"hello")
        XCTAssertEqual(body("account",true),"hello")
        XCTAssertEqual(body("complaint",true),"hello")
        XCTAssertEqual(body("bug",true," \n "),"")
        XCTAssertGreaterThan(body("bug",true,String(repeating:"🌄",count:2000)).unicodeScalars.count,2000)
    }
}
