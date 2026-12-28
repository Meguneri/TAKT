import Foundation

public enum NotificationPolicy {
    // A catch-up page should produce one alert, even when its final chats are muted.
    static func latest(_ batch:[(Int,Int,Value)], chats:[Value], account:Int,
                       settings:Value, now:Date = Date()) -> Notice? {
        guard account > 0, case .object = settings else { return nil }
        let rooms = Dictionary(chats.map { ($0.id,$0) },uniquingKeysWith:{ _,last in last })
        for (id,sequence,payload) in batch.reversed() {
            let message = payload["message_id"].int, sender = payload["sender_id"].int
            guard message > 0, sender != account, let room = rooms[id],
                  room.admission.map({ sequence > $0 && message > room["history_after"].int }) ?? true,
                  allow(chat:room,payload:payload,settings:settings,now:now) else { continue }
            return Notice(id:message,chat:id,user:sender,
                          name:payload["sender"].string.nilIfEmpty ?? room.title,
                          text:payload["body"].string.nilIfEmpty ?? ui("Новое сообщение"),mention:payload["mentioned"].flag)
        }
        return nil
    }

    public static func allow(chat: Value, payload: Value, settings: Value, now: Date = Date()) -> Bool {
        let mode = chat["notification_mode"].string.nilIfEmpty ?? (chat.isFeed ? "muted" : "all")
        guard chat.id > 0, !chat["muted"].flag, mode != "muted",
              mode != "mentions" || payload["mentioned"].flag else { return false }
        guard settings["quiet_enabled"].flag else { return true }
        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = TimeZone(identifier:settings["timezone"].string) ?? .current
        let time = String(format:"%02d:%02d",calendar.component(.hour,from:now),calendar.component(.minute,from:now))
        let start = settings["quiet_start"].string
        let end = settings["quiet_end"].string
        if start == end { return false }
        return start < end ? time < start || time >= end : time < start && time >= end
    }
}

extension Workspace {
    var inspectedGroup:Value? {
        let id = inspectedGroupID
        guard id > 0 else { return nil }
        return chats.first { $0.id == id && $0.kind == "group" && !$0.isFeed && !$0.isSaved }
    }

    // Owner transfers and policy edits may leave all /state summary fields unchanged.
    // Invalidate the open sheet before waiting on /state, even if that request fails.
    func reconcileGroupEvents(_ events:[Value],reset:Bool = false) {
        guard let room = inspectedGroup else { return }
        var changed = reset
        for event in events where event.kind == "chat" && event["chat_id"].int == room.id {
            guard event.id > room["events_after"].int else { continue }
            switch event["payload"]["action"].string {
            case "access-revoked":
                groupChanged(room.id,revoked:true)
                return
            case "group-members","group-policy","group-requests": changed = true
            default: break
            }
        }
        if changed { groupChanged(room.id,revoked:false) }
    }

    // A focused history page may have newer messages. Do not jump to the
    // latest page or wait for /state to hide a deletion in that older window.
    func reconcileHistoryEvents(_ events:[Value]) {
        guard account.id > 0, phase != .ended else { return }
        var revoked = Set<Int>(), removed = [Int:Set<Int>]()
        for event in events where event.kind == "chat" {
            let id = event["chat_id"].int, payload = event["payload"]
            let action = payload["action"].string
            guard id > 0, action == "access-revoked" || action == "message-deleted",
                  let room = chats.first(where:{ $0.id == id }), event.id > room["events_after"].int else { continue }
            if action == "access-revoked" { revoked.insert(id) }
            else if payload["message_id"].int > room["history_after"].int {
                removed[id,default:[]].insert(payload["message_id"].int)
            }
        }
        guard !revoked.isEmpty || !removed.isEmpty else { return }
        refreshTicket += 1
        var next = state
        next["chats"] = .list(chats.compactMap { room in
            if revoked.contains(room.id) { return nil }
            if let ids = removed[room.id] { return room.removingPreview(ids) }
            return room
        })
        if state["inbox"].present {
            next["inbox"] = .list(inbox.filter { item in
                let id = item["chat_id"].int
                return !revoked.contains(id) && removed[id]?.contains(item["message_id"].int) != true
            })
        }
        for (id,ids) in removed where !revoked.contains(id) {
            if selected == id && chat.chatID == id { chat.removeMessages(ids) }
            messagesDeleted(ids,in:id)
        }
        if revoked.isEmpty { state = next; saveSnapshot() }
        else {
            for key in ["drafts","calls"] where state[key].present {
                next[key] = .list(state[key].items.filter { !revoked.contains($0["chat_id"].int) })
            }
            applyState(next,mergeDrafts:false)
        }
        changed()
    }

