import SwiftUI
import TaktCore

struct TaktBackdrop:View {
    @EnvironmentObject var client:MacClient
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @LocalState private var image:NSImage?
    @LocalState private var loadedKey = ""
    private var artKey:String {
        let s = client.settings
        if !s.ownWallpaper && s.chosen != nil { return "personal-theme" }
        return s.ownWallpaper ? "local-\(s.imageRevision)" : "\(s.theme)-\(s.wallpaper)-\(s.artSlot)"
    }
    var body:some View {
        let s = client.settings
        GeometryReader { geo in
            ZStack {
                s.palette.canvas
                if !s.ownWallpaper && s.chosen == nil && s.theme == "aurora" {
                    Aurora(animate:!reduceMotion && !s.reduceMotion,active:client.active && client.panel == nil)
                } else if let image, loadedKey == artKey || (s.theme == "aestryon" && !s.ownWallpaper && s.chosen == nil && loadedKey.hasPrefix("aestryon-")) {
                    Image(nsImage:image).resizable().scaledToFill()
                        .frame(width:geo.size.width,height:geo.size.height).clipped()
                    s.palette.canvas.opacity(s.dim)
                }
            }.frame(width:geo.size.width,height:geo.size.height)
        }
        .task(id:artKey) { await load() }
        .task(id:"\(s.theme)-\(s.customID)-\(s.rotation)-\(s.ownWallpaper)-\(s.reduceMotion)-\(reduceMotion)-\(client.active)") {
            guard !s.ownWallpaper, s.chosen == nil, !s.reduceMotion, !reduceMotion, s.rotation, client.active, ["aestryon","kda-firestar"].contains(s.theme) else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(300)) } catch { break }
                if s.theme == "aestryon" { await load() }
                else { s.wallpaper = (s.wallpaper+1)%Preferences.wallpapers.count }
            }
        }
    }
    @MainActor private func load() async {
        let s = client.settings, mark = artKey
        var next:NSImage?
        if !s.ownWallpaper && s.chosen != nil {
            image = nil
            loadedKey = mark
            s.setAestryonArtwork(nil)
            return
        }
        if s.ownWallpaper {
            if let data = try? await client.vault.read("wallpaper") { next = Visuals.image(data,limit:4096) }
        } else if s.theme == "cosmos" {
            next = Visuals.bundled("cosmos-real-sky-fast.jpg")
        } else if s.theme == "kda-firestar" {
            next = Visuals.bundled(Preferences.wallpapers[s.wallpaper])
        } else if s.theme == "aestryon" {
            do {
                let (info,result) = try await client.media.wallpaper(s.artSlot)
                guard mark == artKey, !Task.isCancelled else { return }
                client.artInfo = info
                next = result
            } catch {
                if let data = try? await client.vault.read("media-wallpaper") { next = Visuals.image(data,limit:4096) }
                if !Task.isCancelled && mark == artKey {
                    client.artInfo = .none
                    if next == nil { client.show(ui("Иллюстрации Aestryon временно недоступны")) }
                }
            }
        }
        if !Task.isCancelled && mark == artKey {
            s.setAestryonArtwork(s.theme == "aestryon" && !s.ownWallpaper ? next : nil)
            image = next
            loadedKey = mark
        }
    }
}
