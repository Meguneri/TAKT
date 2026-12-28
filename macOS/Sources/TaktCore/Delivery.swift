import Foundation

struct AttachmentPreparation {
    let id:UUID
    let room:Value
    let task:Task<Void,Error>
    var remaining:Int
}

extension Workspace {
    // Every draft revision and outbox entry goes through the same ordering
    // point. Never begin a network send until the exact client ID is durable.
    @discardableResult
    func saveDelivery() -> Task<Void,Error> {
        revision += 1
        let value = pending, previous = saveJob, ticket = revision, token = generation
        let task = Task<Void,Error>.detached(priority:.utility) { [weak self,disk] in
            _ = try? await previous?.value
            do {
                let bytes = try JSONEncoder().encode(value)
                try await disk.write(bytes,to:"delivery")
                await self?.writeFinished(ticket,token:token,owner:value.owner,failed:false)
            } catch {
                await self?.writeFinished(ticket,token:token,owner:value.owner,failed:true)
                throw error
            }
        }
        saveJob = task
        return task
    }
    private func writeFinished(_ ticket:Int,token:Int,owner:Int,failed:Bool) {
        guard ticket == revision, token == generation, phase != .ended, owner == account.id,
              owner > 0, deliveryWriteFailed != failed else { return }
        deliveryWriteFailed = failed
        changed()
    }
    public func waitForWrites() async throws { try await saveJob?.value }

    /// Explicit save/leave actions may retry the latest failed disk write once.
    /// Never restart the sender or alter queue errors and network retry dates.
    public func saveForUserAction() async throws {
        let owner = account.id, token = generation
        var retried = false
        while owner > 0, owner == pending.owner, owner == account.id, token == generation, phase != .ended {
            // A picker may still be reading or compressing files before its
            // first disk write. Include all chats in a quit or profile switch.
            if let batch = preparations.first {
                do { try await batch.task.value } catch is CancellationError {}
                continue
            }
            let ticket = revision
            let result = await saveJob?.result
            guard token == generation, owner == account.id, owner == pending.owner, phase != .ended else { break }
            // A new edit can arrive while the disk is writing. Wait for its
            // newer snapshot instead of retrying the previous one.
            guard ticket == revision, preparations.isEmpty else { continue }
            if case .failure? = result {
                guard !retried else {
                    throw ServiceError(ui("Черновик пока не сохранён. Проверьте место на диске."),code:"DELIVERY_NOT_SAVED")
                }
                retried = true
                saveDelivery()
                continue
            }
            return
        }
        throw CancellationError()
    }
    public func updateDraft(_ value: Draft, files: [LocalUpload]? = nil, announce: Bool = false) {
        let room = current
        guard room.id == selected else { return }
        editDraft(in:room,value,files:files,announce:announce)
    }
    private func editDraft(in room:Value,_ value:Draft,files:[LocalUpload]?,announce:Bool = false) {
        let key = room.id
        guard key > 0, room.writable, account.id > 0 else { return }
        let old = draft(in:room)
        var new = LocalDraft(value,files:files ?? old.files)
        new.admission = room.admission
        guard new.visible(in:room) else { return }
        guard new.text != old.text || new.files != old.files else { return }
        pending.edit(chat:key,draft:new)
        saveDelivery()
        if key == selected, files == nil, new.text.replyingTo == old.text.replyingTo,
           new.text.excerpt == old.text.excerpt {
            draftChanged(key)
        } else { changed() }
        if announce {
            if value.body.trimmed.isEmpty { stopTyping() }
            else { notifyTyping() }
        }
        scheduleDraft(key)
    }
    func scheduleDraft(_ key: Int) {
        draftJobs[key]?.cancel()
        draftJobs[key] = Task { [weak self] in
            try? await Task.sleep(nanoseconds:600_000_000)
            guard let self, !Task.isCancelled else { return }
            draftJobs[key] = nil
            await syncDraft(key)
        }
    }
    func syncDraft(_ key: Int) async {
        guard phase == .ready, let initial = pending.drafts[key], initial.dirty, maySyncDraft(key,initial),
              draftSyncing.insert(key).inserted else { return }
        defer {
            draftSyncing.remove(key)
            if initial.revision != pending.drafts[key]?.revision, pending.drafts[key]?.dirty == true { scheduleDraft(key) }
        }
        do {
            try await waitForWrites()
            guard phase == .ready, maySyncDraft(key,initial), pending.drafts[key]?.revision == initial.revision else { return }
            try await api.draft(key,initial.text,admission:initial.admission)
            guard phase != .ended else { return }
            pending.completeDraft(chat:key,revision:initial.revision)
            saveDelivery()
        } catch { handle(error) }
    }
    public var preparingAttachments:Bool {
        preparations.contains { !$0.task.isCancelled && $0.room.sameAdmission(as:current) }
    }
    public func cancelPreparation() {
        for batch in preparations where batch.room.sameAdmission(as:current) { batch.task.cancel() }
        changed()
    }

