import SwiftUI
import AppKit
import Foundation
import TaktCore
import UserNotifications

struct TaktMark: View {
    var body: some View {
        Image(nsImage:NSApplication.shared.applicationIconImage).resizable().scaledToFit().accessibilityLabel("Такт")
    }
}

struct Pigment: Hashable, Codable, Sendable {
    let rgb: Int
    init(_ value: Int) { rgb = value & 0xffffff }
    var red: Double { Double((rgb >> 16) & 255) / 255 }
    var green: Double { Double((rgb >> 8) & 255) / 255 }
    var blue: Double { Double(rgb & 255) / 255 }
    var color: Color { Color(.sRGB,red:red,green:green,blue:blue) }
    var channelColor: NSColor { NSColor(srgbRed:red,green:green,blue:blue,alpha:1) }
    var light: Bool {
        func linear(_ x: Double) -> Double { x < 0.04045 ? x / 12.92 : pow((x + 0.055)/1.055,2.4) }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue) > 0.19
    }
    var ink: Color { light ? Color.black : Color.white }
    func mixed(_ other: Pigment, _ weight: Double) -> Pigment {
        func channel(_ x: Double,_ y: Double) -> Int { Int(((1 - weight)*x + weight*y)*255 + 0.5) }
        return Pigment(channel(red,other.red) << 16 | channel(green,other.green) << 8 | channel(blue,other.blue))
    }
    init(color: Color) {
        let value = NSColor(color).usingColorSpace(.sRGB) ?? .black
        let r = Int(value.redComponent * 255)
        let g = Int(value.greenComponent * 255)
        let b = Int(value.blueComponent * 255)
        self.init((r << 16) | (g << 8) | b)
    }
}

struct Palette: Equatable {
    var base: Pigment
    var incoming: Pigment
    var outgoing: Pigment
    var accent: Pigment
    var canvas: Color { base.color }
    var ink: Color { base.ink }
    var muted: Color { ink.opacity(0.68) }
    var stroke: Color { ink.opacity(0.12) }
    var primary: Color { accent.color }
    var panel: Color { base.mixed(base.light ? Pigment(0xffffff) : Pigment(0x778cba), base.light ? 0.70 : 0.11).color }
    func swatch(_ mine: Bool) -> Pigment { mine ? outgoing : incoming }
    func quote(_ mine: Bool) -> Pigment {
        let surface = swatch(mine)
        if surface.light { return surface.mixed(mine ? accent : Pigment(0x4197a8),0.34) }
        return mine ? surface.mixed(Pigment(0x020411),0.67) : surface.mixed(accent,0.31)
    }
    static func make(_ theme: String, choice: String, custom: PersonalTheme?) -> Palette {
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
        let accent = raw.light == base.light ? raw.mixed(Pigment(base.light ? 0 : 0xffffff),0.65) : raw
        let incoming = custom?.incoming ?? Pigment(values.1)
        var outgoing = custom?.outgoing ?? Pigment(values.2)
        if let color = Preferences.colors.first(where:{ $0.0 == choice }), choice != "auto" {
            outgoing = Pigment(color.1).mixed(Pigment(base.light ? 0xffffff : 0x0e192b),base.light ? 0.66 : 0.27)
        }
        return Palette(base:base,incoming:incoming,outgoing:outgoing,accent:accent)
    }
}

struct PersonalTheme: Codable, Identifiable, Equatable {
    var id = UUID()
    var name = ""
    var base = Pigment(0x161123)
    var accent = Pigment(0xb5a2ff)
    var incoming = Pigment(0x332b49)
    var outgoing = Pigment(0x49398c)
}

