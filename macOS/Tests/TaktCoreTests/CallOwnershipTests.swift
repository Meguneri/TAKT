import XCTest
@testable import TaktCore

final class CallOwnershipTests: XCTestCase {
    func testDisconnectedCameraDoesNotOpenAnotherDevice() {
        let devices = ["internal","external"]
        XCTAssertEqual(CallCamera.resolve("",available:devices),"internal")
        XCTAssertEqual(CallCamera.resolve("external",available:devices),"external")
        XCTAssertNil(CallCamera.resolve("external",available:["internal"]))
        XCTAssertNil(CallCamera.resolve("",available:[]))
    }

    func testRemoteAcceptanceDuringPreparationAndLocalReconnect() {
        var incoming = Negotiation(outgoing:false)
        XCTAssertFalse(incoming.answeredElsewhere("ringing"))
        XCTAssertTrue(incoming.answeredElsewhere("active"))
        incoming.setOffer("initial")
        XCTAssertTrue(incoming.answeredElsewhere("active"))
        incoming.setAnswer("local")
        XCTAssertFalse(incoming.answeredElsewhere("active"))
        incoming.setOffer("restart")
        XCTAssertFalse(incoming.answeredElsewhere("active"))
        XCTAssertFalse(Negotiation(outgoing:true).answeredElsewhere("active"))
    }
}
