import Foundation

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@MainActor public final class TaktAPI {
    nonisolated public static let production = URL(string: "https://151.243.181.177")!
    public let origin: URL
    public var csrf: String?
    private let session: URLSession
    // Apply cookies only after the account-generation check. URLSession's automatic
    // cookie jar would accept an old Set-Cookie even after logout/account switching.
    private var cookies: [HTTPCookie] = []
    private let vault: Vault
    private let deviceId: String
    private var generation = UUID()
    private let imageCache = NSCache<NSString, NSData>()
    private var cookieKey: String { "session:\(origin.absoluteString)" }

    public init(origin: URL = TaktAPI.production, vault: Vault, configuration: URLSessionConfiguration = .ephemeral, deviceId: String? = nil) throws {
        guard origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/",
              origin.scheme == "https" || (origin.scheme == "http" && ["localhost", "127.0.0.1", "[::1]"].contains(origin.host ?? "")) else {
            throw ClientError.message("Адрес сервера должен быть HTTPS. HTTP разрешён только для локальной проверки.")
        }
        self.origin = origin; self.vault = vault
        imageCache.totalCostLimit = 32 * 1024 * 1024; imageCache.countLimit = 160
        if let deviceId { self.deviceId = deviceId }
        else if let data = try vault.read("device-id"), let stored = String(data: data, encoding: .utf8) { self.deviceId = stored }
        else { let id = UUID().uuidString; self.deviceId = id; try vault.write(Data(id.utf8), key: "device-id") }
        configuration.urlCache = nil; configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 25; configuration.timeoutIntervalForResource = 600
        configuration.httpCookieStorage = nil; configuration.httpShouldSetCookies = false
        session = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
        if let data = try vault.read(cookieKey), let values = try? JSONSerialization.jsonObject(with: data) as? [[String: String]] {
            for value in values {
                let properties = Dictionary(uniqueKeysWithValues: value.map { (HTTPCookiePropertyKey($0.key), $0.value) })
                if let cookie = HTTPCookie(properties: properties), cookie.domain == origin.host { cookies.append(cookie) }
            }
        }
    }
    public func persistSession() throws {
        let properties = validCookies(for: origin).map { cookie -> [String: String] in
            var values = ["Name": cookie.name, "Value": cookie.value, "Domain": cookie.domain, "Path": cookie.path]
            if cookie.isSecure { values["Secure"] = "TRUE" }
            if let expiry = cookie.expiresDate { values["Expires"] = Self.HTTPDate.string(from: expiry) }
            return values
        }
        try vault.write(JSONSerialization.data(withJSONObject: properties), key: cookieKey)
    }
    public func forgetSession() throws {
        generation = UUID(); csrf = nil
        cookies = []
        imageCache.removeAllObjects()
        try vault.write(nil, key: cookieKey)
    }
    private static var HTTPDate: DateFormatter {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"; return f
    }
    private func validCookies(for url: URL) -> [HTTPCookie] {
        cookies.filter { ($0.expiresDate ?? .distantFuture) > Date() && (!$0.isSecure || url.scheme == "https") &&
            $0.domain == url.host && (url.path.isEmpty || url.path.hasPrefix($0.path)) }
    }
    private func receiveCookies(_ response: HTTPURLResponse) {
        guard let url = response.url, url.host == origin.host else { return }
        let headers = response.allHeaderFields.reduce(into: [String: String]()) { result, value in
            if let name = value.key as? String, let text = value.value as? String { result[name] = text }
        }
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: headers, for: url) where cookie.domain == origin.host {
            cookies.removeAll { $0.name == cookie.name && $0.path == cookie.path }
            if (cookie.expiresDate ?? .distantFuture) > Date() { cookies.append(cookie) }
        }
    }
    private func authorize(_ request: inout URLRequest) {
        for (name, value) in HTTPCookie.requestHeaderFields(with: validCookies(for: request.url!)) { request.setValue(value, forHTTPHeaderField: name) }
        request.setValue(deviceId, forHTTPHeaderField: "X-Takt-Device-Id")
        request.setValue("Takt Swift macOS", forHTTPHeaderField: "X-Takt-Device-Label")
        request.setValue("feeds-v1", forHTTPHeaderField: "X-Takt-Features")
    }
    public func imageData(_ reference: String) async throws -> Data {
        guard let parts = URLComponents(string: reference) else { throw ClientError.message("Неверный адрес изображения.") }
        if let cached = imageCache.object(forKey: reference as NSString) { return cached as Data }
        let data: Data
        if parts.scheme == nil, parts.host == nil,
           (parts.path.range(of: "^/api/users/[0-9]+/avatar$", options: .regularExpression) != nil || parts.path.hasPrefix("/api/packs/") || parts.path.hasPrefix("/static/")) {
            data = try await self.data(parts.path, query: Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { _, new in new }), limit: 20 * 1024 * 1024)
        } else if parts.scheme == "https", parts.user == nil, parts.password == nil,
                  let host = parts.host, host == "giphy.com" || host.hasSuffix(".giphy.com"), let url = parts.url {
            // Public provider media never receives account cookies or CSRF headers.
            data = try await execute(URLRequest(url: url), limit: 20 * 1024 * 1024)
        } else { throw ClientError.message("Недопустимый источник изображения.") }
        imageCache.setObject(data as NSData, forKey: reference as NSString, cost: data.count)
        return data
    }
    public func download(_ attachment: Attachment, preview: Bool = false, quality: String? = nil) async throws -> Data {
        guard attachment.size <= 100 * 1024 * 1024 else { throw ClientError.message("Файл больше 100 МБ.") }
        var query: [String: String] = [:]
        if preview { query["preview"] = "display" }
        if let quality, quality != "original" { query["playback"] = quality; query["playback_ready"] = "1" }
        return try await data("/api/attachments/\(attachment.id)", query: query, limit: preview ? 20 * 1024 * 1024 : 100 * 1024 * 1024)
    }
    public func data(_ path: String, query: [String: String] = [:], limit: Int = 20 * 1024 * 1024) async throws -> Data {
        guard (path.hasPrefix("/api/") || path.hasPrefix("/static/")), !path.contains(".."), !path.contains("?") else { throw ClientError.message("Недопустимый адрес файла.") }
        var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)!; parts.path = path
        parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        var request = URLRequest(url: parts.url!); authorize(&request)
        request.timeoutInterval = 180
        return try await execute(request, limit: limit)
    }
    public func request<T: Decodable>(_ path: String, method: String = "GET", query: [String: String] = [:], body: [String: Any]? = nil) async throws -> T {
        guard path.hasPrefix("/api/"), !path.contains(".."), !path.contains("?") else { throw ClientError.message("Недопустимый адрес запроса.") }
        var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        parts.path = path; parts.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        var request = URLRequest(url: parts.url!); request.httpMethod = method
        authorize(&request)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("TaktSwift/0.2.3 (macOS)", forHTTPHeaderField: "User-Agent")
        if let csrf { request.setValue(csrf, forHTTPHeaderField: "X-CSRF-Token") }
        if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let data = try await execute(request)
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }
    public func upload<T: Decodable>(_ path: String, method: String = "POST", fields: [String: String], file: Data, name: String, contentType: String) async throws -> T {
        guard path.hasPrefix("/api/"), !path.contains(".."), !path.contains("?"), file.count <= 100 * 1024 * 1024 else { throw ClientError.message("Файл больше 100 МБ или неверный адрес загрузки.") }
        let boundary = "Takt-" + UUID().uuidString
        var payload = Data()
        func append(_ value: String) { payload.append(contentsOf: value.utf8) }
        for (key, value) in fields.sorted(by: { $0.key < $1.key }) {
            guard key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }) else { throw ClientError.message("Некорректное поле загрузки.") }
            append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n")
        }
        let safeName = name.replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "").replacingOccurrences(of: "\"", with: "_")
        let mime = contentType.range(of: "^[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+$", options: .regularExpression) != nil ? contentType : "application/octet-stream"
        append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\nContent-Type: \(mime)\r\n\r\n")
        payload.append(file); append("\r\n--\(boundary)--\r\n")
        var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)!; parts.path = path
        var request = URLRequest(url: parts.url!); request.httpMethod = method; request.httpBody = payload; request.timeoutInterval = 180
        authorize(&request)
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        if let csrf { request.setValue(csrf, forHTTPHeaderField: "X-CSRF-Token") }
        let response = try await execute(request)
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: response)
    }
    private func execute(_ request: URLRequest, limit: Int = 12 * 1024 * 1024) async throws -> Data {
        let token = generation
        let (bytes, rawResponse) = try await session.bytes(for: request)
        guard generation == token else { throw CancellationError() }
        try Task.checkCancellation()
        guard let response = rawResponse as? HTTPURLResponse else { throw ClientError.message("Сервер не ответил.") }
        guard response.expectedContentLength <= limit else { throw ClientError.message("Ответ сервера слишком большой.") }
        let data = try await Self.collect(bytes, limit: limit)
        guard generation == token else { throw CancellationError() }
        try Task.checkCancellation()
        receiveCookies(response)
        guard (200..<300).contains(response.statusCode) else {
            let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw ClientError.http(response.statusCode, payload?["error"] as? String ?? "Сервер вернул ошибку \(response.statusCode).")
        }
        return data
    }
    // Large downloads must not perform millions of byte appends on the UI actor.
    private nonisolated static func collect(_ bytes: URLSession.AsyncBytes, limit: Int) async throws -> Data {
        var data = Data(); data.reserveCapacity(min(limit, 1024 * 1024))
        for try await byte in bytes {
            if data.count % 65536 == 0 { try Task.checkCancellation() }
            guard data.count < limit else { throw ClientError.message("Ответ сервера слишком большой.") }
            data.append(byte)
        }
        return data
    }
}
