import Foundation
import Combine

@MainActor public final class ClientModel: ObservableObject {
    public let api: TaktAPI
    private let vault: Vault
    private let mediaVault: Vault
    @Published public private(set) var user: User?
    @Published public private(set) var chats: [Chat] = []
    @Published public private(set) var selectedId: Int?
    @Published public private(set) var histories: [Int: [Message]] = [:]
    @Published public private(set) var local = LocalAccount()
    @Published public private(set) var sending: Set<String> = []
    private var sendingChats: Set<Int> = []
    @Published public private(set) var loading: Set<Int> = []
    @Published public private(set) var before: [Int: Int] = [:]
    @Published public private(set) var after: [Int: Int] = [:]
    @Published public var busy = false
    @Published public var error: String?
    @Published public var connected = false
    @Published public var filter = ""
    @Published public var groupsOnly = false
    @Published public var showSearch = false
    @Published public var searchQuery = ""
    @Published public var searchKind = "all"
    @Published public var searchSender = ""
    @Published public var searchFrom: Date?
    @Published public var searchUntil: Date?
    @Published public var searchResults: [Message] = []
    @Published public var searchBefore: Int?
    @Published public var searchBusy = false
    @Published public var scrollTarget: Int?
    @Published public var scrollRevision = 0
    @Published public var focusToken = 0
    @Published public private(set) var inbox: [InboxItem] = []
    @Published public private(set) var pins: [Int: [Message]] = [:]
    @Published public private(set) var appearance: AppearanceSettings?
    @Published public private(set) var actions: Set<String> = []
    @Published public private(set) var uploadStatus: [String: String] = [:]
    public var active = true
    @Published public var storageAccessError: KeychainAccessError?
    public var authorizeStorageItem: ((String) throws -> Void)?
    public func retryStorageAccess(authorize: Bool) async {
        guard let failure = storageAccessError else { return }
        do {
            if authorize {
                guard let authorizeStorageItem else { return }
                try authorizeStorageItem(failure.key)
            }
            storageAccessError = nil
            await restoreSession()
        } catch { report(error) }
    }
    public var onEvents: (([EventsResponse.Event]) -> Void)?
    public var onIncomingCall: ((CallRecord) -> Void)?
    @Published public private(set) var calls: [CallRecord] = []
    @Published public private(set) var typing: [Int: String] = [:]
    private var typingExpiry: [Int: Date] = [:]
    private var lastTyping: [Int: Date] = [:]
    private var lastPresence = Date.distantPast
    private let presenceId = "swift-" + UUID().uuidString
    public var atBottom = true
    private var epoch = UUID()
    private var pollTask: Task<Void, Never>?
    private var saveTask: Task<Void, Never>?
    private var cacheTask: Task<Void, Never>?
    @Published public private(set) var offlineSince: Date?
    private var searchSerial = UUID()
    private var refreshSerial = UUID()
    private var draftRevision = 0
    private var syncingDrafts: Set<Int> = []
    private var readThrough: [Int: Int] = [:]
    private var reading: Set<Int> = []
    private var historyVersion: [Int: Int] = [:]
    private var eventCursor = 0
    public var preview = false
    private var accountKey: String? { user.map { "account:\(api.origin.absoluteString):\($0.id)" } }
    public var selected: Chat? { chats.first { $0.id == selectedId } }
    public var favorite: Chat? { chats.first { $0.saved == true } }
    public var visibleChats: [Chat] {
        chats.filter { $0.saved != true && (!groupsOnly || $0.kind == "group") && (filter.isEmpty || $0.title.localizedStandardContains(filter)) }
    }
    public init(api: TaktAPI, vault: Vault, mediaVault: Vault? = nil) { self.api = api; self.vault = vault; self.mediaVault = mediaVault ?? vault }
    public func draft(_ id: Int) -> Draft { local.drafts[id] ?? Draft() }
    public func setDraft(_ value: String, in id: Int) { local.drafts[id, default: Draft()].text = value; changedDraft(id) }
    public func setReply(_ quote: Quote?, in id: Int) { local.drafts[id, default: Draft()].reply = quote; changedDraft(id); focusToken += 1 }
    private func changedDraft(_ id: Int) {
        draftRevision += 1; local.drafts[id, default: Draft()].syncPending = true; scheduleSave()
        if active, !preview, user != nil, Date().timeIntervalSince(lastTyping[id] ?? .distantPast) > 4 {
            lastTyping[id] = Date()
            let token = epoch
            Task { guard token == epoch else { return }; let _: OKResponse? = try? await api.request("/api/chats/\(id)/typing", method: "POST", body: ["typing": !draft(id).text.isEmpty]) }
        }
    }
    private func scheduleSave() {
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard !Task.isCancelled, let self else { return }; self.flush()
            await self.synchronizeDrafts()
        }
    }
    @discardableResult public func flush() -> Bool {
        guard !preview, let key = accountKey else { return true }
        do { try mediaVault.write(JSONEncoder().encode(local), key: key + ":state"); return true }
        catch { self.error = error.localizedDescription; return false }
    }
    public func restoreSession() async {
        busy = true; defer { busy = false }
        do {
            let response: SessionResponse = try await api.request("/api/session")
            guard response.authenticated else { try api.forgetSession(); try vault.write(nil, key: "offline-account:\(api.origin.absoluteString)"); return }
            api.csrf = response.csrfToken; try await enter()
        } catch {
            if error is URLError { restoreOffline() }
            report(error)
        }
    }
    public func login(username: String, password: String) async {
        guard !busy else { return }; busy = true; error = nil; defer { busy = false }
        do {
            let response: SessionResponse = try await api.request("/api/auth/login", method: "POST", body: ["username": username, "password": password])
            guard response.authenticated, let csrf = response.csrfToken else { throw ClientError.message("Сервер не подтвердил вход.") }
            api.csrf = csrf; try await enter()
        } catch { report(error) }
    }
    public func register(username: String, displayName: String, password: String) async {
        await authenticate("register", body: ["username": username, "display_name": displayName, "password": password])
    }
    public func recover(username: String, code: String, password: String) async {
        await authenticate("recover", body: ["username": username, "recovery_code": code, "new_password": password])
    }
    private func authenticate(_ path: String, body: [String: Any]) async {
        guard !busy else { return }; busy = true; error = nil; defer { busy = false }
        do {
            let response: SessionResponse = try await api.request("/api/auth/\(path)", method: "POST", body: body)
            guard response.authenticated, let csrf = response.csrfToken else { throw ClientError.message("Сервер не подтвердил вход.") }
            api.csrf = csrf; try await enter()
        } catch { report(error) }
    }
    private func enter() async throws {
        let response: StateResponse = try await api.request("/api/state")
        let key = "account:\(api.origin.absoluteString):\(response.currentUser.id)"
        var saved = LocalAccount()
        if let data = try mediaVault.read(key + ":state") ?? vault.read(key) { saved = try JSONDecoder().decode(LocalAccount.self, from: data) }
        for index in saved.pending.indices { saved.pending[index].error = "Отправка не подтверждена. Повторите с тем же номером сообщения." }
        try api.persistSession()
        epoch = UUID(); user = response.currentUser; local = saved
        offlineSince = nil
        chats = response.chats; inbox = response.inbox ?? []; appearance = response.appearance
        receiveDrafts(response.drafts ?? [])
        calls = response.calls ?? []; if let incoming = response.incomingCall { onIncomingCall?(incoming) }
        eventCursor = response.eventCursor ?? 0; connected = true; error = nil
        if let first = chats.first(where: { $0.saved != true }) ?? favorite { await select(first.id) }
        startPolling()
        cacheSnapshot()
    }
    public func logout() async {
        guard !busy else { return }; busy = true; defer { busy = false }
        guard flush() else { return }
        do {
            let _: OKResponse = try await api.request("/api/auth/logout", method: "POST", body: [:])
            try api.forgetSession(); try vault.write(nil, key: "offline-account:\(api.origin.absoluteString)"); reset()
        } catch {
            let remoteError = error
            // Local sign-out remains possible offline. The server session may
            // still exist, so say that explicitly rather than claiming revocation.
            do {
                try api.forgetSession(); try vault.write(nil, key: "offline-account:\(api.origin.absoluteString)"); reset()
                self.error = "Вы вышли на этом Mac. Сервер не подтвердил завершение сеанса: \(remoteError.localizedDescription)"
            } catch { report(error) }
        }
    }
    public func deleteAccount(password: String, confirmation: String) async throws {
        guard !preview, user != nil else { return }
        let _: OKResponse = try await api.request("/api/account", method: "DELETE", body: ["current_password": password, "confirmation": confirmation])
        try api.forgetSession(); try vault.write(nil, key: "offline-account:\(api.origin.absoluteString)"); reset()
    }
    private func reset() {
        epoch = UUID(); pollTask?.cancel(); pollTask = nil; saveTask?.cancel()
        cacheTask?.cancel(); offlineSince = nil
        user = nil; chats = []; histories = [:]; selectedId = nil; local = LocalAccount()
        inbox = []; pins = [:]; appearance = nil; actions = []; uploadStatus = [:]
        before = [:]; after = [:]; loading = []; sending = []; sendingChats = []; readThrough = [:]; reading = []; historyVersion = [:]; connected = false
        draftRevision += 1; syncingDrafts = []
        typing = [:]; typingExpiry = [:]; lastTyping = [:]; lastPresence = .distantPast
        calls = []
        searchResults = []; showSearch = false; searchQuery = ""; searchBusy = false; searchSerial = UUID()
    }
    private func report(_ failure: Error) {
        if failure is CancellationError || (failure as? URLError)?.code == .cancelled { return }
        if (failure as? ClientError)?.unauthenticated == true, user != nil {
            flush(); try? api.forgetSession(); try? vault.write(nil, key: "offline-account:\(api.origin.absoluteString)"); reset()
            error = failure.localizedDescription; return
        }
        if failure is URLError { connected = false }
        if let client = failure as? ClientError, case .http(let code, _) = client, code >= 500 { connected = false }
        error = failure.localizedDescription
        if let denied = failure as? KeychainAccessError { storageAccessError = denied }
    }
    public func select(_ id: Int) async {
        guard chats.contains(where: { $0.id == id }) else { return }
        flush(); selectedId = id; showSearch = false; searchQuery = ""; searchResults = []; searchBusy = false; searchSerial = UUID()
        atBottom = true; scrollTarget = nil; focusToken += 1
        guard !preview else { scrollRevision += 1; return }
        await loadHistory(id, initial: true)
    }
    public func loadHistory(_ id: Int, initial: Bool = false, older: Bool = false, newer: Bool = false) async {
        guard !preview, !loading.contains(id) else { return }
        // A search result is a contiguous window, not a splice into the latest page.
        // Keep its position until the user pages forward or returns to the latest.
        if after[id] != nil, !initial, !older, !newer { return }
        let token = epoch; let version = historyVersion[id, default: 0]; loading.insert(id)
        defer { if token == epoch { loading.remove(id) } }
        do {
            var query = ["limit": "100"]
            if older, let cursor = before[id] { query["before"] = String(cursor) }
            if newer, let cursor = after[id] { query["after"] = String(cursor) }
            let response: HistoryResponse = try await api.request("/api/chats/\(id)/messages", query: query)
            guard token == epoch else { return }
            // A GET started before a send acknowledgement must not erase it.
            guard version == historyVersion[id, default: 0] else { return }
            if let index = chats.firstIndex(where: { $0.id == id }) {
                // The history response has no list summary; retain preview/unread fields.
                chats[index].readOnly = response.chat.readOnly; chats[index].blockedMe = response.chat.blockedMe
                chats[index].blockedByMe = response.chat.blockedByMe
            }
            let old = histories[id] ?? []
            if initial {
                histories[id] = response.messages; before[id] = response.nextBefore; after[id] = nil
            } else if older {
                histories[id] = merge(old, response.messages)
                before[id] = response.nextBefore
            } else if newer {
                histories[id] = merge(old, response.messages); after[id] = response.nextAfter
            } else {
                // Refresh the bounded latest range, retaining pages the reader already opened.
                let lower = response.messages.first?.id ?? Int.min
                histories[id] = merge(old.filter { $0.id < lower }, response.messages)
                if old.isEmpty || initial { before[id] = response.nextBefore }
            }
            reconcile(response.messages)
            connected = true
            if old != histories[id] { cacheSnapshot() }
            if selectedId == id, initial { scrollTarget = nil; scrollRevision += 1 }
            else if selectedId == id, atBottom, !older, !newer, old.last?.id != histories[id]?.last?.id { scrollTarget = nil; scrollRevision += 1 }
        } catch { if token == epoch { report(error) } }
    }
    private func merge(_ old: [Message], _ new: [Message]) -> [Message] {
        var values = Dictionary(uniqueKeysWithValues: old.map { ($0.id, $0) })
        for message in new { values[message.id] = message.deleted == true ? nil : message }
        return values.values.sorted { $0.id < $1.id }
    }
    private func reconcile(_ messages: [Message]) {
        let confirmed = Set(messages.compactMap { message -> String? in
            guard message.mine, let id = message.clientId else { return nil }
            // A partially uploaded album already exists on the server. Keep the
            // outbox until every file is present, including after app restart.
            if let pending = local.pending.first(where: { $0.id == id }),
               (pending.files?.count ?? 0) > (message.attachments?.count ?? 0) { return nil }
            return id
        })
        if local.pending.contains(where: { confirmed.contains($0.id) }) {
            local.pending.removeAll { confirmed.contains($0.id) }; flush()
        }
    }
    public func send(in id: Int) async {
        guard !preview, chats.contains(where: { $0.id == id && $0.writable }) else { return }
        let draft = draft(id)
        guard !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.files?.isEmpty == false else { return }
        guard draft.text.count <= 12_000 else { error = "Сообщение длиннее 12 000 символов."; return }
        let item = PendingMessage(chatId: id, draft: draft)
        local.pending.append(item); local.drafts[id] = Draft()
        // Commit the outbox and cleared draft together BEFORE publishing anything.
        guard flush() else { local.pending.removeAll { $0.id == item.id }; local.drafts[id] = draft; return }
        changedDraft(id)
        if selectedId == id { scrollTarget = nil; scrollRevision += 1; focusToken += 1 }
        await retry(item.id)
    }
    public func retry(_ clientId: String) async {
        guard !sending.contains(clientId), let item = local.pending.first(where: { $0.id == clientId }) else { return }
        // Preserve user order within a conversation while other chats stay independent.
        guard !sendingChats.contains(item.chatId), local.pending.first(where: { $0.chatId == item.chatId })?.id == clientId else { return }
        let token = epoch; sending.insert(clientId); sendingChats.insert(item.chatId)
        if let index = local.pending.firstIndex(where: { $0.id == clientId }) { local.pending[index].error = nil }
        defer {
            if token == epoch {
                sending.remove(clientId); sendingChats.remove(item.chatId)
                uploadStatus[clientId] = nil
                if let next = local.pending.first(where: { $0.chatId == item.chatId }), next.error == nil {
                    Task { await self.retry(next.id) }
                }
            }
        }
        do {
            var body: [String: Any] = ["body": item.text, "client_id": item.id]
            if let reply = item.reply { body["reply_to_id"] = reply.id }
            let result: SendResponse
            if let files = item.files, !files.isEmpty {
                var uploaded: SendResponse?
                for (index, file) in files.enumerated() {
                    guard token == epoch, let accountKey, file.storageKey.hasPrefix(accountKey + ":file:") else { throw CancellationError() }
                    guard let data = try mediaVault.read(file.storageKey), data.count == file.size else { throw ClientError.message("Локальная копия файла недоступна. Исходящее сообщение сохранено.") }
                    uploadStatus[clientId] = "Файл \(index + 1) из \(files.count)"
                    var fields = ["client_id": item.id + "-" + file.id, "message_client_id": item.id,
                                  "body": item.text, "position": String(index), "total": String(files.count), "spoiler": file.spoiler ? "1" : "0"]
                    if file.voice { fields["kind"] = "voice" }
                    if let reply = item.reply { fields["reply_to_id"] = String(reply.id) }
                    uploaded = try await api.upload("/api/chats/\(item.chatId)/attachments", fields: fields, file: data, name: file.name, contentType: file.contentType)
                    guard token == epoch else { throw CancellationError() }
                }
                guard let uploaded else { throw ClientError.message("Не удалось загрузить файлы.") }; result = uploaded
            } else if let media = item.media {
                var fields = media.requestBody; fields["client_id"] = item.id
                result = try await api.request("/api/chats/\(item.chatId)/media", method: "POST", body: fields)
            } else if let source = item.forwardMessageId {
                result = try await api.request("/api/messages/\(source)/forward", method: "POST", body: ["chat_id": item.chatId, "client_id": item.id])
            } else {
                result = try await api.request("/api/chats/\(item.chatId)/messages", method: "POST", body: body)
            }
            guard token == epoch else { return }
            let messages = [result.message] + (result.reply.map { [$0] } ?? [])
            historyVersion[item.chatId, default: 0] += 1
            histories[item.chatId] = merge(histories[item.chatId] ?? [], messages)
            local.pending.removeAll { $0.id == clientId }; flush(); connected = true
            if selectedId == item.chatId, after[item.chatId] != nil { await loadHistory(item.chatId, initial: true) }
            if selectedId == item.chatId, atBottom { scrollTarget = nil; scrollRevision += 1 }
            await refreshChats()
        } catch {
            guard token == epoch else { return }
            if let index = local.pending.firstIndex(where: { $0.id == clientId }) {
                local.pending[index].error = error.localizedDescription; flush()
                report(error)
            } // A history response may already have confirmed a timed-out publication.
        }
    }
    public func refreshChats() async {
        guard !preview, user != nil else { return }
        let token = epoch; let revision = draftRevision; let serial = UUID(); refreshSerial = serial
        do {
            let response: StateResponse = try await api.request("/api/state")
            guard token == epoch, refreshSerial == serial, response.currentUser.id == user?.id else { return }
            let changed = chats != response.chats || user != response.currentUser
            chats = response.chats; user = response.currentUser; inbox = response.inbox ?? []
            appearance = response.appearance; connected = true
            calls = response.calls ?? []; if let incoming = response.incomingCall { onIncomingCall?(incoming) }
            if revision == draftRevision { receiveDrafts(response.drafts ?? []) }
            let ids = Set(chats.map(\.id))
            histories = histories.filter { ids.contains($0.key) }
            if let id = selectedId, !ids.contains(id) { selectedId = nil; searchResults = [] }
            if changed { cacheSnapshot() }
        } catch { if token == epoch { report(error) } }
    }
    private func receiveDrafts(_ remote: [ServerDraft]) {
        let values = Dictionary(uniqueKeysWithValues: remote.map { ($0.chatId, $0) })
        for chat in chats where chat.writable {
            guard local.drafts[chat.id] != nil || values[chat.id] != nil else { continue }
            let current = draft(chat.id)
            // Legacy drafts with text are unacknowledged too. Never erase them
            // during migration or accept a state response over an in-flight PUT.
            guard !syncingDrafts.contains(chat.id), current.syncPending == false || (current.syncPending == nil && current.text.isEmpty && current.reply == nil) else { continue }
            var next = current
            next.text = values[chat.id]?.body ?? ""; next.reply = values[chat.id]?.reply; next.syncPending = false
            local.drafts[chat.id] = next
        }
        flush()
    }
    public func synchronizeDrafts() async {
        guard !preview, user != nil else { return }
        let token = epoch
        for id in local.drafts.keys.sorted() {
            guard token == epoch, !Task.isCancelled else { return }
            guard !syncingDrafts.contains(id), chats.contains(where: { $0.id == id && $0.writable }) else { continue }
            syncingDrafts.insert(id)
            do {
                // One writer per chat. If input changes during PUT, submit the
                // newer snapshot afterwards, so a slow request cannot resurrect text.
                while token == epoch {
                    let snapshot = draft(id)
                    guard snapshot.syncPending == true || (snapshot.syncPending == nil && (!snapshot.text.isEmpty || snapshot.reply != nil)) else { break }
                    var body: [String: Any] = ["body": snapshot.text]
                    if let reply = snapshot.reply { body["reply_to_id"] = reply.id }
                    let _: OKResponse = try await api.request("/api/chats/\(id)/draft", method: "PUT", body: body)
                    guard token == epoch else { return }
                    draftRevision += 1
                    if draft(id).text == snapshot.text, draft(id).reply == snapshot.reply {
                        local.drafts[id]?.syncPending = false; flush(); break
                    }
                }
            } catch { if token == epoch { report(error) } }
            if token == epoch { syncingDrafts.remove(id) }
        }
    }
    public func markVisibleRead() async {
        guard !preview, active, atBottom, !showSearch, let id = selectedId, after[id] == nil, !reading.contains(id),
              let last = histories[id]?.last?.id, last > (readThrough[id] ?? 0) else { return }
        let token = epoch; reading.insert(id)
        defer { if token == epoch { reading.remove(id) } }
        do {
            let _: HistoryResponse = try await api.request("/api/chats/\(id)/messages", query: ["read": "1", "through": String(last), "limit": "1"])
            guard token == epoch else { return }; readThrough[id] = last
        } catch { if token == epoch { report(error) } }
    }
    private func startPolling() {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard !Task.isCancelled, let self, self.user != nil else { return }
                if self.api.csrf == nil {
                    do {
                        let session: SessionResponse = try await self.api.request("/api/session")
                        guard session.authenticated else { try self.api.forgetSession(); try self.vault.write(nil, key: "offline-account:\(self.api.origin.absoluteString)"); self.reset(); return }
                        self.api.csrf = session.csrfToken; self.offlineSince = nil
                        if let id = self.selectedId { await self.loadHistory(id, initial: true) }
                    } catch { self.report(error); continue }
                }
                await self.synchronizeEvents()
                await self.refreshChats()
                await self.synchronizeDrafts()
                self.typingExpiry = self.typingExpiry.filter { $0.value > Date() }
                self.typing = self.typing.filter { self.typingExpiry[$0.key] != nil }
                if Date().timeIntervalSince(self.lastPresence) > 20 { await self.presence() }
                if self.active, let id = self.selectedId { await self.loadHistory(id); await self.markVisibleRead() }
            }
        }
    }
    public func presence() async {
        guard !preview, user != nil else { return }
        lastPresence = Date()
        let _: OKResponse? = try? await api.request("/api/presence", method: "POST", body: ["active": active, "presence_id": presenceId])
    }
    public func stop() {
        pollTask?.cancel(); saveTask?.cancel(); flush()
        cacheTask?.cancel(); persistSnapshot()
        if !preview, user != nil { do { try api.persistSession() } catch { self.error = error.localizedDescription } }
    }
    private func cacheSnapshot() {
        guard !preview else { return }; cacheTask?.cancel()
        cacheTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 800_000_000)
            guard !Task.isCancelled else { return }; self?.persistSnapshot()
        }
    }
    private func persistSnapshot() {
        guard !preview, offlineSince == nil, let user, let key = accountKey else { return }
        let recentIds = Set(chats.prefix(40).map(\.id)).union(selectedId.map { [$0] } ?? [])
        let history = histories.filter { recentIds.contains($0.key) }.mapValues { Array($0.suffix(200)) }
        do {
            let bytes = try JSONEncoder().encode(OfflineSnapshot(user: user, chats: chats, histories: history, selected: selectedId, savedAt: Date()))
            guard bytes.count <= 12 * 1024 * 1024 else { return }
            try mediaVault.write(bytes, key: key + ":history")
            try vault.write(Data(key.utf8), key: "offline-account:\(api.origin.absoluteString)")
        } catch { self.error = "Не удалось сохранить историю на Mac: \(error.localizedDescription)" }
    }
    private func restoreOffline() {
        do {
            guard let pointer = try vault.read("offline-account:\(api.origin.absoluteString)"), let key = String(data: pointer, encoding: .utf8),
                  key.hasPrefix("account:\(api.origin.absoluteString):"), let bytes = try mediaVault.read(key + ":history") else { return }
            let snapshot = try JSONDecoder().decode(OfflineSnapshot.self, from: bytes)
            guard key == "account:\(api.origin.absoluteString):\(snapshot.user.id)" else { return }
            // Resolve protected drafts before exposing the account: autosave must
            // never overwrite them with an empty model after a denied legacy read.
            var saved = LocalAccount()
            if let data = try mediaVault.read(key + ":state") ?? vault.read(key) { saved = try JSONDecoder().decode(LocalAccount.self, from: data) }
            epoch = UUID(); user = snapshot.user; chats = snapshot.chats; histories = snapshot.histories
            selectedId = snapshot.selected; offlineSince = snapshot.savedAt; local = saved
            // Offline windows are explicitly bounded; fetch authoritative cursors on reconnect.
            for (id, messages) in histories { before[id] = messages.first?.id }
            startPolling()
        } catch {
            if let denied = error as? KeychainAccessError { storageAccessError = denied }
            self.error = "Локальная история недоступна: \(error.localizedDescription)"
        }
    }
    public func synchronizeEvents() async {
        guard !preview, user != nil else { return }; let token = epoch
        do {
            let response: EventsResponse = try await api.request("/api/events", query: ["after": String(eventCursor), "wait": "0"])
            guard token == epoch else { return }
            onEvents?(response.events)
            for event in response.events {
                guard let id = event.chatId else { continue }
                if event.kind == "typing", event.payload.userId != user?.id {
                    typing[id] = event.payload.typing == true ? (event.payload.name ?? "Собеседник") + " печатает…" : nil
                    typingExpiry[id] = Date().addingTimeInterval(6)
                }
                if event.payload.action == "access-revoked" { histories[id] = nil; continue }
                guard let messageId = event.payload.messageId else { continue }
                if event.payload.action == "message-deleted" {
                    historyVersion[id, default: 0] += 1
                    histories[id]?.removeAll { $0.id == messageId }; searchResults.removeAll { $0.id == messageId }
                } else if histories[id]?.contains(where: { $0.id == messageId }) == true {
                    do {
                        let page: HistoryResponse = try await api.request("/api/chats/\(id)/messages", query: ["focus": String(messageId)])
                        guard token == epoch else { return }
                        historyVersion[id, default: 0] += 1
                        histories[id] = merge(histories[id] ?? [], page.messages.filter { $0.id == messageId })
                    } catch ClientError.http(404, _) { histories[id]?.removeAll { $0.id == messageId } }
                }
            }
            eventCursor = response.cursor
        } catch { if token == epoch { report(error) } }
    }
    public func search(more: Bool = false) async {
        guard let id = selectedId else { return }
        let text = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let serial = UUID(); searchSerial = serial; searchBusy = true
        defer { if searchSerial == serial { searchBusy = false } }
        if !more { searchResults = []; searchBefore = nil }
        guard !text.isEmpty || searchKind != "all" || !searchSender.isEmpty || searchFrom != nil || searchUntil != nil else { return }
        if preview { searchResults = (histories[id] ?? []).filter { $0.body.localizedStandardContains(text) }; return }
        do {
            var query = ["q": text, "chat_id": String(id)]
            query["kind"] = searchKind; query["sender"] = searchSender.trimmingCharacters(in: .whitespacesAndNewlines)
            let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let searchFrom { query["from"] = formatter.string(from: searchFrom) }
            if let searchUntil { query["until"] = formatter.string(from: searchUntil) }
            if more, let cursor = searchBefore { query["before"] = String(cursor) }
            let result: SearchResponse = try await api.request("/api/search", query: query)
            guard searchSerial == serial, selectedId == id, searchQuery.trimmingCharacters(in: .whitespacesAndNewlines) == text else { return }
            searchResults = more ? searchResults + result.results : result.results; searchBefore = result.nextBefore
        } catch { if searchSerial == serial { report(error) } }
    }
    public func reveal(_ message: Message) async {
        guard let id = selectedId, id == message.chatId else { return }
        let token = epoch
        do {
            if !preview {
                let page: HistoryResponse = try await api.request("/api/chats/\(id)/messages", query: ["focus": String(message.id)])
                guard token == epoch, selectedId == id else { return }
                historyVersion[id, default: 0] += 1
                histories[id] = page.messages
                before[id] = page.nextBefore; after[id] = page.nextAfter
            }
            showSearch = false; atBottom = false; scrollTarget = message.id; scrollRevision += 1
        } catch { if token == epoch { report(error) } }
    }
    public func users(_ text: String) async throws -> [User] {
        let response: UsersResponse = try await api.request("/api/users", query: ["q": text]); return response.users
    }
    public func createChat(_ user: User) async throws {
        let response: ChatResponse = try await api.request("/api/chats", method: "POST", body: ["kind": "direct", "usernames": [user.username]])
        await refreshChats()
        if !chats.contains(where: { $0.id == response.chat.id }) {
            let _: OKResponse = try await api.request("/api/chats/\(response.chat.id)/restore", method: "POST", body: [:])
            await refreshChats()
        }
        await select(response.chat.id)
    }
    public func createGroup(title: String, usernames: [String]) async throws {
        guard !preview else { return }
        let response: ChatResponse = try await api.request("/api/chats", method: "POST", body: ["kind": "group", "title": title, "usernames": usernames])
        await refreshChats(); await select(response.chat.id)
    }
    public func joinInvite(_ text: String) async throws {
        guard !preview else { return }
        let token = text.components(separatedBy: "#invite=").last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !token.isEmpty, token.count <= 100, token.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { throw ClientError.message("Неверная ссылка приглашения.") }
        let response: ChatResponse = try await api.request("/api/invites/\(token)/join", method: "POST", body: [:])
        await refreshChats(); await select(response.chat.id)
    }
    public func trash() async throws -> [Chat] {
        let response: ChatsResponse = try await api.request("/api/chats/trash"); return response.chats
    }
    public func restore(_ id: Int) async throws {
        let _: OKResponse = try await api.request("/api/chats/\(id)/restore", method: "POST", body: [:]); await refreshChats()
    }
    public func installPreview(state: StateResponse, history: HistoryResponse) {
        preview = true; user = state.currentUser; chats = state.chats; selectedId = history.chat.id
        histories[history.chat.id] = history.messages; connected = true
    }
    public func leavePreview() { guard preview else { return }; reset(); preview = false; error = nil }

    public func perform(_ key: String, operation: () async throws -> Void) async {
        guard !preview, user != nil, !actions.contains(key) else { return }
        let token = epoch; actions.insert(key)
        defer { if epoch == token { actions.remove(key) } }
        do { try await operation() }
        catch { if epoch == token { report(error) } }
    }
    private func replace(_ message: Message) {
        historyVersion[message.chatId, default: 0] += 1
        if histories[message.chatId]?.contains(where: { $0.id == message.id }) == true {
            histories[message.chatId] = merge(histories[message.chatId] ?? [], [message])
        }
        if let index = searchResults.firstIndex(where: { $0.id == message.id }) { searchResults[index] = message }
        if let index = pins[message.chatId]?.firstIndex(where: { $0.id == message.id }) { pins[message.chatId]?[index] = message }
    }
    public func edit(_ message: Message, text: String) async throws {
        guard !preview, message.mine, message.media == nil else { throw ClientError.message("Это сообщение нельзя изменить.") }
        let token = epoch
        let response: SendResponse = try await api.request("/api/messages/\(message.id)", method: "PATCH", body: ["body": text])
        guard token == epoch else { throw CancellationError() }
        replace(response.message); await refreshChats()
    }
    public func delete(_ message: Message) async throws {
        guard !preview, message.mine else { throw ClientError.message("Можно удалить только своё сообщение.") }
        let token = epoch
        let _: OKResponse = try await api.request("/api/messages/\(message.id)", method: "DELETE")
        guard token == epoch else { throw CancellationError() }
        historyVersion[message.chatId, default: 0] += 1
        histories[message.chatId]?.removeAll { $0.id == message.id }
        searchResults.removeAll { $0.id == message.id }; pins[message.chatId]?.removeAll { $0.id == message.id }
        await refreshChats()
    }
    public func react(_ message: Message, emoji: String) async {
        await perform("reaction:\(message.id):\(emoji)") {
            let token = epoch
            let current = histories[message.chatId]?.first(where: { $0.id == message.id }) ?? message
            let active = current.reactions?.first(where: { $0.emoji == emoji })?.mine != true
            let response: SendResponse = try await api.request("/api/messages/\(message.id)/reactions", method: "PUT", body: ["emoji": emoji, "active": active])
            guard token == epoch else { return }; replace(response.message)
        }
    }
    public func loadPins(_ chatId: Int) async throws {
        guard !preview else { return }; let token = epoch
        let response: PinResponse = try await api.request("/api/chats/\(chatId)/pinned")
        guard token == epoch else { throw CancellationError() }; pins[chatId] = response.pinnedMessages
    }
    public func pin(_ message: Message, active: Bool) async {
        await perform("pin:\(message.id)") {
            let token = epoch
            let response: PinResponse = try await api.request("/api/messages/\(message.id)/pin", method: active ? "PUT" : "DELETE")
            guard token == epoch else { return }; pins[message.chatId] = response.pinnedMessages
        }
    }
    public func forward(_ message: Message, to chatId: Int) async {
        guard !preview, chats.contains(where: { $0.id == chatId && $0.writable }) else { return }
        var item = PendingMessage(chatId: chatId, draft: Draft(text: message.body))
        item.forwardMessageId = message.id; local.pending.append(item)
        guard flush() else { local.pending.removeAll { $0.id == item.id }; return }
        await retry(item.id)
    }
    public func sendMedia(_ media: ProviderMedia, to chatId: Int) async {
        guard !preview, chats.contains(where: { $0.id == chatId && $0.writable }) else { return }
        var item = PendingMessage(chatId: chatId, draft: Draft(text: media.title ?? (media.kind == "gif" ? "GIF" : "Стикер")))
        item.media = media; local.pending.append(item)
        guard flush() else { local.pending.removeAll { $0.id == item.id }; return }
        await retry(item.id)
    }
    public func postpone(_ message: Message, until: String, note: String) async throws {
        guard !preview else { return }
        let _: OKResponse = try await api.request("/api/messages/\(message.id)/later", method: "POST", body: ["remind_at": until, "note": note])
        await refreshChats()
    }
    public func updateInbox(_ item: InboxItem, status: String, note: String, until: String? = nil) async throws {
        guard !preview else { return }
        var body: [String: Any] = ["status": status, "note": note]
        if let until { body["remind_at"] = until }
        let _: OKResponse = try await api.request("/api/inbox/\(item.id)", method: "PATCH", body: body)
        await refreshChats()
    }
    public func revealSource(chatId: Int, messageId: Int) async throws {
        let token = epoch
        if selectedId != chatId { await select(chatId) }
        guard token == epoch, selectedId == chatId else { return }
        let page: HistoryResponse = try await api.request("/api/chats/\(chatId)/messages", query: ["focus": String(messageId)])
        guard token == epoch, selectedId == chatId else { return }
        guard page.messages.contains(where: { $0.id == messageId }) else { throw ClientError.message("Исходное сообщение недоступно.") }
        historyVersion[chatId, default: 0] += 1
        histories[chatId] = page.messages; before[chatId] = page.nextBefore; after[chatId] = page.nextAfter
        showSearch = false; atBottom = false; scrollTarget = messageId; scrollRevision += 1
    }
    public func moveToTrash(_ id: Int) async throws {
        guard !preview else { return }
        let _: OKResponse = try await api.request("/api/chats/\(id)/trash", method: "POST", body: [:]); await refreshChats()
    }
    public func unread(_ id: Int) async throws {
        guard !preview else { return }
        let _: OKResponse = try await api.request("/api/chats/\(id)/unread", method: "POST", body: [:])
        if selectedId == id { selectedId = nil }; readThrough[id] = nil; await refreshChats()
    }
    public func saveAppearance(theme: String, messageColor: String) async throws {
        guard !preview else { return }; let token = epoch
        struct Response: Decodable { var appearance: AppearanceSettings }
        let response: Response = try await api.request("/api/preferences/appearance", method: "PATCH", body: ["theme": theme, "message_color": messageColor])
        guard token == epoch else { return }; appearance = response.appearance
    }
    public func stageFile(data: Data, name: String, contentType: String, in chatId: Int, voice: Bool = false) throws {
        guard !preview, let accountKey, chats.contains(where: { $0.id == chatId && $0.writable }) else { throw ClientError.message("В этом диалоге нельзя отправлять файлы.") }
        guard (draft(chatId).files?.count ?? 0) < 8 else { throw ClientError.message("В одном сообщении может быть до 8 файлов.") }
        guard !data.isEmpty, data.count <= 100 * 1024 * 1024 else { throw ClientError.message("Выберите непустой файл до 100 МБ.") }
        let id = UUID().uuidString; let key = accountKey + ":file:" + id
        try mediaVault.write(data, key: key)
        let file = OutgoingFile(id: id, name: name, contentType: contentType, size: data.count, storageKey: key, spoiler: false, voice: voice)
        var draft = draft(chatId); draft.files = (draft.files ?? []) + [file]
        local.drafts[chatId] = draft; guard flush() else { throw ClientError.message("Не удалось сохранить черновик вложения.") }
    }
    public func removeFile(_ id: String, in chatId: Int) {
        local.drafts[chatId]?.files?.removeAll { $0.id == id }; flush()
    }
    public func spoilerFile(_ id: String, in chatId: Int) {
        guard let index = local.drafts[chatId]?.files?.firstIndex(where: { $0.id == id }) else { return }
        local.drafts[chatId]?.files?[index].spoiler.toggle(); flush()
    }
}
