import XCTest
@testable import TaktCore

final class MessagePaletteTests: XCTestCase {
    private func check(_ palette:Palette) {
        XCTAssertGreaterThanOrEqual(palette.base.contrast(with:palette.accent),4.5)
        XCTAssertGreaterThanOrEqual(palette.panelTone.contrast(with:palette.inkTone),4.5)
        XCTAssertGreaterThanOrEqual(palette.panelTone.contrast(with:palette.mutedTone),4.5)
        for mine in [false,true] {
            let surface = palette.swatch(mine)
            let quote = palette.quote(mine)
            let paint = mine ? palette.sent : palette.received
            XCTAssertGreaterThanOrEqual(paint.start.contrast(with:quote),1.25)
            XCTAssertGreaterThanOrEqual(paint.end.contrast(with:quote),1.25)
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
    func testWebPanelsAndConversationPaints() {
        // Background, panel, primary action, incoming and two outgoing stops.
        let fixtures:[(String,[Int])] = [
            ("dark",[0x0d1525,0x182338,0x6e8ff5,0x222a3d,0x39365f,0x39365f]),
            ("light",[0xeef1f7,0xffffff,0x2f53b9,0xfdfdff,0xe2e3fe,0xe2e3fe]),
            ("graphite",[0x090a0c,0x171a1f,0x74a3ff,0x1a1d22,0x28517f,0x203f65]),
            ("cosmos",[0x090611,0x17122a,0x8e79ff,0x1f1933,0x6539aa,0x422d86]),
            ("aurora",[0x0e162c,0x0e162c,0x8ef0ef,0x162338,0x3654a6,0x3b458c]),
            ("kda-firestar",[0x21101e,0x21101e,0xffc1d8,0x2e1b29,0x8a4063,0x713453]),
            ("aestryon",[0x19191d,0x19191d,0xd7d7de,0x28323c,0x354555,0x354555])
        ]
        for (key,expected) in fixtures {
            let p = Palette.make(key,choice:"auto",custom:nil)
            let actual = [p.base,p.panelTone,p.accent,p.received.start,p.sent.start,p.sent.end]
            XCTAssertEqual(actual.map(\.rgb),expected,key)
        }
        let night = Palette.make("kda-firestar",choice:"auto",custom:nil,wallpaper:"kda-desktop-akali-metro.webp")
        let team = Palette.make("kda-firestar",choice:"auto",custom:nil,wallpaper:"kda-desktop-kda-allout.jpg")
        XCTAssertEqual(night.base.rgb,0x191627)
        XCTAssertEqual(team.base.rgb,0x161629)
        XCTAssertNotEqual(night.sent,team.sent)
        check(night)
        check(team)
    }
    func testDarkGradientStopsFromWebColourMix() {
        let endpoints:[(String,Int,Int)] = [
            ("blue",0x4674b2,0x255287),("violet",0x745fa7,0x523b7e),("teal",0x307d7d,0x175b59),
            ("green",0x517f66,0x315e43),("coral",0x9f6261,0x7b4340),("graphite",0x657180,0x3e4754),
            ("rose",0x985f84,0x643a5e),("amber",0x95784e,0x654c20),("cyan",0x357a94,0x214c66),
            ("indigo",0x5c6aab,0x3d4375),("mint",0x46867a,0x295850),("raspberry",0x975471,0x6a2a47),
            ("plum",0x8361a2,0x583a6f)
        ]
        for (choice,start,end) in endpoints {
            let paint = Palette.make("dark",choice:choice,custom:nil).sent
            XCTAssertEqual(paint.start.rgb,start,choice)
            XCTAssertEqual(paint.end.rgb,end,choice)
            XCTAssertEqual(paint.startOpacity,0.78)
            XCTAssertNotNil(Palette.colorSample(choice,light:false))
            XCTAssertNotNil(Palette.colorSample(choice,light:true))
        }
        XCTAssertNil(Palette.colorSample("auto",light:false))
        XCTAssertEqual(Palette.colorSample("blue",light:true)?.start.rgb,0xdceaff)
        XCTAssertEqual(Palette.colorSample("blue",light:false)?.end.rgb,0x284e80)
        XCTAssertEqual(Palette.colorSample("plum",light:true)?.end.rgb,0x633f79)
    }
    func testAestryonSamplesMatchBrowserAndRespectExplicitMessageColour() throws {
        // Recorded from static/js/aestryon-theme.js with identical canvas input.
        let vectors:[([UInt8],[Int])] = [
            ([128,128,128,255],[0x1a1a1a,0x7d7d7d,0xd4d4d4,0xc7c7c7,0x363636,0x474747]),
            ([245,54,13,255],[0x24110f,0xde341b,0xf5bab2,0xf3a69b,0x501810,0x761c0f]),
            ([181,195,250,255,205,90,161,255,181,195,250,255,246,162,141,255],
             [0x0f1124,0x1e36dc,0xb3bbf5,0xf29cd2,0x151e60,0x901461]),
            ([190,0,5,255,165,5,0,255,180,7,0,255,8,140,120,255],
             [0x24110f,0xde341b,0xf5bab2,0xf3a69b,0x48160f,0x0a5249]),
            ([88,154,152,255,255,255,255,255,235,112,193,0,33,33,33,255],
             [0x161d1c,0x5b9f96,0xc8dfdc,0xb8d6d2,0x29423f,0x2d4e4a])
        ]
        XCTAssertNil(AestryonPalette.sample(rgba:[0,1,2,3]))
        for (pixels,expected) in vectors {
            let input = (0..<4096).map { pixels[$0 % pixels.count] }
            let art = try XCTUnwrap(AestryonPalette.sample(rgba:input))
            XCTAssertEqual([art.surface,art.accent,art.ink,art.detail,art.incoming,art.outgoing].map(\.rgb),expected)
            let original = Palette.make("aestryon",choice:"auto",custom:nil,art:art)
            XCTAssertEqual(original.base,art.surface)
            XCTAssertEqual(original.accent,art.ink)
            XCTAssertEqual(original.outgoing,art.outgoing)
            for (key,_,_) in Palette.colors {
                let colored = Palette.make("aestryon",choice:key,custom:nil,art:art)
                check(colored)
                XCTAssertEqual(colored.received,original.received)
                if key != "auto" { XCTAssertNotEqual(colored.sent,original.sent) }
            }
            XCTAssertEqual(Palette.make("dark",choice:"auto",custom:nil,art:art),
                           Palette.make("dark",choice:"auto",custom:nil))
        }
    }
    func testPersonalThemeKeepsItsOutgoingPaintOverAnEarlierAccountChoice() {
        var theme = PersonalTheme()
        theme.outgoing = Pigment(0xded7ed)
        let palette = Palette.make("dark",choice:"blue",custom:theme)
        XCTAssertEqual(palette.incoming,theme.incoming)
        XCTAssertEqual(palette.outgoing,theme.outgoing)
        XCTAssertEqual(palette.quote(true),Palette.make("dark",choice:"auto",custom:theme).quote(true))
        check(palette)
    }
    func testExplicitPresetOnPersonalThemeSurvivesRestartUntilAutoOrManualEdit() throws {
        var theme = PersonalTheme()
        let original = theme
        theme.outgoingChoice = "blue"
        let bytes = try JSONEncoder().encode(theme)
        var restored = try JSONDecoder().decode(PersonalTheme.self,from:bytes)
        XCTAssertEqual(restored.outgoingChoice,"blue")
        let palette = Palette.make("dark",choice:"coral",custom:restored)
        XCTAssertEqual(palette.base,original.base)
        XCTAssertEqual(palette.incoming,original.incoming)
        XCTAssertEqual(palette.outgoing,Palette.make("dark",choice:"blue",custom:nil).outgoing)
        XCTAssertNotEqual(palette.outgoing,original.outgoing)
        check(palette)
        restored.outgoingChoice = "auto"
        XCTAssertEqual(restored,original)
        XCTAssertEqual(Palette.make("dark",choice:"coral",custom:restored).outgoing,original.outgoing)
        restored.outgoingChoice = "blue"
        restored.outgoing = Pigment(0x246820)
        XCTAssertEqual(restored.outgoingChoice,"auto")
        XCTAssertEqual(Palette.make("dark",choice:"blue",custom:restored).outgoing,restored.outgoing)
    }
    func testCustomColoursWithLittleSeparationAndHistoricStorage() throws {
        let old = Data(#"{"id":"D205E47E-B1AC-44F4-8F08-77DCCEA921A5","name":"Evening","base":{"rgb":0},"accent":{"rgb":0},"incoming":{"rgb":0},"outgoing":{"rgb":0}}"#.utf8)
        var custom = try JSONDecoder().decode(PersonalTheme.self,from:old)
        XCTAssertEqual(custom.outgoingChoice,"auto")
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