@MainActor final class Preferences: ObservableObject {
    nonisolated static var themes: [(String, String)] { [("dark",ui("Тёмная")),("graphite",ui("Графит")),("cosmos",ui("Космос")),("light",ui("Светлая")),
                                      ("kda-firestar","KDA FIRESTAR"),("aurora",ui("Северное сияние")),("aestryon","Aestryon")] }
    nonisolated static var colors: [(String, Int, String)] { [
        ("auto",0x957deb,ui("Авто")),("blue",0x4f86cf,ui("Синий")),("violet",0x8a6bc0,ui("Фиолетовый")),
        ("teal",0x32918b,ui("Бирюзовый")),("green",0x5d946d,ui("Зелёный")),("coral",0xc16f66,ui("Коралловый")),
        ("graphite",0x77818e,ui("Графит")),("rose",0xb86b94,ui("Розовый")),("amber",0xb48b4e,ui("Янтарный")),
        ("cyan",0x398da8,ui("Голубой")),("indigo",0x6b79c6,ui("Индиго")),("mint",0x4f9c87,ui("Мятный")),
        ("raspberry",0xb75c7b,ui("Малиновый")),("plum",0x9d6dba,ui("Сливовый"))
    ] }
    nonisolated static let wallpapers = ["kda-desktop-ahri.webp","kda-desktop-akali.jpg","kda-desktop-evelynn.webp",
        "kda-desktop-kaisa.jpg","kda-desktop-ahri-baddest.webp","kda-desktop-akali-metro.webp",
        "kda-desktop-kda-allout.jpg","kda-desktop-evelynn-allout.webp","kda-desktop-kda-rooftop.webp"]
    private let prefix: String
    private var version: Value = .none
    private var pendingFields = Set<String>()
    private var syncing = false
    @Published var theme = "dark" { didSet { store(theme,"theme") } }
    @Published var color = "auto" { didSet { store(color,"color") } }
    @Published var local = false { didSet { store(local,"device-only") } }
    @Published var zoom = 1.0 { didSet { store(zoom,"zoom") } }
    var language: String { InterfaceLanguage.current }
    @Published var notifications = true { didSet { store(notifications,"notifications") } }
    @Published var privateBanners = false { didSet { store(privateBanners,"private-banners") } }
    @Published var sound = true { didSet { store(sound,"sound") } }
    @Published var soundName = "default" { didSet { store(soundName,"sound-name") } }
    @Published var rotation = false { didSet { store(rotation,"rotation") } }
    @Published var wallpaper = 0 { didSet { store(wallpaper,"wallpaper") } }
    @Published var cameraID = "" { didSet { store(cameraID,"camera") } }
    @Published var startMuted = false { didSet { store(startMuted,"start-muted") } }
    @Published var callWaves = true { didSet { store(callWaves,"waves") } }
    @Published var profile = "cosmos" { didSet { store(profile,"cover") } }
    @Published var dim = 0.45 { didSet { store(dim,"dim") } }
    @Published var customID = "" { didSet { store(customID,"custom") } }
    @Published var customThemes: [PersonalTheme] = [] {
        didSet { if let data = try? JSONEncoder().encode(customThemes) { store(data,"palettes") } }
    }
    @Published var ownWallpaper = false { didSet { store(ownWallpaper,"own-wall") } }
    @Published var imageRevision = 0
    @Published var artSlot = 0
    @Published var reduceMotion = false { didSet { store(reduceMotion,"reduce-motion") } }
    @Published var videoQuality = "auto" { didSet { store(videoQuality,"video") } }
    @Published var storageLimit = 512 { didSet { store(storageLimit,"cache-limit") } }
    @Published var photoCompression = true { didSet { store(photoCompression,"photo-compression") } }
    @Published var photoQuality = PhotoQuality.balanced { didSet { store(photoQuality.rawValue,"photo-quality") } }
    @Published var spelling = true { didSet { store(spelling,"spelling") } }
    @Published var transcribe = false { didSet { store(transcribe,"transcribe") } }
    @Published var sendOnReturn = true { didSet { store(sendOnReturn,"send-on-return") } }
    var chosen: PersonalTheme? { customThemes.first { $0.id.uuidString == customID } }
    var palette: Palette { .make(theme,choice:color,custom:chosen) }
    var bannerSound: UNNotificationSound {
        soundName == "default" ? .default : UNNotificationSound(named:UNNotificationSoundName(rawValue:soundName + ".wav"))
    }
    init(owner: Int) {
        let p = "takt.\(owner)."
        prefix = p
        let prefs = UserDefaults.standard
        func read<T>(_ key:String,_ fallback:T) -> T { prefs.object(forKey:p+key) as? T ?? fallback }
        theme = read("theme","dark")
        color = read("color","auto")
        local = read("device-only",false)
        zoom = min(2,max(0.85,read("zoom",1.0)))
        photoCompression = read("photo-compression",true)
        photoQuality = PhotoQuality(rawValue:read("photo-quality","balanced")) ?? .balanced
        notifications = read("notifications",true)
        privateBanners = read("private-banners",false)
        sound = read("sound",true)
        soundName = read("sound-name","default")
        rotation = read("rotation",false)
        wallpaper = max(0,min(Self.wallpapers.count-1,read("wallpaper",0)))
        profile = read("cover","cosmos")
        callWaves = read("waves",true)
        startMuted = read("start-muted",false)
        cameraID = read("camera","")
        dim = read("dim",0.45)
        customID = read("custom","")
        if let data = prefs.data(forKey:p+"palettes"), let saved = try? JSONDecoder().decode([PersonalTheme].self,from:data) { customThemes = saved }
        ownWallpaper = read("own-wall",false)
        reduceMotion = read("reduce-motion",false)
        videoQuality = read("video","auto")
        storageLimit = max(0,min(2048,read("cache-limit",512)))
        spelling = read("spelling",true)
        transcribe = read("transcribe",false)
        sendOnReturn = read("send-on-return",true)
    }
    private func store(_ value:Any,_ name:String) { UserDefaults.standard.set(value,forKey:prefix+name) }

    func matchRemote(_ appearance: Value) {
        guard !syncing else { return }
        version = appearance["updated_at"]
        guard !local else { return }
        let incoming = appearance["theme"].string, outgoing = appearance["message_color"].string
        if !pendingFields.contains("theme"), Self.themes.contains(where:{ $0.0 == incoming }), incoming != theme { theme = incoming }
        if !pendingFields.contains("message_color"), Self.colors.contains(where:{ $0.0 == outgoing }), outgoing != color { color = outgoing }
    }
    func save(_ field:String,client:MacClient) {
        if local { pendingFields = []; return }
        if field == "all" { pendingFields = ["theme","message_color"] }
        else { pendingFields.insert(field) }
        guard !syncing else { return }
        syncing = true
        client.perform { [self] in
            defer { syncing = false }
            while !pendingFields.isEmpty && !local {
                let fields = pendingFields
                pendingFields = []
                let body: Value = ["theme":.text(theme),"message_color":.text(color),
                    "fields":.list(fields.sorted().map(Value.text)),"expected_updated_at":version]
                do {
                    let saved = try await client.api.send("preferences/appearance",.patch,body)["appearance"]
                    version = saved["updated_at"]
                } catch let issue as ServiceError where issue.code == "APPEARANCE_CONFLICT" {
                    let current = try await client.api.state()["appearance"]
                    syncing = false
                    matchRemote(current)
                    syncing = true
                    client.show(ui("Оформление изменилось на другом устройстве. Показаны последние настройки."))
                } catch {
                    client.show(ui("Не удалось синхронизировать оформление. Локальный выбор сохранён."))
                    throw error
                }
            }
        }
    }
}
