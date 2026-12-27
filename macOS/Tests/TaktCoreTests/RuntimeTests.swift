import XCTest
@testable import TaktCore

final class RuntimeTests: XCTestCase {
    func testNoCredentialsInExternalURLs() throws {
        for path in ["//other.test","/api/../user","https://other.test/api","events?a=1","a%2Fb","/api/a\\b","messages/0/.."] {
            XCTAssertThrowsError(try TaktAPI.url(path:path))
        }
        let url = try TaktAPI.url(path:"search",query:["q":"a+b #😄да"])
        XCTAssertTrue(url.absoluteString.contains("%2B"))
        XCTAssertEqual(URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first?.value,"a+b #😄да")
    }
    func testUntrustedAttachmentHeader() throws {
        let file = Upload(name:"..\r\nX: evil/\".png",mime:"image/png",data:Data([1,2]))
        let encoded = try TaktAPI.multipart(fields:["body":"Привет"],files:[file],boundary:"safe")
        XCTAssertFalse(String(decoding:encoded,as:UTF8.self).contains("\r\nX:"))
        XCTAssertThrowsError(try TaktAPI.multipart(fields:[:],files:[Upload(name:"ok",mime:"foo\nbar",data:Data([3]))],boundary:"safe"))
    }
    func testQueueOwnershipAndDraftOrdering() throws {
        var state = DeliveryState(owner:3)
        let old = LocalDraft(Draft("1"))
        let next = LocalDraft(Draft("2"))
        state.edit(chat:7,draft:old)
        state.edit(chat:7,draft:next)
        state.completeDraft(chat:7,revision:old.revision)
        state.reconcile([["chat_id":7,"body":"server"]])
        XCTAssertThrowsError(try state.enqueue(Outgoing(owner:9,chat:7,draft:old.text)))
        let first = Outgoing(owner:3,chat:7,draft:old.text)
        try state.enqueue(first,clearing:old.revision)
        XCTAssertEqual(state.drafts[7],next)
        try state.enqueue(first)
        XCTAssertEqual(state.items.count,1)
        XCTAssertThrowsError(try state.enqueue(Outgoing(owner:3,chat:7,draft:next.text,id:first.id)))
        try state.enqueue(Outgoing(owner:3,chat:7,draft:next.text))
        try state.enqueue(Outgoing(owner:3,chat:8,draft:next.text))
        state.fail(id:first.id,ServiceError("Wait",status:429,retryAfter:60))
        XCTAssertEqual(state.ready().map(\.chat),[8])
        let after = try JSONDecoder().decode(DeliveryState.self,from:JSONEncoder().encode(state))
        XCTAssertEqual(after.ready(now:Date(timeIntervalSinceNow:65)).map(\.chat),[7,8])
        XCTAssertTrue(state.seenInHistory([["id":1,"chat_id":7,"sender_id":9,"client_id":.text(first.id)]]).isEmpty)
    }
    func testPagesAndNoReadPastGap() {
        var conversation = Conversation(15)
        let first: Value = ["id":5,"chat_id":15,"sender_id":2]
        let second: Value = ["id":8,"chat_id":15,"sender_id":2]
        let other: Value = ["id":9,"chat_id":12,"sender_id":5]
        XCTAssertTrue(conversation.apply(["chat":["id":15],"messages":[first,second],"next_after":8],at:.focus(5)))
        XCTAssertTrue(conversation.runStart(at:0))
        XCTAssertFalse(conversation.runStart(at:1))
        XCTAssertNil(conversation.lastReadCandidate)
        XCTAssertFalse(conversation.apply(["chat":["id":15],"messages":[other]],at:.latest))
        XCTAssertFalse(conversation.apply(["chat":["id":15],"messages":[first]],at:.after(7)))
        XCTAssertTrue(conversation.apply(["chat":["id":15],"messages":[second]],at:.after(8)))
        XCTAssertEqual(conversation.messages.count,2)
        XCTAssertEqual(conversation.lastReadCandidate,8)
    }
    func testQuietHoursAndMentions() {
        let settings: Value = ["quiet_enabled":true,"quiet_start":"22:00","quiet_end":"07:00","timezone":"UTC"]
        let chat: Value = ["id":1,"notification_mode":"mentions"]
        let day = Date(timeIntervalSince1970:43_200)
        XCTAssertFalse(NotificationPolicy.allow(chat:chat,payload:[:],settings:settings,now:day))
        XCTAssertTrue(NotificationPolicy.allow(chat:chat,payload:["mentioned":true],settings:settings,now:day))
        XCTAssertFalse(NotificationPolicy.allow(chat:chat,payload:["mentioned":true],settings:settings,now:Date(timeIntervalSince1970:0)))
    }
    func testBoundBrowserCallback() {
        let item = SignInReturn(port:18080)
        let proof = String(repeating:"a",count:32)
        let valid = "POST \(item.path)/\(proof) HTTP/1.1\r\nHost: \(item.host)\r\nOrigin: http://\(item.host)\r\n\r\n"
        XCTAssertEqual(item.check(valid),.complete(proof))
        XCTAssertEqual(item.check(valid.replacingOccurrences(of:"http://",with:"https://")),.reject)
        XCTAssertEqual(item.check(valid.replacingOccurrences(of:item.path,with:"/another")),.reject)
        XCTAssertEqual(item.check(valid.replacingOccurrences(of:proof,with:"short")),.reject)
        XCTAssertEqual(item.check(valid.replacingOccurrences(of:"Origin:",with:"Host: localhost\r\nOrigin:")),.reject)
        XCTAssertEqual(item.check("GET \(item.path) HTTP/1.1\r\nHost: \(item.host)\r\n\r\n"),.page)
    }
    func testNamesAndLimits() {
        XCTAssertEqual("🍊 🌿 Маша".initial,"М")
        XCTAssertEqual("🦦".initial,"•")
        XCTAssertNoThrow(try Outgoing(owner:1,chat:4,draft:Draft(String(repeating:"😀",count:12000))).validate())
        XCTAssertThrowsError(try Outgoing(owner:1,chat:4,draft:Draft(String(repeating:"a",count:12001))).validate())
    }
    func testQuotedMessagesAndPreview() {
        let row:Value = ["kind":"text","body":"**Такт** ||не показывать|| [мост](https://example.org/)"]
        XCTAssertEqual(row.synopsis,"Такт ▰▰▰ мост")
        let runs = RichText.runs(row["body"].string)
        XCTAssertEqual(runs.first?.styles,[.strong])
        XCTAssertTrue(runs.contains { $0.styles.contains(.hidden) })
        XCTAssertEqual(runs.last?.link?.host,"example.org")
        XCTAssertFalse(RichText.runs("[тест](file:///tmp/log)").contains { $0.link != nil })
        XCTAssertEqual(RichText.runs(#"\*не выделять\*"#).map(\.text).joined(),"*не выделять*")
        XCTAssertEqual(RichText.preview("||***тихо***||"),"▰▰▰")
        XCTAssertEqual(RichText.preview("__TAKT_STICKER__:1:hots-test"),"Стикер")
        XCTAssertEqual(Value.object(["deleted":true,"body":"text"]).synopsis,"Сообщение удалено")
        let group:Value = ["sender":"🍀 Мария", "avatar":"🍀", "sender_id":2, "id":57]
        XCTAssertEqual(group.monogram,"М")
        XCTAssertNil(group.avatarPath)
        XCTAssertNil(group.updated(["avatar":"/api/users/4/avatar?v=009"]).avatarPath)
        XCTAssertEqual(group.updated(["avatar":"/api/users/2/avatar?v=abc"]).avatarPath?.key,"portrait-2-abc")
    }
    func testRenditionChoice() {
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"audio/webm; codecs=opus"],choice:"hd"),[.original,.audio])
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"audio/ogg"],choice:"auto"),[.original,.audio])
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"audio/mp4"],choice:"auto"),[.original])
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"text/html"],choice:"auto"),[.original])
        XCTAssertEqual(MediaVariant.order(["content_type":"video/mp4"],choice:"low"),[.low])
        XCTAssertEqual(MediaVariant.order(["content_type":"video/webm"],choice:"auto"),[.original,.full,.hd,.low])
    }
    func testPublicLinks() throws {
        let invite = TaktAPI.origin.appendingPathComponent("").absoluteString
        XCTAssertEqual(LinkPolicy.invite(URL(string:invite+"#invite=abc123")!),"abc123")
        for url in ["https://user@151.243.181.177/#invite=123","https://site.invalid/#invite=xyz",
                    "https://151.243.181.177:9705/#invite=test","https://151.243.181.177/#invite=a%2Fb",
                    "file:///api/invites/test"] { XCTAssertNil(LinkPolicy.invite(URL(string:url)!)) }
        for url in ["data:,hello","javascript:f()","https://user@host.org","//other.org/api"] {
            XCTAssertNil(LinkPolicy.external(url))
        }
    }
}
