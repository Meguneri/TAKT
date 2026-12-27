import Foundation

public struct Pigment: Hashable, Codable, Sendable {
    public let rgb: Int
    public init(_ value: Int) { rgb = value & 0xffffff }
    public var red: Double { Double((rgb >> 16) & 255) / 255 }
    public var green: Double { Double((rgb >> 8) & 255) / 255 }
    public var blue: Double { Double(rgb & 255) / 255 }
    var luminance: Double {
        func linear(_ x: Double) -> Double { x < 0.04045 ? x / 12.92 : pow((x + 0.055)/1.055,2.4) }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }
    public func mixed(_ other: Pigment, _ weight: Double) -> Pigment {
        func channel(_ x: Double,_ y: Double) -> Int { Int(((1 - weight)*x + weight*y)*255 + 0.5) }
        return Pigment(channel(red,other.red) << 16 | channel(green,other.green) << 8 | channel(blue,other.blue))
    }
    public func contrast(with other: Pigment) -> Double {
        let a = luminance, b = other.luminance
        return (max(a,b) + 0.05) / (min(a,b) + 0.05)
    }
    // At this luminance black and white have equal contrast.
    public var light: Bool { luminance > 0.179128784747792 }
    public var foreground: Pigment { Pigment(light ? 0 : 0xffffff) }
    public var secondaryText: Pigment { readable(mixed(foreground,0.78)) }
    public var linkText: Pigment { readable(Pigment(light ? 0x174769 : 0xb2edff)) }
    public var quoteRule: Pigment { readable(Pigment(light ? 0x13587a : 0x98eff7),minimum:3) }
    public var codeSurface: Pigment {
        let overlay = mixed(foreground,0.12)
        return overlay.contrast(with:foreground) >= 4.5 ? overlay : self
    }
    func readable(_ requested: Pigment, minimum: Double = 4.5) -> Pigment {
        if contrast(with:requested) >= minimum { return requested }
        let fallback = foreground
        for weight in [0.25,0.5,0.75] {
            let option = requested.mixed(fallback,weight)
            if contrast(with:option) >= minimum { return option }
        }
        return fallback
    }
}

public struct PersonalTheme: Codable, Identifiable, Equatable, Sendable {
    public init() {}
    public var id = UUID()
    public var name = ""
    public var base = Pigment(0x161123)
    public var accent = Pigment(0xb5a2ff)
    public var incoming = Pigment(0x332b49)
    public var outgoing = Pigment(0x49398c)
}

public struct Palette: Equatable, Sendable {
    public var base: Pigment
    public var incoming: Pigment
    public var outgoing: Pigment
    public var accent: Pigment
    public static var themes: [(String, String)] { [("dark",ui("Тёмная")),("graphite",ui("Графит")),("cosmos",ui("Космос")),("light",ui("Светлая")),
                                      ("kda-firestar","KDA FIRESTAR"),("aurora",ui("Северное сияние")),("aestryon","Aestryon")] }
    public static var colors: [(String, Int, String)] { [
        ("auto",0x957deb,ui("Авто")),("blue",0x4f86cf,ui("Синий")),("violet",0x8a6bc0,ui("Фиолетовый")),
        ("teal",0x32918b,ui("Бирюзовый")),("green",0x5d946d,ui("Зелёный")),("coral",0xc16f66,ui("Коралловый")),
        ("graphite",0x77818e,ui("Графит")),("rose",0xb86b94,ui("Розовый")),("amber",0xb48b4e,ui("Янтарный")),
        ("cyan",0x398da8,ui("Голубой")),("indigo",0x6b79c6,ui("Индиго")),("mint",0x4f9c87,ui("Мятный")),
        ("raspberry",0xb75c7b,ui("Малиновый")),("plum",0x9d6dba,ui("Сливовый"))
    ] }
    public func swatch(_ mine: Bool) -> Pigment { mine ? outgoing : incoming }
    public func quote(_ mine: Bool) -> Pigment {
        let surface = swatch(mine)
        let tint: Pigment
        if surface.light { tint = surface.mixed(mine ? accent : Pigment(0x4197a8),0.34) }
        else { tint = mine ? surface.mixed(Pigment(0x020411),0.67) : surface.mixed(accent,0.31) }
        return surface.readable(tint,minimum:1.25)
    }
    public static func make(_ theme: String, choice: String, custom: PersonalTheme?) -> Palette {
        let values: (Int,Int,Int,Int)
        switch theme {
        case "light": values = (0xf0f3fa,0xffffff,0xe2e3fe,0x5344ae)
        case "graphite": values = (0x0e1217,0x191d23,0x254667,0x9fcff0)
        case "cosmos": values = (0x0b081c,0x1e173a,0x563886,0xd5bbff)
        case "aurora": values = (0x091327,0x192640,0x38519a,0x89f2df)
        case "kda-firestar": values = (0x210f20,0x342038,0x883956,0xffb6d3)
        case "aestryon": values = (0x20171b,0x35272c,0x614156,0xf3d1d4)
        default: values = (0x0e172c,0x222a3d,0x39365f,0x99ceff)
        }
        let base = custom?.base ?? Pigment(values.0)
        let raw = custom?.accent ?? Pigment(values.3)
        let accent = base.readable(raw)
        let incoming = custom?.incoming ?? Pigment(values.1)
        var outgoing = custom?.outgoing ?? Pigment(values.2)
        if let color = colors.first(where:{ $0.0 == choice }), choice != "auto" {
            outgoing = Pigment(color.1).mixed(Pigment(base.light ? 0xffffff : 0x0e192b),base.light ? 0.66 : 0.27)
        }
        return Palette(base:base,incoming:incoming,outgoing:outgoing,accent:accent)
    }
}
