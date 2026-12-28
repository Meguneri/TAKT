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
    public var outgoing = Pigment(0x49398c) {
        didSet { if oldValue != outgoing { outgoingPreset = nil } }
    }
    // A preset picked after this theme overrides just its outgoing paint.
    // Older saved themes have no override and retain their hand-picked colour.
    private var outgoingPreset:String?
    public var outgoingChoice:String {
        get { outgoingPreset ?? "auto" }
        set { outgoingPreset = newValue == "auto" ? nil : newValue }
    }
}

/// A single 32 × 32 sRGB sample of the displayed wallpaper. Mirrors artworkPalette
/// in static/js/aestryon-theme.js, including the neutral and low-chroma cases.
public struct AestryonPalette: Equatable, Sendable {
    public let surface, accent, ink, detail, incoming, outgoing: Pigment
    public static let fallback = Self(surface:Pigment(0x19191d),accent:Pigment(0x797982),
        ink:Pigment(0xd7d7de),detail:Pigment(0xc6c6cc),incoming:Pigment(0x28323c),outgoing:Pigment(0x354555))
    public static let edge = 32

    public static func sample(rgba:[UInt8]) -> Self? {
        guard rgba.count == edge * edge * 4 else { return nil }
        var votes = Array(repeating:0.0,count:24)
        var total = 0.0, chroma = 0.0, light = 0.0
        for i in stride(from:0,to:rgba.count,by:4) {
            let r = Double(rgba[i]), g = Double(rgba[i+1]), b = Double(rgba[i+2])
            light += 0.2126*r + 0.7152*g + 0.0722*b
            let high = max(r,g,b), low = min(r,g,b), delta = high - low
            guard rgba[i+3] >= 128, delta >= 14, high >= 36, low <= 230 else { continue }
            let hue:Double
            if high == r { hue = (g-b)/delta }
            else if high == g { hue = 2 + (b-r)/delta }
            else { hue = 4 + (r-g)/delta }
            let bin = Int((hue+6).truncatingRemainder(dividingBy:6)*4)
            votes[bin] += delta
            total += delta
            chroma += delta * delta / (255 - abs(high + low - 255))
        }
        var scores = votes
        var main = 0
        for i in votes.indices {
            scores[i] += (votes[(i+23)%24] + votes[(i+1)%24]) * 0.5
            if scores[i] > scores[main] { main = i }
        }
        func alternate(distance:Int, threshold:Double) -> Int {
            var best = main
            for i in scores.indices {
                let gap = abs(i-main)
                if min(gap,24-gap) >= distance, scores[i] > scores[main]*threshold,
                   best == main || scores[i] > scores[best] { best = i }
            }
            return best
        }
        let sat = total < 200 ? 0 : min(78,(chroma/total*100).rounded())
        let brightness = light / Double(edge * edge * 255)
        func color(_ bin:Int,_ saturation:Double,_ level:Double,opacity:Double = 1) -> Pigment {
            let s = (sat * saturation).rounded()/100
            let h = (Double(bin)*15+7.5)/30
            func channel(_ offset:Double,_ l:Double) -> Double {
                let k = (h+offset).truncatingRemainder(dividingBy:12)
                return l - s * min(l,1-l) * max(-1,min(k-3,9-k,1))
            }
            // Check translucent bubbles against the brightest part of a picture
            // before rounding the HSL channels to 8-bit sRGB.
            func linear(_ raw:Double) -> Double {
                let value = raw * opacity + 1 - opacity
                return value <= 0.04045 ? value / 12.92 : pow((value+0.055)/1.055,2.4)
            }
            var step = level.rounded()
            while true {
                let l = step / 100
                let r = channel(0,l), g = channel(8,l), b = channel(4,l)
                if opacity == 1 || step <= 10 || 0.2126*linear(r) + 0.7152*linear(g) + 0.0722*linear(b) <= 0.14 {
                    return Pigment(Int((255*r).rounded()) << 16 | Int((255*g).rounded()) << 8 | Int((255*b).rounded()))
                }
                step -= 1
            }
        }
        return Self(surface:color(main,0.55,10),accent:color(main,1,49),ink:color(main,1,83),
                    detail:color(alternate(distance:3,threshold:0.30),1,78),
                    incoming:color(main,0.84,14 + brightness*13,opacity:0.78),
                    outgoing:color(alternate(distance:4,threshold:0.10),1,20 + brightness*18,opacity:0.82))
    }
}

