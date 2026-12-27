import XCTest
@testable import TaktCore

final class AccountBoundaryTests: XCTestCase {
    func testLazyRowNeighboursBelongToTheRenderedPage() {
        var current = Conversation(5)
        let first: Value = ["id":3,"chat_id":5,"sender_id":8]
        let second: Value = ["id":4,"chat_id":5,"sender_id":8]
        XCTAssertTrue(current.apply(["chat":["id":5],"messages":[first,second]],at:.latest))
        let rendered = current
        XCTAssertTrue(current.apply(["chat":["id":5],"messages":[]],at:.latest))
        XCTAssertNil(current.previous(at:1))
        XCTAssertNil(rendered.previous(at:0))
        XCTAssertEqual(rendered.previous(at:1),first)
        XCTAssertFalse(rendered.runStart(at:1))
        XCTAssertTrue(current.runStart(at:1))
    }

    func testExternalSignInKeepsTheSameProofAcrossOTPAttempts() {
        let google:Value = ["method":"google","ticket":"login","proof":"proof"]
        let passkey:Value = ["method":"passkey","ticket":"login","credential":["id":"key"]]
        for grant in [google,passkey] {
            var form = AccessForm()
            form.username = "unused"
            form.password = "unused"
            form.useGrant(grant)
            for code in ["004234","000123"] {
                form.requestOTP()
                XCTAssertTrue(form.requiresOTP)
                XCTAssertEqual(form.otp,"")
                XCTAssertEqual(form.endpoint(.login),"identity")
                XCTAssertEqual(form.payload(.login),grant)
                form.otp = code
                XCTAssertEqual(form.payload(.login),grant.updated(["otp":.text(code)]))
            }
        }
    }

    func testMethodChangeAndCancellationDiscardPreviousCode() {
        var form = AccessForm()
        form.requestOTP()
        form.otp = "001234"
        form.useGrant(["method":"google","ticket":"new","proof":"new"])
        XCTAssertFalse(form.requiresOTP)
        XCTAssertFalse(form.payload(.login)["otp"].present)
        form.requestOTP()
        form.otp = "006789"
        form = AccessForm()
        XCTAssertEqual(form.endpoint(.login),"login")
        XCTAssertFalse(form.requiresOTP || form.grant.present || form.payload(.login)["otp"].present)
    }

    func testDeviceNotificationsDuringSwitchAndOnLateCompletion() {
        func accepts(_ recipient:Int,_ current:Int?,switching:Bool=false) -> Bool {
            NotificationPolicy.acceptsRecipient(recipient,account:current,signingIn:switching)
        }
        XCTAssertTrue(accepts(1,1))
        XCTAssertFalse(accepts(1,1,switching:true))
        XCTAssertFalse(accepts(2,1,switching:true))
        XCTAssertFalse(accepts(1,2))
        XCTAssertTrue(accepts(2,2))
        XCTAssertFalse(accepts(2,nil))
        XCTAssertFalse(accepts(0,0))
    }
}
