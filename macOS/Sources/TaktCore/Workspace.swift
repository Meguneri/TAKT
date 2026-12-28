import Foundation

/// The Mac supplies an encrypted local implementation. Tests can use the
/// same runtime without a system Keychain or a simulated WebView.
public protocol LocalStorage: Sendable {
    func read(_ key: String) async throws -> Data?
    func write(_ data: Data?, to key: String) async throws
}

public struct Snapshot: Codable, Sendable {
    public let owner: Int
    public var state: Value
    public var chat: Int
    public var page: Value
    public init(owner: Int, state: Value, conversation: Conversation) {
        self.owner = owner
        self.state = state
        chat = conversation.chatID
        let batch = Array(conversation.messages.suffix(180))
        page = ["chat":conversation.chat,"messages":.list(batch),"pinned_messages":.list(conversation.pins)]
        if let oldest = batch.first?.id { page["next_before"] = .integer(oldest) }
    }
}

public enum PageState: Equatable, Sendable {
    case boot, login, offline, ready, ended
}
public struct Notice: Sendable {
    public let id: Int
    public let chat: Int
    public let user: Int
    public let name: String
    public let text: String
    public let mention: Bool
}

@MainActor open class Workspace {
    public let api: TaktAPI
    public let disk: any LocalStorage
    public internal(set) var phase: PageState = .boot
    public internal(set) var state: Value = .none
    public internal(set) var account: Value = .none
    public internal(set) var session: Value = .none
    public internal(set) var chat = Conversation(0)
    public internal(set) var selected = 0
    public internal(set) var focus = 0
    public internal(set) var typing = ""
    public internal(set) var notice = ""
    public internal(set) var loading = false
    public internal(set) var active = true
    public internal(set) var pending = DeliveryState(owner:0)
    public internal(set) var deliveryWriteFailed = false
    public internal(set) var sending = Set<String>()
    public internal(set) var transfer: [String: Int] = [:]
    public internal(set) var latestSecurity: Value = .none
    public var chats: [Value] { state["chats"].items }
    public var current: Value { chats.first { $0.id == selected } ?? chat.chat }
    public var savedID: Int { chats.first(where:\.isSaved)?.id ?? 0 }
    public var unread: Int { chats.reduce(0) { $0 + ($1["muted"].flag ? 0 : $1["unread_count"].int) } }
    public var composer: LocalDraft { draft(in:current) }
    func draft(in room:Value) -> LocalDraft {
        if let item = pending.drafts[room.id], item.visible(in:room) { return item }
        return LocalDraft(Draft(),dirty:false)
    }
    public var inbox: [Value] { state["inbox"].items }
    public var calls: [Value] { state["calls"].items }
    public var generation: Int { epoch }

    var epoch = 0
    var supportTimings = SupportTimings()
    var selection = 0
    var cursor = 0
    var refreshTicket = 0
    var pageTicket = 0
    var revision = 0
    var presenceID = String.newID
    var readMarks: [Int: Int] = [:]
    var lastTyping = Date.distantPast
    var savedNotice: Task<Void,Never>?
    var typingExpiry: Task<Void,Never>?
    var editExpiry: Task<Void,Never>?
    var chatLoad: Task<Void,Never>?
    var pollJob: Task<Void,Never>?
    var receiptJob: Task<Void,Never>?
    var receiptRetry = Date.distantPast
    var pulseJob: Task<Void,Never>?
    var flushJob: Task<Void,Never>?
    var retryJob: Task<Void,Never>?
    var draftJobs: [Int: Task<Void,Never>] = [:]
    var preparations:[AttachmentPreparation] = []
    var snapshotJob: Task<Void,Never>?
    var saveJob: Task<Void,Error>?
    var draftSyncing = Set<Int>()
    var visible = true
    var previewUntil:ContinuousClock.Instant?
    var typingSentTo = 0