/// Gradient stops stay separate from the representative colour used to derive
/// the message's readable text, time stamp and quoted excerpt.
public struct BubblePaint: Equatable, Sendable {
    public let start, end: Pigment
    public let startOpacity, endOpacity: Double
    public let diagonal: Bool
    init(_ start:Pigment,_ end:Pigment? = nil,opacity:Double = 1,endOpacity:Double? = nil,diagonal:Bool = false) {
        self.start = start
        self.end = end ?? start
        self.startOpacity = opacity
        self.endOpacity = endOpacity ?? opacity
        self.diagonal = diagonal
    }
    var center:Pigment { start.mixed(end,0.5) }
}

public struct Palette: Equatable, Sendable {
    public let base, accent, panelTone, inkTone, mutedTone, outlineTone: Pigment
    public let highlight, detail: Pigment
    public let outlineOpacity, panelOpacity: Double
    public let received, sent: BubblePaint
    private let receivedQuote, sentQuote: Pigment
    public var incoming:Pigment { received.center }
    public var outgoing:Pigment { sent.center }
    public func swatch(_ mine: Bool) -> Pigment { mine ? outgoing : incoming }
    public func quote(_ mine: Bool) -> Pigment { mine ? sentQuote : receivedQuote }

    public static var themes: [(String, String)] { [("dark",ui("Тёмная")),("graphite",ui("Графит")),("cosmos",ui("Космос")),("light",ui("Светлая")),
                                      ("kda-firestar","KDA FIRESTAR"),("aurora",ui("Северное сияние")),("aestryon","Aestryon")] }

    // --chosen-message-accent and --chosen-message-deep, 01e-profile-and-themes.css
    private static let presets:[(id:String,accent:Int,deep:Int,name:StaticString)] = [
        ("blue",0x4f86cf,0x285b96,"Синий"),("violet",0x8a6bc0,0x5c408b,"Фиолетовый"),
        ("teal",0x32918b,0x176560,"Бирюзовый"),("green",0x5d946d,0x356846,"Зелёный"),
        ("coral",0xc16f66,0x8c4943,"Коралловый"),("graphite",0x77818e,0x454e5a,"Графит"),
        ("rose",0xb86b94,0x713e66,"Розовый"),("amber",0xb48b4e,0x72541e,"Янтарный"),
        ("cyan",0x398da8,0x23536f,"Голубой"),("indigo",0x6b79c6,0x434980,"Индиго"),
        ("mint",0x4f9c87,0x2c6255,"Мятный"),("raspberry",0xb75c7b,0x782c4b,"Малиновый"),
        ("plum",0x9d6dba,0x633f79,"Сливовый")
    ]
    public static var colors: [(String, Int, String)] {
        [("auto",0x957deb,ui("Авто"))] + presets.map { ($0.id,$0.accent,ui($0.name)) }
    }

    // The picker uses opaque swatches, even when the actual message is glass.
    public static func colorSample(_ choice:String,light:Bool) -> BubblePaint? {
        let pair:(Int,Int)
        switch choice {
        case "blue": pair = light ? (0xdceaff,0xbdd4f2) : (0x386eae,0x284e80)
        case "violet": pair = light ? (0xeadfff,0xd2c0ee) : (0x7657aa,0x4c367a)
        case "teal": pair = light ? (0xd5f0ee,0xb5dcda) : (0x21817c,0x145a58)
        case "green": pair = light ? (0xdceee1,0xbdd8c5) : (0x3d7d58,0x28583e)
        case "coral": pair = light ? (0xf7e0dd,0xe8c1bc) : (0xa5544c,0x733934)
        case "graphite": pair = light ? (0xe5e8ec,0xcbd0d7) : (0x444a54,0x2b3037)
        default:
            guard let preset = presets.first(where:{ $0.id == choice }) else { return nil }
            pair = (preset.accent,preset.deep)
        }
        return BubblePaint(Pigment(pair.0),Pigment(pair.1))
    }

    // The shell, dialogue cards and the actual paints are independent in the
    // browser. In particular, a wallpaper can put a gradient behind a quote.
    private struct Theme {
        let base, panel, ink, muted, primary, line: Pigment
        let lineAlpha, panelAlpha:Double
        let cardIn, cardOut, edgeIn:Pigment
        let incoming, outgoing:BubblePaint

