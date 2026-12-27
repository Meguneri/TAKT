import XCTest
@testable import TaktCore

final class SavedMessageTests:XCTestCase {
    func testUnknownStatusDoesNotOfferARemovalOrAnUnconfirmedAdd() throws {
        for response:Value in [.none,[:],["copy_id":0],["copy_id":-3],["copy_id":"123"],["copy_id":true]] {
            XCTAssertNil(SavedMessageAction(owner:7,source:21,response:response))
        }
        let add = try XCTUnwrap(SavedMessageAction(owner:7,source:21,response:["copy_id":.none]))
        XCTAssertNil(add.copyID)
        XCTAssertFalse(add.removes)
    }

    func testMenuChoiceBelongsToOneAccountOneMessageAndOneCopy() throws {
        let seen = try XCTUnwrap(SavedMessageAction(owner:7,source:21,response:["copy_id":39]))
        XCTAssertTrue(seen.removes)
        XCTAssertTrue(seen.matches(owner:7,source:21))
        XCTAssertFalse(seen.matches(owner:8,source:21))
        XCTAssertFalse(seen.matches(owner:7,source:22))
        let newer = try XCTUnwrap(SavedMessageAction(owner:7,source:21,response:["copy_id":61]))
        XCTAssertNotEqual(seen,newer)
        XCTAssertEqual(seen.copyID,39)
        XCTAssertNil(SavedMessageAction(owner:0,source:21,response:["copy_id":39]))
        XCTAssertNil(SavedMessageAction(owner:7,source:0,response:["copy_id":39]))
    }
}
