import Foundation

public enum LinkPolicy {
    public static func external(_ input:String) -> URL? {
        guard !input.contains("\\"), !input.contains(where:{ $0.isWhitespace }),
              let u = URL(string:input), ["http","https"].contains(u.scheme?.lowercased() ?? ""),
              let host = u.host, !host.isEmpty, u.user == nil, u.password == nil else { return nil }
        return u
    }
    public static func invite(_ u:URL) -> String? {
        guard u.user == nil, u.password == nil, u.query == nil, u.port == nil,
              let parts = URLComponents(url:u,resolvingAgainstBaseURL:false) else { return nil }
        let token: String
        if u.scheme == "https" && u.host == TaktAPI.origin.host && (u.path == "/" || u.path.isEmpty),
           let hash = parts.percentEncodedFragment, hash.hasPrefix("invite=") {
            token = String(hash.dropFirst(7))
        } else if u.scheme == "takt" && u.host == "invite" && u.fragment == nil {
            token = String(parts.percentEncodedPath.dropFirst())
        } else { return nil }
        guard (1...120).contains(token.utf8.count), token.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) })
        else { return nil }
        return token
    }
}

public extension Value {
    var authorID: Int { self["sender_id"].int > 0 ? self["sender_id"].int : self["peer_user_id"].int > 0 ? self["peer_user_id"].int : id }
    var monogram: String {
        let source = self["avatar"].string
        if !source.isEmpty && source.count <= 3 && source.allSatisfy({ $0.isLetter || $0.isNumber }) { return source }
        return first("sender","display_name","title","username").initial
    }
    var avatarPath: (path:String,version:String,key:String)? {
        guard authorID > 0, let parts = URLComponents(string:self["avatar"].string),
              parts.scheme == nil, parts.host == nil, parts.fragment == nil,
              parts.percentEncodedPath == "/api/users/\(authorID)/avatar", let query = parts.queryItems, query.count == 1,
              query[0].name == "v", let v = query[0].value, !v.isEmpty, v.count <= 64, v.allSatisfy(\.isHexDigit) else { return nil }
        return (parts.path,v,"portrait-\(authorID)-\(v)")
    }
    var synopsis:String {
        if deleted { return ui("Сообщение удалено") }
        let files = attachments
        let file = files.first ?? self["last_attachment"]
        if file.present {
            let count = max(1,files.count,self[files.isEmpty ? "last_attachment_count" : "attachment_count"].int)
            let raw = first("body","last_message")
            if self["quote"].string.isEmpty && file.suppliesBody(raw,count:count) {
                if file["spoiler"].flag || files.contains(where:{ $0["spoiler"].flag }) { return ui("Вложение под спойлером") }
                if raw.isEmpty && !self["transcript"].string.isEmpty { return RichText.preview(self["transcript"].string) }
                return file.attachmentSummary(count)
            }
        }
        let body = first("quote","body","last_message","transcript")
        if !body.isEmpty { return RichText.preview(body) }
        if file["spoiler"].flag { return ui("Вложение под спойлером") }
        switch first("kind","last_kind") {
        case "voice": return ui("Голосовое сообщение")
        case "sticker": return ui("Стикер")
        case "gif": return "GIF"
        case "image","photo": return ui("Фото")
        case "video": return ui("Видео")
        default: return file.first("name","filename","original_name").nilIfEmpty ?? (file.present ? ui("Файл") : "")
        }
    }
}

public enum RichText {
    public enum Mark: Hashable, Sendable { case strong, italic, underline, strike, hidden, code, pre, quote }
    public struct Run: Sendable {
        public let text:String
        public let styles:Set<Mark>
        public let link:URL?
    }
    public static func preview(_ text:String, limit:Int = 360) -> String {
        if text.hasPrefix("__TAKT_STICKER__:") { return ui("Стикер") }
        var result = "", concealed = false
        for run in runs(text) {
            if run.styles.contains(.hidden) {
                if !concealed { result += "▰▰▰" }
                concealed = true
            } else {
                result += run.text
                concealed = false
            }
        }
        return String(result.prefix(max(0,limit))).replacingOccurrences(of:"\n",with:" ")
    }

