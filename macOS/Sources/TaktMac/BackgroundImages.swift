import SwiftUI
import ImageIO
import CoreImage
import TaktCore

/// Decode only on a worker. User images stay in their owner's vault and
/// view, never in an application-wide image cache.
actor BackgroundImages {
    static let shared = BackgroundImages()

    func photo(_ data:Data,limit:Int) -> NSImage? {
        guard !Task.isCancelled else { return nil }
        return Visuals.image(data,limit:limit)
    }
    func bundled(_ filename:String) -> NSImage? {
        guard let cg = thumbnail(filename,pixels:4096) else { return nil }
        return NSImage(cgImage:cg,size:NSSize(width:cg.width,height:cg.height))
    }
    private func thumbnail(_ filename:String,pixels:Int) -> CGImage? {
        guard !Task.isCancelled, !filename.contains("/"),
              let url = Bundle.main.url(forResource:filename,withExtension:nil),
              let source = CGImageSourceCreateWithURL(url as CFURL,nil) else { return nil }
        let settings:[CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                                        kCGImageSourceCreateThumbnailWithTransform:true,
                                        kCGImageSourceThumbnailMaxPixelSize:pixels,
                                        kCGImageSourceShouldCacheImmediately:true]
        return CGImageSourceCreateThumbnailAtIndex(source,0,settings as CFDictionary)
    }
    func portraits(preview:Bool) -> [CGImage] {
        DesktopArtwork.portraits.compactMap { thumbnail($0,pixels:preview ? 480 : 1280) }
    }
    func sky(_ source:SkyPanorama) -> CGImage? {
        guard let image = thumbnail(source.asset,pixels:source.pixels)
                ?? thumbnail("cosmos-real-sky-fast.jpg",pixels:2560), !Task.isCancelled else { return nil }
        // CSS brightness(.78) contrast(.92) saturate(.74) hue-rotate(7deg)
        // in display space. Apply once, never run a 6K filter on mouse moves.
        let input = CIImage(cgImage:image)
        let output = input.applyingFilter("CIColorMatrix",parameters:[
            "inputRVector":CIVector(x:0.553865,y:0.089960,z:0.073774,w:0),
            "inputGVector":CIVector(x:0.049838,y:0.672358,z:-0.004596,w:0),
            "inputBVector":CIVector(x:-0.010347,y:0.182504,z:0.545444,w:0),
            "inputBiasVector":CIVector(x:0.04,y:0.04,z:0.04,w:0)
        ])
        let context = CIContext(options:[.workingColorSpace:NSNull(),.cacheIntermediates:false])
        return context.createCGImage(output,from:input.extent) ?? image
    }
    func catalogue() -> [SkyPanorama.Star] {
        guard let url = Bundle.main.url(forResource:"gaia-nearby-stars",withExtension:"csv"),
              let data = try? String(contentsOf:url,encoding:.utf8) else { return [] }
        return SkyPanorama.readStars(data)
    }
}

struct QuartetPicture:View {
    let preview:Bool
    @LocalState private var images:[CGImage] = []

    var body:some View {
        Canvas { context,size in
            guard size.width > 0, size.height > 0 else { return }
            // The preview uses the same desktop layout, scaled down as a unit.
            let factor:CGFloat = preview ? min(1,size.width/1280) : 1
            let scene = CGSize(width:size.width/factor,height:size.height/factor)
            context.scaleBy(x:factor,y:factor)
            let rect = CGRect(origin:.zero,size:scene)
            context.fill(Path(rect),with:.radialGradient(
                Gradient(colors:[Color(red:140/255,green:22/255,blue:68/255),Color(red:35/255,green:13/255,blue:32/255)]),
                center:CGPoint(x:scene.width*0.2,y:scene.height*0.18),startRadius:0,endRadius:scene.width*0.56))
            guard images.count == 4 else { return }
            let skew = tan(7*CGFloat.pi/180)*scene.height/2
            for (i,part) in DesktopArtwork.panels(in:scene).enumerated() {
                var mask = Path()
                mask.move(to:CGPoint(x:part.minX+skew,y:0))
                mask.addLine(to:CGPoint(x:part.maxX+skew,y:0))
                mask.addLine(to:CGPoint(x:part.maxX-skew,y:scene.height))
                mask.addLine(to:CGPoint(x:part.minX-skew,y:scene.height))
                mask.closeSubpath()
                var segment = context
                segment.clip(to:mask)
                let source = images[i]
                let margin = scene.height*0.07
                let width = part.maxX-part.minX + margin*(i == 3 ? 1 : 2)
                let zoom = max(width/CGFloat(source.width),scene.height/CGFloat(source.height))
                let w = CGFloat(source.width)*zoom, h = CGFloat(source.height)*zoom
                let box = CGRect(x:part.minX-margin+(width-w)*part.focus,y:(scene.height-h)*0.42,width:w,height:h)
                segment.draw(Image(decorative:source,scale:1),in:box)
                segment.stroke(mask,with:.color(Color(red:239/255,green:186/255,blue:220/255).opacity(0.51)),lineWidth:4)
            }
        }.task {
            let frames = await BackgroundImages.shared.portraits(preview:preview)
            if !Task.isCancelled { images = frames }
        }.allowsHitTesting(false).accessibilityHidden(true)
    }
}
