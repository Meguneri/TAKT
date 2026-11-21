import AppKit
import SwiftUI
import PrototypeCore

enum Section: String, CaseIterable { case chats = "Чаты", returnLater = "Вернуться", groups = "Группы", calls = "Звонки" }

struct MessageDestination: Equatable {
    let conversationID: String
    let messageID: UUID
    let requestID = UUID()
}

@MainActor final class PrototypeState: ObservableObject {
    @Published var store = PrototypeStore(skyPath: TaktStyle.resource("cosmos-real-sky.jpg"))
    @Published var section = Section.chats
    @Published var query = ""
    @Published var cosmos = true
    @Published var focusToken = 0
    @Published var notice: String?
    @Published var viewedImage: String?
    @Published var showInfo = false
    @Published var showMaterials = false
    @Published var focused = false
    @Published var destination: MessageDestination?
    @Published var editingSaved: ReturnEntry?
    @Published var removedSaved: ReturnEntry?
    @Published var feedback: String?
    var selected: Conversation { store.selected }
    var visibleChats: [Conversation] {
        store.chats.filter { !$0.favorite && (section != .groups || $0.group) && (query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.preview.localizedCaseInsensitiveContains(query)) }
    }
    var draft: Binding<String> {
        // Capture identity, not whichever chat is selected when AppKit delivers a late edit/IME event.
        let conversationID = selected.id
        return Binding(get: { self.store.chats.first { $0.id == conversationID }?.draft ?? "" },
                       set: { self.store.setDraft($0, in: conversationID) })
    }
    var visibleSaved: [ReturnEntry] {
        store.returnEntries.filter { entry in
            guard let source = store.resolve(entry) else { return false }
            return query.isEmpty || source.conversation.name.localizedCaseInsensitiveContains(query)
                || source.message.text.localizedCaseInsensitiveContains(query) || entry.note.localizedCaseInsensitiveContains(query)
        }
    }
    func select(_ id: String) {
        commitComposition()
        store.select(id); destination = nil; showMaterials = false; focusToken += 1
    }
    func openSection(_ section: Section) {
        commitComposition()
        self.section = section; focused = false; showMaterials = false
        if section == .groups, !selected.group { select("studio") }
    }
    func toggleFocus() {
        guard section != .calls else { return }
        focused.toggle(); showMaterials = false
    }
    func reveal(_ messageID: UUID, in conversationID: String) {
        guard store.source(messageID: messageID, in: conversationID) != nil else { return }
        commitComposition()
        store.select(conversationID)
        showMaterials = false
        destination = MessageDestination(conversationID: conversationID, messageID: messageID)
    }
    func toggleSaved(_ message: Message) {
        if store.isSaved(message.id) { removeSaved(message.id) }
        else if store.saveMessage(message.id, in: selected.id) {
            removedSaved = nil
            feedback = "Оставлено в «Вернуться» · только для вас"
        }
    }
    func removeSaved(_ id: UUID) {
        guard let entry = store.removeSaved(id) else { return }
        removedSaved = entry; feedback = "Убрано из «Вернуться». Сообщение осталось в чате."
    }
    func undoRemoval() {
        guard let entry = removedSaved, store.restoreSaved(entry) else { return }
        removedSaved = nil; feedback = "Сохранённое сообщение восстановлено"
    }
    func saveNote(_ entry: ReturnEntry, text: String) {
        store.updateNote(entry.id, note: text); editingSaved = nil
        removedSaved = nil
        feedback = "Личная заметка сохранена"
    }
    func send() {
        commitComposition()
        let formatter = DateFormatter(); formatter.dateFormat = "HH:mm"
        if store.send(time: formatter.string(from: Date())) { destination = nil; focusToken += 1 }
    }
    private func commitComposition() {
        guard let editor = NSApp.keyWindow?.firstResponder as? NativeComposer.Editor,
              editor.hasMarkedText() else { return }
        editor.unmarkText()
        store.setDraft(editor.string)
    }
    func attach() {
        guard selected.editing == nil else {
            notice = "Сначала завершите редактирование. Вложение к следующему сообщению не будет смешано с правкой."; return
        }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = false
        panel.message = "Демонстрация: изображение останется только в памяти прототипа. Загрузки на сервер нет."
        guard panel.runModal() == .OK, let url = panel.url else { return }
        guard TaktImages.canOpen(url.path), TaktImages.load(url.path, maxPixelSize: 256) != nil else {
            notice = "Для прототипа выберите изображение до 20 МБ и 24 мегапикселей с читаемыми размерами. Повреждённый или слишком большой файл не будет декодирован."; return
        }
        store.updateSelected { $0.attachment = url.path }
        focusToken += 1
    }
    func reply(_ message: Message) {
        guard selected.editing == nil else {
            notice = "Сначала завершите редактирование. Текущая правка сохранена."; return
        }
        store.updateSelected { $0.reply = message.text.isEmpty ? "Фотография" : message.text }; focusToken += 1
    }
    func edit(_ message: Message) {
        guard message.mine else { return }
        guard selected.editing == nil, selected.draft.isEmpty, selected.attachment == nil, selected.reply == nil else {
            notice = "Сначала отправьте или очистите текущий черновик — он не будет заменён редактированием."; return
        }
        store.updateSelected { $0.editing = message.id; $0.draft = message.text }; focusToken += 1
    }
    func copy(_ message: Message) { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(message.text, forType: .string) }
}
