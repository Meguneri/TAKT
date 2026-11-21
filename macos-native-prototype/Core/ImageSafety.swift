import Foundation

/// Metadata-only gate: reject incomplete or excessive input before requesting decoded pixels.
/// Only frame 0 is decoded: animated and multi-image sources remain selectable as still previews.
public enum ImageSafety {
    public static let maxBytes = 20 * 1024 * 1024
    public static let maxPixels = 24_000_000
    public static let maxDimension = 16_000

    public static func allows(bytes: Int?, width: Int?, height: Int?, frames: Int?) -> Bool {
        guard let bytes, let width, let height, let frames,
              bytes > 0, bytes <= maxBytes, frames > 0,
              width > 0, height > 0,
              width <= maxDimension, height <= maxDimension else { return false }
        // Division deliberately avoids integer overflow for malicious metadata.
        return width <= maxPixels / height
    }
}
