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

private final class OriginBoundary: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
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
    private let http: URLSession
    public var ownerID: Int { login.owner }
    public var deviceID: String { login.deviceID }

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
        http = URLSession(configuration: config, delegate: OriginBoundary(), delegateQueue: nil)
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
        confirmed = false
        csrf = ""
        login.cookie = ""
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
        try Task.checkCancellation()
        guard !closed, let response = reply as? HTTPURLResponse, response.url == r.url else { throw CancellationError() }
        guard (200..<300).contains(response.statusCode) else {
            let problem = (try? Value.parse(data)) ?? .none
            if response.statusCode == 401 && !r.url!.path.hasPrefix("/api/auth/") { confirmed = false }
            throw ServiceError(problem["error"].string.nilIfEmpty ?? ui("Ошибка HTTP %@", response.statusCode),
                               status:response.statusCode,code:problem["code"].string,
                               retryAfter:Int(response.value(forHTTPHeaderField:"Retry-After") ?? "") ?? problem["retry_after"].int)
        }
        return (data,response)
    }

    @discardableResult public func send(_ path: String, _ method: Method = .get, _ body: Value = .none,
                                        query: [String:String] = [:], files: [Upload] = []) async throws -> Value {
        let r = try request(method,path:path,query:query,body:body,files:files)
        let revision = sessionRevision
        let (data,response) = try await fetch(r)
        let result: Value = data.isEmpty ? .none : try Value.parse(data)
        if path == "session", !result["authenticated"].flag {
            confirmed = false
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
            }
            if fresh != login {
                if fresh.owner > 0 { try persist(fresh) }
                login = fresh
            }
        }
        return result
    }

    public func bytes(_ path: String, query: [String:String] = [:], progress:(@Sendable (Int) -> Void)? = nil) async throws -> Data {
        let r = try request(.get,path:path,query:query,body:.none,files:[])
        let data = try await fetch(r,progress:progress).0
        progress?(100)
        return data
    }
}
