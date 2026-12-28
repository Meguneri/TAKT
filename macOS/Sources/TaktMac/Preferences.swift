import SwiftUI
import AppKit
import Foundation
import TaktCore
import UserNotifications

struct TaktMark: View {
    var size:CGFloat = 40
    var body: some View {
        Image(nsImage:TaktIcon.icon("takt-mark",size:size) ?? NSApplication.shared.applicationIconImage)
            .renderingMode(.original).resizable().scaledToFit().accessibilityLabel("Такт")
    }
}

extension Pigment {
    var color: Color { Color(.sRGB,red:red,green:green,blue:blue) }
    var channelColor: NSColor { NSColor(srgbRed:red,green:green,blue:blue,alpha:1) }
    var ink: Color { light ? Color.black : Color.white }
    init(color: Color) {
        let value = NSColor(color).usingColorSpace(.sRGB) ?? .black
        let r = Int(value.redComponent * 255)
        let g = Int(value.greenComponent * 255)
        let b = Int(value.blueComponent * 255)
        self.init((r << 16) | (g << 8) | b)
    }
}

extension Palette {
    var canvas: Color { base.color }
    var ink: Color { inkTone.color }
    var muted: Color { mutedTone.color }
    var outline: Color { outlineTone.color.opacity(outlineOpacity) }
    var stroke: Color { outline }
    var primary: Color { accent.color }
    var panel: Color { panelTone.color.opacity(panelOpacity) }
    func bubble(_ mine:Bool) -> LinearGradient {
        let paint = mine ? sent : received
        let colors = [paint.start.color.opacity(paint.startOpacity),paint.end.color.opacity(paint.endOpacity)]
        let start = paint.diagonal ? UnitPoint.topLeading : UnitPoint(x:0.15,y:0)
        let end = paint.diagonal ? UnitPoint.bottomTrailing : UnitPoint(x:0.85,y:1)
        return LinearGradient(colors:colors,startPoint:start,endPoint:end)
    }
}

