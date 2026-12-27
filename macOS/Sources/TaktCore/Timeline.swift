import Foundation

public struct Conversation: Sendable, Equatable {
    public let chatID: Int
    public private(set) var messages: [Value] = []
    public private(set) var pins: [Value] = []
    public private(set) var older: Int?
    public private(set) var newer: Int?
    public private(set) var chat: Value = .none
    private var deletedIDs = Set<Int>()
    // Keep acknowledgements in this conversation only, outside the cached message payloads.
    var reportedIDs = Set<Int>()
    public init(_ chatID: Int) { self.chatID = chatID }

    /// A history request started before a deletion can finish after its event.
    /// Keep the removal for this conversation only, including quoted copies.
    mutating func removeMessages(_ ids:Set<Int>) {
        guard !ids.isEmpty else { return }
        deletedIDs.formUnion(ids)
        messages = messages.map(redacted)
        setPins(pins)
        chat = chat.removingPreview(ids)
    }

    private func redacted(_ row:Value) -> Value {
        guard !deletedIDs.isEmpty else { return row }
        if deletedIDs.contains(row.id) {
            return ["id":row["id"],"chat_id":row["chat_id"],"deleted":true,"body":"",
                    "created_at":row["created_at"],"sender_id":row["sender_id"],"sender":row["sender"],
                    "mine":row["mine"],"avatar":row["avatar"],"client_id":row["client_id"]]
        }
        if deletedIDs.contains(row["reply_to_id"].int) || deletedIDs.contains(row["reply"].id) {
            return row.updated(["reply":.none])
        }
        return row
    }

    func emptyPage() -> Conversation {
        var page = Conversation(chatID)
        page.deletedIDs = deletedIDs
        page.reportedIDs = reportedIDs
        return page
    }

    @discardableResult public mutating func apply(_ data: Value, at position: HistoryPosition) -> Bool {
        let batch = data["messages"].items
        guard chatID > 0, data["chat"].id == chatID,
              batch.allSatisfy({ $0["chat_id"].int == chatID && $0.id > 0 }) else { return false }
        if case .before(let id) = position, older != id { return false }
        if case .after(let id) = position, newer != id { return false }
        chat = data["chat"].removingPreview(deletedIDs)
        if data["pinned_messages"].present { setPins(data["pinned_messages"].items) }
        let before = data["next_before"].int
        let after = data["next_after"].int
        let left = before > 0 ? before : nil
        let right = after > 0 ? after : nil
        switch position {
        case .before: older = left
        case .after: newer = right
        case .focus:
            messages = []
            older = left
            newer = right
        case .latest:
            // A gap after long offline periods is a new page, never a
            // concatenation of non-adjacent slices that would hide messages.
            let top = batch.first?.id ?? 0
            if newer != nil || top == 0 || !messages.contains(where: { $0.id == top }) {
                messages = []
                older = left
            } else {
                messages.removeAll { $0.id >= top }
                if messages.isEmpty { older = left }
            }
            newer = nil
        }
        var keyed = Dictionary(uniqueKeysWithValues:messages.map { ($0.id,$0) })
        for row in batch { keyed[row.id] = redacted(row) }
        messages = keyed.values.sorted { $0.id < $1.id }
        return true
    }

    public mutating func replace(_ incoming: Value) {
        guard incoming.id > 0, incoming["chat_id"].int == chatID else { return }
        let row = redacted(incoming)
        if let i = messages.firstIndex(where: { $0.id == row.id }) { messages[i] = row }
        else if newer == nil && row.id > (messages.last?.id ?? 0) { messages.append(row) }
        if let pin = pins.firstIndex(where: { $0.id == row.id }) { pins[pin] = row }
        if row.deleted { pins.removeAll { $0.id == row.id } }
    }

    public mutating func setPins(_ rows: [Value]) {
        pins = rows.filter { $0["chat_id"].int == chatID && !$0.deleted && !deletedIDs.contains($0.id) }.map(redacted)
    }
    public var lastReadCandidate: Int? { newer == nil ? messages.last?.id : nil }
    public func previous(at index:Int) -> Value? {
        guard index > 0, messages.indices.contains(index) else { return nil }
        return messages[index-1]
    }
    public func runStart(at index: Int) -> Bool {
        guard messages.indices.contains(index) else { return true }
        return MessageLayout(row:messages[index],previous:previous(at:index)).showsPortrait
    }
}

extension Value {
    func removingPreview(_ ids:Set<Int>) -> Value {
        guard !ids.isEmpty else { return self }
        let last = ids.contains(self["last_message_id"].int)
        guard last || ids.contains(self["last_reply_to_id"].int) || ids.contains(self["last_reply"].id) else { return self }
        var row = self
        if last {
            for key in ["last_message","last_attachment","last_attachment_count","last_media","last_kind"] {
                row[key] = .none
            }
        }
        for key in fields.keys where key.hasPrefix("last_reply") { row[key] = .none }
        return row
    }
}

