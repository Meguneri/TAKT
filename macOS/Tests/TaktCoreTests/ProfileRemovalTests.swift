import Foundation
import XCTest
@testable import TaktCore

final class ProfileRemovalTests:XCTestCase {
    private let account:Value = ["id":17,"username":"local_user"]
    private let reply:Value = ["ok":true,"authenticated":false,"shared_history_retained":true]
    private func proof() throws -> ProfileRemoval {
        try XCTUnwrap(ProfileRemoval(account:account,confirmation:"local_user",receipt:reply))
    }

    func testOnlyExplicitAccountDeletionWithPositiveAcknowledgementCreatesRemoval() throws {
        for bad:Value in [.none,[:],["ok":true],["authenticated":false],
                          ["ok":"true","authenticated":false],["ok":true,"authenticated":true],
                          ["ok":true,"authenticated":false],["ok":true,"authenticated":false,"shared_history_retained":false]] {
            XCTAssertNil(ProfileRemoval(account:account,confirmation:"local_user",receipt:bad))
        }
        for invalid:Value in [.none,["id":0,"username":"local_user"],["id":17,"username":"other"]] {
            XCTAssertNil(ProfileRemoval(account:invalid,confirmation:"local_user",receipt:reply))
        }
        XCTAssertNil(ProfileRemoval(account:account,confirmation:"",receipt:reply))
        XCTAssertEqual(try proof().owner,17)
    }

    func testOneProfilePreferencesAreClearedWithoutTouchingOtherAccountsOrLanguage() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName:"test-takt-\(UUID())"))
        let keys = ["takt.17.theme","takt.17.appearance-pending","takt.17.palettes",
                    "takt.170.theme","takt.7.sound","takt.uiLanguage","other.17.theme"]
        defer { keys.forEach { defaults.removeObject(forKey:$0) } }
        for key in keys { defaults.set("fixture",forKey:key) }
        try proof().clearPreferences(defaults)
        for key in keys.prefix(3) { XCTAssertNil(defaults.object(forKey:key)) }
        for key in keys.dropFirst(3) { XCTAssertEqual(defaults.string(forKey:key),"fixture") }
    }

    func testRetiresOnlyFlatVaultFilesAfterCheckingTheDirectoryAndOwner() throws {
        let fm = FileManager.default, action = try proof(), namespace = "chat.meguneri.takt.swiftui"
        let support = fm.temporaryDirectory.appendingPathComponent("swift-profile-\(UUID())",isDirectory:true)
        let profiles = support.appendingPathComponent(namespace + "/accounts",isDirectory:true)
        let root = profiles.appendingPathComponent("17",isDirectory:true)
        let other = profiles.appendingPathComponent("170",isDirectory:true)
        let review = support.appendingPathComponent(namespace + ".review/accounts/17",isDirectory:true)
        for dir in [root,other,review] {
            try fm.createDirectory(at:dir,withIntermediateDirectories:true)
            try Data("test".utf8).write(to:dir.appendingPathComponent("snapshot.sealed"))
        }
        let files = ["snapshot.sealed","last-chat.sealed","delivery.sealed","wallpaper.sealed","blob-test-123.sealed","media-a-1-display.sealed",
                     "wallpaper-gallery.sealed","wallpaper-\(UUID().uuidString).sealed"]
        for name in files.dropFirst() { try Data([1]).write(to:root.appendingPathComponent(name)) }
        let external = other.appendingPathComponent("snapshot.sealed")
        let saved = root.appendingPathComponent("My external copy.jpg")
        try Data([2]).write(to:saved)
        let foreign = root.appendingPathComponent("archive.sealed")
        try Data([3]).write(to:foreign)
        let export = root.appendingPathComponent("wallpaper-manual-export.sealed")
        try Data([4]).write(to:export)
        let link = root.appendingPathComponent("media-link.sealed")
        try fm.createSymbolicLink(at:link,withDestinationURL:external)
        let subdir = root.appendingPathComponent("media-folder.sealed",isDirectory:true)
        try fm.createDirectory(at:subdir,withIntermediateDirectories:false)
        XCTAssertFalse(action.clearVault(other,namespace:namespace))
        XCTAssertFalse(action.clearVault(review,namespace:namespace))
        XCTAssertFalse(action.clearVault(root,namespace:".."))
        XCTAssertTrue(action.clearVault(root,namespace:namespace))
        XCTAssertTrue(action.clearVault(root,namespace:namespace))
        for name in files { XCTAssertFalse(fm.fileExists(atPath:root.appendingPathComponent(name).path)) }
        for kept in [saved,foreign,export,external,review.appendingPathComponent("snapshot.sealed"),link,subdir] {
            XCTAssertTrue(fm.fileExists(atPath:kept.path))
        }
    }

    func testSymlinkedProfileDoesNotChangeItsTarget() throws {
        let fm = FileManager.default, namespace = "chat.meguneri.takt.swiftui"
        let support = fm.temporaryDirectory.appendingPathComponent("swift-profile-\(UUID())",isDirectory:true)
        let profiles = support.appendingPathComponent(namespace + "/accounts",isDirectory:true)
        let external = support.appendingPathComponent("elsewhere",isDirectory:true)
        try fm.createDirectory(at:profiles,withIntermediateDirectories:true)
        try fm.createDirectory(at:external,withIntermediateDirectories:true)
        let file = external.appendingPathComponent("snapshot.sealed")
        try Data([7]).write(to:file)
        let link = profiles.appendingPathComponent("17",isDirectory:true)
        try fm.createSymbolicLink(at:link,withDestinationURL:external)
        XCTAssertFalse(try proof().clearVault(link,namespace:namespace))
        XCTAssertEqual(try Data(contentsOf:file),Data([7]))
    }
}