@MainActor final class Preferences: ObservableObject {
    nonisolated static var themes: [(String, String)] { Palette.themes }
    nonisolated static var colors: [(String, Int, String)] { Palette.colors }
    private static var opened = Set<Int>()
    private let prefix: String
    private let owner: Int
    private var retired = false
    private var changes = AppearanceChanges()
    private var syncTask: Task<Void,Never>?
    private var retryTask: Task<Void,Never>?
    private var laterAppearance: Value?
    private var failures = 0
    private var paused = false
    @Published var theme = "dark" { didSet { store(theme,"theme") } }
    @Published var color = "auto" { didSet { store(color,"color") } }
    @Published var local = false {
        didSet {
            store(local,"device-only")
            if local {
                stopAppearance()
                changes.clearPending()
                persistChoices()
            }
        }
    }
    @Published var zoom = 1.0 { didSet { store(zoom,"zoom") } }
    var language: String { InterfaceLanguage.current }
    @Published var notifications = true { didSet { store(notifications,"notifications") } }
    @Published var privateBanners = false { didSet { store(privateBanners,"private-banners") } }
    @Published var sound = true { didSet { store(sound,"sound") } }
    @Published var soundName = "default" { didSet { store(soundName,"sound-name") } }
    @Published var rotation = false { didSet { store(rotation,"rotation") } }
    @Published var rotateAtLaunch = true { didSet { store(rotateAtLaunch,"rotate-at-launch") } }
    @Published var timedWallpaper = false { didSet { store(timedWallpaper,"kda-timer") } }
    @Published var wallpaper = DesktopArtwork.evelynn { didSet { store(wallpaper.rawValue,"wallpaper") } }
    var automaticArtwork:Bool { theme == "kda-firestar" ? timedWallpaper : rotation }
    @Published var cameraID = "" { didSet { store(cameraID,"camera") } }
    @Published var startMuted = false { didSet { store(startMuted,"start-muted") } }
    @Published var callWaves = true { didSet { store(callWaves,"waves") } }
    @Published var profile = "cosmos" { didSet { store(profile,"cover") } }
    @Published var dim = 0.45 { didSet { store(dim,"dim") } }
    @Published var customID = "" { didSet { store(customID,"custom") } }
    @Published var customThemes: [PersonalTheme] = [] {
        didSet { if let data = try? JSONEncoder().encode(customThemes) { store(data,"palettes") } }
    }
    private var legacyWallpaper = false
    private var wallpaperTask:Task<Void,Never>?
    @Published private(set) var personalGallery:WallpaperGallery?
    @Published private(set) var wallpaperBusy = false
    private(set) var imageRevision = UUID().uuidString
    var ownWallpaper:Bool { personalGallery?.selected != nil }
    var personalWallpaperKey:String { personalGallery?.selected ?? "wallpaper" }
    @Published var artSlot = 0
    @Published private(set) var aestryonArtwork:NSImage?
    private var artworkColors = AestryonPalette.fallback
    @Published var reduceMotion = false { didSet { store(reduceMotion,"reduce-motion") } }
    @Published var videoQuality = "auto" { didSet { store(videoQuality,"video") } }
    @Published var storageLimit = 512 { didSet { store(storageLimit,"cache-limit") } }
    @Published var photoCompression = true { didSet { store(photoCompression,"photo-compression") } }
    @Published var photoQuality = PhotoQuality.balanced { didSet { store(photoQuality.rawValue,"photo-quality") } }
    @Published var spelling = true { didSet { store(spelling,"spelling") } }
    @Published var transcribe = false { didSet { store(transcribe,"transcribe") } }
    @Published var sendOnReturn = true { didSet { store(sendOnReturn,"send-on-return") } }
    var chosen: PersonalTheme? { customThemes.first { $0.id.uuidString == customID } }
    // Lists and message rows access this repeatedly. Sample only when the
    // wallpaper changes, and resolve colours once per effective choice.
    private struct PaletteKey:Equatable {
        let theme, color, wallpaper:String
        let custom:PersonalTheme?
        let art:AestryonPalette
    }
    private var resolved:(key:PaletteKey,value:Palette)?
    var palette:Palette {
        let key = PaletteKey(theme:theme,color:color,wallpaper:wallpaper.asset,
                             custom:chosen,art:ownWallpaper ? .fallback : artworkColors)
        if let resolved, resolved.key == key { return resolved.value }
        let value = Palette.make(theme,choice:color,custom:key.custom,wallpaper:key.wallpaper,art:key.art)
        resolved = (key,value)
        return value
    }

    func preview(_ name:String) -> Palette {
        Palette.make(name,choice:"auto",custom:nil,wallpaper:wallpaper.asset,art:artworkColors)
    }

    func setAestryonArtwork(_ image:NSImage?) {
        guard image !== aestryonArtwork else { return }
        artworkColors = image.flatMap { Self.sample($0) } ?? .fallback
        aestryonArtwork = image
    }

