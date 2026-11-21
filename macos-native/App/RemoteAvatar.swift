import SwiftUI
import TaktClient

struct RemoteAvatar: View {
    let api: TaktAPI
    let name: String
    let reference: String?
    var saved = false
    var size: CGFloat = 38
    var highlighted = false
    @ViewState private var bytes: Data?
    var body: some View {
        ZStack {
            PersonAvatar(name: name, saved: saved, size: size, highlighted: highlighted)
            if let bytes { AnimatedBitmap(data: bytes, maxPixelSize: Int(size * 2)).frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: size * 0.36)) }
        }.frame(width: size, height: size).accessibilityHidden(true)
            .task(id: reference) {
                bytes = nil
                guard !saved, let reference, reference.hasPrefix("/api/users/") else { return }
                do { let data = try await api.imageData(reference); guard !Task.isCancelled else { return }; bytes = data } catch { }
            }
    }
}

struct ProviderMediaView: View {
    let api: TaktAPI
    let media: ProviderMedia
    @ViewState private var bytes: Data?
    @ViewState private var error: String?
    @ViewState private var hero: NSImage?
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if media.provider == "emoji", media.url.isEmpty { Text(media.providerId ?? "").font(.system(size: 48)) }
            else if let hero { Image(nsImage: hero).resizable().scaledToFit().frame(maxWidth: media.kind == "emoji" ? 96 : 230, maxHeight: media.kind == "emoji" ? 72 : 210) }
            else if let bytes { AnimatedBitmap(data: bytes).frame(maxWidth: media.kind == "emoji" ? 96 : 230, maxHeight: media.kind == "emoji" ? 72 : 210) }
            else if let error { Text(error).font(.system(size: 12)).foregroundColor(Atelier.muted) }
            else { ProgressView().frame(width: media.kind == "emoji" ? 96 : 230, height: media.kind == "emoji" ? 72 : 120) }
            if media.provider == "giphy" { Text("GIPHY").font(.system(size: 9)).foregroundColor(Atelier.muted) }
        }.task(id: media.url) {
            bytes = nil; hero = nil; error = nil
            do {
                if media.provider == "emoji", media.url.isEmpty { return }
                if media.provider == "takt" || media.provider == "emoji" { let image = try await HeroArtwork.image(api: api, reference: media.url); guard !Task.isCancelled else { return }; hero = image }
                else { let data = try await api.imageData(media.url); guard !Task.isCancelled else { return }; bytes = data }
            }
            catch { if !Task.isCancelled { self.error = "Не удалось загрузить \(media.kind == "sticker" ? "стикер" : "GIF")." } }
        }
    }
}
