import Foundation

public struct ReviewedQuotes:Equatable,Sendable {
    public struct Line:Equatable,Identifiable,Sendable {
        public let id:Int
        public let participant:String
        public var text:String
    }
    public var lines:[Line] = [] { didSet { if lines != oldValue { confirmed = false } } }
    public var question = "" { didSet { if question != oldValue { confirmed = false } } }
    public var confirmed = false
    public init(_ rows:[Value]) {
        var labels:[Int:String] = [:]
        for row in rows where !row.deleted && row.kind != "system" && !row["media"].present {
            let source = row["body"].string.trimmed, author = row["sender_id"].int
            if source.isEmpty || author <= 0 { continue }
            if labels[author] == nil { labels[author] = labels.count < 8 ? String(Array("ABCDEFGH")[labels.count]) : "?" }
            lines.append(Line(id:row.id,participant:labels[author] ?? "?",text:source))
        }
    }
    public var total:Int { lines.reduce(0) { $0+$1.text.unicodeScalars.count } }
    public var valid:Bool {
        (1...40).contains(lines.count) && question.unicodeScalars.count <= 1500 && total <= 24000 &&
            lines.allSatisfy { $0.participant != "?" && !$0.text.trimmed.isEmpty && $0.text.unicodeScalars.count <= 3000 }
    }
    public func packet() throws -> Value {
        guard confirmed && valid else { throw ServiceError(ui("Проверьте текст и подтвердите отправку")) }
        return ["version":1,"confirmed":true,"question":.text(question),
                "quotes":.list(lines.enumerated().map { index,line in
                    ["number":.integer(index+1),"participant":.text(line.participant),"text":.text(line.text)]
                })]
    }
}

public extension TaktAPI {
    func notifySettings(chat:Int) async throws -> Value {
        try await send("notifications/settings",query:chat > 0 ? ["chat_id":String(chat)] : [:])
    }
    func saveNotifications(_ settings:Value,chat:Int = 0,mode:String = "all") async throws -> Value {
        var payload:Value = ["quiet_enabled":settings["quiet_enabled"],"quiet_start":settings["quiet_start"],
                             "quiet_end":settings["quiet_end"],"timezone":settings["timezone"]]
        if chat > 0 { payload["chat_id"] = .integer(chat); payload["chat_mode"] = .text(mode) }
        return try await send("notifications/settings",.patch,payload)
    }
    func schedule(_ row:Value,at date:Date,note:String) async throws {
        let inbox = row["message_id"].int > 0
        let payload:Value = ["note":.text(note),"remind_at":.text(ISO8601DateFormatter().string(from:date)),"status":"later"]
        try await send(inbox ? "inbox/\(row.id)" : "messages/\(row.id)/later",inbox ? .patch : .post,payload)
    }
    func join(_ token:String) async throws -> Value {
        guard let url = URL(string:"takt://invite/"+token), LinkPolicy.invite(url) == token else { throw ServiceError(ui("Некорректная ссылка")) }
        let reply = try await send("invites/"+token+"/join",.post,[:])
        return reply["pending"].flag ? ["pending":true] : reply["chat"]
    }
}

public extension Workspace {
    func queueForwards(_ rows:[Value],targets:Set<Int>) throws {
        let active = Set(chats.filter(\.writable).map(\.id))
        guard phase == .ready || phase == .offline, !targets.isEmpty, !rows.isEmpty,
              targets.isSubset(of:active), account.id > 0,
              rows.allSatisfy({ $0.id > 0 && !$0.deleted }), Set(rows.map(\.id)).count == rows.count
        else { throw ServiceError(ui("Проверьте получателей и выбранные сообщения")) }
        var next = pending
        for chat in targets.sorted() {
            for row in rows {
                guard let target = chats.first(where:{ $0.id == chat && $0.writable }) else { throw ServiceError(ui("Нет прав на пересылку")) }
                try next.enqueue(Outgoing(owner:account.id,chat:chat,forward:row.id).bound(to:target))
            }
        }
        pending = next
        saveDelivery()
        changed()
        flush()
    }
}
