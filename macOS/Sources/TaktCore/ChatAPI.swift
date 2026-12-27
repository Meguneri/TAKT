import Foundation

public enum HistoryPosition: Sendable, Equatable {
    case latest, focus(Int), before(Int), after(Int)
    var query: [String:String] {
        switch self {
        case .latest: return [:]
        case .focus(let id): return ["focus":String(id)]
        case .before(let id): return ["before":String(id)]
        case .after(let id): return ["after":String(id)]
        }
    }
}

public struct Draft: Codable, Equatable, Sendable {
    public var body = ""
    public var replyingTo = 0
    public var excerpt = ""
    public init(_ body: String = "", replyingTo: Int = 0, excerpt: String = "") {
        self.body = body
        self.replyingTo = replyingTo
        self.excerpt = excerpt
    }
    public init(record: Value) {
        self.init(record["body"].string,replyingTo:record["reply_to_id"].int,excerpt:record["reply_quote"].string)
    }
    public var empty: Bool { body.isEmpty && replyingTo == 0 }
    public var payload: Value {
        var o: Value = ["body":.text(body)]
        if replyingTo > 0 {
            o["reply_to_id"] = .integer(replyingTo)
            if !excerpt.isEmpty { o["reply_quote"] = .text(excerpt) }
        }
        return o
    }
}

public struct LocalUpload: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var mime: String
    public var spoiler: Bool
    public var voice: Bool
    public var transcript: String
    public var asFile: Bool?
    public init(id: String = .newID, name: String, mime: String, spoiler: Bool = false, voice: Bool = false, transcript: String = "") {
        self.id = id
        self.name = name
        self.mime = mime
        self.spoiler = spoiler
        self.voice = voice
        self.transcript = transcript
    }
}

public struct Outgoing: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let owner: Int
    public let chat: Int
    public let draft: Draft
    public let uploads: [LocalUpload]
    public let media: Value
    public let forward: Int
    public let created: Date
    public internal(set) var admission: Int?
    public var attempts = 0
    public var error: String?
    public var nextAttempt: Date?
    public init(owner: Int, chat: Int, draft: Draft = Draft(), uploads: [LocalUpload] = [],
                media: Value = .none, forward: Int = 0, id: String = .newID) {
        self.id = id
        self.owner = owner
        self.chat = chat
        self.draft = draft
        self.uploads = uploads
        self.media = media
        self.forward = forward
        self.created = Date()
    }
    public func validate() throws {
        guard owner > 0, chat > 0, !id.isEmpty, id.utf8.count <= 80, uploads.count <= 20,
              Set(uploads.map(\.id)).count == uploads.count, draft.body.unicodeScalars.count <= 12000,
              [!uploads.isEmpty,media.present,forward > 0].filter({$0}).count <= 1,
              !draft.body.trimmed.isEmpty || !uploads.isEmpty || media.present || forward > 0 else {
            throw ServiceError(ui("Проверьте текст сообщения и вложения"))
        }
    }
    public mutating func failed(_ failure: Error, now: Date = Date()) {
        attempts += 1
        let detail = failure as? ServiceError
        let retry = failure is URLError || detail?.transient == true || detail?.code == "SESSION_PENDING"
        if retry {
            error = nil
            let delay = max(detail?.retryAfter ?? 0, min(120,1 << min(7,attempts)))
            nextAttempt = now.addingTimeInterval(Double(delay))
        } else {
            error = detail?.detail ?? ui("Не удалось отправить. Проверьте вложение.")
            nextAttempt = nil
        }
    }
}

public extension TaktAPI {
    func state() async throws -> Value {
        let value = try await send("state")
        guard value["current_user"].id == ownerID, value["current_user"].id > 0 else {
            throw ServiceError(ui("Требуется повторный вход"),status:401,code:"SESSION_REVOKED")
        }
        return value
    }

    func history(_ chat: Int, at position: HistoryPosition = .latest, count: Int = 80) async throws -> Value {
        var query = position.query
        query["limit"] = String(min(500,max(1,count)))
        return try await send("chats/\(chat)/messages",query:query)
    }

    func read(_ chat: Int, through id: Int) async throws {
        guard id > 0 else { return }
        try await send("chats/\(chat)/messages", query:["read":"1","through":String(id),"ack":"1"])
    }

    func poll(_ cursor: Int, seconds: Int = 20, receipts: Bool = false) async throws -> Value {
        var query = ["after":String(max(0,cursor)), "wait":String(min(max(0,seconds),25) * 1000)]
        if receipts { query["receipt"] = "client-v1" }
        return try await send("events",query:query)
    }

