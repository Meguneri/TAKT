import AppKit
import CoreText
import SwiftUI

/// Same Onest family as the web client, including its Cyrillic glyphs.
/// Keep the registration scoped to this process and leave system symbols alone.
enum TaktFonts {
    private static let registration:Bool = {
        guard let url = Bundle.main.url(forResource:"Onest",withExtension:"ttf") else { return false }
        return CTFontManagerRegisterFontsForURL(url as CFURL,.process,nil)
    }()
    static func register() { _ = registration }
    static var available:Bool { registration }
}

extension Font {
    static func takt(size:CGFloat,weight:Font.Weight = .regular) -> Font {
        guard TaktFonts.available else { return .system(size:size,weight:weight) }
        return .custom("Onest-Regular",fixedSize:size).weight(weight)
    }
}

extension NSFont {
    static func takt(size:CGFloat,weight:NSFont.Weight = .regular) -> NSFont {
        let fallback = NSFont.systemFont(ofSize:size,weight:weight)
        guard TaktFonts.available else { return fallback }
        let axis = weight == .bold ? 700 : weight == .semibold ? 600 : weight == .medium ? 500 : 400
        let descriptor = NSFontDescriptor(name:"Onest-Regular",size:size)
            .addingAttributes([NSFontDescriptor.AttributeName(rawValue:kCTFontVariationAttribute as String):
                                [NSNumber(value:0x77676874):NSNumber(value:axis)]])
        return NSFont(descriptor:descriptor,size:size) ?? fallback
    }
}
