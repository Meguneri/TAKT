import Foundation

public extension LinkPolicy {
    static func pinterest(_ link:URL) -> Bool {
        guard link.scheme == "https", link.user == nil, link.password == nil, link.port == nil,
              let host = link.host?.lowercased() else { return false }
        let parts = host.split(separator:".",omittingEmptySubsequences:false)
        return parts.count == 3 && parts[1] == "pinterest" && parts[2] == "com" &&
            (parts[0] == "www" || (parts[0].count == 2 && parts[0].allSatisfy { $0.isASCII && $0.isLetter }))
    }
    static func pin(_ input:String) -> String? {
        guard let url = external(input), pinterest(url),
              let path = URLComponents(url:url,resolvingAgainstBaseURL:false)?.percentEncodedPath,
              path.hasPrefix("/pin/") else { return nil }
        var id = path.dropFirst(5)
        if id.last == "/" { id = id.dropLast() }
        guard (1...40).contains(id.count), id.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return "https://www.pinterest.com/pin/\(id)/"
    }
}

public extension Workspace {
    func insertPin(_ input:String,into id:Int) throws {
        guard let link = LinkPolicy.pin(input), id > 0, account.id > 0, pending.owner == account.id,
              let chat = chats.first(where:{ $0.id == id }), chat.writable,
              pending.drafts[id]?.visible(in:chat) != false else { throw ServiceError(ui("Выберите доступный чат и ссылку на пин")) }
        let draft = pending.drafts[id]
        var text = draft?.text ?? Draft()
        text.body += (text.body.isEmpty || text.body.hasSuffix("\n") ? "" : "\n") + link
        guard text.body.unicodeScalars.count <= 12000 else { throw ServiceError(ui("В черновике недостаточно места для ссылки")) }
        var updated = LocalDraft(text,files:draft?.files ?? [])
        updated.admission = chat.admission
        pending.edit(chat:id,draft:updated)
        saveDelivery()
        changed()
        scheduleDraft(id)
    }
}
