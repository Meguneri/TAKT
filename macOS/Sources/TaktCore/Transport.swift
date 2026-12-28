import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct DeviceSession: Codable, Equatable, Sendable {
    public var deviceID: String
    public var cookie: String
    public var owner: Int
    public init(deviceID: String = .newID, cookie: String = "", owner: Int = 0) {
        self.deviceID = deviceID
        self.cookie = cookie
        self.owner = owner
    }
    func matchesSignIn(_ identity:Value,csrf:String) -> Bool {
        let device = identity["session_id"].string
        return owner > 0 && !cookie.isEmpty && identity["authenticated"].flag && identity["user"].id == owner
            && !csrf.isEmpty && identity["csrf_token"].string == csrf && (device.isEmpty || device == deviceID)
    }
}

public enum Method: String, Sendable { case get = "GET", post = "POST", patch = "PATCH", put = "PUT", delete = "DELETE" }

public struct Upload: Sendable {
    public let field: String, name: String, mime: String, data: Data
    public init(_ field: String = "file", name: String, mime: String, data: Data) {
        self.field = field
        self.name = name
        self.mime = mime
        self.data = data
    }
}

private final class OriginBoundary: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    // URLSession.data(for:) collects the entire response before returning.
    // Use delegate delivery for range requests, on the same isolated session.
    private final class Read {
        let task: URLSessionDataTask
        let completion: CheckedContinuation<(Data,URLResponse),Error>
        let partialLimit: Int
        let wholeLimit: Int
        let download:MediaDownload?
        var fileError:Error?
        var buffer = Data()
        var overflow = false
        init(_ task:URLSessionDataTask, _ completion:CheckedContinuation<(Data,URLResponse),Error>,
             _ partialLimit:Int, _ wholeLimit:Int, _ download:MediaDownload?) {
            self.task = task
            self.completion = completion
            self.partialLimit = partialLimit
            self.wholeLimit = wholeLimit
            self.download = download
        }
        func limit(_ response:URLResponse?) -> Int {
            switch (response as? HTTPURLResponse)?.statusCode {
            case 206: return partialLimit
            case 200: return wholeLimit
            default: return 64 * 1024
            }
        }
    }
    private let lock = NSLock()
    private var reads: [Int:Read] = [:]
    private var closed = false

    func bounded(_ request:URLRequest, session:URLSession, partial:Int, whole:Int,
                 download:MediaDownload? = nil) async throws -> (Data,URLResponse) {
        let task = session.dataTask(with:request)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { result in
                lock.lock()
                guard !closed, !Task.isCancelled else {
                    lock.unlock()
                    task.cancel()
                    result.resume(throwing:CancellationError())
                    return
                }
                reads[task.taskIdentifier] = Read(task,result,partial,whole,download)
                lock.unlock()
                task.resume()
            }
        } onCancel: { task.cancel() }
    }

    func cancelReads() {
        lock.lock()
        closed = true
        let active = Array(reads.values)
        lock.unlock()
        for read in active { read.task.cancel() }
    }

    func cancelDownloads() {
        lock.lock()
        let active = reads.values.filter { $0.download != nil }
        lock.unlock()
        for read in active { read.task.cancel() }
    }

    // The session's delegate queue is serial. Only the registry is also
    // accessed by callers starting or cancelling reads.
    private func read(_ task:URLSessionTask) -> Read? {
        lock.lock()
        defer { lock.unlock() }
        return reads[task.taskIdentifier]
    }
    func urlSession(_ session:URLSession, dataTask:URLSessionDataTask, didReceive response:URLResponse,
                    completionHandler:@escaping (URLSession.ResponseDisposition) -> Void) {
        guard let transfer = read(dataTask) else { completionHandler(.allow); return }
        if let download = transfer.download {
            do { try download.start(response,requested:dataTask.originalRequest?.url) }
            catch { transfer.fileError = error; completionHandler(.cancel); return }
        } else if response.expectedContentLength > transfer.limit(response) {
            transfer.overflow = true
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }
    func urlSession(_ session:URLSession, dataTask:URLSessionDataTask, didReceive data:Data) {
        guard let transfer = read(dataTask), !transfer.overflow, transfer.fileError == nil else { return }
        if let download = transfer.download {
            do { try download.append(data) }
            catch { transfer.fileError = error; dataTask.cancel() }
            return
        }
        guard data.count <= transfer.limit(dataTask.response) - transfer.buffer.count else {
            transfer.overflow = true
            dataTask.cancel()
            return
        }
        transfer.buffer.append(data)
    }
    func urlSession(_ session:URLSession, task:URLSessionTask, didCompleteWithError error:Error?) {
        lock.lock()
        let transfer = reads.removeValue(forKey:task.taskIdentifier)
        lock.unlock()
        guard let transfer else { return }
        if let fileError = transfer.fileError {
            transfer.completion.resume(throwing:fileError)
        } else if transfer.overflow {
            transfer.completion.resume(throwing:ServiceError(ui("Файл недоступен")))
        } else if let error {
            transfer.completion.resume(throwing:error)
        } else if let response = task.response {
            transfer.completion.resume(returning:(transfer.buffer,response))
        } else {
            transfer.completion.resume(throwing:URLError(.badServerResponse))
        }
    }
    #if os(macOS)
    private var observation:NSKeyValueObservation?
    private var report:(@Sendable (Int) -> Void)?
    private var last = -1
    convenience init(_ callback:@escaping @Sendable (Int) -> Void) {
        self.init()
        report = callback
    }
    func urlSession(_ session:URLSession, didCreateTask task:URLSessionTask) {
        guard report != nil else { return }
        observation = task.progress.observe(\.fractionCompleted,options:[.new]) { [weak self] progress,_ in
            guard let self, progress.totalUnitCount > 0 else { return }
            let percent = Int(min(99,max(0,progress.fractionCompleted * 100)))
            if percent > self.last { self.last = percent; self.report?(percent) }
        }
    }
    #endif
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// A service instance is never rebound to another account. Cancelling the
/// previous instance also invalidates responses already in flight.
public actor TaktAPI {
    public static let origin = URL(string: "https://151.243.181.177")!
    public typealias Persist = @Sendable (DeviceSession) throws -> Void
    private let base: URL
    private var login: DeviceSession
    private let persist: Persist
    private var csrf = ""
    private var confirmed = false
    private var closed = false
    private var httpReleased = false
    private var sessionRevision = 0
    private var downloadRevision = Int.random(in:0...Int.max)
    private let http: URLSession
    private let boundary = OriginBoundary()
    public var ownerID: Int { login.owner }
    public var deviceID: String { login.deviceID }

    // authorize already verified /session on this transport. Restored credentials
    // and reconnects still need a fresh check before any authenticated request.
    func sessionForBoot(after signIn:Value?) async throws -> Value {
        guard let signIn else { return try await send("session") }
        guard !closed, confirmed, login.matchesSignIn(signIn,csrf:csrf) else {
            throw ServiceError(ui("Требуется повторный вход"),status:401,code:"SESSION_REVOKED")
        }
        return signIn
    }

    public init(credentials: DeviceSession = DeviceSession(), persist: @escaping Persist = { _ in }) {
        self.init(base: Self.origin, credentials: credentials, persist: persist)
    }

    #if DEBUG
    public init(fixturePort: UInt16, credentials: DeviceSession = DeviceSession(), persist: @escaping Persist = { _ in }) {
        self.init(base: URL(string:"http://127.0.0.1:\(fixturePort)")!, credentials: credentials, persist: persist)
    }
    #endif

    private init(base: URL, credentials: DeviceSession, persist: @escaping Persist) {
        self.base = base
        self.login = credentials
        self.persist = persist
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.httpMaximumConnectionsPerHost = 8
        config.timeoutIntervalForRequest = 35
        config.timeoutIntervalForResource = 300
        #if os(macOS)
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        #endif
        http = URLSession(configuration: config, delegate: boundary, delegateQueue: nil)
    }

    public func invalidate() {
        guard !httpReleased else { return }
        httpReleased = true
        closeCredentials()
        http.finishTasksAndInvalidate()
    }

    deinit { if !httpReleased { http.finishTasksAndInvalidate() } }

    private func closeCredentials() {
        closed = true
        boundary.cancelReads()
        confirmed = false
        csrf = ""
        login.cookie = ""
    }

    private func endDownloads() {
        downloadRevision &+= 1
        boundary.cancelDownloads()
    }

    public func mediaSession(owner:Int) -> Int? {
        ownsPlayback(owner) && !login.cookie.isEmpty ? downloadRevision : nil
    }

    public static func url(base: URL = origin, path: String, query: [String: String] = [:]) throws -> URL {
        let relative = path.hasPrefix("/api/") ? String(path.dropFirst(5)) : path
        let parts = relative.split(separator: "/", omittingEmptySubsequences: false)
        guard !parts.isEmpty, parts.allSatisfy({ segment in
            segment != "." && segment != ".." && !segment.isEmpty &&
            segment.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45,46,95,126].contains($0) }
        }), var c = URLComponents(url: base, resolvingAgainstBaseURL: false) else {
            throw ServiceError(ui("Некорректный путь запроса"))
        }
        c.path = "/api/" + relative
        if !query.isEmpty {
            c.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
            c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of:"+",with:"%2B")
        }
        guard let url = c.url else { throw ServiceError(ui("Некорректный адрес")) }
        return url
    }

    public static func multipart(fields: Value, files: [Upload], boundary: String) throws -> Data {
        var data = Data()
        func line(_ s: String) { data.append(contentsOf: (s + "\r\n").utf8) }
        func safe(_ s: String) -> Bool { !s.isEmpty && s.utf8.allSatisfy { (32...126).contains($0) && $0 != 34 && $0 != 92 } }
        guard safe(boundary) else { throw ServiceError(ui("Ошибка формы")) }
        for (key, value) in fields.fields.sorted(by: { $0.key < $1.key }) where value.present {
            guard safe(key) else { throw ServiceError(ui("Ошибка формы")) }
            line("--" + boundary)
            line("Content-Disposition: form-data; name=\"\(key)\"")
            line("")
            switch value {
            case .bool(let b): line(b ? "1" : "0")
            case .object, .list: line(String(decoding:try value.encoded(),as:UTF8.self))
            default: line(value.string)
            }
        }
        for file in files {
            guard safe(file.field), safe(file.mime), !file.data.isEmpty else { throw ServiceError(ui("Пустой или некорректный файл")) }
            let name = String(file.name.map { "\"\\/\r\n\0".contains($0) ? "_" : $0 }.prefix(220))
            line("--" + boundary)
            line("Content-Disposition: form-data; name=\"\(file.field)\"; filename=\"\(name.nilIfEmpty ?? "file")\"")
            line("Content-Type: " + file.mime)
            line("")
            data.append(file.data)
            line("")
        }
        line("--" + boundary + "--")
        return data
    }

    private func request(_ method: Method, path: String, query: [String:String], body: Value, files: [Upload]) throws -> URLRequest {
        let url = try Self.url(base:base,path:path,query:query)
        let anonymous = url.path.hasPrefix("/api/auth/") || ["/api/session","/api/version"].contains(url.path)
        guard !closed else { throw CancellationError() }
        if !confirmed && !anonymous { throw ServiceError(ui("Проверьте сеанс перед отправкой"),code:"SESSION_PENDING") }
        if confirmed && url.path.hasPrefix("/api/auth/") &&
            !["/api/auth/logout","/api/auth/google/start","/api/auth/passkey/start"].contains(url.path) {
            throw ServiceError(ui("Для входа нужен отдельный сеанс"))
        }
        var r = URLRequest(url:url)
        r.httpMethod = method.rawValue
        r.setValue("Takt-macOS/1",forHTTPHeaderField:"User-Agent")
        r.setValue("feeds-v1,group-policy-v1",forHTTPHeaderField:"X-Takt-Features")
        r.setValue(login.deviceID,forHTTPHeaderField:"X-Takt-Device-Id")
        r.setValue("Takt macOS",forHTTPHeaderField:"X-Takt-Device-Label")
        if !login.cookie.isEmpty { r.setValue("session=" + login.cookie, forHTTPHeaderField:"Cookie") }
        if !csrf.isEmpty { r.setValue(csrf,forHTTPHeaderField:"X-CSRF-Token") }
        if !files.isEmpty || (path == "support" && method == .post) {
            let boundary = "Takt-" + String.newID
            r.setValue("multipart/form-data; boundary=\(boundary)",forHTTPHeaderField:"Content-Type")
            r.httpBody = try Self.multipart(fields:body,files:files,boundary:boundary)
            r.timeoutInterval = 180
        } else if method != .get, body.present {
            r.setValue("application/json",forHTTPHeaderField:"Content-Type")
            r.httpBody = try body.encoded()
        }
        return r
    }

    private func fetch(_ r: URLRequest, progress:(@Sendable (Int) -> Void)? = nil) async throws -> (Data,HTTPURLResponse) {
        try Task.checkCancellation()
        guard !closed else { throw CancellationError() }
        #if os(macOS)
        let (data, reply) = try await http.data(for:r,delegate:progress.map { OriginBoundary($0) })
        #else
        let (data, reply) = try await http.data(for:r)
        #endif
        return try validated(data,reply,request:r)
    }

    private func validated(_ data:Data, _ reply:URLResponse, request r:URLRequest) throws -> (Data,HTTPURLResponse) {
        try Task.checkCancellation()
        guard !closed, let response = reply as? HTTPURLResponse, response.url == r.url else { throw CancellationError() }
        guard (200..<300).contains(response.statusCode) else {
            let problem = (try? Value.parse(data)) ?? .none
            if response.statusCode == 401 && !r.url!.path.hasPrefix("/api/auth/") {
                confirmed = false
                endDownloads()
            }
            throw ServiceError(problem["error"].string.nilIfEmpty ?? ui("Ошибка HTTP %@", response.statusCode),
                               status:response.statusCode,code:problem["code"].string,
                               retryAfter:Int(response.value(forHTTPHeaderField:"Retry-After") ?? "") ?? problem["retry_after"].int)
        }
        return (data,response)
    }

    func ownsPlayback(_ owner:Int) -> Bool {
        !closed && confirmed && owner > 0 && owner == login.owner
    }

    func mediaResponse(_ id:Int, owner:Int, variant:MediaVariant, range:Range<Int>?, validator:String?) async throws -> (Data,HTTPURLResponse) {
        try Task.checkCancellation()
        guard !closed, owner > 0, owner == login.owner else { throw CancellationError() }
        let query = variant == .original ? [:] : ["playback":variant.rawValue,"playback_ready":"1"]
        var r = try request(.get,path:"attachments/\(id)",query:query,body:.none,files:[])
        r.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        if let range {
            r.setValue("bytes=\(range.lowerBound)-\(range.upperBound-1)",forHTTPHeaderField:"Range")
            if let validator { r.setValue(validator,forHTTPHeaderField:"If-Range") }
        }
        let revision = sessionRevision
        let (data,reply) = try await boundary.bounded(r,session:http,partial:range?.count ?? 0,
                                                       whole:(range?.lowerBound ?? 0) == 0 ? MediaPart.maximum : 0)
        guard revision == sessionRevision, ownsPlayback(owner) else { throw CancellationError() }
        return try validated(data,reply,request:r)
    }

    public func videoOptions(_ id:Int, owner:Int) async throws -> Value {
        guard owner > 0, owner == login.owner else { throw CancellationError() }
        return try await mediaMetadata(id,query:["playback_options":"1"])
    }

    func mediaMetadata(_ id:Int,query:[String:String]) async throws -> Value {
        try Task.checkCancellation()
        guard id > 0 else { throw ServiceError(ui("Файл недоступен")) }
        let r = try request(.get,path:"attachments/\(id)",query:query,body:.none,files:[])
        let revision = sessionRevision
        // Older servers may ignore an options/status query and return the
        // original movie. Never download a movie for a quality-menu request.
        let (data,reply) = try await boundary.bounded(r,session:http,partial:0,whole:64*1024)
        guard revision == sessionRevision, confirmed else { throw CancellationError() }
        let (_,response) = try validated(data,reply,request:r)
        guard response.mimeType == "application/json" else { throw ServiceError(ui("Запись недоступна")) }
        return try Value.parse(data)
    }

    @discardableResult public func send(_ path: String, _ method: Method = .get, _ body: Value = .none,
                                        query: [String:String] = [:], files: [Upload] = []) async throws -> Value {
        let r = try request(method,path:path,query:query,body:body,files:files)
        let revision = sessionRevision
        let (data,response) = try await fetch(r)
        let result: Value = data.isEmpty ? .none : try Value.parse(data)
        if path == "session", !result["authenticated"].flag {
            confirmed = false
            endDownloads()
            return result
        }
        if path == "auth/logout" || (method == .delete && path == "account") {
            // Revocation immediately closes the logical boundary. The workspace
            // cancels its consumers before the URL session is released.
            closeCredentials()
            return result
        }
        // Ignore old rolling cookie responses after a password or session change.
        if revision == sessionRevision {
            var fresh = login
            if let header = response.value(forHTTPHeaderField:"Set-Cookie"),
               let item = HTTPCookie.cookies(withResponseHeaderFields:["Set-Cookie":header], for:base)
                .first(where: { $0.name == "session" && !$0.value.isEmpty }) {
                fresh.cookie = item.value
            }
            if path == "session" {
                guard result["user"].id > 0, login.owner == 0 || login.owner == result["user"].id,
                      !result["csrf_token"].string.isEmpty else {
                    throw ServiceError(ui("Сеанс принадлежит другой учётной записи"),status:401,code:"SESSION_REVOKED")
                }
                fresh.owner = result["user"].id
                fresh.deviceID = result["session_id"].string.nilIfEmpty ?? login.deviceID
                confirmed = true
            }
            if let token = result["csrf_token"].string.nilIfEmpty, csrf != token {
                sessionRevision += 1
                csrf = token
                endDownloads()
            }
            if fresh != login {
                if !login.sameDownloadSession(as:fresh) { endDownloads() }
                if fresh.owner > 0 { try persist(fresh) }
                login = fresh
            }
        }
        return result
    }

    /// Writes only to a new staging file. The UI owns the final Save dialog,
    /// quarantine and publication after rechecking the room and media session.
    @discardableResult public func saveMedia(_ path:String,query:[String:String] = [:],owner:Int,
        expectedSize:Int? = nil,to temporary:URL,progress:@escaping @Sendable (Int?) -> Void) async throws -> SavedMedia {
        try Task.checkCancellation()
        let source = try MediaDownloadSource(path:path,query:query)
        guard let token = mediaSession(owner:owner) else { throw CancellationError() }
        var r = try request(.get,path:path,query:query,body:.none,files:[])
        r.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        let transfer = try MediaDownload(source:source,expectedSize:expectedSize,temporary:temporary,progress:progress)
        var complete = false
        defer { if !complete { transfer.discard() } }
        do {
            let (empty,response) = try await boundary.bounded(r,session:http,partial:0,whole:0,download:transfer)
            guard mediaSession(owner:owner) == token else { throw CancellationError() }
            _ = try validated(empty,response,request:r)
        } catch {
            guard !Task.isCancelled, mediaSession(owner:owner) == token else { throw CancellationError() }
            if (error as? ServiceError)?.status == 401 {
                confirmed = false
                endDownloads()
            }
            throw error
        }
        let saved = try await Task.detached(priority:.utility) { try transfer.finish() }.value
        try Task.checkCancellation()
        guard mediaSession(owner:owner) == token else { throw CancellationError() }
        complete = true
        progress(100)
        return saved
    }

    public func bytes(_ path: String, query: [String:String] = [:], progress:(@Sendable (Int) -> Void)? = nil) async throws -> Data {
        let r = try request(.get,path:path,query:query,body:.none,files:[])
        let data = try await fetch(r,progress:progress).0
        progress?(100)
        return data
    }
}