        init(_ base:Int, panel:Int, ink:Int, muted:Int, primary:Int, line:Int, lineAlpha:Double = 1, panelAlpha:Double = 1,
             cardIn:Int, cardOut:Int, edgeIn:Int, incoming:BubblePaint? = nil, outgoing:BubblePaint? = nil) {
            self.base = Pigment(base)
            self.panel = Pigment(panel)
            self.ink = Pigment(ink)
            self.muted = Pigment(muted)
            self.primary = Pigment(primary)
            self.line = Pigment(line)
            self.lineAlpha = lineAlpha
            self.panelAlpha = panelAlpha
            self.cardIn = Pigment(cardIn)
            self.cardOut = Pigment(cardOut)
            self.edgeIn = Pigment(edgeIn)
            self.incoming = incoming ?? BubblePaint(self.cardIn)
            self.outgoing = outgoing ?? BubblePaint(self.cardOut)
        }
    }

    private static func theme(_ key:String,wallpaper:String,art:AestryonPalette,custom:PersonalTheme?) -> Theme {
        if let c = custom {
            let ink = c.base.foreground
            let primary = c.base.readable(c.accent)
            return Theme(c.base.rgb,panel:c.base.rgb,ink:ink.rgb,muted:c.base.secondaryText.rgb,
                primary:primary.rgb,line:ink.rgb,lineAlpha:0.18,
                cardIn:c.incoming.rgb,cardOut:c.outgoing.rgb,edgeIn:primary.rgb)
        }
        switch key {
        case "light":
            return Theme(0xeef1f7,panel:0xffffff,ink:0x142038,muted:0x455572,primary:0x2f53b9,line:0xe3e7ef,
                         cardIn:0xfdfdff,cardOut:0xe2e3fe,edgeIn:0x397c88)
        case "graphite":
            return Theme(0x090a0c,panel:0x171a1f,ink:0xf4f7fb,muted:0xaab2bd,primary:0x74a3ff,line:0x30353d,
                         cardIn:0x191d23,cardOut:0x254667,edgeIn:0xb3d9e7,
                         incoming:BubblePaint(Pigment(0x1a1d22),opacity:0.78),
                         outgoing:BubblePaint(Pigment(0x28517f),Pigment(0x203f65),opacity:0.78))
        case "cosmos":
            return Theme(0x090611,panel:0x17122a,ink:0xf8f6ff,muted:0xbbb5ca,primary:0x8e79ff,
                         line:0x9d8dc5,lineAlpha:0.25,panelAlpha:0.94,cardIn:0x1e173a,cardOut:0x563886,edgeIn:0xcfabff,
                         incoming:BubblePaint(Pigment(0x1f1933),opacity:0.72),
                         outgoing:BubblePaint(Pigment(0x6539aa),Pigment(0x422d86),opacity:0.76))
        case "aurora":
            let panel = Pigment(0x0e162c), primary = Pigment(0x8ef0ef)
            return Theme(panel.rgb,panel:panel.rgb,ink:0xf4f7ff,muted:0xb4c1dc,primary:primary.rgb,
                         line:0xb0cdf3,lineAlpha:36.0/255,cardIn:0x192640,cardOut:0x3654a6,edgeIn:0x89f2df,
                         incoming:BubblePaint(panel.mixed(primary,0.06),opacity:0.94),
                         outgoing:BubblePaint(Pigment(0x3654a6),Pigment(0x3b458c),diagonal:true))
        case "kda-firestar":
            let panel, primary, accent:Pigment
            if wallpaper.contains("akali") {
                panel = Pigment(0x191627); primary = Pigment(0xffc6e8); accent = Pigment(0xb46495)
            } else if wallpaper.contains("allout") || wallpaper.contains("kaisa") || wallpaper.contains("rooftop") {
                panel = Pigment(0x161629); primary = Pigment(0xd9ccff); accent = Pigment(0x8470c6)
            } else if wallpaper.contains("firestar") {
                panel = Pigment(0x210e20); primary = Pigment(0xffd1e4); accent = Pigment(0xcb5486)
            } else {
                panel = Pigment(0x21101e); primary = Pigment(0xffc1d8); accent = Pigment(0xc75c8c)
            }
            let start = panel.mixed(accent,0.63)
            return Theme(panel.rgb,panel:panel.rgb,ink:0xfff7fb,muted:primary.mixed(Pigment(0xaaa0aa),0.38).rgb,
                         primary:primary.rgb,line:primary.rgb,lineAlpha:0.13,cardIn:0x342038,cardOut:start.rgb,edgeIn:0xffd1c9,
                         incoming:BubblePaint(panel.mixed(primary,0.06),opacity:0.94),
                         outgoing:BubblePaint(start,panel.mixed(accent,0.48),diagonal:true))
        case "aestryon":
            return Theme(art.surface.rgb,panel:art.surface.rgb,ink:art.ink.mixed(Pigment(0xffffff),0.90).rgb,
                         muted:art.ink.mixed(Pigment(0xe1e1e1),0.56).rgb,primary:art.ink.rgb,line:art.ink.rgb,lineAlpha:0.17,
                         cardIn:art.surface.rgb,cardOut:art.surface.mixed(art.ink,0.35).rgb,edgeIn:art.ink.rgb,
                         incoming:BubblePaint(art.incoming,opacity:0.78),outgoing:BubblePaint(art.outgoing,opacity:0.82))
        default:
            return Theme(0x0d1525,panel:0x182338,ink:0xedf2ff,muted:0x9eabc1,primary:0x6e8ff5,line:0x2b3850,
                         cardIn:0x222a3d,cardOut:0x39365f,edgeIn:0x74e0d5)
        }
    }