    /// Only the current sidebar summary is eligible, never an earlier history
    /// page. The view does not treat this text as a row, a read or a delivery.
    public var openingPreview:String? {
        guard phase == .ready, active, loading, focus == 0, selected > 0,
              chat.chatID == selected, chat.messages.isEmpty,
              let previewUntil, ContinuousClock().now < previewUntil,
              account.id > 0, session["authenticated"].flag, session["user"].id == account.id,
              state["current_user"].id == account.id,
              let room = chats.first(where:{ $0.id == selected }),
              room.kind != "group" || (room["events_after"].present && room["history_after"].present),
              room["last_message_id"].int > max(0,room["history_after"].int),
              !room["blocked_by_me"].flag, !room["blocked_me"].flag, !room["peer_deleted"].flag,
              let text = room["last_message"].string.nilIfEmpty else { return nil }
        // An upload's server-generated body can be a filename, including a
        // concealed one. Use the same attachment decision as the sidebar.
        if room["last_attachment"].present {
            return String(room.synopsis.prefix(160)).trimmed.nilIfEmpty
        }
        return RichText.preview(text,limit:160).trimmed.nilIfEmpty
    }

    public init(api: TaktAPI, disk: any LocalStorage) { self.api = api; self.disk = disk }
    open func changed() {}
    /// Only the selected draft's body changed. Other clients can keep their normal refresh.
    open func draftChanged(_ chatID:Int) { changed() }
    open func received(_ notification: Notice) {}
    open func incomingCall(_ call: Value) {}
    open func signedOut(revoked: Bool) {}
    open func authenticated() {}
    open func appearanceChanged(_ next:Value) {}
    open func receivedSignal(_ event: Value) {}
    open func accessChanged(_ chatID:Int) {}
    open func messagesDeleted(_ ids:Set<Int>,in chatID:Int) {}
    // A sidebar command can show a group's sheet while another chat is selected.
    open var inspectedGroupID: Int { 0 }
    open func groupChanged(_ id:Int, revoked:Bool) {}

