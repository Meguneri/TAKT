#if PRIVATE_REVIEW
import Foundation

@MainActor open class PrivateSession {
    public enum Screen { case locked, index, create, connect, chat, members, invite, backup, restore, copy, history }
    public private(set) var screen:Screen = .locked
    public private(set) var generation = UUID()
    public private(set) var room:Value = .none
    public private(set) var index:Value = .none
    public private(set) var history:Value = .none
    public private(set) var prompt = ""
    public private(set) var network = ""
    public private(set) var pending = false
    public private(set) var syncing = false
    public private(set) var text = ""
    public private(set) var quote:Value = .none
    public private(set) var editing:Value = .none
    public private(set) var upload:Value = .none
    public var me:Value { index["device"] }
    public var personal:[Value] {
        index["rooms"].items.filter { $0["personal"].flag && $0["verified"].flag && !$0["removed"].flag && !$0["waiting"].flag }
    }

    private var serial = 0
    private var draft = ""
    private var changes:Task<Void,Never>?
    private var idle:Task<Void,Never>?
    private var poll:Task<Void,Never>?
    private var secondary:Task<Void,Never>?
    private var connection:PrivateClient?
    private var response = 0
    private var save:Task<Int,Error>?

    public init() {}
    open func changed() {}
    deinit { idle?.cancel(); changes?.cancel(); poll?.cancel(); secondary?.cancel(); connection?.close() }

    private func startClock() {
        idle?.cancel()
        idle = Task { [weak self] in
            do { try await Task.sleep(nanoseconds:300_000_000_000) } catch { return }
            self?.lock()
        }
    }

    private func resetRoom() {
        secondary?.cancel()
        poll?.cancel()
        changes?.cancel()
        save?.cancel()
        save = nil
        room = .none
        quote = .none
        editing = .none
        upload = .none
        text = ""
        draft = ""
        serial = 0
        syncing = false
        response += 1
        network = ""
    }
    public func lock() {
        changed()
        idle?.cancel()
        connection?.close()
        connection = nil
        generation = UUID()
        resetRoom()
        screen = .locked
        index = .none
        history = .none
        pending = false
        prompt = ""
    }
    public func tell(_ message:String) { changed(); prompt = message }

    private func handle(_ error:Error) {
        if error is CancellationError { return }
        guard let failure = error as? ServiceError else {
            tell(ui("Не удалось выполнить действие. Проверьте хранилище на Mac."))
            return
        }
        if ["locked","reopen"].contains(failure.code) { lock() }
        tell(failure.detail)
    }

    public func run(_ work:@escaping @MainActor () async throws -> Void) {
        guard !pending else { return }
        let key = generation
        changed()
        pending = true
        prompt = ""
        Task { [weak self] in
            guard let self, generation == key else { return }
            do { try await work() } catch { if generation == key { handle(error) } }
            if generation == key { changed(); pending = false }
        }
    }

    @discardableResult public func request(_ action:String,_ payload:Value = [:]) async throws -> Value {
        guard let client = connection else { throw CancellationError() }
        let passive = ["sync","sync_next","view","list"].contains(action) || (action == "file" && payload["preview"].flag)
        if !passive { startClock() }
        let result = try await client.send(action,payload)
        guard client === connection else { throw CancellationError() }
        try Task.checkCancellation()
        return result
    }

    public func unlock(_ password:String,create:Bool,owner:Int,directory:URL) async throws {
        guard screen == .locked, password.trimmingCharacters(in:.whitespacesAndNewlines).count >= 12,
              password.utf8.count <= 1024 else { throw PrivateClient.problem("passphrase") }
        connection?.close()
        connection = try PrivateClient(owner:owner,directory:directory)
        let result = try await request("unlock",["create":.bool(create),"passphrase":.text(password)])
        changed()
        index = result
        screen = .index
        watchOthers()
    }

    public func navigate(_ next:Screen) async throws {
        if screen == .locked { throw PrivateClient.problem("locked") }
        if screen == .chat { try await flush() }
        if next == .index {
            let latest = try await request("list")
            resetRoom()
            history = .none
            index = latest
        }
        changed()
        screen = next
        prompt = ""
        if next == .chat { pollAfter(0) } else { poll?.cancel() }
        watchOthers()
    }

    public func readArchive(_ id:Value,query:String = "") async throws {
        let records = try await request("archive",["id":id,"query":.text(query)])
        changed()
        history = records
        secondary?.cancel()
        screen = .history
    }

    public func open(_ id:Value) async throws {
        let result = try await request("view",["room":id])
        changed()
        resetRoom()
        screen = .chat
        apply(result)
        pollAfter(0)
        watchOthers()
    }

    private func apply(_ value:Value) {
        let keepLocal = text != draft && !editing.present
        room = value
        if value["serial"].int >= serial {
            serial = value["serial"].int
            draft = value["draft"].string
            if !editing.present && !keepLocal { text = draft }
        }
        if !value["ready"].flag { upload = .none; quote = .none; editing = .none }
    }

    public func refresh() async throws {
        let id = room["id"]
        response += 1
        let ticket = response
        let next = try await request("view",["room":id])
        guard ticket == response, room["id"] == id else { return }
        changed()
        apply(next)
    }

