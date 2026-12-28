import XCTest
@testable import TaktCore

final class DesktopArtworkTests:XCTestCase {
    func testDesktopSplitMatchesMacStylesAndKeepsRoomForTheChat() {
        let desktop = DesktopSplit(size:CGSize(width:1464,height:851))
        XCTAssertEqual(desktop.rail,88)
        XCTAssertEqual(desktop.width(preferred:nil),304)
        XCTAssertEqual(desktop.width(preferred:412),412)
        XCTAssertEqual(desktop.width(preferred:590),560)
        XCTAssertEqual(desktop.width(preferred:0),240)
        let small = DesktopSplit(size:CGSize(width:860,height:560))
        XCTAssertEqual(small.width(preferred:nil),268)
        XCTAssertEqual(small.width(preferred:560),372)
        let wide = DesktopSplit(size:CGSize(width:2560,height:1440))
        XCTAssertEqual(wide.rail,100)
        XCTAssertEqual(wide.width(preferred:nil),420)
        XCTAssertEqual(DesktopSplit(size:CGSize(width:1800,height:900)).width(preferred:nil),340)
    }
    func testPreserveExistingImagesAndDesktopOrder() {
        XCTAssertEqual(DesktopArtwork.allCases.map(\.rawValue),[2,7,1,5,4,0,6,8,3,9])
        XCTAssertEqual(DesktopArtwork.allCases.map(\.key),[
            "evelynn","evelynn-allout","akali","akali-metro","ahri-baddest","ahri",
            "kda-allout","kda-rooftop","kaisa","firestar"
        ])
        let legacy = ["ahri.webp","akali.jpg","evelynn.webp","kaisa.jpg","ahri-baddest.webp",
                      "akali-metro.webp","kda-allout.jpg","evelynn-allout.webp","kda-rooftop.webp"]
        for (old,file) in legacy.enumerated() {
            XCTAssertEqual(DesktopArtwork(rawValue:old)?.asset,"kda-desktop-"+file)
        }
        XCTAssertEqual(DesktopArtwork.firestar.step(1),.evelynn)
        XCTAssertEqual(DesktopArtwork.evelynn.step(-1),.firestar)
        XCTAssertEqual(DesktopArtwork.firestar.asset,"firestar")
        XCTAssertEqual(DesktopArtwork.portraits, ["wallpaper-akali.png","wallpaper-ahri.png",
                                                 "wallpaper-evelynn.png","wallpaper-kaisa.png"])
    }

    func testLaunchRotationPreservesSelectionAcrossAnUpgradeOrReopeningTheSameSession() {
        func opened(_ previous:Int?,rotate:Bool = true,updated:Bool = false,first:Bool = true) -> DesktopArtwork {
            DesktopArtwork.launch(previous:previous,rotate:rotate,updated:updated,first:first)
        }
        XCTAssertEqual(opened(nil),.evelynn)
        XCTAssertEqual(opened(670),.evelynn)
        XCTAssertEqual(opened(0,updated:true),.ahri)
        XCTAssertEqual(opened(3,rotate:false),.kaisa)
        XCTAssertEqual(opened(3),.firestar)
        XCTAssertEqual(opened(9,first:false),.firestar)
        XCTAssertEqual(opened(9),.evelynn)
    }

    func testPanoramaUsesBothDimensionsAndDisplayScale() {
        func sky(_ w:CGFloat,_ h:CGFloat,_ scale:CGFloat) -> SkyPanorama {
            SkyPanorama(size:CGSize(width:w,height:h),scale:scale)
        }
        XCTAssertEqual(sky(1280,820,1).asset,"cosmos-real-sky-fast.jpg")
        XCTAssertEqual(sky(1920,1080,1).asset,"cosmos-real-sky.jpg")
        XCTAssertEqual(sky(1200,1400,1).asset,"cosmos-real-sky-6000.webp")
        XCTAssertEqual(sky(1440,900,2).asset,"cosmos-real-sky-6000.webp")
        XCTAssertGreaterThanOrEqual(sky(1440,900,2).pixels,4511)
        XCTAssertLessThanOrEqual(sky(8000,4500,2).pixels,6000)
        XCTAssertEqual(sky(1280,820,2),sky(1281,820,2))
        XCTAssertEqual(sky(.infinity,0,2).asset,"cosmos-real-sky-fast.jpg")
    }

    func testStarsMatchCatalogueAndOnlyFiniteEntriesAreDrawn() throws {
        let rows = "ra,dec,parallax,phot_g_mean_mag,bp_rp\n90,45,10,1.9,0.1\n0,0,0,1,0\n90,20,nan,1,0\nx,1,1,1,1\n"
        let stars = SkyPanorama.readStars(rows)
        XCTAssertEqual(stars.count,1)
        let star = try XCTUnwrap(stars.first)
        XCTAssertEqual(star.x,0.25)
        XCTAssertEqual(star.y,0.25)
        XCTAssertEqual(star.rgb,0xaecaff)
        XCTAssertEqual(star.radius,2.17,accuracy:0.001)
        let rest = SkyPanorama.motion(0,pointer:.zero)
        let corner = SkyPanorama.motion(0,pointer:CGPoint(x:1,y:-1))
        XCTAssertEqual(corner.photo.x-rest.photo.x,-7,accuracy:0.001)
        XCTAssertEqual(corner.photo.y-rest.photo.y,5,accuracy:0.001)
        XCTAssertEqual(corner.stars.x-rest.stars.x,-14,accuracy:0.001)
    }

    func testFourPanelsCoverTheConversationAtNarrowAndUltrawideSizes() {
        for size in [CGSize(width:860,height:650), CGSize(width:1440,height:900), CGSize(width:3440,height:1440)] {
            let cuts = DesktopArtwork.panels(in:size)
            XCTAssertEqual(cuts.count,4)
            XCTAssertEqual(cuts[0].focus,0.4)
            XCTAssertEqual(cuts[3].focus,0.78)
            XCTAssertLessThan(cuts[0].maxX,size.width/2 + 100)
            XCTAssertGreaterThan(cuts[3].maxX-size.height*tan(7 * .pi/180)/2,size.width)
            for i in 1..<4 { XCTAssertLessThan(cuts[i].minX,cuts[i-1].maxX) }
        }
    }
}