    func confirmDelivery(_ ids: [Int]) async throws {
        guard !ids.isEmpty, ids.count <= 100, ids.allSatisfy({ $0 > 0 }) else {
            throw ServiceError(ui("Некорректное подтверждение доставки"))
        }
        let result = try await send("delivery",.post,["message_ids":.list(ids.map(Value.integer))])
        guard result["ok"].flag else { throw ServiceError(ui("Сервер не подтвердил доставку")) }
    }

    nonisolated static func scope(_ admission:Int?) -> [String:String] {
        admission.map { ["events_after":String($0)] } ?? [:]
    }
    func draft(_ chat: Int, _ draft: Draft, admission:Int? = nil) async throws {
        try await send("chats/\(chat)/draft", draft.empty ? .delete : .put, draft.empty ? .none : draft.payload,
                       query:Self.scope(admission))
    }

    func sendMessage(_ item: Outgoing,
                     load: @Sendable (LocalUpload) async throws -> Data = { _ in throw ServiceError(ui("Нет файла")) },
                     progress: @Sendable (Int, Int) async -> Void = { _,_ in }) async throws -> Value {
        try item.validate()
        guard ownerID == item.owner else { throw ServiceError(ui("Сообщение принадлежит другому пользователю")) }
        let path = "chats/\(item.chat)"
        let query = Self.scope(item.admission)
        var result: Value = .none
        if item.forward > 0 {
            result = try await send("messages/\(item.forward)/forward", .post, ["chat_id": .integer(item.chat), "client_id": .text(item.id)],query:query)
        } else if item.media.present {
            result = try await send(path+"/media",.post,item.media.updated(["client_id":.text(item.id)]),query:query)
        } else if item.uploads.isEmpty {
            result = try await send(path+"/messages",.post,item.draft.payload.updated(["client_id":.text(item.id)]),query:query)
        } else {
            for (index, file) in item.uploads.enumerated() {
                try Task.checkCancellation()
                let key = item.uploads.count == 1 ? item.id : file.id
                let fields: Value = ["client_id":.text(key),"message_client_id":.text(item.id),
                    "position":.integer(index),"total":.integer(item.uploads.count),
                    "kind":.text(file.voice ? "voice" : (file.mime.hasPrefix("image/") && file.asFile != true ? "image" : "file")),"spoiler":.bool(file.spoiler),
                    "transcript":.text(file.transcript)]
                let data = try await load(file)
                result = try await send(path+"/attachments",.post,item.draft.payload.updated(fields),query:query,
                                        files:[Upload(name:file.name,mime:file.mime,data:data)])
                await progress(index+1,item.uploads.count)
                if result["message"].id > 0 { break }
            }
        }
        let message = result["message"]
        // A second forward into Saved may be deduplicated against a copy
        // created under another client ID. Verify that precise private copy.
        if item.forward > 0, result["duplicate"].flag, message["client_id"].string != item.id,
           message.id > 0, message["chat_id"].int == item.chat, message["sender_id"].int == item.owner,
           !message.deleted, !message["edited_at"].present, message["forward"].id == item.forward,
           try await savedAction(item.forward,owner:item.owner).copyID == message.id {
            return message
        }
        guard message.id > 0, message["chat_id"].int == item.chat,
              message["sender_id"].int == item.owner, message["client_id"].string == item.id else {
            throw ServiceError(ui("Не получено подтверждение отправки"),status:502)
        }
        return message
    }

    func postPresence(_ id: String, active: Bool) async throws -> Value {
        try await send("presence",.post,["presence_id":.text(id),"active":.bool(active)])
    }
    func typing(in chat: Int, active: Bool) async throws {
        try await send("chats/\(chat)/typing",.post,["typing":.bool(active)])
    }
    func react(to id: Int, emoji: String, active: Bool, admission:Int? = nil) async throws -> Value {
        try await send("messages/\(id)/reactions",.put,["emoji":.text(emoji),"active":.bool(active)],query:Self.scope(admission))["message"]
    }
    func edit(_ id: Int, text: String, admission:Int? = nil) async throws -> Value {
        try await send("messages/\(id)",.patch,["body":.text(text)],query:Self.scope(admission))["message"]
    }
    func setPinned(_ id: Int, on: Bool, admission:Int? = nil) async throws -> [Value] {
        try await send("messages/\(id)/pin",on ? .put : .delete,query:Self.scope(admission))["pinned_messages"].items
    }
    func search(_ text: String, chat: Int? = nil, kind: String = "", sender: String = "", before: Int? = nil) async throws -> Value {
        var query = ["q":text]
        if let chat { query["chat_id"] = String(chat) }
        if !kind.isEmpty { query["kind"] = kind }
        if !sender.isEmpty { query["sender"] = sender }
        if let before { query["before"] = String(before) }
        return try await send("search",query:query)
    }
}