    public func setText(_ new:String) {
        guard screen == .chat, !pending else { return }
        changed()
        text = new
        if editing.present { return }
        changes?.cancel()
        changes = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds:360_000_000)
                guard let self else { return }
                try await flush()
            } catch {
                guard !Task.isCancelled else { return }
                self?.handle(error)
            }
        }
    }

    public func flush() async throws {
        if editing.present || !room.present { return }
        if let task = save {
            _ = try await task.value
            if Task.isCancelled { throw CancellationError() }
        }
        guard text != draft else { return }
        let body = text, id = room["id"], base = serial
        let task = Task<Int,Error> { [weak self] in
            guard let self else { throw CancellationError() }
            defer { if room["id"] == id { save = nil } }
            let value = try await request("draft",["room":id,"text":.text(body),"base":.integer(base)])
            guard room["id"] == id else { throw CancellationError() }
            if value.int >= serial { serial = value.int; draft = body }
            return value.int
        }
        save = task
        _ = try await task.value
    }

    public func select(_ row:Value,edit:Bool = false) async throws {
        try await flush()
        changed()
        editing = edit ? row : .none
        quote = edit ? .none : row
        text = edit ? row["text"].string : draft
        if edit { upload = .none }
    }

    public func attach(_ file:Value) { changed(); upload = file }

    public func act(_ action:Value) async throws {
        guard room["ready"].flag else { throw PrivateClient.problem("not_ready") }
        let identifier = withUnsafeBytes(of:UUID().uuid) { PrivateClient.encode(Data($0)) }
        try await request("act",["room":room["id"],"id":.text(identifier),"action":action])
        if action["type"] == "post" || action["type"] == "edit" {
            changed()
            if action["type"] == "post" { draft = ""; serial += 1 }
            text = draft
            quote = .none
            editing = .none
            upload = .none
        }
        try await refresh()
        pollAfter(0)
    }

    public func post() async throws {
        guard !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || upload.present else { return }
        try await flush()
        let action:Value = editing.present
            ? ["type":"edit","target":editing["id"],"text":.text(text)]
            : ["type":"post","text":.text(text),"reply":quote["id"],"file":upload]
        try await act(action)
    }

    // Only unlocked, visible screens can request a secondary mailbox.
    // One bounded batch at a time. No message text is requested for the list.
    private func watchOthers(after wait: Double? = nil) {
        secondary?.cancel()
        guard screen == .index || screen == .chat else { return }
        let active = screen == .chat ? room["id"] : Value.none
        guard index["rooms"].items.contains(where:{ !$0["removed"].flag && $0["id"] != active }) else { return }
        let seconds = wait ?? (screen == .index ? 1.8 : 11)
        secondary = Task { [weak self] in
            do { try await Task.sleep(nanoseconds:UInt64(seconds * 1_000_000_000)) }
            catch { return }
            await self?.checkOther(active)
        }
    }

    private func checkOther(_ active:Value) async {
        guard !Task.isCancelled && (screen == .index || screen == .chat) else { return }
        if pending || syncing { watchOthers(after:2); return }
        let key = generation
        var wait:Double = screen == .index ? 12 : 21
        do {
            let args:Value = active.present ? ["excluding":active] : [:]
            let report = try await request("sync_next",args)
            guard report.present else { return }
            if report["inbox_unavailable"].flag || report["recipient_unavailable"].flag || report["queue_full"].flag {
                wait = index["rooms"].items.count > (active.present ? 2 : 1) ? 12 : 60
            } else if report["offline"].flag { wait = 36 }
            else if report["more"].flag { wait = 2.5 }
            if report["applied"].int > 0 || report["sent"].int > 0 {
                let latest = try await request("list")
                changed()
                index = latest
            }
        } catch {
            if generation == key && !Task.isCancelled { handle(error) }
            wait = 36
        }
        if generation == key && !Task.isCancelled { watchOthers(after:wait) }
    }

    private func pollAfter(_ seconds:Double) {
        poll?.cancel()
        guard screen == .chat && !room["removed"].flag else { return }
        poll = Task { [weak self] in
            do { try await Task.sleep(nanoseconds:UInt64(seconds * 1_000_000_000)) } catch { return }
            await self?.sync()
        }
    }

    public func sync() async {
        guard !syncing && screen == .chat && !room["removed"].flag else { return }
        let key = generation, id = room["id"]
        var delay:Double = 7
        changed()
        syncing = true
        defer {
            if generation == key && room["id"] == id {
                changed()
                syncing = false
                if screen == .chat { pollAfter(delay) }
            }
        }
        do {
            let result = try await request("sync",["room":id])
            guard room["id"] == id else { return }
            if result["inbox_unavailable"].flag {
                network = ui("Адрес чата недоступен. История осталась на устройстве.")
                delay = 60
            } else if result["recipient_unavailable"].flag {
                network = ui("Одно из устройств недоступно. Сообщения остаются в очереди.")
                delay = 60
            } else if result["queue_full"].flag {
                network = ui("Очередь получателя заполнена. Повторим позже.")
                delay = 60
            } else if result["offline"].flag {
                network = ui("Нет связи. Повторим автоматически.")
                delay = 20
            } else if result["deferred"].int > 0 {
                network = ui("Часть данных ждёт сверки")
                delay = 12
            } else {
                network = ""
                if result["more"].flag { delay = 0.8 }
            }
            try await refresh()
        } catch {
            if generation == key && room["id"] == id && !Task.isCancelled {
                handle(error)
                delay = 20
            }
        }
    }
}
#endif