    static func sample(_ image:NSImage) -> AestryonPalette? {
        guard let frame = image.cgImage(forProposedRect:nil,context:nil,hints:nil),
              let space = CGColorSpace(name:CGColorSpace.sRGB) else { return nil }
        let size = AestryonPalette.edge
        let flags = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let context = CGContext(data:nil,width:size,height:size,bitsPerComponent:8,
                                      bytesPerRow:size*4,space:space,bitmapInfo:flags) else { return nil }
        context.interpolationQuality = .medium
        context.setBlendMode(.copy)
        context.draw(frame,in:CGRect(x:0,y:0,width:CGFloat(size),height:CGFloat(size)))
        guard let data = context.data else { return nil }
        var rgba = Array(UnsafeBufferPointer(start:data.assumingMemoryBound(to:UInt8.self),count:size*size*4))
        // Canvas getImageData supplies straight RGBA, whereas Core Graphics
        // premultiplies translucent channels.
        for i in stride(from:0,to:rgba.count,by:4) {
            let alpha = Int(rgba[i+3])
            guard alpha > 0 && alpha < 255 else { continue }
            for j in i...i+2 { rgba[j] = UInt8(clamping:(Int(rgba[j])*255 + alpha/2)/alpha) }
        }
        return AestryonPalette.sample(rgba:rgba)
    }
    var bannerSound: UNNotificationSound {
        soundName == "default" ? .default : UNNotificationSound(named:UNNotificationSoundName(rawValue:soundName + ".wav"))
    }
    init(owner: Int) {
        let p = "takt.\(owner)."
        self.owner = owner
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
        let last = prefs.object(forKey:p+"wallpaper") as? Int
        let version = Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "local"
        rotateAtLaunch = read("rotate-at-launch",last == nil)
        timedWallpaper = read("kda-timer",rotation)
        wallpaper = DesktopArtwork.launch(previous:last,rotate:rotateAtLaunch,
            updated:version != read("wallpaper-version",""),first:Self.opened.insert(owner).inserted)
        prefs.set(rotateAtLaunch,forKey:p+"rotate-at-launch")
        prefs.set(timedWallpaper,forKey:p+"kda-timer")
        prefs.set(wallpaper.rawValue,forKey:p+"wallpaper")
        prefs.set(version,forKey:p+"wallpaper-version")
        profile = read("cover","cosmos")
        callWaves = read("waves",true)
        startMuted = read("start-muted",false)
        cameraID = read("camera","")
        dim = read("dim",0.45)
        customID = read("custom","")
        if let data = prefs.data(forKey:p+"palettes"), let saved = try? JSONDecoder().decode([PersonalTheme].self,from:data) { customThemes = saved }
        legacyWallpaper = read("own-wall",false)
        reduceMotion = read("reduce-motion",false)
        videoQuality = read("video","auto")
        storageLimit = max(0,min(2048,read("cache-limit",512)))
        spelling = read("spelling",true)
        transcribe = read("transcribe",false)
        sendOnReturn = read("send-on-return",true)
        if !local {
            changes = AppearanceChanges(restoring:prefs.data(forKey:p+"appearance-pending"))
            applyChoices()
        }
    }
    private func store(_ value:Any,_ name:String) {
        if !retired { UserDefaults.standard.set(value,forKey:prefix+name) }
    }

    func retire(_ removal:ProfileRemoval) {
        guard removal.owner == owner else { return }
        retired = true
        stopWallpapers()
        stopAppearance()
        removal.clearPreferences(.standard)
    }

    func stopWallpapers() {
        wallpaperTask?.cancel()
        personalGallery = nil
    }

    /// A single writer per profile, independent of how many settings views are open.
    func changeWallpaper(_ client:MacClient,_ edit:WallpaperGallery.Edit? = nil) {
        guard !retired, !wallpaperBusy, client.phase != .ended, client.account.id == owner,
              client.settings === self, client.vault.owner == owner else { return }
        let token = client.generation, revision = imageRevision
        wallpaperBusy = true
        wallpaperTask = Task { [weak self,weak client] in
            guard let self else { return }
            defer { self.wallpaperBusy = false; self.wallpaperTask = nil }
            guard let client, !Task.isCancelled, token == client.generation else { return }
            do {
                let next:WallpaperGallery
                if let edit {
                    guard let current = self.personalGallery else { return }
                    next = try await current.updating(edit,in:client.vault,owner:self.owner)
                } else {
                    next = try await WallpaperGallery.restore(from:client.vault,owner:self.owner,legacy:self.legacyWallpaper)
                }
                guard !Task.isCancelled, !self.retired, token == client.generation, revision == self.imageRevision,
                      client.phase != .ended, client.account.id == self.owner else { return }
                self.imageRevision = UUID().uuidString
                self.personalGallery = next
            } catch {
                guard !Task.isCancelled, !self.retired, token == client.generation, client.account.id == self.owner else { return }
                if edit != nil { client.show(ui("Не удалось сохранить изменения фона")) }
            }
        }
    }

