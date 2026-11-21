import Foundation

public struct User: Codable, Identifiable, Equatable {
    public var id: Int
    public var username: String
    public var displayName: String
    public var avatar: String?
    public var bio: String?
}
public struct Chat: Codable, Identifiable, Equatable {
    public var id: Int
    public var title: String
    public var kind: String
    public var saved: Bool?
    public var avatar: String?
    public var lastMessage: String?
    public var updatedAt: String?
    public var unreadCount: Int?
    public var online: Bool?
    public var memberCount: Int?
    public var readOnly: Bool?
    public var blockedByMe: Bool?
    public var blockedMe: Bool?
    public var peerUserId: Int?
    public var peerUsername: String?
    public var peerBio: String?
    public var currentRole: String?
    public var notificationMode: String?
    public var lastSeen: String?
    public var writable: Bool { readOnly != true && blockedByMe != true && blockedMe != true }
}
public struct Quote: Codable, Equatable {
    public var id: Int
    public var body: String?
    public var sender: String?
    public init(id: Int, body: String?, sender: String?) { self.id = id; self.body = body; self.sender = sender }
}
public struct Attachment: Codable, Identifiable, Equatable, Sendable {
    public var id: Int
    public var name: String
    public var contentType: String
    public var size: Int
    public var url: String
    public var spoiler: Bool?
    public var width: Int?
    public var height: Int?
    public var kind: String?
}
public struct Message: Codable, Identifiable, Equatable {
    public var id: Int
    public var chatId: Int
    public var body: String
    public var kind: String
    public var mine: Bool
    public var sender: String
    public var avatar: String?
    public var createdAt: String
    public var readAt: String?
    public var deliveredAt: String?
    public var editedAt: String?
    public var deleted: Bool?
    public var clientId: String?
    public var reply: Quote?
    public var attachments: [Attachment]?
    public var transcript: String?
    public var reactions: [Reaction]?
    public var forward: ForwardInfo?
    public var senderId: Int?
    public var media: ProviderMedia?
    public var displayBody: String {
        guard kind == "system" else { return body }
        if body.hasPrefix("__TAKT_CALL__:") { return body.hasSuffix(":video") ? "Пропущенный видеозвонок" : "Пропущенный звонок" }
        if body.hasPrefix("__TAKT_BLOCK__:") { return body.hasSuffix(":unblocked") ? "Блокировка снята" : "Переписка заблокирована" }
        return body
    }
    // Uploads without a caption use the filename as their server body. The
    // attachment already displays that name; keep the original body for copy,
    // edit, search and quotes, but avoid rendering it twice in the timeline.
    public var timelineBody: String {
        if let attachments, attachments.count == 1, body == attachments[0].name { return "" }
        return displayBody
    }
    public var quote: Quote { Quote(id: id, body: displayBody, sender: sender) }
}
public struct SessionResponse: Decodable {
    public var authenticated: Bool
    public var csrfToken: String?
    public var user: User?
}
public struct StateResponse: Decodable {
    public var currentUser: User
    public var chats: [Chat]
    public var eventCursor: Int?
    public var inbox: [InboxItem]?
    public var appearance: AppearanceSettings?
    public var drafts: [ServerDraft]?
    public var incomingCall: CallRecord?
    public var calls: [CallRecord]?
}
public struct CallRecord: Codable, Identifiable, Equatable {
    public var id: String; public var chatId: Int; public var initiatorId: Int
    public var mode: String; public var status: String; public var title: String?
}
public struct EventsResponse: Decodable {
    public var cursor: Int
    public var events: [Event]
    public struct Event: Decodable {
        public var chatId: Int?
        public var kind: String
        public var payload: Payload
    }
    public struct Payload: Decodable {
        public var action: String?
        public var messageId: Int?
        public var senderId: Int?
        public var sender: String?
        public var body: String?
        public var userId: Int?
        public var name: String?
        public var typing: Bool?
        public var mentioned: Bool?
    }
}
public struct HistoryResponse: Decodable {
    public var chat: Chat
    public var messages: [Message]
    public var nextBefore: Int?
    public var nextAfter: Int?
}
public struct SendResponse: Decodable { public var message: Message; public var reply: Message? }
public struct SearchResponse: Decodable { public var results: [Message]; public var nextBefore: Int? }
public struct UsersResponse: Decodable { public var users: [User] }
public struct ChatsResponse: Decodable { public var chats: [Chat] }
public struct ChatResponse: Decodable { public var chat: Chat }
public struct OKResponse: Decodable { public var ok: Bool? }

