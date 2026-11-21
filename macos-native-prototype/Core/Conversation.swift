import Foundation

public struct Message: Identifiable, Equatable {
    public let id: UUID
    public var text: String
    public let mine: Bool
    public let time: String
    public var imagePath: String?
    public var reply: String?
    public var liked: Bool
    public var edited: Bool

    public init(text: String, mine: Bool, time: String, imagePath: String? = nil, reply: String? = nil) {
        id = UUID(); self.text = text; self.mine = mine; self.time = time
        self.imagePath = imagePath; self.reply = reply; liked = false; edited = false
    }
}

public struct Conversation: Identifiable {
    public let id: String
    public let name: String
    public let initials: String
    public let color: Int
    public let group: Bool
    public let favorite: Bool
    public var typing: Bool
    public var unread: Int
    public var messages: [Message]
    public var draft = ""
    public var attachment: String?
    public var reply: String?
    public var editing: UUID?
    public var status: String { group ? "3 участника · демо" : favorite ? "Ваше пространство" : "в сети · демо" }
    public var preview: String { messages.last.map { ($0.mine ? "Вы: " : "") + ($0.text.isEmpty ? "Фотография" : $0.text) } ?? "Нет сообщений" }
}

/// A private bookmark, not an unread flag, task or scheduled notification.
/// Stable message identity lets the bookmark follow edits without copying a stale snapshot.
public struct ReturnEntry: Identifiable, Equatable {
    public var id: UUID { messageID }
    public let conversationID: String
    public let messageID: UUID
    public var note: String

    public init(conversationID: String, messageID: UUID, note: String = "") {
        self.conversationID = conversationID; self.messageID = messageID; self.note = note
    }
}

public struct MessageSource {
    public let conversation: Conversation
    public let message: Message
}

/// Deliberately in-memory. No network, keychain, preferences, database or production account.
public struct PrototypeStore {
    public var chats: [Conversation]
    public private(set) var selectedID: String
    public private(set) var returnEntries: [ReturnEntry] = []
    public static let maxDraftLength = 4000
    public static let maxNoteLength = 400

    public init(skyPath: String? = nil) {
        chats = [
            Conversation(id: "mira", name: "Мира", initials: "М", color: 0, group: false, favorite: false, typing: true, unread: 0, messages: [
                Message(text: "Есть идея: оставим немного космоса, но дадим интерфейсу больше воздуха.", mine: false, time: "12:41"),
                Message(text: "Да! Хочется, чтобы на Mac всё ощущалось своим.", mine: true, time: "12:42"),
                Message(text: "Смотри, какое небо. Для настроения ✨", mine: false, time: "12:43", imagePath: skyPath),
                Message(text: "Вот это тот самый Такт. Спокойно, но не скучно.", mine: true, time: "12:44")
            ]),
            Conversation(id: "studio", name: "Студия Такта", initials: "Т", color: 1, group: true, favorite: false, typing: false, unread: 3, messages: [
                Message(text: "Собрали идеи для нативной версии. Главное — сохранить характер Такта.", mine: false, time: "11:28"),
                Message(text: "Сначала проверим окно, переписку и работу с клавиатурой.", mine: true, time: "11:30"),
                Message(text: "А потом подключим настоящую синхронизацию.", mine: false, time: "11:32")
            ]),
            Conversation(id: "olya", name: "Оля", initials: "О", color: 2, group: false, favorite: false, typing: false, unread: 1, messages: [
                Message(text: "На выходных выберемся за город?", mine: false, time: "10:16"),
                Message(text: "Давай! Возьму камеру 📷", mine: true, time: "10:17"),
                Message(text: "Отлично, напишу ближе к вечеру", mine: false, time: "10:18")
            ]),
            Conversation(id: "saved", name: "Избранное", initials: "★", color: 3, group: false, favorite: true, typing: false, unread: 0, messages: [
                Message(text: "Место для мыслей, ссылок и всего, к чему хочется вернуться.", mine: true, time: "09:00")
            ])
        ]
        selectedID = "mira"
    }