    // Reserve a whole selection before returning to the event loop. Later
    // drops in this chat follow it, but other composers remain independent.
    @discardableResult
    public func prepareAttachments(count:Int,_ load:@escaping @MainActor (Int) async throws -> (LocalUpload,Data)) -> Task<Void,Error>? {
        let room = current, token = generation, owner = account.id
        guard selected > 0, room.id == selected, room.writable, owner > 0, owner == pending.owner else { return nil }
        let previous = preparations.filter { !$0.task.isCancelled && $0.room.sameAdmission(as:room) }
        let reserved = previous.reduce(0) { $0 + $1.remaining }
        guard count > 0, count <= 20 - composer.files.count - reserved else {
            show(ui("До 20 файлов в одном сообщении"))
            return nil
        }
        let id = UUID(), last = previous.last?.task
        let task = Task<Void,Error> { [weak self] in
            _ = await last?.result
            guard let self else { throw CancellationError() }
            defer {
                preparations.removeAll { $0.id == id }
                if generation == token { changed() }
            }
            @MainActor func permitted() -> Bool {
                !Task.isCancelled && self.generation == token && self.account.id == owner && self.pending.owner == owner
                    && self.chats.contains { $0.writable && $0.sameAdmission(as:room) }
            }
            do {
                for index in 0..<count {
                    guard permitted() else { throw CancellationError() }
                    let (file,bytes) = try await load(index)
                    guard permitted() else { throw CancellationError() }
                    guard !bytes.isEmpty, bytes.count <= 100 * 1024 * 1024, draft(in:room).files.count < 20 else {
                        throw ServiceError(ui("Можно прикрепить до 20 файлов по 100 МБ"))
                    }
                    let key = "blob-" + file.id
                    try await disk.write(bytes,to:key)
                    guard permitted(), !file.voice || selected == room.id, draft(in:room).files.count < 20,
                          let position = preparations.firstIndex(where:{ $0.id == id }) else {
                        try? await disk.write(nil,to:key)
                        throw CancellationError()
                    }
                    let latest = draft(in:room)
                    preparations[position].remaining -= 1
                    editDraft(in:room,latest.text,files:latest.files + [file])
                    // Stop before reading another file if this snapshot failed.
                    // For the last one, keep the normal draft error and let the
                    // caller's saveForUserAction retry the latest revision.
                    if index+1 < count { try await waitForWrites() }
                    else { _ = await saveJob?.result }
                }
            } catch {
                guard permitted() else { throw CancellationError() }
                handle(error)
                throw error
            }
        }
        preparations.append(AttachmentPreparation(id:id,room:room,task:task,remaining:count))
        changed()
        return task
    }
    public func stage(_ file:LocalUpload,bytes:Data,for chatID:Int) async throws {
        guard selected == chatID, let task = prepareAttachments(count:1,{ _ in (file,bytes) }) else { throw CancellationError() }
        try await task.value
        try await waitForWrites()
    }
    public func unstage(_ file: LocalUpload) async throws {
        guard composer.files.contains(where: { $0.id == file.id }) else { return }
        updateDraft(composer.text,files:composer.files.filter { $0.id != file.id })
        try await waitForWrites()
        try? await disk.write(nil,to:"blob-" + file.id)
    }
    public func enqueue(_ item: Outgoing, draftRevision: String? = nil) throws {
        guard phase == .ready || phase == .offline, account.id > 0,
              let destination = chats.first(where: { $0.id == item.chat }), destination.writable else {
            throw ServiceError(ui("Этот диалог недоступен для отправки"))
        }
        let scoped = item.bound(to:destination)
        guard scoped.visible(in:destination), item.admission == nil || item.admission == scoped.admission else {
            throw ServiceError(ui("Доступ к группе изменился"))
        }
        try pending.enqueue(scoped,clearing:draftRevision)
        saveDelivery()
        if draftRevision != nil { stopTyping(); scheduleDraft(item.chat) }
        changed()
        flush()
    }
    public func sendComposer() {
        guard !preparingAttachments else { show(ui("Подготовка вложений…")); return }
        guard !deliveryWriteFailed else {
            show(ui("Черновик пока не сохранён. Проверьте место на диске."))
            return
        }
        let initial = composer
        do {
            let item = Outgoing(owner:account.id,chat:selected,draft:initial.text,uploads:initial.files)
            try enqueue(item,draftRevision:initial.revision)
        } catch { handle(error) }
    }
    public func retryPending(_ id: String) {
        pending.retry(id:id)
        saveDelivery()
        changed()
        flush()
    }
    public func removePending(id: String) async throws {
        guard !sending.contains(id), let item = pending.items.first(where: { $0.id == id }) else { return }
        pending.remove(id:id)
        changed()
        try await saveDelivery().value
        for file in item.uploads { try? await disk.write(nil,to:"blob-" + file.id) }
    }
    public func flush() {
        sendReceipts()
        guard phase == .ready, flushJob == nil else { return }
        retryJob?.cancel()
        for (key, draft) in pending.drafts where draft.dirty && maySyncDraft(key,draft) && draftJobs[key] == nil && !draftSyncing.contains(key) {
            scheduleDraft(key)
        }
        guard !pending.items.isEmpty else { return }
        flushJob = Task { [weak self] in
            guard let self else { return }
            defer {
                flushJob = nil
                if phase == .ready, let next = pending.items.filter({$0.error == nil && self.maySend($0)}).compactMap(\.nextAttempt).min() {
                    let delay = min(600,max(1,next.timeIntervalSinceNow))
                    retryJob = Task { [weak self] in
                        try? await Task.sleep(nanoseconds:UInt64(delay * 1_000_000_000))
                        if !Task.isCancelled { self?.flush() }
                    }
                }
            }
            while phase == .ready && !Task.isCancelled, let item = pending.ready(allowed:maySend).first {
                sending.insert(item.id)
                changed()
                do {
                    try await waitForWrites()
                    guard maySend(item) else { throw CancellationError() }
                    let timing = supportTimings.begin(.acknowledgement)
                    let message = try await api.sendMessage(item,load:{ [disk] file in
                        guard let bytes = try await disk.read("blob-" + file.id) else {
                            throw ServiceError(ui("Не удалось открыть вложение"))
                        }
                        return bytes
                    },progress:{ [weak self] n,total in
                        await self?.markProgress(item.id,n * 100 / total)
                    })
                    guard item.owner == account.id, !Task.isCancelled else { return }
                    supportTimings.finish(timing)
                    if selected == item.chat && item.visible(in:current) { chat.replace(message) }
                    sending.remove(item.id)
                    transfer[item.id] = nil
                    try await removePending(id:item.id)
                    saveSnapshot()
                    if pending.ready(allowed:maySend).isEmpty { try await refresh() }
                } catch {
                    sending.remove(item.id)
                    transfer[item.id] = nil
                    guard item.owner == account.id, !Task.isCancelled else { return }
                    if (error as? ServiceError)?.code == "CHAT_MEMBERSHIP_CHANGED" { try? await refresh() }
                    pending.fail(id:item.id,error)
                    saveDelivery()
                    handle(error)
                    changed()
                }
            }
        }
    }
    func markProgress(_ key: String, _ value: Int) {
        guard sending.contains(key) else { return }
        transfer[key] = value
        changed()
    }
}
