import Foundation

/// Menu order follows wallpaper-preferences.js. Keep the raw values used in
/// older Native preferences so that upgrading cannot change a pinned picture.
public enum DesktopArtwork:Int,CaseIterable,Sendable {
    case evelynn = 2, evelynnAllout = 7, akali = 1, akaliMetro = 5, ahriBaddest = 4
    case ahri = 0, allout = 6, rooftop = 8, kaisa = 3, firestar = 9

    public var key:String {
        switch self {
        case .evelynn: "evelynn"
        case .evelynnAllout: "evelynn-allout"
        case .akali: "akali"
        case .akaliMetro: "akali-metro"
        case .ahriBaddest: "ahri-baddest"
        case .ahri: "ahri"
        case .allout: "kda-allout"
        case .rooftop: "kda-rooftop"
        case .kaisa: "kaisa"
        case .firestar: "firestar"
        }
    }
    public var asset:String {
        if self == .firestar { return key }
        let format = (self == .akali || self == .kaisa || self == .allout) ? "jpg" : "webp"
        return "kda-desktop-\(key).\(format)"
    }
    public var title:String {
        switch self {
        case .evelynn: ui("Эвелинн · POP/STARS")
        case .evelynnAllout: ui("Эвелинн · ALL OUT")
        case .akali: ui("Акали · На закате")
        case .akaliMetro: ui("Акали · Метро")
        case .ahriBaddest: ui("Ари · THE BADDEST")
        case .ahri: ui("Ари · Неоновый портрет")
        case .allout: ui("K/DA · Вместе с Серафиной")
        case .rooftop: ui("K/DA · На крыше")
        case .kaisa: ui("Кай’Са · Портрет")
        case .firestar: ui("K/DA · Квартет")
        }
    }
    public func step(_ delta:Int) -> Self {
        let order = Self.allCases
        let start = order.firstIndex(of:self) ?? 0
        return order[(start + delta % order.count + order.count) % order.count]
    }
    public static func launch(previous:Int?,rotate:Bool,updated:Bool,first:Bool) -> Self {
        guard let previous, let last = Self(rawValue:previous) else { return .evelynn }
        return first && !updated && rotate ? last.step(1) : last
    }

    public static let portraits = ["akali","ahri","evelynn","kaisa"].map { "wallpaper-\($0).png" }
    public struct Panel:Sendable {
        public let minX,maxX,focus:CGFloat
    }
    public static func panels(in size:CGSize) -> [Panel] {
        // The first track is reserved for navigation. Only the cut between
        // portraits slants; none of the portraits themselves should stretch.
        let start = min(620,max(320,size.width * 0.24))
        let step = max(0,size.width-start)/4
        let edge = size.height * 0.07
        return (0..<4).map { index in
            let x = start + CGFloat(index)*step
            return Panel(minX:x-(index == 0 ? edge : 1),maxX:x+step+(index == 3 ? edge : 1),
                         focus:index == 0 ? 0.40 : (index == 3 ? 0.78 : 0.50))
        }
    }
}

/// Source sizes, camera travel and Gaia projection shared with the desktop web scene.
public struct SkyPanorama:Equatable,Sendable {
    public let asset:String
    public let pixels:Int

    public init(size:CGSize,scale:CGFloat) {
        let width = max(size.width,2*size.height)*1.2528*scale
        if !width.isFinite || width <= 2560 {
            asset = "cosmos-real-sky-fast.jpg"; pixels = 2560
        } else if width <= 3200 {
            asset = "cosmos-real-sky.jpg"; pixels = 3200
        } else {
            asset = "cosmos-real-sky-6000.webp"
            pixels = min(6000,Int(ceil(min(width,6000)/512))*512)
        }
    }
    public struct Star:Sendable {
        public let x,y,radius,alpha:Double
        public let rgb:Int
    }
    public static func readStars(_ csv:String) -> [Star] {
        csv.split(whereSeparator:\.isNewline).dropFirst().compactMap { line in
            let parts = line.split(separator:",",omittingEmptySubsequences:false)
            let data = parts.compactMap { Double($0) }
            guard parts.count == 5, data.count == 5, data.allSatisfy(\.isFinite), data[2] > 0 else { return nil }
            let light = max(0,min(1,(8.1-data[3])/6.2))
            let color:Int
            switch data[4] {
            case ..<0.15: color = 0xaecaff
            case ..<0.65: color = 0xd3e0ff
            case ..<1.2: color = 0xf4f1e0
            case ..<1.85: color = 0xffdebb
            default: color = 0xffb891
            }
            return Star(x:data[0].truncatingRemainder(dividingBy:360)/360,y:max(0,min(1,(90-data[1])/180)),
                        radius:0.32+pow(light,1.35)*1.85,alpha:0.28+light*0.68,rgb:color)
        }
    }
    public static func motion(_ time:Double,pointer:CGPoint) -> (photo:CGPoint, stars:CGPoint) {
        let x = sin(time*0.074)*0.72 + sin(time*0.029+1.7)*0.34
        let y = sin(time*0.057+0.8)*0.56 + sin(time*0.021)*0.24
        return (CGPoint(x:-13*x-7*pointer.x,y:-9*y-5*pointer.y), CGPoint(x:-12*x-14*pointer.x,y:-9*y-10*pointer.y))
    }
}