    public var selected: Conversation { chats.first { $0.id == selectedID }! }
    public mutating func select(_ id: String) {
        guard let index = chats.firstIndex(where: { $0.id == id }) else { return }
        selectedID = id; chats[index].unread = 0
    }
    public mutating func updateSelected(_ action: (inout Conversation) -> Void) {
        guard let index = chats.firstIndex(where: { $0.id == selectedID }) else { return }
        action(&chats[index])
    }
    public mutating func setDraft(_ text: String) { setDraft(text, in: selectedID) }
    public mutating func setDraft(_ text: String, in conversationID: String) {
        guard let index = chats.firstIndex(where: { $0.id == conversationID }) else { return }
        chats[index].draft = String(text.prefix(Self.maxDraftLength))
    }
    @discardableResult public mutating func send(time: String) -> Bool {
        let chat = selected
        let text = chat.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || chat.attachment != nil else { return false }
        if let editing = chat.editing {
            guard !text.isEmpty, let message = chat.messages.first(where: { $0.id == editing }), message.mine else { return false }
            updateSelected {
                let index = $0.messages.firstIndex { $0.id == editing }!
                $0.messages[index].text = text; $0.messages[index].edited = true
                $0.draft = ""; $0.editing = nil
            }
        } else {
            updateSelected {
                $0.messages.append(Message(text: text, mine: true, time: time, imagePath: chat.attachment, reply: chat.reply))
                $0.draft = ""; $0.attachment = nil; $0.reply = nil
            }
        }
        return true
    }
    public mutating func toggleLike(_ id: UUID) {
        updateSelected { chat in
            guard let index = chat.messages.firstIndex(where: { $0.id == id }) else { return }
            chat.messages[index].liked.toggle()
        }
    }
    public func source(messageID: UUID, in conversationID: String) -> MessageSource? {
        guard let chat = chats.first(where: { $0.id == conversationID }),
              let message = chat.messages.first(where: { $0.id == messageID }) else { return nil }
        return MessageSource(conversation: chat, message: message)
    }
    public func resolve(_ entry: ReturnEntry) -> MessageSource? {
        source(messageID: entry.messageID, in: entry.conversationID)
    }
    /// Clearing a source highlight is not a navigation request. In particular it
    /// must not return the reader to the bottom or move a different conversation.
    public func shouldRevealSource(messageID: UUID?, in conversationID: String) -> Bool {
        guard let messageID, selectedID == conversationID else { return false }
        return source(messageID: messageID, in: conversationID) != nil
    }
    public func isSaved(_ messageID: UUID) -> Bool { returnEntries.contains { $0.messageID == messageID } }
    @discardableResult public mutating func saveMessage(_ messageID: UUID, in conversationID: String) -> Bool {
        guard source(messageID: messageID, in: conversationID) != nil, !isSaved(messageID) else { return false }
        returnEntries.insert(ReturnEntry(conversationID: conversationID, messageID: messageID), at: 0)
        return true
    }
    public mutating func updateNote(_ id: UUID, note: String) {
        guard let index = returnEntries.firstIndex(where: { $0.id == id }) else { return }
        returnEntries[index].note = String(note.prefix(Self.maxNoteLength))
    }
    @discardableResult public mutating func removeSaved(_ id: UUID) -> ReturnEntry? {
        guard let index = returnEntries.firstIndex(where: { $0.id == id }) else { return nil }
        return returnEntries.remove(at: index)
    }
    @discardableResult public mutating func restoreSaved(_ entry: ReturnEntry) -> Bool {
        guard resolve(entry) != nil, !isSaved(entry.messageID) else { return false }
        returnEntries.insert(entry, at: 0); return true
    }
    @discardableResult public mutating func selectSource(of entry: ReturnEntry) -> Bool {
        guard resolve(entry) != nil else { return false }
        select(entry.conversationID); return true
    }
    public func materials(in conversationID: String) -> [Message] {
        chats.first(where: { $0.id == conversationID })?.messages.filter { $0.imagePath != nil } ?? []
    }
}