    private static let marks:[(String,Set<Mark>)] = [
        ("***",[.strong,.italic]),("**",[.strong]),("__",[.underline]),("~~",[.strike]),("||",[.hidden]),("*",[.italic])
    ]
    public struct Inline: Equatable, Sendable {
        public let text:String
        public let isToken:Bool
    }
    private static let icons = try? NSRegularExpression(pattern:":(?:hots|takt)_[A-Za-z0-9-]{1,48}_[A-Za-z0-9_-]{1,64}:")
    public static func inline(_ run:Run) -> [Inline] {
        let text = run.text
        guard !run.styles.contains(.code), !run.styles.contains(.pre), run.link == nil,
              text.contains(":hots_") || text.contains(":takt_"), let icons else {
            return [Inline(text:text,isToken:false)]
        }
        var result:[Inline] = []
        var start = text.startIndex
        for found in icons.matches(in:text,range:NSRange(text.startIndex...,in:text)).prefix(128) {
            guard let range = Range(found.range,in:text) else { continue }
            if start < range.lowerBound { result.append(Inline(text:String(text[start..<range.lowerBound]),isToken:false)) }
            result.append(Inline(text:String(text[range]),isToken:true))
            start = range.upperBound
        }
        if start < text.endIndex { result.append(Inline(text:String(text[start...]),isToken:false)) }
        return result
    }
    public static func runs(_ text:String) -> [Run] {
        if text.isEmpty { return [] }
        let chars = Array(text.prefix(12000))
        var output = [Run]()
        func parse(_ start:Int, _ end:Int, _ depth:Int, _ styles:Set<Mark>, _ url:URL?) {
            if start >= end { return }
            var i = start, plain = ""
            func flush() {
                guard !plain.isEmpty else { return }
                output.append(Run(text:plain,styles:styles,link:url))
                plain = ""
            }
            if depth >= 6 {
                plain = String(chars[start..<end]); flush()
                return
            }
            var unmatched = Set<String>()
            var noLink = false
            func prefix(_ s:String,_ at:Int) -> Bool {
                at + s.count <= end && chars[at..<(at + s.count)].elementsEqual(s)
            }
            scan: while i < end {
                let c = chars[i]
                if c == "\\" && i+1 < end && "[]\\*_~|\u{60}>".contains(chars[i+1]) {
                    plain.append(chars[i+1]); i += 2; continue
                }
                if c == ">" && (i == start || chars[i-1] == "\n") && prefix("> ",i) {
                    let stop = chars[i..<end].firstIndex(of:"\n") ?? end
                    flush()
                    parse(i+2,stop,depth+1,styles.union([.quote]),url)
                    i = stop
                    continue
                }
                if c == "\u{60}" {
                    var n = 1
                    while i+n < end && chars[i+n] == c { n += 1 }
                    var pos = i+n
                    while pos < end {
                        if chars[pos] != c { pos += 1; continue }
                        let first = pos
                        while pos < end && chars[pos] == c { pos += 1 }
                        if pos-first == n {
                            var literal = String(chars[(i+n)..<first])
                            let block = n >= 3
                            if literal.hasPrefix(block ? "\n" : " ") && (block || literal.hasSuffix(" ")) && !literal.trimmed.isEmpty {
                                literal.removeFirst()
                                if literal.last == (block ? "\n" : " ") { literal.removeLast() }
                            }
                            flush()
                            output.append(Run(text:literal,styles:styles.union([block ? .pre : .code]),link:url))
                            i = pos
                            continue scan
                        }
                    }
                    plain += String(chars[i..<(i+n)]); i += n; continue
                }
                if c == "[" && !noLink && url == nil {
                    if let j = chars[(i+1)..<end].firstIndex(of:"]") {
                        if j > i+1 && prefix("](",j), let stop = chars[(j+2)..<end].firstIndex(of:")"),
                           let link = LinkPolicy.external(String(chars[(j+2)..<stop])) {
                            flush()
                            parse(i+1,j,depth+1,styles,link)
                            i = stop+1
                            continue
                        }
                    } else { noLink = true }
                }
                if (c == "h" || c == "H") && url == nil {
                    let p = String(chars[i..<min(end,i+8)]).lowercased()
                    if p.hasPrefix("http://") || p.hasPrefix("https://") {
                        var j = i
                        while j < end && !chars[j].isWhitespace && !"<>".contains(chars[j]) { j += 1 }
                        while j > i && ".,!?)]}»".contains(chars[j-1]) { j -= 1 }
                        let address = String(chars[i..<j])
                        if let link = LinkPolicy.external(address) {
                            flush()
                            output.append(Run(text:address,styles:styles,link:link))
                            i = j
                            continue
                        }
                    }
                }
                if "*_~|".contains(c) {
                    for (mark,style) in marks where mark.first == c && !unmatched.contains(mark) && prefix(mark,i) {
                        let first = i + mark.count
                        var j = first
                        while j+mark.count <= end && !prefix(mark,j) { j += 1 }
                        if j+mark.count > end { unmatched.insert(mark); continue }
                        if j > first {
                            flush()
                            parse(first,j,depth+1,styles.union(style),url)
                            i = j + mark.count
                            continue scan
                        }
                    }
                }
                plain.append(c); i += 1
            }
            flush()
        }
        parse(0,chars.count,0,[],nil)
        return output
    }
}
