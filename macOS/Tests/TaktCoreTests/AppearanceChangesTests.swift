import XCTest
@testable import TaktCore

final class AppearanceChangesTests: XCTestCase {
    let start: Value = ["theme":"dark","message_color":"teal","updated_at":"2026-12-26T18:45:05.123456+00:00"]

    func testOfflineThemeKeepsItsMaskWhenColourChangedOnAnotherDevice() throws {
        var queue = AppearanceChanges()
        queue.receive(start)
        queue.choose("theme",theme:"aurora",color:"teal")
        let first = try XCTUnwrap(queue.request(theme:"aurora",color:"teal"))
        XCTAssertEqual(first["expected_updated_at"],start["updated_at"])
        var afterRestart = AppearanceChanges(restoring:try XCTUnwrap(queue.persisted))
        XCTAssertFalse(afterRestart.receive(["theme":"dark","message_color":"rose","updated_at":"2026-12-27T06:00:00.000000+00:00"]))
        XCTAssertEqual(afterRestart.value("theme"),"aurora")
        XCTAssertEqual(afterRestart.value("message_color"),"rose")
        let next = try XCTUnwrap(afterRestart.request(theme:"aurora",color:"rose"))
        XCTAssertEqual(next["fields"],["theme"])
        XCTAssertEqual(next["expected_updated_at"],"2026-12-27T06:00:00.000000+00:00")
        afterRestart.receive(["theme":"aurora","message_color":"rose","updated_at":"2026-12-27T06:01:00.000000+00:00"])
        XCTAssertNil(afterRestart.persisted)
        XCTAssertNil(afterRestart.request(theme:"aurora",color:"rose"))
        afterRestart.receive(start)
        XCTAssertEqual(afterRestart.value("theme"),"aurora")
    }

    func testNewerRemoteChoiceWinsOnlyTheConflictingField() throws {
        var queue = AppearanceChanges()
        queue.receive(start)
        queue.choose("all",theme:"light",color:"green")
        _ = queue.request(theme:"light",color:"green")
        XCTAssertTrue(queue.receive(["theme":"cosmos","message_color":"teal","updated_at":"2026-12-27T10:20:00.000000+00:00"]))
        XCTAssertEqual(queue.value("theme"),"cosmos")
        XCTAssertEqual(queue.value("message_color"),"green")
        let request = try XCTUnwrap(queue.request(theme:"cosmos",color:"green"))
        XCTAssertEqual(request["fields"],["message_color"])
        queue.clearPending()
        XCTAssertNil(queue.persisted)
    }

    func testLostAcknowledgementDoesNotUndoNextSelectionOrRapidRevert() throws {
        var queue = AppearanceChanges()
        queue.receive(start)
        queue.choose("theme",theme:"light",color:"teal")
        _ = queue.request(theme:"light",color:"teal")
        queue.choose("theme",theme:"dark",color:"teal")
        var restored = AppearanceChanges(restoring:try XCTUnwrap(queue.persisted))
        XCTAssertFalse(restored.receive(["theme":"light","message_color":"teal","updated_at":"2026-12-27T06:00:01.000000+00:00"]))
        XCTAssertEqual(restored.value("theme"),"dark")
        XCTAssertEqual(restored.request(theme:"dark",color:"teal")?["theme"],"dark")
        XCTAssertFalse(restored.receive(["theme":"dark","message_color":"teal","updated_at":"2026-12-27T06:00:02.000000+00:00"]))
        XCTAssertFalse(restored.pending)
    }

    func testFirstWriteInitializesBothFieldsAndDoesNotOverwriteQueuedColour() throws {
        var queue = AppearanceChanges()
        queue.receive(["theme":.none,"message_color":.none,"updated_at":.none])
        queue.choose("theme",theme:"light",color:"auto")
        let request = try XCTUnwrap(queue.request(theme:"light",color:"auto"))
        XCTAssertEqual(request["expected_updated_at"],.none)
        queue.choose("message_color",theme:"light",color:"blue")
        XCTAssertFalse(queue.receive(["theme":"light","message_color":"auto","updated_at":"2026-12-27T06:00:02.000000+00:00"]))
        XCTAssertEqual(queue.value("message_color"),"blue")
        XCTAssertEqual(queue.request(theme:"light",color:"blue")?["fields"],["message_color"])
    }
}
