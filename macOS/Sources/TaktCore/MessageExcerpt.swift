import Foundation

/// A preview is limited to the current message. Do not descend into its own
/// reply or expose hidden attachment names through text or accessibility.
public struct MessageExcerpt:Sendable {
    public let text:String
    public private(set) var host:String?
    public private(set) var attachment:Value?
    public private(set) var media:Value?
    public private(set) var concealed = false
    public private(set) var canExpand = false

    public init(_ row:Value,selection:String = "",forwarding:Bool = false,fallback:String = ui("Сообщение")) {
        if row.deleted { text = ui("Сообщение удалено"); return }
        let files = row.attachments
        if files.contains(where:{ $0["spoiler"].flag }) {
            concealed = true
            text = ui("Вложение под спойлером")
            return
        }
        let selected = selection.nilIfEmpty ?? row["quote"].string
        let body = selected.nilIfEmpty ?? row.first("body","transcript")
        let provider = row["media"]
        if let first = files.first {
            attachment = first
            let name = first.first("name","original_name","filename")
            if forwarding && !name.isEmpty {
                text = Self.clean(name)
                return
            }
            // Existing album captions can come from either sender locale.
            let automatic = ["Медиа","Media"].contains { body == $0 + " · \(files.count)" }
            if selected.isEmpty && (body.isEmpty || body == name || automatic) {
                let mime = first["content_type"].string.lowercased()
                if files.count > 1 { text = ui("Медиа") + " · \(files.count)" }
                else if mime.hasPrefix("image/") { text = ui("Фото") }
                else if mime.hasPrefix("video/") { text = ui("Видео") }
                else if first.kind == "voice" { text = ui("Голосовое сообщение") }
                else if mime.hasPrefix("audio/") { text = ui("Аудио") }
                else { text = Self.clean(name).nilIfEmpty ?? ui("Файл") }
                return
            }
        } else if provider.present {
            if provider["provider"].string == "takt" { media = provider }
            if provider["provider"].string == "giphy", let thumb = provider["preview_url"].string.nilIfEmpty {
                media = provider.updated(["url":.text(thumb)])
            }
            if selected.isEmpty && (body.isEmpty || body == "Стикер" || body == "GIF") {
                text = provider.kind == "sticker" ? ui("Стикер") : "GIF"
                return
            }
        } else if selected.isEmpty, let link = LinkPolicy.external(body.trimmed), let domain = link.host {
            let name = domain.lowercased().hasPrefix("www.") ? String(domain.dropFirst(4)) : domain
            host = name + (link.port.map { ":\($0)" } ?? "")
            let path = URLComponents(url:link,resolvingAgainstBaseURL:false)?.percentEncodedPath ?? ""
            let last = String(path.split(separator:"/").last ?? "")
            let label = Self.clean(last.removingPercentEncoding ?? last)
                .replacingOccurrences(of:#"(?i)\.(?:html?|php|aspx?)$"#,with:"",options:.regularExpression)
                .replacingOccurrences(of:#"[-_\s]+"#,with:" ",options:.regularExpression)
            text = label.trimmed.nilIfEmpty ?? ui("Ссылка")
            return
        }
        text = RichText.preview(body,limit:12000).nilIfEmpty ?? fallback
        canExpand = text.utf16.count > 100 || body.contains(where:\.isNewline)
    }

    private static func clean(_ text:String) -> String {
        text.replacingOccurrences(of:#"[\p{Cc}\p{Cf}]"#,with:"",options:.regularExpression).trimmed
    }
}
