import XCTest
@testable import TaktCore

final class MessagePaletteTests: XCTestCase {
    private func check(_ palette:Palette) {
        XCTAssertGreaterThanOrEqual(palette.base.contrast(with:palette.accent),4.5)
        for mine in [false,true] {
            let surface = palette.swatch(mine)
            let quote = palette.quote(mine)
            XCTAssertGreaterThanOrEqual(surface.contrast(with:quote),1.25)
            XCTAssertGreaterThanOrEqual(quote.contrast(with:quote.foreground),4.5)
            XCTAssertGreaterThanOrEqual(quote.contrast(with:quote.quoteRule),3)
            XCTAssertGreaterThanOrEqual(surface.contrast(with:surface.foreground),4.5)
            XCTAssertGreaterThanOrEqual(surface.contrast(with:surface.secondaryText),4.5)
            XCTAssertGreaterThanOrEqual(surface.contrast(with:surface.linkText),4.5)
            XCTAssertGreaterThanOrEqual(surface.codeSurface.contrast(with:surface.foreground),4.5)
        }
    }
    func testAllThemesColoursAndBothSides() {
        XCTAssertEqual(Palette.themes.count,7)
        XCTAssertEqual(Palette.colors.count,14)
        for (theme,_) in Palette.themes {
            for (choice,_,_) in Palette.colors {
                let palette = Palette.make(theme,choice:choice,custom:nil)
                check(palette)
                XCTAssertNotEqual(palette.quote(true),palette.quote(false))
            }
        }
    }
    func testCustomColoursWithLittleSeparationAndHistoricStorage() throws {
        let old = Data(#"{"id":"D205E47E-B1AC-44F4-8F08-77DCCEA921A5","name":"Evening","base":{"rgb":0},"accent":{"rgb":0},"incoming":{"rgb":0},"outgoing":{"rgb":0}}"#.utf8)
        var custom = try JSONDecoder().decode(PersonalTheme.self,from:old)
        for value in 0...255 {
            let grey = Pigment(value*0x010101)
            custom.base = grey
            custom.accent = grey
            custom.incoming = grey
            custom.outgoing = grey
            let palette = Palette.make("dark",choice:"auto",custom:custom)
            XCTAssertEqual(palette.outgoing,grey)
            XCTAssertEqual(palette.incoming,grey)
            check(palette)
        }
        XCTAssertEqual(try JSONDecoder().decode(PersonalTheme.self,from:JSONEncoder().encode(custom)),custom)
    }
}
