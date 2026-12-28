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
        if s.ownWallpaper { return "local-\(s.imageRevision)" }
        if s.theme == "aestryon" { return "aestryon-\(s.artSlot)" }
        if s.theme == "kda-firestar" { return s.wallpaper.asset }
        return s.theme
    }
    var body:some View {
        let s = client.settings
        GeometryReader { geo in
            ZStack {
                s.palette.canvas
                if !s.ownWallpaper && s.chosen == nil && s.theme == "aurora" {
                    Aurora(animate:!reduceMotion && !s.reduceMotion,active:client.active && client.panel == nil)
                } else if artKey == "cosmos" {
                    Cosmos(animate:!reduceMotion && !s.reduceMotion && client.active && client.panel == nil,dim:s.dim)
                } else if artKey == DesktopArtwork.firestar.asset {
                    QuartetPicture(preview:false)
                    Color(red:27/255,green:6/255,blue:23/255).opacity(s.dim)
                } else if let image, loadedKey == artKey || (s.theme == "aestryon" && !s.ownWallpaper && s.chosen == nil && loadedKey.hasPrefix("aestryon-")) {
                    Image(nsImage:image).resizable().scaledToFill()
                        .frame(width:geo.size.width,height:geo.size.height).clipped()
                    s.palette.canvas.opacity(s.dim)
                }
            }.frame(width:geo.size.width,height:geo.size.height)
        }
        .task(id:artKey) { await load() }
        .task(id:"\(s.theme)-\(s.customID)-\(s.automaticArtwork)-\(s.ownWallpaper)-\(s.reduceMotion)-\(reduceMotion)-\(client.active)") {
            guard !s.ownWallpaper, s.chosen == nil, !s.reduceMotion, !reduceMotion, s.automaticArtwork, client.active, ["aestryon","kda-firestar"].contains(s.theme) else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(300)) } catch { break }
                if s.theme == "aestryon" { await load() }
                else { s.wallpaper = s.wallpaper.step(1) }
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
            if let data = try? await client.vault.read(s.personalWallpaperKey), !Task.isCancelled {
                next = await BackgroundImages.shared.photo(data,limit:4096)
            }
        } else if s.theme == "kda-firestar", s.wallpaper != .firestar {
            next = await BackgroundImages.shared.bundled(s.wallpaper.asset)
        } else if s.theme == "aestryon" {
            do {
                let (info,result) = try await client.media.wallpaper(s.artSlot)
                guard mark == artKey, !Task.isCancelled else { return }
                client.artInfo = info
                next = result
            } catch {
                if let data = try? await client.vault.read("media-wallpaper"), !Task.isCancelled {
                    next = await BackgroundImages.shared.photo(data,limit:4096)
                }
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
