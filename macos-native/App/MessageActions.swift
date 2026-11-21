import SwiftUI
import TaktClient

struct MessageAction: Identifiable {
    let mode: String
    let message: Message
    var id: String { "\(mode):\(message.id)" }
}

struct MessageActionSheet: View {
    @ObservedObject var model: ClientModel
    let action: MessageAction
    @Environment(\.dismiss) private var dismiss
    @ViewState private var text = ""
    @ViewState private var filter = ""
    @ViewState private var date = Date().addingTimeInterval(3600)
    @ViewState private var reason = "spam"
    @ViewState private var busy = false
    @ViewState private var error: String?
    private var title: String {
        switch action.mode { case "edit": return "Изменить сообщение"; case "forward": return "Переслать"; case "later": return "Ответить позже"; default: return "Пожаловаться" }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { Text(title).font(.system(size: 21, weight: .semibold)); Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { dismiss() }.disabled(busy) }
            if action.mode == "forward" {
                TextField("Найти диалог", text: $filter).textFieldStyle(.roundedBorder)
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(model.chats.filter { $0.writable && (filter.isEmpty || $0.title.localizedStandardContains(filter)) }) { chat in
                            Button { run { await model.forward(action.message, to: chat.id) } } label: {
                                HStack { PersonAvatar(name: chat.title, saved: chat.saved == true, size: 32); Text(chat.title); Spacer(); Image(systemName: "arrow.up.right") }.padding(8).contentShape(Rectangle())
                            }.buttonStyle(.plain).disabled(busy)
                        }
                    }
                }
            } else {
                if action.mode != "edit" {
                    Text(action.message.body.isEmpty ? "Вложение" : action.message.body).lineLimit(4).foregroundColor(Atelier.muted)
                }
                if action.mode == "later" {
                    DatePicker("Напомнить", selection: $date, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                    Text("Заметка видна только вам").font(.system(size: 12)).foregroundColor(Atelier.muted)
                }
                if action.mode == "report" {
                    Picker("Причина", selection: $reason) {
                        Text("Спам").tag("spam"); Text("Мошенничество").tag("scam")
                        Text("Оскорбления").tag("harassment"); Text("Другое").tag("other")
                    }
                    Text("Жалоба и комментарий будут доступны модератору.").font(.system(size: 12)).foregroundColor(Atelier.muted)
                }
                TextEditor(text: $text).font(.system(size: 14)).frame(minHeight: 110)
                    .padding(8).background(Atelier.surface, in: RoundedRectangle(cornerRadius: 10))
                HStack {
                    Spacer(); Button("Отмена") { dismiss() }.keyboardShortcut(.cancelAction)
                    Button(action.mode == "report" ? "Отправить жалобу" : "Сохранить") { submit() }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || (action.mode == "edit" && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) || text.count > (action.mode == "edit" ? 12000 : 500))
                }
            }
            if busy { ProgressView().controlSize(.small) }
            if let error { Text(error).font(.system(size: 12)).foregroundColor(.red) }
        }.padding(25).frame(width: 440, height: 400).background(Atelier.paper).foregroundColor(Atelier.ink)
            .onAppear { if action.mode == "edit" { text = action.message.body } }
            .interactiveDismissDisabled(busy)
    }
    private func submit() {
        run {
            switch action.mode {
            case "edit": try await model.edit(action.message, text: text)
            case "later": try await model.postpone(action.message, until: ISO8601DateFormatter().string(from: date), note: text)
            default:
                let _: OKResponse = try await model.api.request("/api/messages/\(action.message.id)/reports", method: "POST", body: ["reason": reason, "details": text])
            }
        }
    }
    private func run(_ operation: @escaping () async throws -> Void) {
        guard !busy, !model.preview else { return }; busy = true; error = nil
        Task { defer { busy = false }; do { try await operation(); dismiss() } catch { self.error = error.localizedDescription } }
    }
}

