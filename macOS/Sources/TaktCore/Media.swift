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
    static func playbackDelay(_ state:Value,attempt:Int) -> Int {
        let hint = state["retry_after_ms"].int
        guard hint > 0 else { return 1000 * min(6,max(1,state["retry_after"].int)) }
        let delay = [250,500,1000,2000,3000][min(max(0,attempt),4)]
        return min(6000,max(hint,delay))
    }
    func rendition(_ file:Value,variant:MediaVariant) async throws -> Data {
        guard file.id > 0, MediaVariant.order(file,choice:"auto").contains(variant) else { throw ServiceError(ui("Формат не поддерживается")) }
        let path = "attachments/\(file.id)"
        if variant == .original { return try await bytes(path) }
        let pending = ["playback":variant.rawValue,"playback_status":"1"]
        let ready = ["playback":variant.rawValue,"playback_ready":"1"]
        // Older servers may return the original instead of an audio status.
        // Never label those bytes as AAC. Fetch the result only after "ready".
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by:.seconds(variant == .audio ? 55 : 125))
        var attempt = 0
        while clock.now < deadline {
            try Task.checkCancellation()
            let payload = try await send(path,query:pending)
            switch payload["state"].string {
            case "ready":
                do { return try await bytes(path,query:ready) }
                catch let error as ServiceError where error.code == "PLAYBACK_PREPARING" {}
            case "queued","preparing": break
            default: throw ServiceError(ui("Сервер не смог подготовить запись"))
            }
            let ms = Self.playbackDelay(payload,attempt:attempt)
            try await Task.sleep(for:.milliseconds(ms))
            attempt += 1
        }
        throw ServiceError(ui("Запись ещё готовится. Попробуйте позже."))
    }
}