    func startLoops() {
        guard pollJob == nil, account.id > 0, phase != .ended else { return }
        let token = epoch
        pulseJob = Task { [weak self] in
            while !Task.isCancelled {
                if let runtime = self, runtime.epoch == token {
                    if runtime.phase == .ready {
                        await runtime.heartbeat()
                        runtime.flush()
                    }
                } else { return }
                try? await Task.sleep(nanoseconds:20_000_000_000)
            }
        }
        pollJob = Task { [weak self] in
            var wait = 1
            while !Task.isCancelled {
                guard let runtime = self, runtime.epoch == token else { return }
                do {
                    if runtime.phase == .offline {
                        let result = try await runtime.api.send("session")
                        guard runtime.epoch == token else { return }
                        guard result["authenticated"].flag, result["user"].id == runtime.account.id else {
                            runtime.finish(revoked:true)
                            return
                        }
                        runtime.session = result
                        runtime.reconcileGroupEvents([],reset:true)
                        try await runtime.refresh()
                        guard runtime.epoch == token else { return }
                        runtime.phase = .ready
                        runtime.changed()
                        let replace = runtime.cursor < runtime.state["replay_floor"].int
                        let current = runtime.state["event_cursor"].int
                        if runtime.selected > 0 { try await runtime.loadPage(at:.latest,replacing:replace) }
                        guard runtime.epoch == token else { return }
                        if replace { runtime.cursor = current }
                        runtime.flush()
                        await runtime.heartbeat()
                    }
                    try await runtime.syncOnce()
                    wait = 1
                } catch {
                    if Task.isCancelled || runtime.epoch != token { return }
                    if (error as? ServiceError)?.status == 401 {
                        runtime.finish(revoked:true)
                        return
                    }
                    if runtime.phase != .offline { runtime.phase = .offline; runtime.changed() }
                    let delay = max(wait, (error as? ServiceError)?.retryAfter ?? 0)
                    try? await Task.sleep(nanoseconds:UInt64(min(900,delay)) * 1_000_000_000)
                    wait = min(45,wait * 2)
                }
            }
        }
        flush()
    }

    public func setActive(_ value: Bool) {
        guard phase != .ended, active != value else { return }
        active = value
        supportTimings.setForeground(value)
        if !value { previewUntil = nil; stopTyping() }
        else { flush() }
        Task { [weak self] in await self?.heartbeat() }
        changed()
    }
    func heartbeat() async {
        guard phase == .ready else { return }
        do {
            let info = try await api.postPresence(presenceID,active:active)
            if info["login_alert"].present && info["login_alert"] != .bool(false) {
                show(ui("Новый вход в аккаунт. Проверьте активные сеансы."))
            }
        } catch { handle(error) }
    }

