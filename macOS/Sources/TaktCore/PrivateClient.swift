#if PRIVATE_REVIEW
import Foundation
import TaktPrivate

/// Each view owns a fresh connection. Neither the room session nor the
/// account's normal API credentials are ever supplied by a remote peer.
public final class PrivateClient: @unchecked Sendable {
    public static var localFixture:Bool { takt_rooms_is_test() == 1 }
    private let queue = DispatchQueue(label:"chat.meguneri.takt.rooms",qos:.userInitiated)
    private let guardLock = NSLock()
    private var invalid = false
    // Access only on the serial queue (or after its last work item releases us).
    private let account:String
    private let root:URL
    private var handle:OpaquePointer?
    private var token = ""

    public init(owner:Int,directory:URL) throws {
        guard owner > 0, directory.isFileURL, directory.path.hasPrefix("/") else {
            throw Self.problem("invalid")
        }
        account = String(owner)
        root = directory.appendingPathComponent("private-rooms-v1",isDirectory:true)
    }

    private var closed:Bool {
        guardLock.lock()
        defer { guardLock.unlock() }
        return invalid
    }

    deinit { takt_rooms_close(handle) }

    private func clear() {
        token = ""
        takt_rooms_close(handle)
        handle = nil
    }

    /// Disallow queued work immediately. An in-flight Rust transaction must
    /// finish its atomic write before its opaque handle can be destroyed.
    public func close() {
        guardLock.lock()
        invalid = true
        guardLock.unlock()
        queue.async { self.clear() }
    }

    public func send(_ operation:String, _ fields:Value = [:]) async throws -> Value {
        try Task.checkCancellation()
        return try await withCheckedThrowingContinuation { pending in
            queue.async {
                do {
                    guard !self.closed else { throw CancellationError() }
                    let result = try self.perform(operation,fields)
                    guard !self.closed else { throw CancellationError() }
                    pending.resume(returning:result)
                } catch { pending.resume(throwing:error) }
            }
        }
    }

    private func perform(_ operation:String, _ fields:Value) throws -> Value {
        let unlock = operation == "unlock"
        if unlock {
            clear()
            let files = FileManager.default
            try files.createDirectory(at:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            let info = try root.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            guard info.isDirectory == true && info.isSymbolicLink != true else { throw Self.problem("storage") }
            try files.setAttributes([.posixPermissions:0o700],ofItemAtPath:root.path)
            #if os(macOS)
            var url = root, values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
            #endif
            handle = root.path.withCString(takt_rooms_new)
        }
        guard let handle, unlock || !token.isEmpty else { throw Self.problem("locked") }
        let cmd = fields.updated(["op":.text(operation)])
        let request:Value = ["account":.text(account),"session":.text(token),"command":cmd]
        var input = try request.encoded()
        defer { input.resetBytes(in:0..<input.count) }
        var size = 0
        let raw = input.withUnsafeBytes { bytes in
            takt_rooms_run(handle,bytes.bindMemory(to:UInt8.self).baseAddress,bytes.count,&size)
        }
        guard let raw else { clear(); throw Self.problem("reopen") }
        defer { takt_rooms_free(raw,size) }
        let packet = try Value.parse(Data(bytesNoCopy:raw,count:size,deallocator:.none))
        if case .text(let error) = packet["error"] {
            if ["reopen","locked"].contains(error) { clear() }
            throw Self.problem(error)
        }
        let result = packet["result"]
        if unlock {
            token = result["session"].string
            guard !token.isEmpty else { clear(); throw Self.problem("locked") }
            return result["data"]
        }
        if operation == "lock" { clear() }
        return result
    }

    static func problem(_ id:String) -> ServiceError {
        let text = [
            "missing":ui("Хранилище или чат не найден. При первом запуске создайте хранилище."),
            "exists":ui("На этом Mac уже есть приватное хранилище."),
            "locked":ui("Откройте приватные чаты снова."),
            "busy":ui("Хранилище уже открыто в другом окне."),
            "invalid":ui("Проверьте введённые данные и формат файла."),
            "passphrase":ui("Проверьте фразу доступа. Нужно не менее 12 символов."),
            "storage":ui("Не удалось прочитать или сохранить данные на Mac."),
            "protocol":ui("Подлинность данных не подтверждена."),
            "unverified":ui("Сверьте состав и код по другому каналу связи."),
            "offline":ui("Сервер доставки недоступен. Сообщения в очереди останутся на этом Mac."),
            "waiting":ui("Сначала дождитесь подключения участника."),
            "expired":ui("Срок действия приглашения истёк."),
            "limit":ui("Достигнут лимит. Для файла допустимо до 4 МБ."),
            "reopen":ui("Откройте хранилище заново и проверьте последнюю операцию."),
            "not_ready":ui("Соединение пока не готово."),
            "denied":ui("У этого устройства нет прав на операцию."),
            "conflict":ui("Данные изменились. Обновите чат и проверьте черновик.")
        ][id] ?? ui("Не удалось завершить операцию")
        return ServiceError(text,code:id)
    }

    public static func encode(_ input:Data) -> String {
        input.base64EncodedString().replacingOccurrences(of:"+",with:"-")
            .replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
    }

    public static func decode(_ input:String,maximum:Int) throws -> Data {
        guard (1...67108864).contains(maximum), !input.isEmpty,
              input.utf8.count <= (maximum+2)/3*4 else { throw problem("invalid") }
        let text = input.replacingOccurrences(of:"-",with:"+").replacingOccurrences(of:"_",with:"/")
        guard let data = Data(base64Encoded:text + String(repeating:"=",count:(4-text.utf8.count%4)%4)),
              data.count <= maximum, encode(data) == input else { throw problem("invalid") }
        return data
    }
}
#endif
