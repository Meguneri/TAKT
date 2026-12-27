import Foundation
import XCTest
@testable import TaktCore

final class InterfaceTests: XCTestCase {
    private var resources: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Resources")
    }

    private func read(_ lang: String, _ table: String) throws -> [String:String] {
        let url = resources.appendingPathComponent("\(lang).lproj/\(table).strings")
        let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil)
        return try XCTUnwrap(plist as? [String:String])
    }

    func testBothLanguageTablesAreComplete() throws {
        for table in ["Localizable", "InfoPlist"] {
            let ru = try read("ru", table), en = try read("en", table)
            XCTAssertEqual(Set(ru.keys), Set(en.keys))
            XCTAssertGreaterThanOrEqual(ru.count, table == "Localizable" ? 800 : 4)
            for (key, value) in ru {
                let translation = try XCTUnwrap(en[key])
                XCTAssertFalse(translation.isEmpty)
                XCTAssertEqual(value.components(separatedBy:"%@").count,
                               translation.components(separatedBy:"%@").count, key)
            }
        }
    }

    func testLocalizedLabelWithOpaqueUserText() throws {
        let bundle = try XCTUnwrap(Bundle(url:resources.appendingPathComponent("en.lproj")))
        XCTAssertEqual(InterfaceLanguage.resolve("Войти", in:bundle),"Sign in")
        XCTAssertEqual(InterfaceLanguage.resolve("Войти", in:nil),"Войти")
        XCTAssertEqual(InterfaceLanguage.resolve("Unknown key", in:bundle),"Unknown key")
        let name = "Войти %@ %d"
        XCTAssertTrue(ui("От %@", name).hasSuffix(name))
        XCTAssertEqual(Value.object(["body":.text(name)]).synopsis, name)
    }
}
