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
        print("Private Swift and Rust contract OK")
    }
}
#endif
