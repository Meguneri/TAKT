import XCTest
@testable import TaktCore

private actor WallpaperDisk:LocalStorage {
    private var values:[String:Data] = [:]
    private var failKey:String?
    func failNextWrite(_ key:String) { failKey = key }
    func read(_ key:String) async throws -> Data? { values[key] }
    func write(_ data:Data?,to key:String) async throws {
        if failKey == key { failKey = nil; throw CocoaError(.fileWriteOutOfSpace) }
        values[key] = data
    }
    func keys() -> Set<String> { Set(values.keys) }
}

final class WallpaperGalleryTests:XCTestCase {
    private let disk = WallpaperDisk()
    private func launch(_ legacy:Bool = false) async throws -> WallpaperGallery {
        try await WallpaperGallery.restore(from:disk,owner:19,legacy:legacy)
    }

    func testLegacyImageSurvivesDeselectRestartAndDeletionOfAnotherImage() async throws {
        try await disk.write(Data([1]),to:"wallpaper")
        var gallery = try await launch(true)
        XCTAssertEqual(gallery.selected,"wallpaper")
        XCTAssertEqual(gallery.keys,["wallpaper"])
        gallery = try await gallery.updating(.select(nil),in:disk,owner:19)
        let restored = try await launch(true)
        XCTAssertNil(restored.selected)
        XCTAssertEqual(restored.keys,["wallpaper"])
        gallery = try await restored.updating(.add(Data([2])),in:disk,owner:19)
        let second = try XCTUnwrap(gallery.selected)
        let reopened = try await launch()
        XCTAssertEqual(reopened.selected,second)
        XCTAssertEqual(reopened.keys,[second,"wallpaper"])
        gallery = try await reopened.updating(.select("wallpaper"),in:disk,owner:19)
        do {
            _ = try await gallery.updating(.remove(second),in:disk,owner:19)
            XCTFail("An expired confirmation must not delete a different selection")
        } catch {}
        gallery = try await gallery.updating(.select(second),in:disk,owner:19)
        _ = try await gallery.updating(.remove(second),in:disk,owner:19)
        let after = try await launch(true)
        XCTAssertNil(after.selected)
        XCTAssertEqual(after.keys,["wallpaper"])
        let original = try await disk.read("wallpaper"), removed = try await disk.read(second)
        XCTAssertEqual(original,Data([1]))
        XCTAssertNil(removed)
    }

    func testEightImagesNeverEvictAnEarlierChoice() async throws {
        var gallery = try await launch()
        for i in 0..<8 {
            gallery = try await gallery.updating(.add(Data([UInt8(i)])),in:disk,owner:19)
        }
        let before = await disk.keys()
        XCTAssertEqual(gallery.keys.count,8)
        XCTAssertEqual(before.count,9) // One protected index, no copy of the active image.
        do {
            _ = try await gallery.updating(.add(Data([9])),in:disk,owner:19)
            XCTFail("The ninth image requires an explicit deletion first")
        } catch {}
        let after = await disk.keys(), loaded = try await launch()
        XCTAssertEqual(before,after)
        XCTAssertEqual(loaded,gallery)
    }

    func testMismatchedOwnerDamagedIndexAndForeignVaultKeysAreRejected() async throws {
        let empty = try await launch()
        let gallery = try await empty.updating(.add(Data([1])),in:disk,owner:19)
        do {
            _ = try await WallpaperGallery.restore(from:disk,owner:20,legacy:true)
            XCTFail("Another owner must not inherit photos")
        } catch {}
        do {
            _ = try await gallery.updating(.select(nil),in:disk,owner:20)
            XCTFail("Another owner must not change the selection")
        } catch {}
        do {
            _ = try await gallery.updating(.select("media-wallpaper"),in:disk,owner:19)
            XCTFail("An arbitrary Vault key is not a photo")
        } catch {}
        let damaged = Data(#"{"owner":19,"keys":["media-wallpaper"],"selected":"media-wallpaper"}"#.utf8)
        try await disk.write(damaged,to:"wallpaper-gallery")
        do { _ = try await launch(); XCTFail("Index validation was skipped") } catch {}
        let current = try await disk.read("wallpaper-gallery")
        XCTAssertEqual(current,damaged)
    }

    func testFailedSaveOrDeletePreservesPreviousSelectionAndBytes() async throws {
        let empty = try await launch()
        let gallery = try await empty.updating(.add(Data([1])),in:disk,owner:19)
        let selected = try XCTUnwrap(gallery.selected)
        let before = await disk.keys()
        await disk.failNextWrite("wallpaper-gallery")
        do {
            _ = try await gallery.updating(.add(Data([2])),in:disk,owner:19)
            XCTFail("Saving the index should have failed")
        } catch {}
        await disk.failNextWrite(selected)
        do {
            _ = try await gallery.updating(.remove(selected),in:disk,owner:19)
            XCTFail("Deletion should have failed")
        } catch {}
        let loaded = try await launch(), after = await disk.keys()
        XCTAssertEqual(loaded,gallery)
        XCTAssertEqual(before,after)
    }

    func testStaleOperationAndCancelledTaskCannotChangeStoredSelection() async throws {
        let initial = try await launch()
        let latest = try await initial.updating(.add(Data([2])),in:disk,owner:19)
        do {
            _ = try await initial.updating(.add(Data([3])),in:disk,owner:19)
            XCTFail("A late view must not replace the current gallery")
        } catch {}
        let attempt = Task { [disk] in
            withUnsafeCurrentTask { $0?.cancel() }
            return try await latest.updating(.select(nil),in:disk,owner:19)
        }
        do { _ = try await attempt.value; XCTFail("Cancellation was ignored") }
        catch is CancellationError {}
        let restored = try await launch(), keys = await disk.keys()
        XCTAssertEqual(restored,latest)
        XCTAssertEqual(keys.count,2)
    }
}