struct ConversationLibrary: View {
    @ObservedObject var model: ClientModel
    let mode: String
    let chatId: Int?
    @Environment(\.dismiss) private var dismiss
    @ViewState private var messages: [Message] = []
    @ViewState private var category = "media"
    @ViewState private var cursor: Int?
    @ViewState private var error: String?
    @ViewState private var busy = false
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(mode == "inbox" ? "Вернуться" : mode == "pins" ? "Закреплённые сообщения" : "Материалы диалога").font(.system(size: 21, weight: .semibold))
                Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { dismiss() }
            }
            if mode == "shared" {
                Picker("Раздел", selection: $category) {
                    Text("Медиа").tag("media"); Text("Фото").tag("photos"); Text("Видео").tag("videos")
                    Text("GIF").tag("gifs"); Text("Стикеры").tag("stickers"); Text("Файлы").tag("files"); Text("Ссылки").tag("links")
                }.onChange(of: category) { _ in Task { await load() } }
            }
            if let error { Text(error).foregroundColor(.red).font(.system(size: 12)) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if mode == "inbox" {
                        ForEach(model.inbox) { item in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack { Text(item.title).fontWeight(.semibold); Spacer(); Text(item.status == "later" ? "Отложено" : "К ответу").foregroundColor(Atelier.violet) }
                                Text(item.body ?? "Сообщение").lineLimit(4)
                                if let note = item.note, !note.isEmpty { Label(note, systemImage: "note.text").foregroundColor(Atelier.muted) }
                                HStack {
                                    Button("К сообщению") { if let id = item.messageId { reveal(item.chatId, id) } }.disabled(item.messageId == nil)
                                    Spacer()
                                    Button("Готово") { Task { do { try await model.updateInbox(item, status: "done", note: item.note ?? "") } catch { self.error = error.localizedDescription } } }
                                }
                            }.padding(14).background(Atelier.surface, in: RoundedRectangle(cornerRadius: 12))
                        }
                        if model.inbox.isEmpty { Text("Здесь появятся разговоры, к которым вы решили вернуться.").foregroundColor(Atelier.muted) }
                    } else {
                        ForEach(mode == "pins" ? model.pins[chatId ?? 0] ?? [] : messages) { message in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack { Text(message.sender).fontWeight(.semibold); Spacer(); Text(timeLabel(message.createdAt)).foregroundColor(Atelier.muted) }
                                ForEach(message.attachments ?? []) { attachment in AttachmentView(api: model.api, attachment: attachment, preview: model.preview) }
                                Text(message.body).lineLimit(6).textSelection(.enabled)
                                HStack { Button("К сообщению") { reveal(message.chatId, message.id) }; Spacer()
                                    if mode == "pins" { Button("Открепить") { Task { await model.pin(message, active: false) } } }
                                }
                            }.padding(14).background(Atelier.surface, in: RoundedRectangle(cornerRadius: 12))
                        }
                        if cursor != nil { Button("Загрузить ещё") { Task { await load(more: true) } }.disabled(busy) }
                        if !busy, messages.isEmpty, mode == "shared" { Text("В этом разделе пока ничего нет").foregroundColor(Atelier.muted) }
                    }
                }
            }
            if busy { ProgressView().controlSize(.small) }
        }.padding(25).frame(width: 500, height: 500).background(Atelier.paper).foregroundColor(Atelier.ink)
            .task { await load() }
    }
    private func reveal(_ chat: Int, _ message: Int) {
        Task { do { try await model.revealSource(chatId: chat, messageId: message); dismiss() } catch { self.error = error.localizedDescription } }
    }
    private func load(more: Bool = false) async {
        guard !model.preview else { return }
        busy = true; error = nil; defer { busy = false }
        let requestedCategory = category
        do {
            if mode == "inbox" { await model.refreshChats() }
            else if let id = chatId, mode == "pins" { try await model.loadPins(id) }
            else if let id = chatId {
                var query = ["kind": requestedCategory]
                if more, let cursor { query["before"] = String(cursor) }
                let response: SharedResponse = try await model.api.request("/api/chats/\(id)/shared", query: query)
                guard category == requestedCategory, !Task.isCancelled else { return }
                messages = more ? messages + response.messages : response.messages; cursor = response.nextBefore
            }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }
}
