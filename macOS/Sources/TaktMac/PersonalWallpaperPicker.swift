import AppKit
import ImageIO
import SwiftUI
import TaktCore
import UniformTypeIdentifiers

struct PersonalWallpaperPicker:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var settings:Preferences
    @LocalState private var importing = false

    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            if let gallery = settings.personalGallery {
                let full = gallery.keys.count >= WallpaperGallery.limit
                if !gallery.keys.isEmpty {
                    Text("Сохранённые фоны").font(.takt(size:12,weight:.medium))
                    LazyVGrid(columns:[GridItem(.adaptive(minimum:90,maximum:145),spacing:8)],spacing:8) {
                        ForEach(gallery.keys,id:\.self) { key in
                            let chosen = key == gallery.selected
                            let position = (gallery.keys.firstIndex(of:key) ?? 0) + 1
                            Button {
                                if !chosen { settings.changeWallpaper(client,.select(key)) }
                            } label: {
                                PersonalWallpaperThumbnail(key:key,chosen:chosen)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(ui("Фон %@",position))
                            .accessibilityAddTraits(chosen ? .isSelected : [])
                        }
                    }
                }
                HStack {
                    Button("Выбрать фото…") { choosePhoto() }.disabled(full)
                    if let selected = gallery.selected {
                        Button("Вернуть фон темы") { settings.changeWallpaper(client,.select(nil)) }
                        Glyph("trash",ui("Удалить фон")) { confirmRemoval(selected) }
                    }
                }
                if full {
                    Text("В галерее 8 фонов. Удалите один, чтобы добавить новый.")
                        .font(.takt(size:12)).foregroundStyle(.secondary)
                }
            } else if !settings.wallpaperBusy {
                Text("Не удалось открыть галерею фонов")
                Button("Повторить") { settings.changeWallpaper(client) }
            }
        }.disabled(importing || settings.wallpaperBusy)
    }

    private func choosePhoto() {
        let sheet = NSOpenPanel()
        sheet.allowedContentTypes = [.png,.jpeg,.heic,.webP]
        sheet.canChooseDirectories = false
        let revision = settings.imageRevision, token = client.generation
        guard sheet.runModal() == .OK, let file = sheet.url else { return }
        client.perform {
            importing = true
            defer { importing = false }
            let data = try await Visuals.data(file,maximum:WallpaperGallery.byteLimit)
            guard await ThemeThumbnails.shared.validWallpaper(data) else { throw ServiceError(ui("Файл не открывается")) }
            guard !Task.isCancelled, revision == settings.imageRevision, token == client.generation else { return }
            settings.changeWallpaper(client,.add(data))
        }
    }

    private func confirmRemoval(_ key:String) {
        let revision = settings.imageRevision
        client.confirm(ui("Удалить фон?"),
                       detail:ui("Фотография исчезнет из галереи на этом Mac. Исходный файл останется на месте."),
                       button:ui("Удалить")) {
            guard revision == settings.imageRevision, settings.personalGallery?.selected == key else { return }
            settings.changeWallpaper(client,.remove(key))
        }
    }
}

private extension ThemeThumbnails {
    func validWallpaper(_ bytes:Data) -> Bool {
        guard let source = CGImageSourceCreateWithData(bytes as CFData,nil),
              let raw = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let w = raw[kCGImagePropertyPixelWidth] as? Int, let h = raw[kCGImagePropertyPixelHeight] as? Int,
              (1...32000).contains(w), (1...32000).contains(h), w*h <= 40_000_000 else { return false }
        return image(bytes:bytes,size:160) != nil
    }
}

private struct PersonalWallpaperThumbnail:View {
    @EnvironmentObject var client:MacClient
    let key:String
    let chosen:Bool
    @LocalState private var photo:NSImage?
    @LocalState private var loaded = ""
    private var identity:String { "\(client.account.id)/\(key)" }
    var body:some View {
        let palette = client.settings.palette
        RoundedRectangle(cornerRadius:9).fill(palette.panel).frame(height:62)
            .overlay {
                if let photo, loaded == identity { Image(nsImage:photo).resizable().scaledToFill() }
                else { TaktIcon(symbol:"photo",size:18) }
            }
            .clipShape(RoundedRectangle(cornerRadius:9))
            .overlay(RoundedRectangle(cornerRadius:9).stroke(chosen ? palette.primary : palette.outline,lineWidth:chosen ? 2 : 1))
            .overlay(alignment:.bottomTrailing) {
                if chosen {
                    TaktIcon(symbol:"checkmark",size:13).foregroundStyle(.white).padding(4)
                        .background(.black.opacity(0.7),in:Circle()).padding(5)
                }
            }
            .task(id:identity) { await load() }
    }

    @MainActor private func load() async {
        let mark = identity, token = client.generation
        guard loaded != mark, client.phase != .ended, client.account.id == client.vault.owner,
              let data = try? await client.vault.read(key), !Task.isCancelled,
              let cg = await ThemeThumbnails.shared.image(bytes:data,size:290),
              !Task.isCancelled, mark == identity, token == client.generation,
              client.settings.personalGallery?.keys.contains(key) == true else { return }
        photo = NSImage(cgImage:cg,size:NSSize(width:cg.width,height:cg.height))
        loaded = mark
    }
}