    public func show(_ message: String) {
        savedNotice?.cancel()
        notice = message
        changed()
        savedNotice = Task { [weak self] in
            try? await Task.sleep(nanoseconds:4_000_000_000)
            guard !Task.isCancelled else { return }
            self?.notice = ""
            self?.changed()
        }
    }
    public func handle(_ error: Error) {
        if error is CancellationError || (error as? URLError)?.code == .cancelled || phase == .ended { return }
        if let failure = error as? ServiceError {
            if failure.status == 401 && phase != .login && phase != .boot {
                finish(revoked:true)
                return
            }
            show(failure.detail)
        } else if error is URLError {
            if phase == .ready { phase = .offline }
            show(ui("Нет связи. Такт повторит подключение."))
        } else {
            show(ui("Не удалось завершить действие. Попробуйте ещё раз."))
        }
    }
    func cancelJobs() {
        [savedNotice,typingExpiry,editExpiry,chatLoad,pollJob,pulseJob,receiptJob,flushJob,retryJob,snapshotJob].forEach { $0?.cancel() }
        for preparation in preparations { preparation.task.cancel() }
        preparations.removeAll()
        for job in draftJobs.values { job.cancel() }
        draftJobs = [:]
    }
    public func finish(revoked: Bool) {
        guard phase != .ended else { return }
        epoch += 1
        supportTimings.clear()
        selection += 1
        cancelJobs()
        phase = .ended
        account = .none
        session = .none
        state = .none
        latestSecurity = .none
        selected = 0
        chat = Conversation(0)
        pending = DeliveryState(owner:0)
        deliveryWriteFailed = false
        typing = ""
        notice = ""
        sending.removeAll()
        transfer.removeAll()
        Task { [api] in await api.invalidate() }
        changed()
        signedOut(revoked:revoked)
    }
    public func boot(after signIn:Value? = nil) async throws {
        let token = epoch
        let stored = await api.ownerID
        do {
            let info = try await api.sessionForBoot(after:signIn)
            guard token == epoch else { return }
            if !info["authenticated"].flag {
                if stored > 0 { finish(revoked:true); return }
                session = info
                phase = .login
                changed()
                return
            }
            let user = info["user"]
            let remote = try await api.state()
            let saved = try await disk.read("delivery")
            let queue = try saved.map { try JSONDecoder().decode(DeliveryState.self,from:$0) } ?? DeliveryState(owner:user.id)
            guard queue.owner == user.id, remote["current_user"].id == user.id else { throw ServiceError(ui("Не совпадает владелец данных")) }
            guard token == epoch else { return }
            session = info
            account = user
            pending = queue
            applyState(remote,mergeDrafts:true,verified:true)
            cursor = remote["event_cursor"].int
            phase = .ready
            authenticated()
            changed()
            if let last = try? await disk.read("last-chat"), let key = Int(String(decoding:last,as:UTF8.self)),
               selected == 0, token == epoch, chats.contains(where:{ $0.id == key }) { openChat(key) }
            startLoops()
        } catch let failure as ServiceError where failure.status == 401 && stored > 0 {
            // A session can be revoked between /session and /state.
            if token == epoch { finish(revoked:true) }
        } catch let error as URLError {
            guard signIn == nil, stored > 0, let data = try await disk.read("snapshot"),
                  let cache = try? JSONDecoder().decode(Snapshot.self,from:data), cache.owner == stored,
                  cache.state["current_user"].id == stored, token == epoch else { throw error }
            let queue = try await disk.read("delivery").map { try JSONDecoder().decode(DeliveryState.self,from:$0) }
            guard queue == nil || queue?.owner == stored, token == epoch else { throw error }
            account = cache.state["current_user"]
            pending = queue ?? DeliveryState(owner:stored)
            state = cache.state
            cursor = state["event_cursor"].int
            selected = cache.chat
            chat = Conversation(selected)
            if let cached = chats.first(where:{ $0.id == selected }), cached.sameAdmission(as:cache.page["chat"]) {
                _ = chat.apply(cache.page,at:.latest)
            } else { selected = 0; chat = Conversation(0) }
            phase = .offline
            authenticated()
            changed()
            startLoops()
        }
    }
    func applyState(_ next: Value, mergeDrafts: Bool, verified:Bool = false) {
        guard next["current_user"].id == account.id, account.id > 0 else { return }
        // Only a fresh /state can authorize previews for the next polling interval.
        previewUntil = verified ? ContinuousClock().now.advanced(by:.seconds(20)) : nil
        if state["appearance"] != next["appearance"] { appearanceChanged(next["appearance"]) }
        let previous = current
        let inspected = inspectedGroup
        state = next
        account = next["current_user"]
        for batch in preparations where !chats.contains(where:{ $0.writable && $0.sameAdmission(as:batch.room) }) {
            batch.task.cancel()
        }
        if let old = inspected {
            if let fresh = inspectedGroup, old.sameAdmission(as:fresh) {
                if old["current_role"] != fresh["current_role"] || old.readOnly != fresh.readOnly ||
                    old["member_count"] != fresh["member_count"] || old["pending_requests"] != fresh["pending_requests"] {
                    groupChanged(old.id,revoked:false)
                }
            } else {
                groupChanged(old.id,revoked:true)
            }
        }
        if mergeDrafts {
            let before = pending.drafts
            pending.reconcile(next["drafts"].items,rooms:chats)
            if before != pending.drafts { saveDelivery() }
        }
        if selected > 0 {
            let refreshed = chats.first { $0.id == selected }
            if refreshed.map({ previous.sameAdmission(as:$0) }) != true || (previous.writable && refreshed?.writable == false) {
                let old = selected
                chatLoad?.cancel()
                typingExpiry?.cancel()
                stopTyping()
                selection += 1
                readMarks.removeValue(forKey:old)
                focus = 0
                typing = ""
                selected = 0
                loading = false
                chat = Conversation(0)
                accessChanged(old)
                if refreshed != nil { openChat(old) }
            }
        }
        incomingCall(next["incoming_call"])
        saveSnapshot()
    }
    public func refresh() async throws {
        refreshTicket += 1
        let ticket = refreshTicket, token = epoch, draftVersion = revision
        let latest = try await api.state()
        guard token == epoch, refreshTicket == ticket else { return }
        applyState(latest,mergeDrafts:draftVersion == revision && draftSyncing.isEmpty,verified:true)
        changed()
    }
    public func refreshSecurity() async throws {
        let token = epoch
        let result = try await api.send("account/security")
        guard token == epoch else { return }
        latestSecurity = result
        changed()
    }
    func saveSnapshot() {
        if phase == .ended { return }
        snapshotJob?.cancel()
        snapshotJob = Task { [weak self] in
            try? await Task.sleep(nanoseconds:500_000_000)
            guard let self, account.id > 0, !Task.isCancelled else { return }
            let snapshot = Snapshot(owner:account.id,state:state,conversation:chat)
            if let data = try? JSONEncoder().encode(snapshot) { try? await disk.write(data,to:"snapshot") }
        }
    }
    public func openChat(_ id: Int, focus message: Int = 0) {
        guard account.id > 0, id > 0 else { return }
        // An explicit reopen releases a manual unread mark. Merely receiving
        // the updated count while the conversation is visible must not.
        if chats.contains(where:{ $0.id == id && $0["unread_count"].int > 0 }) { readMarks.removeValue(forKey:id) }
        selection += 1
        let ticket = selection
        chatLoad?.cancel()
        typingExpiry?.cancel()
        typing = ""
        if selected != id {
            stopTyping()
            chat = Conversation(id)
        }
        selected = id
        focus = message
        loading = true
        changed()
        chatLoad = Task { [weak self] in
            guard let self else { return }
            defer {
                if selection == ticket { loading = false; changed() }
            }
            do {
                try await loadPage(at:message > 0 ? .focus(message) : .latest)
                guard selection == ticket else { return }
                try await disk.write(Data(String(id).utf8),to:"last-chat")
            } catch { if ticket == selection { handle(error) } }
        }
    }
    public func loadPage(at position: HistoryPosition, replacing: Bool = false) async throws {
        guard selected > 0 else { return }
        let ticket = selection, id = selected, channel = current
        pageTicket += 1
        let serial = pageTicket
        let timing = supportTimings.begin(.history)
        let data:Value
        do { data = try await api.history(id,at:position) }
        catch {
            // A denied room must not show its previous summary on the next click.
            if ticket == selection, serial == pageTicket { previewUntil = nil }
            throw error
        }
        guard ticket == selection, serial == pageTicket else { return }
        guard channel.sameAdmission(as:current), current.sameAdmission(as:data["chat"]) else {
            previewUntil = nil
            try await refresh()
            return
        }
        var page = replacing ? chat.emptyPage() : chat
        guard page.apply(data,at:position) else { throw ServiceError(ui("Не удалось обновить историю")) }
        chat = page
        supportTimings.finish(timing)
        acceptDelivery(data["messages"].items.filter {
            !$0.mine && !$0.deleted && !$0["delivered_at"].present && !$0["read_at"].present
        }.map(\.id))
        let delivered = pending.seenInHistory(chat.messages)
        for key in delivered where !sending.contains(key) { try await removePending(id:key) }
        saveSnapshot()
        changed()
    }
    public func setChatVisible(_ visible: Bool) { self.visible = visible }
    public func readVisible(through id: Int) async {
        let key = selected
        guard key > 0, id > 0, active, visible, phase == .ready, chat.messages.contains(where:{ $0.id == id }),
              readMarks[key,default:0] < id else { return }
        let previous = readMarks[key,default:0]
        readMarks[key] = id
        do {
            try await api.read(key,through:id)
            if selected == key, chat.lastReadCandidate == id, current["unread_count"].int > 0 { try await refresh() }
        } catch {
            if readMarks[key] == id { readMarks[key] = previous }
            handle(error)
        }
    }
}
