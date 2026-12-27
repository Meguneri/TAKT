#if DEBUG && PRIVATE_REVIEW
import Foundation
import TaktCore

extension Contract {
    // No public service, relay or production account is used by this check.
    static func checkPrivate() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("takt-mac-check-"+UUID().uuidString,isDirectory:true)
        let first = try PrivateClient(owner:123,directory:directory)
        let password = Value.text(UUID().uuidString)
        let overview = try await first.send("unlock",["create":true,"passphrase":password])
        let device = overview["device"].string
        try require(!device.isEmpty && overview["rooms"].items.isEmpty,"Private first run")
        let request = try await first.send("offer",["personal":false])
        try require(!request["packet"].string.isEmpty && !request["comparison"].string.isEmpty,"Offline enrollment")
        _ = try await first.send("cancel_offer",["packet":request["packet"]])
        let rows:Value = [["time":1700000000,"name":"Local","text":"Изолированная проверка"]]
        do {
            _ = try await first.send("import",["title":"Local","consent":false,"rows":rows])
            throw ServiceError("Private import without consent")
        } catch let problem as ServiceError where problem.code == "denied" {}
        let archive = try await first.send("import",["title":"Local","consent":true,"rows":rows])
        _ = try await first.send("lock")
        do {
            _ = try await first.send("list")
            throw ServiceError("List returned after lock")
        } catch let problem as ServiceError where problem.code == "locked" {}
        let second = try PrivateClient(owner:456,directory:directory)
        let other = try await second.send("unlock",["create":true,"passphrase":password])
        try require(other["device"] != overview["device"] && other["archives"].items.isEmpty,"Accounts isolated")
        second.close()
        do {
            _ = try await second.send("list")
            throw ServiceError("Revoked session reused")
        } catch is CancellationError {}
        let opened = try await first.send("unlock",["create":false,"passphrase":password])
        try require(opened["device"].string == device,"Changed private device")
        let items = try await first.send("archive",["id":archive,"query":"ИЗОЛИРОВАННАЯ"])
        try require(items["rows"].items.first?["text"] == rows.items.first?["text"],"Archive round trip")
        _ = try await first.send("delete_archive",["id":archive])
        let data = Data([0,127,254,255])
        try require(try PrivateClient.decode(PrivateClient.encode(data),maximum:4) == data,"File encoding")
        do {
            _ = try PrivateClient.decode("_z==",maximum:4)
            throw ServiceError("Bad base64url")
        } catch let problem as ServiceError where problem.code == "invalid" {}
        first.close()
        if PrivateClient.localFixture { try await testRooms() }
        print("Private Swift and Rust contract OK")
    }
}
#endif

#if DEBUG && PRIVATE_REVIEW
extension Contract {
    @MainActor static func testRooms() async throws {
        guard PrivateClient.localFixture else { throw ServiceError("Local relay required") }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("takt-mac-check-"+UUID().uuidString)
        let owner = PrivateSession(), guest = PrivateSession()
        defer { owner.lock(); guest.lock() }
        let pass = UUID().uuidString
        try await owner.unlock(pass,create:true,owner:1,directory:directory)
        try await guest.unlock(UUID().uuidString,create:true,owner:2,directory:directory)
        let room = try await owner.request("create",["title":"Встреча","alias":"Алиса","personal":false])
        let key = try await guest.request("offer",["personal":false])
        let answer = try await owner.request("invite",["room":room,"packet":key["packet"],"code":key["comparison"],"alias":"Боб"])
        let joined = try await guest.request("join",["packet":answer["packet"],"code":answer["comparison"],"personal":false])
        try require(joined == room,"Room ID")
        for party in [guest,owner,owner,guest] { try await party.request("sync",["room":room]) }
        try await owner.open(room)
        try await guest.open(room)
        try require(owner.room["ready"].flag && owner.room["comparison"] == guest.room["comparison"],"Roster")
        try require(owner.room["members"].items.contains { $0["key"] == guest.me && $0["retry"].flag },"Roster retry available")
        let repeated = try await owner.request("redeliver_membership",["room":room,"device":guest.me])
        try require(repeated.int == 1,"Only the roster is repeated")
        try await exchange(owner,guest,room)
        try require(guest.room["ready"].flag && guest.room["messages"].items.isEmpty,"Duplicate roster is a no-op")
        owner.setText("Первая строка")
        try await owner.flush()
        try await owner.navigate(.index)
        try await owner.open(room)
        try require(owner.text == "Первая строка","Saved draft")
        let bytes = Data(repeating:68,count:210000)
        owner.attach(["name":"note.txt","data":.text(PrivateClient.encode(bytes))])
        try await guest.navigate(.index)
        try await owner.post()
        try await owner.request("sync",["room":room])
        for _ in 0..<100 {
            if guest.index["rooms"].items.first?["count"].int == 1 { break }
            try await Task.sleep(nanoseconds:100_000_000)
        }
        try require(guest.screen == .index && !guest.room.present && guest.index["rooms"].items.first?["count"].int == 1,
                    "Delivery without opening a private conversation")
        try await guest.open(room)
        try await exchange(owner,guest,room)
        guard let message = guest.room["messages"].items.first else { throw ServiceError("No private message") }
        try require(message["text"] == "Первая строка" && guest.room["messages"].items.count == 1,"One post")
        let file = try await guest.request("file",["room":room,"id":message["id"],"preview":false])
        try require(try PrivateClient.decode(file["data"].string,maximum:bytes.count) == bytes,"Chunked file")
        try await guest.act(["type":"react","target":message["id"],"emoji":"👍"])
        try await guest.select(message)
        guest.setText("Готово")
        try await guest.post()
        try await exchange(guest,owner,room)
        let messages = owner.room["messages"].items
        try require(messages.count == 2 && messages.last?["reply"] == message["id"],"Reply")
        try require(messages.first?["reactions"][guest.me.string] == "👍","Reaction")
        let password = Value.text(UUID().uuidString)
        let save = try await owner.request("backup",["room":room,"passphrase":password,"include_files":true])
        let archive = try await owner.request("restore",["data":save,"passphrase":password])
        try await owner.readArchive(archive)
        try require(owner.history["rows"].items.count == 2,"Archive")
        try await owner.request("revoke",["room":room,"device":guest.me])
        try await exchange(owner,guest,room)
        try require(!guest.room["ready"].flag && guest.room["removed"].flag,"Removed device")
        owner.lock()
        try require(!owner.index.present && !owner.room.present && !owner.upload.present && !owner.history.present && owner.text.isEmpty,"Screen lock")
        print("Two Swift sessions via isolated Rust relay OK")
    }

    @MainActor static func exchange(_ a:PrivateSession,_ b:PrivateSession,_ room:Value) async throws {
        for p in [a,b,a,b] where !p.room["removed"].flag {
            try await p.request("sync",["room":room])
            try await p.refresh()
        }
    }
}
#endif