    private func persistChoices() {
        guard !retired else { return }
        let key = prefix + "appearance-pending"
        if let data = changes.persisted { UserDefaults.standard.set(data,forKey:key) }
        else { UserDefaults.standard.removeObject(forKey:key) }
    }

    private func applyChoices() {
        guard !local else { return }
        let incoming = changes.value("theme"), outgoing = changes.value("message_color")
        if incoming != theme && Self.themes.contains(where:{ $0.0 == incoming }) { theme = incoming }
        if outgoing != color && Self.colors.contains(where:{ $0.0 == outgoing }) { color = outgoing }
    }

    func matchRemote(_ appearance: Value, client: MacClient) {
        if syncTask != nil { laterAppearance = appearance; return }
        let conflict = changes.receive(appearance)
        persistChoices()
        applyChoices()
        if conflict { client.show(ui("Оформление изменилось на другом устройстве. Показаны последние настройки.")) }
        resumeAppearance(client)
    }

    func save(_ field:String,client:MacClient) {
        guard !local else { return }
        changes.choose(field,theme:theme,color:color)
        persistChoices()
        retryTask?.cancel()
        retryTask = nil
        paused = false
        failures = 0
        resumeAppearance(client)
    }

    func stopAppearance() {
        syncTask?.cancel()
        retryTask?.cancel()
        syncTask = nil
        retryTask = nil
        laterAppearance = nil
    }

    func resumeAppearance(_ client:MacClient) {
        guard !retired, changes.pending, !local, !paused, syncTask == nil, retryTask == nil,
              client.phase == .ready, client.active, client.account.id == owner else { return }
        let epoch = client.generation
        syncTask = Task { [weak self,weak client] in
            guard let self, let client else { return }
            defer {
                if !Task.isCancelled {
                    self.syncTask = nil
                    if let next = self.laterAppearance {
                        self.laterAppearance = nil
                        self.matchRemote(next,client:client)
                    } else { self.resumeAppearance(client) }
                }
            }
            var attempts = 0
            while !Task.isCancelled, !self.local, client.active, client.generation == epoch, client.phase == .ready,
                  let body = self.changes.request(theme:self.theme,color:self.color) {
                self.persistChoices()
                do {
                    let value:Value
                    do {
                        value = try await client.api.send("preferences/appearance",.patch,body)["appearance"]
                    } catch let issue as ServiceError where issue.code == "APPEARANCE_CONFLICT" {
                        value = try await client.api.state()["appearance"]
                    }
                    guard !Task.isCancelled, client.generation == epoch else { return }
                    let conflict = self.changes.receive(value)
                    self.persistChoices()
                    self.applyChoices()
                    if conflict { client.show(ui("Оформление изменилось на другом устройстве. Показаны последние настройки.")) }
                    if !self.changes.pending { self.failures = 0; break }
                    attempts += 1
                    // Bound consecutive replays if the remote changes continuously.
                    if attempts >= 3 { self.retryLater(client); break }
                } catch {
                    guard !Task.isCancelled, client.generation == epoch else { return }
                    if let failure = error as? ServiceError, !failure.transient {
                        self.paused = true
                        client.handle(failure)
                    } else {
                        self.retryLater(client,after:(error as? ServiceError)?.retryAfter ?? 0)
                        if self.failures == 1 { client.show(ui("Не удалось синхронизировать оформление. Локальный выбор сохранён.")) }
                    }
                    break
                }
            }
        }
    }

    private func retryLater(_ client:MacClient,after minimum:Int = 0) {
        let delays = [5,15,45,120,300]
        let seconds = max(delays[min(failures,delays.count-1)],min(86400,minimum))
        failures += 1
        retryTask = Task { [weak self,weak client] in
            do { try await Task.sleep(nanoseconds:UInt64(seconds)*1_000_000_000) }
            catch { return }
            guard !Task.isCancelled, let self, let client else { return }
            self.retryTask = nil
            self.resumeAppearance(client)
        }
    }
}
