import Foundation

public enum PhotoQuality:String,CaseIterable,Sendable {
    case detail, balanced, compact
    public var edge:Int {
        switch self { case .detail:return 4096; case .balanced:return 3072; case .compact:return 1920 }
    }
    public var factor:Double {
        switch self { case .detail:return 0.95; case .balanced:return 0.90; case .compact:return 0.82 }
    }
    public func target(width:Int,height:Int) -> Int? {
        guard (1...32000).contains(width), (1...32000).contains(height), width*height <= 100_000_000 else { return nil }
        return min(edge,max(width,height))
    }
    public static func eligible(mime:String,count:Int) -> Bool {
        ["image/jpeg","image/heif","image/heic"].contains(mime.lowercased()) && count >= (1<<20)
    }
    public static func smaller(_ candidate:Int,original:Int) -> Bool {
        candidate > 0 && original > 0 && Double(candidate) < Double(original)*0.92
    }
}

#if canImport(ImageIO) && canImport(UniformTypeIdentifiers)
import ImageIO
import UniformTypeIdentifiers

public extension PhotoQuality {
    // ImageIO decodes a single thumbnail with EXIF orientation already applied.
    // A Mac without a WebP encoder can write JPEG for opaque photos only.
    func prepare(_ file:LocalUpload,_ bytes:Data) async -> (LocalUpload,Data) {
        guard !Task.isCancelled, Self.eligible(mime:file.mime,count:bytes.count),
              let source = CGImageSourceCreateWithData(bytes as CFData,nil), CGImageSourceGetCount(source) == 1,
              let uti = CGImageSourceGetType(source) as String?,
              [UTType.jpeg.identifier,UTType.heic.identifier,"public.heif"].contains(uti),
              let info = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int,
              let side = target(width:w,height:h) else { return (file,bytes) }
        let parameters:[CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
            kCGImageSourceCreateThumbnailWithTransform:true,kCGImageSourceThumbnailMaxPixelSize:side,
            kCGImageSourceShouldCacheImmediately:true]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source,0,parameters as CFDictionary),
              !Task.isCancelled else { return (file,bytes) }
        let formats = CGImageDestinationCopyTypeIdentifiers() as? [String] ?? []
        let webp = formats.contains(UTType.webP.identifier)
        guard webp || [.none,.noneSkipFirst,.noneSkipLast].contains(image.alphaInfo) else { return (file,bytes) }
        let type:UTType = webp ? .webP : .jpeg
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data,type.identifier as CFString,1,nil) else { return (file,bytes) }
        CGImageDestinationAddImage(destination,image,[kCGImageDestinationLossyCompressionQuality:factor] as CFDictionary)
        guard CGImageDestinationFinalize(destination), Self.smaller(data.length,original:bytes.count) else { return (file,bytes) }
        var compressed = file
        compressed.name = (file.name as NSString).deletingPathExtension + (webp ? ".webp" : ".jpg")
        compressed.mime = webp ? "image/webp" : "image/jpeg"
        return (compressed,data as Data)
    }
}
#endif
