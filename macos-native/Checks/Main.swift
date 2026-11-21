import Foundation
import TaktClient

final class OfflineProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
    override func stopLoading() {}
}

final class LegacyFixture: Vault {
    var values: [String: Data] = [:]
    var reads: [String] = []
    var denied = Set<String>()
    func read(_ key: String) throws -> Data? {
        reads.append(key)
        if denied.contains(key) { throw KeychainAccessError(status: -25293, key: key) }
        return values[key]
    }
    func write(_ data: Data?, key: String) throws { values[key] = data }
}

final class LegacyStateFixture: Vault {
    let underlying: Vault
    let hiddenKey: String
    var writes: [String] = []
    init(_ underlying: Vault, hiddenKey: String) { self.underlying = underlying; self.hiddenKey = hiddenKey }
    func read(_ key: String) throws -> Data? { key == hiddenKey ? nil : try underlying.read(key) }
    func write(_ data: Data?, key: String) throws { writes.append(key); try underlying.write(data, key: key) }
}

@main struct Checks {
    @MainActor static var count = 0
    @MainActor static func check(_ condition: @autoclosure () -> Bool, _ label: String) {
        guard condition() else { fatalError("FAIL: \(label)") }
        count += 1; print("PASS: \(label)")
    }
    @MainActor static func main() async throws {
        let vault = MemoryVault()
        _ = try TaktAPI(vault: vault)
        do { _ = try TaktAPI(origin: URL(string: "http://example.com")!, vault: vault); fatalError("Insecure remote accepted") }
        catch is ClientError {}
        check(true, "secure origin policy")
        let attachmentFixture = Data(#"{"id":1,"chatId":2,"body":"image.png","kind":"image","mine":true,"sender":"test","createdAt":"2026-10-22T08:00:00Z","attachments":[{"id":1,"name":"image.png","contentType":"image/png","size":10,"url":"/api/attachments/1"}]}"#.utf8)
        var attachmentMessage = try JSONDecoder().decode(Message.self, from: attachmentFixture)
        check(attachmentMessage.timelineBody.isEmpty && attachmentMessage.body == "image.png" && attachmentMessage.quote.body == "image.png", "filename appears once without losing copy or quote content")
        attachmentMessage.body = "Подпись к фотографии"
        check(attachmentMessage.timelineBody == "Подпись к фотографии", "real attachment caption remains visible")
        attachmentMessage.attachments = nil; attachmentMessage.body = "image.png"
        check(attachmentMessage.timelineBody == "image.png", "ordinary text matching a filename is never hidden")
        let legacy = LegacyFixture(), storage = MemoryVault()
        legacy.values["session"] = Data("synthetic-session".utf8)
        legacy.values["account:1"] = Data("unsent-draft".utf8)
        for index in 0..<20 { legacy.denied.insert("old-cache-\(index)") }
        let migrated = MigratingCredentialVault(storage: storage, legacy: legacy)
        let session = try migrated.read("session")
        check(session == legacy.values["session"] && legacy.reads == ["session"], "credential migration reads only the requested legacy item")
        legacy.denied.insert("session")
        let reopened = MigratingCredentialVault(storage: storage, legacy: legacy)
        check(tryValue { try reopened.read("session") } == session && legacy.reads == ["session"], "restart reads migrated session without revisiting legacy ACL")
        try reopened.write(nil, key: "session")
        let afterLogout = MigratingCredentialVault(storage: storage, legacy: legacy)
        check(tryValue { try afterLogout.read("session") } == nil && legacy.reads == ["session"] && legacy.values["session"] == session, "durable logout tombstone never resurrects a legacy cookie and keeps old record intact")
        legacy.denied.insert("account:1")
        do { _ = try migrated.read("account:1"); fatalError("Denied draft treated as absent") }
        catch let error as KeychainAccessError { check(error.key == "account:1", "denial identifies exactly the record requiring permission") }
        check(tryValue { try storage.read("credentials-v1:account:1") } == nil && legacy.values["account:1"] == Data("unsent-draft".utf8), "denied draft is neither overwritten nor cached as missing")
        legacy.denied.remove("account:1")
        check(tryValue { try migrated.read("account:1") } == Data("unsent-draft".utf8), "same draft migrates after its own access is restored")
        try storage.write(Data("damaged".utf8), key: "credentials-v1:session")
        let readsBeforeCorruption = legacy.reads.count
        do { _ = try migrated.read("session"); fatalError("Corrupt credential silently restored from obsolete session") }
        catch is DecodingError { check(legacy.reads.count == readsBeforeCorruption, "corrupt migrated record never falls back to an obsolete legacy session") }
        if let index = CommandLine.arguments.firstIndex(of: "--integration"), CommandLine.arguments.indices.contains(index + 1) {
            let origin = URL(string: CommandLine.arguments[index + 1])!
            guard origin.host == "127.0.0.1" else { fatalError("Tests must use the isolated local server") }
            try await integration(origin)
        }
        print("PASS: \(count) Swift client checks")
    }
    static func tryValue(_ body: () throws -> Data?) -> Data? {
        do { return try body() } catch { fatalError("Unexpected fixture error: \(error)") }
    }
    @MainActor static func integration(_ origin: URL) async throws {
        let vault = MigratingCredentialVault(storage: MemoryVault(), legacy: MemoryVault()); let api = try TaktAPI(origin: origin, vault: vault)
        let files = MemoryVault()
        let model = ClientModel(api: api, vault: vault, mediaVault: files)
        await model.login(username: "swift_alice", password: "wrong")
        check(model.user == nil && model.error != nil, "invalid login stays on login screen")
        await model.login(username: "swift_alice", password: "Fixture-pass-2026!")
        check(model.user?.username == "swift_alice", "real login, session cookie and CSRF")
        model.stop()
        guard let chat = model.chats.first(where: { $0.title == "swift_boris" }), let other = model.chats.first(where: { $0.title == "swift_carol" }) else { fatalError("Test chats missing: \(model.error ?? "no error")") }
        model.filter = "nothing"; model.groupsOnly = true
        check(model.favorite?.saved == true && model.visibleChats.isEmpty, "favorites remain available under filters")
        model.filter = ""; model.groupsOnly = false
        await model.select(chat.id)
        check(model.histories[chat.id]?.count == 100 && model.before[chat.id] != nil, "bounded history page and previous cursor")
        model.atBottom = false; let revision = model.scrollRevision
        await model.loadHistory(chat.id, older: true)
        check(model.histories[chat.id]?.count == 130 && model.before[chat.id] == nil && model.scrollRevision == revision, "older page merges without forced scrolling")
        model.setDraft("Черновик Борису", in: chat.id); await model.select(other.id)
        model.setDraft("Черновик другому человеку", in: other.id); await model.select(chat.id)
        check(model.draft(chat.id).text == "Черновик Борису" && model.draft(other.id).text == "Черновик другому человеку", "independent drafts survive chat switches")
        model.setDraft("Поздний ввод", in: other.id)
        check(model.draft(chat.id).text == "Черновик Борису", "late editor binding cannot write to another chat")
        model.searchQuery = "уникальная елочка"; model.showSearch = true; await model.search()
        check(model.searchResults.count == 1 && model.searchResults.first?.chatId == chat.id, "server search covers old history and normalizes ё")
        let quote = model.searchResults[0]
        await model.reveal(quote)
        check(model.scrollTarget == quote.id && model.showSearch == false, "search result opens its source")
        check(model.after[chat.id] != nil && (model.histories[chat.id]?.count ?? 0) <= 61, "search source is a contiguous history window")
        await model.loadHistory(chat.id, newer: true)
        check(model.after[chat.id] == nil && (model.histories[chat.id]?.count ?? 0) >= 100, "forward pagination reconnects the source to recent history")
        model.setReply(quote.quote, in: chat.id); model.setDraft("Ответ с полной цитатой", in: chat.id)
        await model.send(in: chat.id)
        check(model.local.pending.isEmpty && model.draft(chat.id).text.isEmpty && model.histories[chat.id]?.last?.reply?.body == quote.body, "server-confirmed send retains full quote and clears only sent draft")
        let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["drop_send": true])
        model.setDraft("unique-retry-message", in: chat.id); await model.send(in: chat.id)
        check(model.local.pending.count == 1 && model.draft(chat.id).text.isEmpty, "uncertain send remains in outbox, never reappears in composer")
        let pending = model.local.pending[0]
        model.setDraft("Новое сообщение пока нет подтверждения", in: chat.id)
        await model.retry(pending.id)
        let history: HistoryResponse = try await api.request("/api/chats/\(chat.id)/messages")
        check(history.messages.filter { $0.clientId == pending.id }.count == 1 && model.local.pending.isEmpty, "retry after lost response is idempotent")
        check(model.draft(chat.id).text == "Новое сообщение пока нет подтверждения", "retry does not overwrite fresh input")
        let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["delay_send": true])
        model.setDraft("delayed-send-message", in: chat.id)
        let delayed = Task { await model.send(in: chat.id) }
        try await Task.sleep(nanoseconds: 150_000_000)
        await model.select(other.id); model.setDraft("Остаться в другом чате", in: other.id)
        await delayed.value
        check(model.selectedId == other.id && model.draft(other.id).text == "Остаться в другом чате", "late acknowledgement does not switch chat or overwrite its draft")
        check(model.histories[chat.id]?.last?.body == "delayed-send-message", "late acknowledgement is assigned to the original chat")
        let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["delay_history": true])
        let staleHistory = Task { await model.loadHistory(chat.id) }
        try await Task.sleep(nanoseconds: 150_000_000)
        model.setDraft("newer-than-history", in: chat.id); await model.send(in: chat.id); await staleHistory.value
        check(model.histories[chat.id]?.last?.body == "newer-than-history", "stale history cannot erase an acknowledged send")
        let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["drop_send": true])
        model.setDraft("ordered-first", in: chat.id); await model.send(in: chat.id)
        model.setDraft("ordered-second", in: chat.id); await model.send(in: chat.id)
        check(model.local.pending.filter { $0.chatId == chat.id }.count == 2, "later send waits behind uncertain earlier send")
        if let first = model.local.pending.first { await model.retry(first.id) }
        for _ in 0..<30 { if model.local.pending.isEmpty { break }; try await Task.sleep(nanoseconds: 50_000_000) }
        let ordered: HistoryResponse = try await api.request("/api/chats/\(chat.id)/messages")
        let sent = ordered.messages.filter { $0.body.hasPrefix("ordered-") }
        check(sent.map(\.body) == ["ordered-first", "ordered-second"] && model.local.pending.isEmpty, "per-chat outbox preserves order after retry")
        let _: OKResponse = try await api.request("/api/test/message-event", method: "POST", body: ["id": quote.id, "action": "message-edited"])
        await model.synchronizeEvents()
        check(model.histories[chat.id]?.first(where: { $0.id == quote.id })?.body == "Изменённая старая история", "events refresh edits outside newest history page")
        let _: OKResponse = try await api.request("/api/test/message-event", method: "POST", body: ["id": quote.id, "action": "message-deleted"])
        await model.synchronizeEvents()
        check(model.histories[chat.id]?.contains(where: { $0.id == quote.id }) == false, "events remove deleted messages outside newest history page")
        let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["drop_send": true])
        model.setDraft("persistent-outbox", in: chat.id); await model.send(in: chat.id); model.flush(); model.stop()
        let restoredAPI = try TaktAPI(origin: origin, vault: vault)
        let restored = ClientModel(api: restoredAPI, vault: vault, mediaVault: files); await restored.restoreSession(); restored.stop()
        check(restored.user?.id == model.user?.id && restored.user != nil, "stored cookie restores authenticated session")
        check(restored.draft(other.id).text == "Остаться в другом чате", "drafts survive client restart")
        // The initial history may already reconcile the uncertain outbox entry.
        for item in restored.local.pending { await restored.retry(item.id) }
        let confirmed: HistoryResponse = try await restoredAPI.request("/api/chats/\(chat.id)/messages")
        check(confirmed.messages.filter { $0.body == "persistent-outbox" }.count == 1, "outbox survives restart without duplicate publication")
        await restored.select(chat.id); restored.atBottom = false
        await restored.markVisibleRead()
        let notRead: HistoryResponse = try await restoredAPI.request("/api/chats/\(chat.id)/messages", query: ["limit": "500"])
        check(notRead.messages.first(where: { !$0.mine })?.readAt == nil, "history fetch and background reading do not mark unseen messages read")
        restored.atBottom = true; restored.active = true; await restored.markVisibleRead()
        let read: HistoryResponse = try await restoredAPI.request("/api/chats/\(chat.id)/messages", query: ["limit": "500"])
        check(read.messages.first(where: { !$0.mine })?.readAt != nil, "visible foreground conversation marks only loaded range read")
        try await featureChecks(restored, api: restoredAPI, chat: chat, other: other)
        await restored.logout()
        check(restored.user == nil && restored.histories.isEmpty && restored.local.drafts.isEmpty, "logout clears visible account state")
        await restored.login(username: "swift_boris", password: "Fixture-pass-2026!"); restored.stop()
        check(restored.user?.username == "swift_boris" && restored.local.drafts.isEmpty && restored.local.pending.isEmpty, "account switch isolates drafts and outbox")
        await restored.logout(); model.stop()
        try await accountChecks(origin)
        try await callProtocolChecks(origin)
    }
    @MainActor static func accountChecks(_ origin: URL) async throws {
        let vault = MemoryVault(); let api = try TaktAPI(origin: origin, vault: vault)
        let model = ClientModel(api: api, vault: vault)
        await model.register(username: "swift_delta", displayName: "Swift Delta", password: "Fixture-pass-2026!"); model.stop()
        check(model.user?.username == "swift_delta", "native registration establishes real session")
        let _: ProfileResponse = try await api.request("/api/profile", method: "PATCH", body: ["display_name": "Новое имя", "bio": "Проверка профиля"])
        await model.refreshChats()
        check(model.user?.displayName == "Новое имя" && model.user?.bio == "Проверка профиля", "profile changes appear in account state")
        struct Recovery: Decodable { var recoveryCode: String }
        let recovery: Recovery = try await api.request("/api/account/recovery-code", method: "POST", body: ["current_password": "Fixture-pass-2026!"])
        await model.logout()
        await model.recover(username: "swift_delta", code: recovery.recoveryCode, password: "New-fixture-pass-2026!"); model.stop()
        check(model.user?.username == "swift_delta", "recovery code restores access with new password")
        do { try await model.deleteAccount(password: "New-fixture-pass-2026!", confirmation: "wrong"); fatalError("Deletion without exact username") } catch ClientError.http(400, _) { check(model.user != nil, "account deletion requires exact confirmation") }
        try await model.deleteAccount(password: "New-fixture-pass-2026!", confirmation: "swift_delta")
        check(model.user == nil && model.histories.isEmpty, "confirmed account deletion retires visible session")
    }
    @MainActor static func callProtocolChecks(_ origin: URL) async throws {
        let aliceVault = MemoryVault(), bobVault = MemoryVault()
        let aliceAPI = try TaktAPI(origin: origin, vault: aliceVault), bobAPI = try TaktAPI(origin: origin, vault: bobVault)
        let alice = ClientModel(api: aliceAPI, vault: aliceVault), bob = ClientModel(api: bobAPI, vault: bobVault)
        await alice.login(username: "swift_alice", password: "Fixture-pass-2026!"); alice.stop()
        await bob.login(username: "swift_boris", password: "Fixture-pass-2026!"); bob.stop()
        let chat = alice.chats.first(where: { $0.title == "swift_boris" })!
        struct Response: Decodable { var call: CallRecord }
        let outgoing: Response = try await aliceAPI.request("/api/chats/\(chat.id)/calls", method: "POST", body: ["mode": "audio"])
        let incoming: StateResponse = try await bobAPI.request("/api/state")
        check(incoming.incomingCall?.id == outgoing.call.id, "call signaling announces incoming call to second fixture account")
        let _: OKResponse = try await aliceAPI.request("/api/calls/\(outgoing.call.id)/signals", method: "POST", body: ["type": "offer", "description": ["type": "offer", "sdp": "fixture-only-no-media"]])
        let data = try await bobAPI.data("/api/calls/\(outgoing.call.id)/signals", query: ["after": "0"])
        let object = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let signals = object["signals"] as! [[String: Any]]
        check((signals.first?["payload"] as? [String: Any])?["type"] as? String == "offer", "Swift signaling transport retains WebRTC payload shape")
        let _: OKResponse = try await bobAPI.request("/api/calls/\(outgoing.call.id)", method: "PATCH", body: ["status": "active"])
        let active: Response = try await aliceAPI.request("/api/calls/\(outgoing.call.id)")
        check(active.call.status == "active", "call acceptance reaches caller")
        let _: OKResponse = try await bobAPI.request("/api/calls/\(outgoing.call.id)", method: "PATCH", body: ["status": "ended"])
        do { let _: OKResponse = try await aliceAPI.request("/api/calls/\(outgoing.call.id)", method: "PATCH", body: ["status": "active"]); fatalError("Ended call resurrected") }
        catch ClientError.http(409, _) { check(true, "late call acceptance cannot resurrect ended call") }
        await alice.logout(); await bob.logout()
    }

    @MainActor static func featureChecks(_ model: ClientModel, api: TaktAPI, chat: Chat, other: Chat) async throws {
        await model.select(chat.id)
        model.setDraft("actions-fixture", in: chat.id); await model.send(in: chat.id)
        let message = model.histories[chat.id]!.last!
        model.setDraft("Не терять при редактировании", in: chat.id)
        try await model.edit(message, text: "actions-edited")
        check(model.histories[chat.id]?.last?.body == "actions-edited" && model.draft(chat.id).text == "Не терять при редактировании", "editing preserves compose draft")
        await model.react(message, emoji: "❤️")
        check(model.histories[chat.id]?.last?.reactions?.first?.mine == true, "reaction is confirmed by server")
        await model.react(message, emoji: "❤️")
        check(model.histories[chat.id]?.last?.reactions?.isEmpty == true, "reaction toggles idempotent desired state")
        await model.pin(message, active: true); try await model.loadPins(chat.id)
        check(model.pins[chat.id]?.contains(where: { $0.id == message.id }) == true, "pinned messages use live server storage")
        await model.pin(message, active: false)
        check(model.pins[chat.id]?.isEmpty == true, "unpin retains original message")
        await model.forward(message, to: other.id)
        let forwarded: HistoryResponse = try await api.request("/api/chats/\(other.id)/messages")
        check(forwarded.messages.last?.forward != nil && forwarded.messages.last?.body == "actions-edited", "forward retains source attribution and current body")
        try await model.postpone(message, until: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600)), note: "Заметка")
        check(model.inbox.contains(where: { $0.messageId == message.id }), "return-later item retains source link")
        if let item = model.inbox.first(where: { $0.messageId == message.id }) { try await model.updateInbox(item, status: "done", note: "Заметка") }
        try await model.saveAppearance(theme: "cosmos", messageColor: "teal")
        check(model.appearance?.theme == "cosmos" && model.appearance?.messageColor == "teal", "theme and bubble color round-trip to server")
        try await model.delete(message)
        check(model.histories[chat.id]?.contains(where: { $0.id == message.id }) == false && model.draft(chat.id).text == "Не терять при редактировании", "delete updates history without changing draft")
        try await model.createGroup(title: "Swift fixture group", usernames: ["swift_boris"])
        check(model.selected?.kind == "group" && model.selected?.title == "Swift fixture group", "group creation selects real group")
        let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["delay_draft": true])
        model.setDraft("Старый синхронизируемый черновик", in: chat.id)
        let sync = Task { await model.synchronizeDrafts() }
        try await Task.sleep(nanoseconds: 150_000_000)
        model.setDraft("Новый текст во время синхронизации", in: chat.id)
        await sync.value; await model.synchronizeDrafts()
        let state: StateResponse = try await api.request("/api/state")
        check(state.drafts?.first(where: { $0.chatId == chat.id })?.body == "Новый текст во время синхронизации", "late draft PUT cannot overwrite newer local input")
        let _: OKResponse = try await api.request("/api/chats/\(chat.id)/draft", method: "PUT", body: ["body": "Черновик с другого устройства"])
        await model.refreshChats()
        check(model.draft(chat.id).text == "Черновик с другого устройства", "clean local draft receives remote device change")
        let sticker = ProviderMedia(provider: "takt", providerId: "hots-murky", kind: "sticker", url: "/api/packs/hots/stickers-v1.svg#murky", title: "Мурчаль")
        await model.sendMedia(sticker, to: chat.id)
        check(model.histories[chat.id]?.last?.media?.providerId == "hots-murky" && model.draft(chat.id).text == "Черновик с другого устройства", "sticker uses real protocol without consuming text draft")
        await albumChecks(origin: api.origin)
        await model.select(chat.id); model.searchQuery = ""; model.searchKind = "files"; await model.search()
        check(!model.searchResults.isEmpty && model.searchResults.allSatisfy { $0.attachments?.isEmpty == false }, "message search filters files across full server history")
        model.searchKind = "all"; model.searchSender = "swift_boris"; model.searchQuery = "Старая история"; await model.search()
        check(!model.searchResults.isEmpty && model.searchResults.allSatisfy { !$0.mine }, "message search combines sender and text filters")
    }

    @MainActor static func albumChecks(origin: URL) async {
        do {
            let keys = MemoryVault()
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("takt-swift-vault-" + UUID().uuidString)
            let media = try EncryptedFileVault(root: root, keyVault: keys)
            let payload = Data("private-local-copy".utf8)
            try media.write(payload, key: "fixture-file")
            let disk = try Data(contentsOf: FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)[0])
            let reopened = try EncryptedFileVault(root: root, keyVault: keys)
            let recovered = try reopened.read("fixture-file")
            check(recovered == payload && disk.range(of: payload) == nil, "file vault survives restart with encrypted bytes on disk")
            let api = try TaktAPI(origin: origin, vault: keys)
            let model = ClientModel(api: api, vault: keys, mediaVault: media)
            await model.login(username: "swift_alice", password: "Fixture-pass-2026!"); model.stop()
            let chat = model.chats.first(where: { $0.title == "swift_boris" })!
            await model.select(chat.id); model.setDraft("partial-album-fixture", in: chat.id)
            try model.stageFile(data: Data("file-one".utf8), name: "first.txt", contentType: "text/plain", in: chat.id)
            try model.stageFile(data: Data("file-two".utf8), name: "second.txt", contentType: "text/plain", in: chat.id)
            let _: OKResponse = try await api.request("/api/test/control", method: "POST", body: ["fail_second_file": true])
            await model.send(in: chat.id)
            check(model.local.pending.count == 1 && model.draft(chat.id).files == nil, "partial album remains queued while composer clears once")
            await model.loadHistory(chat.id)
            check(model.local.pending.count == 1, "first published attachment cannot acknowledge incomplete album")
            model.stop()
            let restoredAPI = try TaktAPI(origin: origin, vault: keys)
            let restored = ClientModel(api: restoredAPI, vault: keys, mediaVault: reopened)
            await restored.restoreSession(); restored.stop()
            for item in restored.local.pending { await restored.retry(item.id) }
            let history: HistoryResponse = try await restoredAPI.request("/api/chats/\(chat.id)/messages")
            let albums = history.messages.filter { $0.body == "partial-album-fixture" }
            check(albums.count == 1 && albums[0].attachments?.count == 2 && restored.local.pending.isEmpty, "restart resumes album with neither duplicates nor lost files")
            let data = try await restoredAPI.download(albums[0].attachments![1])
            check(data == Data("file-two".utf8), "original attachment download preserves exact bytes")
            restored.stop()
            let configuration = URLSessionConfiguration.ephemeral; configuration.protocolClasses = [OfflineProtocol.self]
            let offlineAPI = try TaktAPI(origin: origin, vault: keys, configuration: configuration)
            let offline = ClientModel(api: offlineAPI, vault: keys, mediaVault: reopened)
            await offline.restoreSession(); offline.stop()
            check(offline.user?.username == "swift_alice" && offline.offlineSince != nil && offline.histories[chat.id]?.contains(where: { $0.body == "partial-album-fixture" }) == true, "offline restart opens encrypted history without claiming a live session")
            let legacy = LegacyFixture()
            let accountKey = "account:\(origin.absoluteString):\(restored.user!.id)"
            for key in ["device-id", "session:\(origin.absoluteString)", "offline-account:\(origin.absoluteString)"] { legacy.values[key] = try keys.read(key) }
            legacy.values[accountKey] = try reopened.read(accountKey + ":state")
            legacy.denied.insert(accountKey)
            let protectedMedia = LegacyStateFixture(reopened, hiddenKey: accountKey + ":state")
            let protectedAPI = try TaktAPI(origin: origin, vault: legacy, configuration: configuration)
            let protectedModel = ClientModel(api: protectedAPI, vault: legacy, mediaVault: protectedMedia)
            protectedModel.authorizeStorageItem = { _ in fatalError("Background recovery must not authorize") }
            await protectedModel.restoreSession(); protectedModel.stop()
            check(protectedModel.user == nil && protectedModel.storageAccessError?.key == accountKey && protectedMedia.writes.isEmpty, "offline denied draft stays protected; no partial account or empty autosave")
            legacy.denied.remove(accountKey)
            await protectedModel.retryStorageAccess(authorize: false)
            check(protectedModel.user?.id == restored.user?.id && (try? JSONEncoder().encode(protectedModel.local)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? NSDictionary } == (try? JSONEncoder().encode(restored.local)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? NSDictionary } && protectedModel.storageAccessError == nil, "offline legacy draft recovery restores state without automatic permission requests")
            protectedModel.stop()
            await offline.logout()
            check(offline.user == nil && offline.histories.isEmpty, "local sign-out works offline without claiming server revocation")
        } catch { fatalError("Album checks: \(error)") }
    }
}
