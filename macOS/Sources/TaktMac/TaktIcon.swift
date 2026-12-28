import SwiftUI
import ImageIO

/// Render desktop controls with the same paths as the SVG symbol sheet in
/// templates/messenger.html. SF Symbols remain the fallback for Mac actions.
struct TaktIcon:View {
    let symbol:String
    var size:CGFloat = 20

    private static let web:[String:String] = [
        "tray":"inbox","bubble.left.and.bubble.right":"chat","person.2":"grid",
        "newspaper":"feed","magnifyingglass":"search","ellipsis":"more",
        "paperplane":"send","face.smiling":"smile","bell.slash":"bell-off",
        "xmark":"close","envelope":"mail","envelope.fill":"mail","envelope.open":"mail-open",
        "pin.fill":"pin","star.fill":"star","doc":"file","doc.on.doc":"copy","pencil":"pencil",
        "arrowshape.turn.up.left":"reply","arrowshape.turn.up.right":"forward",
        "chevron.left":"chevron-left","chevron.right":"chevron-right","chevron.down":"chevron-down",
        "arrow.down.to.line":"download","person.crop.circle":"user","hand.raised":"shield"
    ]
    @MainActor private static let sheet:CGImage? = {
        guard let url = Bundle.main.url(forResource:"takt-symbols",withExtension:"png"),
              let source = CGImageSourceCreateWithURL(url as CFURL,nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source,0,[kCGImageSourceShouldCacheImmediately:true] as CFDictionary)
    }()
    private static let index:[String:Int] = {
        guard let url = Bundle.main.url(forResource:"takt-symbols",withExtension:"json"),
              let bytes = try? Data(contentsOf:url),
              let names = try? JSONDecoder().decode([String].self,from:bytes) else { return [:] }
        return Dictionary(names.enumerated().map { ($0.element,$0.offset) },uniquingKeysWith:{ first,_ in first })
    }()
    @MainActor private static var cache:[String:NSImage] = [:]

    @MainActor static func icon(_ symbol:String,size:CGFloat) -> NSImage? {
        let name = web[symbol] ?? symbol
        // An AppKit menu can use the NSImage intrinsic size while ignoring
        // the SwiftUI label's frame. 128 is the atlas resolution in pixels.
        let key = "\(name)-\(size)"
        if let cached = cache[key] { return cached }
        guard let i = index[name] else { return nil }
        let rect = CGRect(x:(i%8)*128,y:(i/8)*128,width:128,height:128)
        guard let tile = sheet?.cropping(to:rect) else { return nil }
        let image = NSImage(cgImage:tile,size:NSSize(width:size,height:size))
        image.isTemplate = name != "takt-mark"
        cache[key] = image
        return image
    }

    var body:some View {
        Group {
            if let image = Self.icon(symbol,size:size) {
                Image(nsImage:image).renderingMode(symbol == "takt-mark" ? .original : .template)
                    .resizable().interpolation(.high).scaledToFit()
            } else {
                Image(systemName:symbol).font(.system(size:size*0.82,weight:.medium))
            }
        }.frame(width:size,height:size)
    }
}