    func syncOnce(seconds: Int = 20) async throws {
        let token = epoch, start = cursor
        let explicit = state["receipt"].string == "client-v1"
        let page = try await api.poll(start,seconds:seconds,receipts:explicit)
        guard token == epoch, start == cursor else { return }
        let events = page["events"].items
        let reset = page["resync_required"].flag || page["reset"].flag || page["resync"].flag || page["cursor"].int < start
        if reset || events.contains(where:{ $0.kind == "message" || $0.kind == "chat" }) { previewUntil = nil }
        reconcileGroupEvents(events,reset:reset)
        reconcileHistoryEvents(events)
        if reset {
            try await refresh()
            guard token == epoch else { return }
            let fresh = state["event_cursor"].int
            if selected > 0 { try await loadPage(at:.latest,replacing:true) }
            guard token == epoch else { return }
            cursor = fresh
            return
        }
        var needState = false, needPage = false
        var notices: [(Int,Int,Value)] = []
        for event in events {
            let target = event["chat_id"].int, payload = event["payload"]
            let action = payload["action"].string
            switch event.kind {
            case "typing":
                if target == selected && payload["user_id"].int != account.id {
                    typingExpiry?.cancel()
                    typing = payload["typing"].flag ? payload["name"].string : ""
                    if !typing.isEmpty {
                        typingExpiry = Task { [weak self] in
                            try? await Task.sleep(nanoseconds:5_000_000_000)
                            guard !Task.isCancelled else { return }
                            self?.typing = ""
                            self?.changed()
                        }
                    }
                    changed()
                }
            case "message", "chat", "read", "delivery":
                needState = true
                if target == selected && target > 0 {
                    if event.kind == "message" { typing = "" }
                    needPage = needPage || (chat.newer == nil && !loading)
                }
                if (event.kind == "message" || action == "reaction-notification") &&
                    payload["sender_id"].int != account.id { notices.append((target,event.id,payload)) }
            case "call", "signal", "call-signal":
                receivedSignal(event)
                needState = needState || event.kind == "call"
            default: needState = true
            }
        }
        if needState { try await refresh() }
        guard token == epoch else { return }
        if needPage && selected > 0 && !loading { try await loadPage(at:.latest) }
        guard token == epoch else { return }
        if !notices.isEmpty && !active {
            // Read once per batch. With unknown preferences, suppress the banner.
            if let prefs = try? await api.send("notifications/settings")["settings"], epoch == token && !active,
               let notice = NotificationPolicy.latest(notices,chats:chats,account:account.id,settings:prefs) {
                received(notice)
            }
        }
        guard token == epoch else { return }
        if explicit && page["receipt"].string == "client-v1" {
            let visibleRooms = Dictionary(chats.map { ($0.id,$0) },uniquingKeysWith:{ _,last in last })
            acceptDelivery(events.compactMap { event -> Int? in
                let payload = event["payload"]
                guard event.kind == "message", !payload["requires_history"].flag, let channel = visibleRooms[event["chat_id"].int],
                      channel.admission.map({ event.id > $0 && payload["message_id"].int > channel["history_after"].int }) ?? true,
                      payload["sender_id"].int > 0, payload["sender_id"].int != account.id else { return nil }
                return payload["message_id"].int
            })
        }
        cursor = page["cursor"].int
    }

    func stopTyping() {
        editExpiry?.cancel()
        guard typingSentTo > 0 else { return }
        let target = typingSentTo
        typingSentTo = 0
        lastTyping = .distantPast
        Task { [api] in try? await api.typing(in:target,active:false) }
    }
    func notifyTyping() {
        guard phase == .ready, active, selected > 0, current.writable else { return }
        if Date().timeIntervalSince(lastTyping) >= 2.5 {
            typingSentTo = selected
            lastTyping = Date()
            Task { [api, selected] in try? await api.typing(in:selected,active:true) }
        }
        editExpiry?.cancel()
        editExpiry = Task { [weak self] in
            try? await Task.sleep(nanoseconds:3_500_000_000)
            if !Task.isCancelled { self?.stopTyping() }
        }
    }
}

extension Workspace {
    func acceptDelivery(_ ids: [Int]) {
        guard state["receipt"].string == "client-v1", phase == .ready, account.id > 0 else { return }
        if pending.acknowledgeLater(ids) { saveDelivery() }
        sendReceipts()
    }

    // A failed POST does not make reading or composing dependent on delivery.
    // The durable pending IDs are retried by the existing heartbeat, on resume
    // or after relaunch. A lost response can only repeat an idempotent POST.
    func sendReceipts() {
        guard phase == .ready, receiptJob == nil, state["receipt"].string == "client-v1",
              receiptRetry <= Date(), !pending.nextReceipts.isEmpty else { return }
        let token = epoch
        receiptJob = Task { [weak self] in
            guard let self else { return }
            defer { receiptJob = nil }
            while !Task.isCancelled, phase == .ready, epoch == token {
                let batch = pending.nextReceipts
                if batch.isEmpty { return }
                do {
                    try await waitForWrites()
                    guard token == epoch, !Task.isCancelled else { return }
                    try await api.confirmDelivery(batch)
                    guard token == epoch else { return }
                    pending.delivered(batch)
                    saveDelivery()
                } catch {
                    guard token == epoch else { return }
                    if let reason = error as? ServiceError, reason.status == 401 { finish(revoked:true); return }
                    let delay = max(20, (error as? ServiceError)?.retryAfter ?? 0)
                    receiptRetry = Date().addingTimeInterval(Double(delay))
                    if !(error is ServiceError || error is URLError) { handle(error); saveDelivery() }
                    return
                }
            }
        }
    }
}
