import Foundation

public enum MediaVariant:String,CaseIterable,Sendable {
    case original, audio, full, hd = "1", low = "compat"
    public static func order(_ file:Value, choice:String) -> [MediaVariant] {
        let mime = file["content_type"].string.components(separatedBy:";").first?.lowercased() ?? ""
        if ["audio/webm","audio/ogg"].contains(mime) { return [.original,.audio] }
        guard mime.hasPrefix("video/") else { return [.original] }
        switch choice {
        case "hd": return [.hd]
        case "low": return [.low]
        case "original": return [.original]
        case "full": return [.full]
        default: return [.original,.full,.hd,.low]
        }
    }
}

public extension TaktAPI {
    func rendition(_ file:Value,variant:MediaVariant) async throws -> Data {
        guard file.id > 0, MediaVariant.order(file,choice:"auto").contains(variant) else { throw ServiceError("Формат не поддерживается") }
        let path = "attachments/\(file.id)"
        if variant == .original { return try await bytes(path) }
        let pending = ["playback":variant.rawValue,"playback_status":"1"]
        let ready = ["playback":variant.rawValue,"playback_ready":"1"]
        // Older servers may return the original instead of an audio status.
        // Never label those bytes as AAC. Fetch the result only after "ready".
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by:.seconds(variant == .audio ? 55 : 125))
        while clock.now < deadline {
            try Task.checkCancellation()
            let payload = try await send(path,query:pending)
            switch payload["state"].string {
            case "ready":
                do { return try await bytes(path,query:ready) }
                catch let error as ServiceError where error.code == "PLAYBACK_PREPARING" {}
            case "queued","preparing": break
            default: throw ServiceError("Сервер не смог подготовить запись")
            }
            try await Task.sleep(for:.seconds(min(6,max(1,payload["retry_after"].int))))
        }
        throw ServiceError("Запись ещё готовится. Попробуйте позже.")
    }
}
