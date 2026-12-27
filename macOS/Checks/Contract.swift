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
            #if PRIVATE_REVIEW
            if Array(CommandLine.arguments.dropFirst()) == ["--private"] { try await checkPrivate(); return }
            #endif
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
    static func exerciseCalls(first:TaktAPI,second:TaktAPI,chat:Int) async throws {
        let link = try await first.dial(chat,video:true)
        let view = try await second.state()["incoming_call"]
        try require(CallLink(view)?.id == link.id,"Incoming video call")
        _ = try await second.callRoutes(link)
        let offer = CallSignal.offer("v=0")
        try await first.signal(link,offer)
        let one = try await second.signals(link,after:0)
        try require(one.count == 1 && CallSignal(one[0]["payload"]) == offer,"Video offer")
        try await first.signal(link,.candidate("candidate:fixture",0,"s"))
        let secondPage = try await second.signals(link,after:one[0].id)
        try require(secondPage.count == 1 && secondPage[0].id > one[0].id,"Candidate cursor")
        try await second.signal(link,.answer("v=0"))
        try await second.callStatus(link,"active")
        try require(try await first.checkCall(link).status == "active","Accepted call")
        try await second.signal(link,.restart)
        let answers = try await first.signals(link,after:0)
        try require(answers.count == 2 && CallSignal(answers[1]["payload"]) == .restart,"Restart without redial")
        try await first.callStatus(link,"ended")
        try require(try await second.checkCall(link).ended,"Terminal call")
        do {
            try await second.callStatus(link,"active")
            throw ServiceError("Call unexpectedly reopened")
        } catch let error as ServiceError where error.status == 409 {}
        print("Two-account call signaling, cursor, restart request and termination OK")
    }
    static func checkSettings(admin:TaktAPI,user:TaktAPI,avatar:Data) async throws {
        try await checkAppearance(user)
        let record = try await user.send("profile",.patch,["display_name":"Маргарита","bio":"Маяк"])
        try require(record["user"]["bio"].string == "Маяк","Profile")
        let photo = Upload(name:"photo.png",mime:"image/png",data:avatar)
        let picture = try await user.send("profile/avatar",.put,[:],files:[photo])
        try require(picture["user"]["avatar"].string.hasPrefix("/api/users/"),"Avatar")
        try await user.send("profile/avatar",.delete)
        let devices = try await user.send("sessions")["sessions"].items
        try require(devices.contains(where: { $0["current"].flag }),"Device identification")
        let data:Value = ["kind":"bug","details":"Проверка нового клиента","version":"0.8.210","platform":"macos"]
        let ticket = try await user.send("support",.post,data)
        try require(ticket.id > 0,"Text support")
        let media = try await user.send("support",.post,data,files:[Upload("screenshot",name:"screen.png",mime:"image/png",data:avatar)])
        try require(media.id > ticket.id,"Screenshot support")
        do {
            try await user.send("admin/overview")
            throw ServiceError("Admin endpoint accepted a non-administrator")
        } catch let error as ServiceError where error.status == 403 {}
        try require(try await admin.send("account/security")["admin"].flag,"Admin permission")
        try require(try await admin.send("admin/overview")["daily"].items.count == 7,"Admin overview")
        let queue = try await admin.send("admin/queue",query:["kind":"bug","status":"open"])["items"].items
        try require(queue.count == 2 && queue.first?["has_image"].flag == true,"Support inbox")
        try require(try await !admin.bytes("admin/screenshots/\(media.id)").isEmpty,"Support screenshot")
        let path = "admin/queue/support/\(ticket.id)"
        let step:Value = ["previous":"open","status":"in_progress","note":"Принято"]
        try await admin.send(path,.patch,step)
        do {
            try await admin.send(path,.patch,step)
            throw ServiceError("Concurrent admin change lost")
        } catch let error as ServiceError where error.status == 409 {}
        let log = try await admin.send("admin/log",query:["source":"support","case_id":String(ticket.id)])
        try require(log["items"].items.count == 2,"Case history")
        print("Profile, devices, support, permissions and admin history OK")
    }
    @MainActor static func check(port: UInt16) async throws {
        let credentials = SavedCredentials()
        let first = TaktAPI(fixturePort:port,persist:{ credentials.store($0) })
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
        let newReceipts = starting["receipt"].string == "client-v1"
        let updates = try await second.poll(starting["event_cursor"].int,seconds:0,receipts:newReceipts)
        try require(!updates["events"].items.isEmpty,"Realtime")
        var history = Conversation(chat)
        try require(history.apply(try await second.history(chat),at:.latest),"Initial page")
        try require(history.messages.filter{ $0.id == sent.id }.count == 1 && !history.messages[0].mine,"Exactly once")
        if newReceipts {
            let firstCheck = try await first.history(chat)["messages"].items
            try require(firstCheck.first?["delivered_at"].present == false,"Event fetch cannot confirm delivery")
            for _ in 0..<2 { try await second.confirmDelivery([sent.id]) }
            let check = try await first.history(chat)["messages"].items
            try require(check.first?["delivered_at"].present == true && check.first?["read_at"].present == false,"Delivered before read")
            print("Client receipts verified")
        }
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
        try await exerciseCalls(first:first,second:second,chat:chat)
        try await checkSettings(admin:first,user:second,avatar:image)
        let files = (1...2).map { LocalUpload(name:"Маяк \($0).png",mime:"image/png",spoiler:$0==1) }
        let album = Outgoing(owner:me,chat:chat,draft:Draft("Снимки",replyingTo:response.id),uploads:files)
        let media = try await first.sendMessage(album,load:{ _ in image })
        let repeated = try await first.sendMessage(album,load:{ _ in image })
        try require(repeated.id == media.id && media.attachments.count == 2,"Album replay")
        let matches = try await second.search("Маяк 2",chat:chat)["results"].items
        let results = await SearchItem.prepare(matches,query:"Маяк 2",chat:chat,owner:peer,rooms:try await second.state()["chats"].items)
        let match = results.first { $0.row.id == media.id }
        try require(match?.preview.source == .file && match?.preview.text == "Маяк 2.png" &&
                    match?.preview.thumbnail?.id == media.attachments[1].id,"File search matches a visible album member")
        print("File search, origin and spoiler-safe thumbnail OK")
        let photo = media.attachments[0].id
        try require(try await second.bytes("attachments/\(photo)") == image,"Attachment bytes")
        let part = try await second.attachmentPart(photo,owner:peer,range:3..<17)
        try require(part.partial && part.total == image.count && part.bytes == image.subdata(in:3..<17),"Authenticated byte range")
        let tail = try await second.attachmentPart(photo,owner:peer,range:(image.count-4)..<(image.count+9))
        try require(tail.partial && tail.bytes == image.suffix(4),"Range at end of file")
        do {
            _ = try await second.attachmentPart(photo,owner:me,range:0..<1)
            throw ServiceError("Attachment read used the wrong account")
        } catch is CancellationError {}
        print("Authenticated media ranges, end of file and account boundary OK")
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
        try await checkSaved(first,other:second,port:port,credentials:credentials.read(),
                             source:media.id,destination:saved,copy:forwarded.id)
        try require(try await first.search("Снимки",chat:chat)["results"].items.contains(where: { $0.id == media.id }),"Search")
        let notices = try await first.notifySettings(chat:chat)
        _ = try await first.saveNotifications(notices["settings"],chat:chat,mode:"mentions")
        try require(try await first.notifySettings(chat:chat)["chat"]["mode"].string == "mentions","Per chat notification mode")
        try await first.schedule(sent,at:Date().addingTimeInterval(3600),note:"Ровно через час")
        let reminder = try await first.state()["inbox"].items.first { $0["message_id"].int == sent.id && $0["status"].string == "later" }
        try require(reminder != nil,"Reminder appears in inbox")
        if let reminder { try await first.send("inbox/\(reminder.id)",.patch,["status":"done"]) }
        let sticker:Value = ["kind":"sticker","provider":"takt","provider_id":"hots-murky"]
        let sentSticker = try await first.sendMessage(Outgoing(owner:me,chat:chat,media:sticker))
        try require(sentSticker["media"]["provider_id"].string == "hots-murky","Original sticker catalog")
        try await first.send("media/favorites/takt/hots-murky",.put,sticker)
        try await first.send("emoji/favorites",.put,["emoji":"👍"])
        let favorites = try await first.send("media/favorites",query:["include":"takt","emoji":"1"])["favorites"].items
        try require(favorites.contains(where:{ $0["provider_id"].string == "👍" }) &&
            favorites.contains(where:{ $0["provider_id"].string == "hots-murky" }),"Emoji and stickers saved")
        let shared = try await first.send("chats/\(chat)/shared",query:["kind":"stickers"])
        try require(shared["messages"].items.contains(where:{ $0.id == sentSticker.id }),"Shared materials")
        try await second.send("messages/\(response.id)",.delete)
        try await groups(owner:first,member:second,peer:peer,username:username)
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
        try await checkReadBoundary(workspace,sender:second,chat:chat)
        workspace.updateDraft(Draft("Не отправлять"))
        try await workspace.waitForWrites()
        let check = try await storage.read("delivery") ?? Data()
        let stored = try JSONDecoder().decode(DeliveryState.self,from:check)
        try require(stored.drafts[chat]?.text.body == "Не отправлять","Crash-safe local draft")
        try workspace.insertPin("https://www.pinterest.com/pin/123/?utm_source=fixture",into:chat)
        try require(workspace.composer.text.body == "Не отправлять\nhttps://www.pinterest.com/pin/123/","Pin goes into the existing draft only")
        try require(!workspace.sending.isEmpty || workspace.pending.items.isEmpty,"No auto-send")
        try await workspace.waitForWrites()
        print("Durable queue, history and draft OK")
        try await checkAdminActions(admin:first,user:second,chat:chat)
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
        try await checkProfileRemoval(port:port)
    }

    static func checkProfileRemoval(port:UInt16) async throws {
        let api = TaktAPI(fixturePort:port)
        let fixture = try await api.send("session")
        try require(fixture["demo_available"].flag && !fixture["authenticated"].flag,"Isolated removal fixture")
        let username = "localcleanup", password = String.newID
        try await api.send("auth/register",.post,["username":.text(username),"display_name":"Local fixture",
                                                "password":.text(password),"source":"macos"])
        let profile = try await api.send("session")["user"]
        let credentials:Value = ["confirmation":.text(username),"current_password":.text(password)]
        do {
            _ = try await api.deleteProfile(account:profile,credentials:credentials.updated(["current_password":"invalid"]))
            throw ServiceError("Removal accepted invalid confirmation")
        } catch let problem as ServiceError where problem.status == 403 {}
        let stillActive = try await api.state()["current_user"]
        try require(profile.id > 0 && stillActive.id == profile.id,"Removal refusal preserved account")
        let confirmation = try await api.deleteProfile(account:profile,credentials:credentials)
        try require(confirmation?.owner == profile.id,"Removal positively acknowledged")
        print("Isolated removal refusal and confirmed profile boundary OK")
    }
    #endif
}