    private static func explicitPaint(_ key:String,accent:Pigment,deep:Pigment,art:AestryonPalette) -> BubblePaint {
        switch key {
        case "light":
            return BubblePaint(Pigment(0xffffff).mixed(accent,0.17),Pigment(0xf4f7fb).mixed(accent,0.29),opacity:0.78)
        case "graphite":
            return BubblePaint(Pigment(0x343942).mixed(accent,0.62),Pigment(0x171a20).mixed(deep,0.70),opacity:0.78)
        case "cosmos":
            return BubblePaint(Pigment(0x6a4287).mixed(accent,0.72),Pigment(0x24143e).mixed(deep,0.82),opacity:0.76)
        case "aestryon":
            return BubblePaint(art.outgoing.mixed(accent,0.57),art.outgoing.mixed(deep,0.32),opacity:0.88,endOpacity:0.91)
        default:
            return BubblePaint(Pigment(0x27364d).mixed(accent,0.78),Pigment(0x151e2e).mixed(deep,0.86),opacity:0.78)
        }
    }

    // 20-dialogue.css starts with the colour of the replying side. If the
    // result nearly disappears on a dark or custom paint, move it just enough
    // to retain separation across both ends of the gradient.
    private static func separated(_ fill:Pigment,from paint:BubblePaint) -> Pigment {
        func distinct(_ color:Pigment) -> Bool {
            color.contrast(with:paint.start) >= 1.25 && color.contrast(with:paint.end) >= 1.25
                && color.contrast(with:paint.center) >= 1.25
        }
        if distinct(fill) { return fill }
        let dark = Pigment(0), light = Pigment(0xffffff)
        let darker = fill.luminance < paint.center.luminance
        let endpoint = darker && distinct(dark) ? dark : (distinct(light) ? light : dark)
        for step in 1...20 {
            let result = fill.mixed(endpoint,Double(step)/20)
            if distinct(result) { return result }
        }
        return endpoint
    }

    public static func make(_ key:String,choice:String,custom:PersonalTheme?,
                            wallpaper:String = "",art:AestryonPalette = .fallback) -> Palette {
        let t = theme(key,wallpaper:wallpaper,art:art,custom:custom)
        let selected = custom?.outgoingChoice ?? choice
        let preset = presets.first { $0.id == selected }
        let sent:BubblePaint
        if let preset {
            let style = custom == nil ? key : (t.base.light ? "light" : "dark")
            sent = explicitPaint(style,accent:Pigment(preset.accent),deep:Pigment(preset.deep),art:art)
        } else { sent = t.outgoing }

        let incomingFill, outgoingFill:Pigment
        if t.base.light {
            let edge = preset.map { Pigment(0x6652bb).mixed(Pigment($0.accent),0.55) } ?? Pigment(0x6652bb)
            incomingFill = t.cardIn.mixed(t.edgeIn,0.30)
            outgoingFill = Pigment(0xffffff).mixed(edge,0.46)
        } else {
            let replyBase = preset.map { Pigment($0.accent) } ?? t.cardOut
            incomingFill = Pigment(0x151b2c).mixed(t.cardIn,0.85).mixed(t.edgeIn,0.25)
            outgoingFill = Pigment(0x040716).mixed(t.cardOut.mixed(replyBase,0.8),0.22)
        }
        let artwork = key == "aestryon" && custom == nil
        return Palette(base:t.base,accent:t.primary,panelTone:t.panel,inkTone:t.ink,mutedTone:t.muted,outlineTone:t.line,
                       highlight:artwork ? art.accent : t.primary,detail:artwork ? art.detail : t.primary,
                       outlineOpacity:t.lineAlpha,panelOpacity:t.panelAlpha,received:t.incoming,sent:sent,
                       receivedQuote:separated(incomingFill,from:t.incoming),sentQuote:separated(outgoingFill,from:sent))
    }
}