public struct Draft: Codable, Equatable {
    public var text = ""
    public var reply: Quote?
    public var files: [OutgoingFile]?
    public var syncPending: Bool?
    public init(text: String = "", reply: Quote? = nil) { self.text = text; self.reply = reply }
}
public struct PendingMessage: Codable, Identifiable, Equatable {
    public var id: String
    public var chatId: Int
    public var text: String
    public var reply: Quote?
    public var createdAt: String
    public var error: String?
    public var forwardMessageId: Int?
    public var media: ProviderMedia?
    public var files: [OutgoingFile]?
    public init(chatId: Int, draft: Draft) {
        id = UUID().uuidString; self.chatId = chatId; text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        reply = draft.reply; files = draft.files; createdAt = ISO8601DateFormatter().string(from: Date())
    }
}

public struct OutgoingFile: Codable, Identifiable, Equatable {
    public var id: String
    public var name: String
    public var contentType: String
    public var size: Int
    public var storageKey: String
    public var spoiler: Bool
    public var voice: Bool
}

public struct Reaction: Codable, Equatable, Identifiable {
    public var emoji: String
    public var count: Int
    public var mine: Bool
    public var id: String { emoji }
}
public struct ForwardInfo: Codable, Equatable { public var id: Int; public var sender: String? }
public struct ProviderMedia: Codable, Equatable {
    public var provider: String?
    public var providerId: String?
    public var kind: String
    public var url: String
    public var previewUrl: String?
    public var width: Int?
    public var height: Int?
    public var title: String?
    public init(provider: String, providerId: String, kind: String, url: String, previewUrl: String? = nil, title: String? = nil, width: Int? = nil, height: Int? = nil) {
        self.provider = provider; self.providerId = providerId; self.kind = kind; self.url = url
        self.previewUrl = previewUrl; self.title = title; self.width = width; self.height = height
    }
    public var requestBody: [String: Any] {
        var result: [String: Any] = ["provider": provider ?? "giphy", "provider_id": providerId ?? "", "kind": kind, "url": url, "title": title ?? ""]
        if let previewUrl { result["preview_url"] = previewUrl }
        if let width { result["width"] = width }; if let height { result["height"] = height }
        return result
    }
}
public struct InboxItem: Codable, Identifiable {
    public var id: Int
    public var chatId: Int
    public var messageId: Int?
    public var kind: String
    public var status: String
    public var title: String
    public var body: String?
    public var note: String?
    public var remindAt: String?
}
public struct AppearanceSettings: Codable, Equatable {
    public var theme: String?
    public var messageColor: String?
    public var updatedAt: String?
}
public struct ServerDraft: Decodable {
    public var chatId: Int
    public var body: String
    public var reply: Quote?
    public var updatedAt: String?
}
public struct PinResponse: Decodable { public var pinnedMessages: [Message] }
public struct SharedResponse: Decodable { public var messages: [Message]; public var nextBefore: Int? }
public struct ProfileResponse: Decodable { public var user: User }
public struct LocalAccount: Codable {
    public var drafts: [Int: Draft] = [:]
    public var pending: [PendingMessage] = []
    public init() {}
}

public enum ClientError: LocalizedError {
    case message(String), http(Int, String)
    public var errorDescription: String? {
        switch self { case .message(let text), .http(_, let text): return text }
    }
    public var unauthenticated: Bool { if case .http(401, _) = self { return true }; return false }
}
