import SwiftUI
import TaktClient

struct MediaPicker: View {
    @ObservedObject var model: ClientModel
    let chatId: Int
    @Environment(\.dismiss) private var dismiss
    @ViewState private var category = "emoji"
    @ViewState private var query = ""
    @ViewState private var emojis: [String] = []
    @ViewState private var media: [ProviderMedia] = []
    @ViewState private var selection: ProviderMedia?
    @ViewState private var busy = false
    @ViewState private var error: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack { Text("Добавить настроение").font(.system(size: 21, weight: .semibold)); Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { dismiss() } }
            Picker("Каталог", selection: $category) {
                Text("Эмодзи").tag("emoji"); Text("HoTS").tag("hots"); Text("ТАКТ").tag("takt"); Text("GIF").tag("gif"); Text("Стикеры").tag("sticker"); Text("★").tag("favorites")
            }.pickerStyle(.segmented)
            if category != "emoji", category != "favorites" { TextField("Поиск", text: $query).textFieldStyle(.roundedBorder) }
            if busy { ProgressView().controlSize(.small) }
            if let error { Text(error).font(.system(size: 12)).foregroundColor(.red) }
            ScrollView {
                if category == "emoji" {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 9), spacing: 12) {
                        ForEach(emojis, id: \.self) { emoji in
                            Button { model.setDraft(model.draft(chatId).text + emoji, in: chatId); dismiss(); model.focusToken += 1 } label: { Text(emoji).font(.system(size: 26)).frame(width: 38, height: 38) }.buttonStyle(.plain)
                                .contextMenu { Button("В избранное") { favoriteEmoji(emoji) } }
                        }
                    }
                } else {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3), spacing: 12) {
                        ForEach(media, id: \.providerId) { item in
                            Button { selection = item } label: {
                                VStack { ProviderMediaView(api: model.api, media: item).frame(width: 130, height: 105).clipped(); Text(item.title ?? "").font(.system(size: 10)).lineLimit(1) }
                                    .padding(6).background(selection == item ? Atelier.selected : Atelier.surface, in: RoundedRectangle(cornerRadius: 10))
                            }.buttonStyle(.plain)
                        }
                    }
                    if media.isEmpty, !busy { Text("Пока ничего нет").foregroundColor(Atelier.muted).padding(24) }
                }
            }
            if let item = selection {
                HStack {
                    Text(item.title ?? "Медиа").lineLimit(1); Spacer()
                    Button(category == "favorites" ? "Убрать из избранного" : "В избранное") { favorite(item, remove: category == "favorites") }
                    Button(item.kind == "emoji" ? "Вставить" : "Отправить") { Task {
                        if item.kind == "emoji" { model.setDraft(model.draft(chatId).text + (item.providerId ?? ""), in: chatId); model.focusToken += 1 }
                        else { await model.sendMedia(item, to: chatId) }
                        dismiss()
                    } }.buttonStyle(.borderedProminent)
                }.font(.system(size: 12))
                Text("Отправится отдельным сообщением; набранный текст останется в поле ввода.").font(.system(size: 10)).foregroundColor(Atelier.muted)
            }
            if category == "gif" || category == "sticker" { Text("Powered by GIPHY").font(.system(size: 10)).foregroundColor(Atelier.muted) }
        }.padding(22).frame(width: 520, height: 510).background(Atelier.paper).foregroundColor(Atelier.ink)
            .task(id: category + ":" + query) { await load() }
    }
    private func load() async {
        selection = nil; error = nil; media = []; busy = true
        defer { if !Task.isCancelled { busy = false } }
        do {
            try await Task.sleep(nanoseconds: 250_000_000)
            if category == "emoji" {
                let data = try await model.api.data("/static/packs/emoji.json")
                let result = try JSONDecoder().decode([String].self, from: data)
                guard !Task.isCancelled else { return }; emojis = result
            } else if category == "takt" || category == "hots" {
                let data = try await model.api.data("/static/packs/hots/catalog.json")
                let catalog = try JSONDecoder().decode(HeroCatalog.self, from: data)
                guard !Task.isCancelled else { return }
                media = catalog.heroes.filter { query.isEmpty || $0.ru.localizedStandardContains(query) || $0.en.localizedStandardContains(query) }.map {
                    ProviderMedia(provider: "takt", providerId: "hots-" + $0.id, kind: "sticker", url: "/api/packs/hots/\($0.stickerPack ?? "stickers-v1.svg")#\($0.id)", title: $0.ru + " · " + $0.emotion, width: 512, height: 512)
                }
                if category == "hots" {
                    media = catalog.heroes.filter { query.isEmpty || $0.ru.localizedStandardContains(query) || $0.en.localizedStandardContains(query) }.flatMap { hero in
                        catalog.emotions.compactMap { emotion in catalog.emoji(":hots_\(hero.id)_\(emotion[0]):") }
                    }
                }
            } else if category == "favorites" {
                struct Favorite: Decodable { var provider: String; var providerId: String; var kind: String; var title: String?; var url: String?; var previewUrl: String?; var width: Int?; var height: Int? }
                struct Favorites: Decodable { var favorites: [Favorite] }
                let response: Favorites = try await model.api.request("/api/media/favorites", query: ["include": "takt", "emoji": "1"])
                let catalog = try JSONDecoder().decode(HeroCatalog.self, from: await model.api.data("/static/packs/hots/catalog.json"))
                guard !Task.isCancelled else { return }
                media = response.favorites.map { item in
                    catalog.emoji(item.providerId) ?? ProviderMedia(provider: item.provider, providerId: item.providerId, kind: item.kind, url: item.url ?? "", previewUrl: item.previewUrl, title: item.title, width: item.width, height: item.height)
                }
            } else {
                struct Giphy: Decodable { var data: [Item] }
                struct Item: Decodable { var id: String; var title: String; var images: [String: Rendition] }
                struct Rendition: Decodable { var url: String?; var width: String?; var height: String? }
                let response: Giphy = try await model.api.request("/api/media/giphy", query: ["kind": category, "q": query, "lang": "ru"])
                guard !Task.isCancelled else { return }
                media = response.data.compactMap {
                    guard let rendition = $0.images["original"], let url = rendition.url else { return nil }
                    return ProviderMedia(provider: "giphy", providerId: $0.id, kind: category, url: url, previewUrl: $0.images["fixed_width"]?.url, title: $0.title, width: Int(rendition.width ?? ""), height: Int(rendition.height ?? ""))
                }
            }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
    private func favorite(_ item: ProviderMedia, remove: Bool) {
        if item.provider == "emoji", let id = item.providerId {
            Task { do { let _: OKResponse = try await model.api.request("/api/emoji/favorites", method: remove ? "DELETE" : "PUT", body: ["emoji": id]); if remove { media.removeAll { $0 == item }; selection = nil } } catch { self.error = error.localizedDescription } }; return
        }
        guard let provider = item.provider, let id = item.providerId, ["takt", "giphy"].contains(provider), id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) else { return }
        Task { do {
            let _: OKResponse = try await model.api.request("/api/media/favorites/\(provider)/\(id)", method: remove ? "DELETE" : "PUT", body: item.requestBody)
            if remove { media.removeAll { $0 == item }; selection = nil }
        } catch { self.error = error.localizedDescription } }
    }
    private func favoriteEmoji(_ emoji: String) {
        Task { do { let _: OKResponse = try await model.api.request("/api/emoji/favorites", method: "PUT", body: ["emoji": emoji]) } catch { self.error = error.localizedDescription } }
    }
}
