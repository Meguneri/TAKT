import Foundation

/// User-facing dates are inclusive local days. The API uses an exclusive end.
public struct SearchDates: Equatable, Sendable {
    private let lower:Date?
    private let upper:Date?
    public let isValid:Bool
    public var isEmpty:Bool { isValid && lower == nil && upper == nil }

    public init(from:Date?,through:Date?,calendar:Calendar = .current) {
        lower = from.map { calendar.startOfDay(for:$0) }
        upper = through.flatMap { calendar.dateInterval(of:.day,for:$0)?.end }
        if let lower, let upper { isValid = lower < upper }
        else { isValid = through == nil || upper != nil }
    }

    /// Invalid bounds must never fall back to an unrestricted search.
    public var parameters:[String:String]? {
        guard isValid else { return nil }
        guard !isEmpty else { return [:] }
        let iso = ISO8601DateFormatter()
        iso.formatOptions.insert(.withFractionalSeconds)
        var result = [String:String]()
        if let lower { result["from"] = iso.string(from:lower) }
        if let upper { result["until"] = iso.string(from:upper) }
        return result
    }
}

/// A plain-text excerpt for navigation. Only visible text participates in
/// highlighting. Tapping the result still uses the original message ID.
public struct SearchPreview: Sendable {
    public enum Source: Sendable { case message, transcript, file }
    public struct Part: Sendable {
        public let text:String
        public let highlighted:Bool
    }
    public let row:Value
    public let source:Source
    public let parts:[Part]
    public var text:String { parts.map(\.text).joined() }
    public var matched:Bool { parts.contains(where:\.highlighted) }
    public var thumbnail:Value? {
        guard !row.deleted else { return nil }
        return row.attachments.first { file in
            let type = file["content_type"].string
            return file.id > 0 && !file["spoiler"].flag && (type.hasPrefix("image/") ||
                type.hasPrefix("video/") || ["image","photo","video"].contains(file.kind))
        }
    }

    public init(_ row:Value, query:String) {
        self.row = row
        let phrase = Self.fold(String(query.trimmed.prefix(200)))
        guard !row.deleted, !phrase.isEmpty else {
            source = .message
            parts = [Part(text:row.synopsis,highlighted:false)]
            return
        }
        let words = phrase.split { !$0.isLetter && !$0.isNumber && $0 != "_" }
        let terms = Set(words.isEmpty ? [phrase] : words.map(String.init))
        var fields:[(Source,String)] = [
            (.message,RichText.preview(row["body"].string,limit:12000)),
            (.transcript,row["transcript"].string)
        ]
        for file in row.attachments where !file["spoiler"].flag {
            fields.append((.file,file.first("name","filename","original_name")))
        }
        var best = 0
        var choice = (Source.message,"")
        for (kind,value) in fields where !value.isEmpty {
            let normalized = Self.fold(value)
            let score = terms.reduce(0) { $0 + (normalized.contains($1) ? 1 : 0) }
            if score > best {
                choice = (kind,value)
                best = score
                if score == terms.count { break }
            }
        }
        source = choice.0
        parts = best == 0 ? [Part(text:row.synopsis,highlighted:false)] : Self.excerpt(choice.1,terms:terms)
    }

    private static func fold(_ text:String) -> String {
        // Match the server's Cyrillic yo → e search normalization.
        text.precomposedStringWithCompatibilityMapping.lowercased().replacingOccurrences(of:"\u{0451}",with:"\u{0435}")
    }

    // NFKC can expand a single character, and some emoji contain several
    // scalars. Map back to whole original characters before clipping or marking.
    private static func excerpt(_ text:String,terms:Set<String>) -> [Part] {
        let characters = Array(text)
        var mapped = [Int]()
        var normalized = ""
        if characters.count == text.utf16.count && text.unicodeScalars.allSatisfy({
            $0.value < 128 || (0x0400...0x04ff).contains($0.value)
        }) {
            normalized = fold(text)
            mapped = Array(characters.indices)
        } else {
            for (offset,character) in characters.enumerated() {
                let piece = fold(String(character))
                normalized += piece
                mapped.append(contentsOf:repeatElement(offset,count:piece.utf16.count))
            }
        }
        let haystack = normalized as NSString
        var marked = [Bool](repeating:false,count:characters.count)
        for term in terms {
            var start = 0
            while start < haystack.length {
                let hit = haystack.range(of:term,options:.literal,range:NSRange(location:start,length:haystack.length-start))
                guard hit.location != NSNotFound && hit.length > 0 else { break }
                start = NSMaxRange(hit)
                for index in mapped[hit.location]...mapped[start-1] { marked[index] = true }
            }
        }
        let first = marked.firstIndex(of:true) ?? 0
        let start = max(0,first-55)
        let end = min(characters.count,max(start+220,first+(terms.map(\.count).max() ?? 0)))
        var values = [Part]()
        if start > 0 { values.append(Part(text:"…",highlighted:false)) }
        var cursor = start
        while cursor < end {
            let highlighted = marked[cursor]
            var next = cursor+1
            while next < end && marked[next] == highlighted { next += 1 }
            values.append(Part(text:String(characters[cursor..<next]),highlighted:highlighted))
            cursor = next
        }
        if end < characters.count { values.append(Part(text:"…",highlighted:false)) }
        return values
    }

    public static func nextCursor(_ result:Value,previous:Int) throws -> Int {
        guard result["next_before"].present else { return 0 }
        let next = result["next_before"].int
        guard next > 0 && (previous == 0 || next < previous) else {
            throw ServiceError(ui("Поиск не продвинулся. Попробуйте ещё раз."))
        }
        return next
    }
}

public extension SearchPreview {
    static func matches(chat:Value,query:String) -> Bool {
        guard chat.id > 0, !chat["trashed_at"].present, !chat["removed_at"].present else { return false }
        let terms = fold(query).split(whereSeparator:\.isWhitespace)
        guard !terms.isEmpty else { return false }
        let text = fold(chat.title + " @" + chat["peer_username"].string)
        return terms.allSatisfy { text.contains(String($0)) }
    }
}

/// Capture the account and group admission at request time. A search panel
/// may outlive a move to another account or an invitation back to a group.
public struct SearchItem:Sendable {
    public let origin:MediaOrigin
    public let preview:SearchPreview
    public var row:Value { preview.row }

    public static func prepare(_ candidates:[Value],query:String,chat:Int,owner:Int,rooms:[Value]) async -> [SearchItem] {
        var items = [SearchItem]()
        for row in candidates {
            if Task.isCancelled { return [] }
            guard !row.deleted, let origin = MediaOrigin(row,sharedChat:chat,owner:owner,rooms:rooms) else { continue }
            items.append(SearchItem(origin:origin,preview:SearchPreview(row,query:query)))
        }
        return items
    }

    public static func filter(_ items:[SearchItem],query:String) async -> [SearchItem] {
        var result = [SearchItem]()
        for item in items {
            if Task.isCancelled { return [] }
            let preview = SearchPreview(item.row,query:query)
            if preview.matched { result.append(SearchItem(origin:item.origin,preview:preview)) }
        }
        return result
    }
}
