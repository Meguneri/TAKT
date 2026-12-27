import Foundation
import TaktCore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

actor MemoryStorage: LocalStorage {
    private var items: [String:Data] = [:]
    func read(_ key: String) async throws -> Data? { items[key] }
    func write(_ data: Data?, to key: String) async throws { items[key] = data }
}

@main enum Contract {
    static func main() async {
        #if DEBUG
        do {
            guard CommandLine.arguments.count == 2, let port = UInt16(CommandLine.arguments[1]) else {
                throw ServiceError("Only the isolated test server is supported")
            }
            try await check(port:port)
            print("Takt native contract OK")
        } catch {
            let message = "Native contract failed. \(error)\n"
            FileHandle.standardError.write(Data(message.utf8))
            exit(1)
        }
        #else
        exit(2)
        #endif
    }

    static func require(_ ok: Bool, _ scenario: String) throws {
        if !ok { throw ServiceError(scenario) }
    }

    #if DEBUG
    @MainActor static func check(port: UInt16) async throws {
        let first = TaktAPI(fixturePort:port)
        let second = TaktAPI(fixturePort:port)
        let fresh = try await first.send("session")
        try require(fresh["demo_available"].flag && !fresh["authenticated"].flag,"Isolated fixture")
        try await first.send("auth/demo",.post,[:])
        let session = try await first.send("session")
        let me = session["user"].id
        try require(me>0,"Demo login")
        let username = "contractswift"
        let auth: Value = ["username":.text(username), "display_name":"Рита", "password":.text(.newID), "source":"macos"]
        try await second.send("auth/register",.post,auth)
        let peer = try await second.send("session")["user"].id
        try require(peer>0 && peer != me,"Account isolation")
        let chat = try await first.send("chats",.post,["kind":"direct","usernames":[.text(username)]])["chat"].id
        let starting = try await second.state()
        try require(chat > 0 && starting["chats"].items.contains(where: { $0.id == chat }),"Direct conversation")
        let copy = Draft("Привет, native + #1")
        let item = Outgoing(owner:me,chat:chat,draft:copy)
        var queue = DeliveryState(owner:me)
        try queue.enqueue(item)
        let sent = try await first.sendMessage(item)
        let retry = try await first.sendMessage(item)
        try require(sent.id == retry.id,"Accepted response lost")
        let updates = try await second.poll(starting["event_cursor"].int,seconds:0)
        try require(!updates["events"].items.isEmpty,"Realtime")
        var history = Conversation(chat)
        try require(history.apply(try await second.history(chat),at:.latest),"Initial page")
        try require(history.messages.filter{ $0.id == sent.id }.count == 1 && !history.messages[0].mine,"Exactly once")
        try await second.read(chat,through:sent.id)
        let marked = try await first.history(chat)["messages"].items
        try require(marked.first?["read_at"].present == true && marked.first?["delivered_at"].present == true,"Read and delivered")
        let reply = Draft("Добрый день",replyingTo:sent.id,excerpt:"Привет")
        try await second.draft(chat,reply)
        try require(try await second.state()["drafts"].items.contains(where:{ Draft(record:$0) == reply }),"Reply draft")
        let response = try await second.sendMessage(Outgoing(owner:peer,chat:chat,draft:reply))
        try require(response["reply"].id == sent.id,"Quoted reply")
        let changed = try await second.edit(response.id,text:"Привет с Mac")
        try require(changed["edited_at"].present,"Edit")
        let thumbs = try await first.react(to:response.id,emoji:"👍",active:true)
        try require(thumbs["reactions"].items.count == 1,"Reaction")
        try require(try await first.setPinned(sent.id,on:true).count == 1,"Pin")
        try require(try await first.setPinned(sent.id,on:false).isEmpty,"Unpin")
        let image = Data(base64Encoded:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")!
        let files = (1...2).map { LocalUpload(name:"Маяк \($0).png",mime:"image/png",spoiler:$0==1) }
        let album = Outgoing(owner:me,chat:chat,draft:Draft("Снимки",replyingTo:response.id),uploads:files)
        let media = try await first.sendMessage(album,load:{ _ in image })
        let repeated = try await first.sendMessage(album,load:{ _ in image })
        try require(repeated.id == media.id && media.attachments.count == 2,"Album replay")
        let photo = media.attachments[0].id
        try require(try await second.bytes("attachments/\(photo)") == image,"Attachment bytes")
        let page = try await second.history(chat,count:2)
        try require(history.apply(page,at:.latest),"Page with limit")
        if let cursor = history.older {
            try require(history.apply(try await second.history(chat,at:.before(cursor)),at:.before(cursor)),"Older page")
        }
        try require(history.messages.map(\.id) == [sent.id,response.id,media.id],"Ordered history")
        try require(queue.seenInHistory(marked) == [item.id],"Queue reconciliation")
        let saved = try await first.state()["chats"].items.first(where:\.isSaved)?.id ?? 0
        let forwarded = try await first.sendMessage(Outgoing(owner:me,chat:saved,forward:media.id))
        try require(forwarded.attachments.count == 2,"Saved album")
        try require(try await first.search("Снимки",chat:chat)["results"].items.contains(where: { $0.id == media.id }),"Search")
        try await second.send("messages/\(response.id)",.delete)
        let storage = MemoryStorage()
        var pending = DeliveryState(owner:me)
        let queued = Outgoing(owner:me,chat:chat,draft:Draft("После восстановления сети"))
        try pending.enqueue(queued)
        // Accept the message on the server but retain the unacknowledged local item.
        let accepted = try await first.sendMessage(queued)
        try await storage.write(JSONEncoder().encode(pending),to:"delivery")
        let workspace = Workspace(api:first,disk:storage)
        try await workspace.boot()
        workspace.openChat(chat)
        for _ in 0..<125 {
            if workspace.pending.items.isEmpty && !workspace.loading { break }
            try await Task.sleep(nanoseconds:60_000_000)
        }
        try await workspace.waitForWrites()
        try require(workspace.pending.items.isEmpty,"Durable queue drained")
        let delivered = try await second.history(chat)["messages"].items
        try require(delivered.filter { $0["client_id"].string == queued.id }.map(\.id) == [accepted.id],"Replay after restart")
        workspace.updateDraft(Draft("Не отправлять"))
        try await workspace.waitForWrites()
        let check = try await storage.read("delivery") ?? Data()
        let stored = try JSONDecoder().decode(DeliveryState.self,from:check)
        try require(stored.drafts[chat]?.text.body == "Не отправлять","Crash-safe local draft")
        print("Durable queue, history and draft OK")
        try await first.send("auth/logout",.post,[:])
        print("First sign-out OK")
        workspace.finish(revoked:false)
        try require(workspace.chat.messages.isEmpty && workspace.composer.text.empty,"Hide prior account")
        do {
            _ = try await first.history(chat)
            throw ServiceError("Logged out transport still writable")
        } catch is CancellationError {}
        print("Detached old profile OK")
        try await second.send("auth/logout",.post,[:])
    }
    #endif
}