public struct LocalDraft: Codable, Equatable, Sendable {
    public var admission: Int?
    public var text: Draft
    public var dirty: Bool
    public var revision: String
    public var files: [LocalUpload]
    public init(_ text: Draft, files: [LocalUpload] = [], dirty: Bool = true) {
        self.text = text
        self.files = files
        self.dirty = dirty
        revision = .newID
    }
}

public struct DeliveryState: Codable, Equatable, Sendable {
    public let owner: Int
    public private(set) var items: [Outgoing] = []
    public private(set) var drafts: [Int: LocalDraft] = [:]
    // Optional so a previous build's outbox decodes without migration.
    // Preserve the user's old unsent work in the encrypted journal. A new
    // admission can never load it as the active draft or send it.
    private var previousDrafts: [String:LocalDraft]?
    private var receipts: Set<Int>?
    public var nextReceipts: [Int] { Array((receipts ?? []).sorted().prefix(100)) }
    @discardableResult public mutating func acknowledgeLater(_ ids: [Int]) -> Bool {
        let valid = Set(ids.filter { $0 > 0 })
        guard !valid.isEmpty, !valid.isSubset(of:receipts ?? []) else { return false }
        receipts = (receipts ?? []).union(valid)
        return true
    }
    public mutating func delivered(_ ids: [Int]) {
        receipts?.subtract(ids)
        if receipts?.isEmpty == true { receipts = nil }
    }
    public init(owner: Int) { self.owner = owner }
    public mutating func edit(chat: Int, draft: LocalDraft) { drafts[chat] = draft }
    public mutating func completeDraft(chat: Int, revision: String) {
        guard let draft = drafts[chat], draft.revision == revision else { return }
        if draft.files.isEmpty && draft.text.empty { drafts[chat] = nil }
        else { drafts[chat]?.dirty = false }
    }
    public mutating func reconcile(_ cloud: [Value], rooms:[Value]? = nil) {
        let active = Dictionary((rooms ?? []).map { ($0.id,$0) },uniquingKeysWith:{ _,last in last })
        if rooms != nil {
            for (id,draft) in drafts where active[id].map({ draft.visible(in:$0) }) != true {
                if draft.dirty || !draft.files.isEmpty {
                    if previousDrafts == nil { previousDrafts = [:] }
                    previousDrafts?[draft.revision] = draft
                }
                drafts[id] = nil
            }
        }
        var seen = Set<Int>()
        for row in cloud {
            let chat = row["chat_id"].int
            guard chat > 0 else { continue }
            if rooms != nil {
                guard let channel = active[chat],
                      channel.accepts(row["reply_to_id"].int,from:channel.admission) else { continue }
            }
            seen.insert(chat)
            if drafts[chat]?.dirty != true {
                let latest = Draft(record:row)
                if drafts[chat]?.text == latest && drafts[chat]?.admission == active[chat]?.admission { continue }
                drafts[chat] = LocalDraft(latest,files:drafts[chat]?.files ?? [],dirty:false)
                drafts[chat]?.admission = active[chat]?.admission
            }
        }
        for (chat,draft) in drafts where !seen.contains(chat) && !draft.dirty {
            if draft.files.isEmpty { drafts[chat] = nil }
            else { drafts[chat]?.text = Draft() }
        }
    }
    public mutating func enqueue(_ item: Outgoing, clearing revision: String? = nil) throws {
        try item.validate()
        guard owner == item.owner else { throw ServiceError(ui("Не совпадает аккаунт отправителя")) }
        if let old = items.first(where: { $0.id == item.id }) {
            guard old == item else { throw ServiceError(ui("Этот идентификатор уже используется")) }
            return
        }
        items.append(item)
        if let revision, drafts[item.chat]?.revision == revision {
            drafts[item.chat] = LocalDraft(Draft())
            drafts[item.chat]?.admission = item.admission
        }
    }
    public mutating func remove(id: String) { items.removeAll { $0.id == id } }
    public mutating func retry(id: String) {
        if let i = items.firstIndex(where: { $0.id == id }) {
            items[i].nextAttempt = nil
            items[i].error = nil
        }
    }
    public mutating func fail(id: String, _ failure: Error, now: Date = Date()) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        items[i].failed(failure,now:now)
    }
    public func ready(now: Date = Date(), allowed:(Outgoing)->Bool = { _ in true }) -> [Outgoing] {
        var occupied = Set<Int>()
        return items.filter { item in
            guard item.owner == owner, item.error == nil, allowed(item), occupied.insert(item.chat).inserted else { return false }
            return item.nextAttempt.map { $0 <= now } ?? true
        }
    }
    public func seenInHistory(_ messages: [Value]) -> Set<String> {
        let byID = Dictionary(uniqueKeysWithValues:items.map { ($0.id,$0.chat) })
        return Set(messages.compactMap { row -> String? in
            let key = row["client_id"].string
            guard row["sender_id"].int == owner, row.id > 0, byID[key] == row["chat_id"].int else { return nil }
            return key
        })
    }
}
