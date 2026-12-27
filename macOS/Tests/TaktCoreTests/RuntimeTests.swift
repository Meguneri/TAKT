import XCTest
@testable import TaktCore

final class RuntimeTests: XCTestCase {
    func testOneInitiatorAndRetryAfterLostAnswer() {
        var caller = Negotiation(outgoing:true)
        var peer = Negotiation(outgoing:false)
        let ice = CallSignal.candidate("candidate:local",0,"0")
        XCTAssertEqual(caller.receive(.offer("wrong")),.ignore)
        XCTAssertEqual(peer.receive(.restart),.ignore)
        XCTAssertEqual(caller.receive(.restart),.ignore)
        XCTAssertEqual(peer.receive(ice),.ignore)
        XCTAssertEqual(peer.receive(ice),.ignore)
        caller.sentOffer("offer-1")
        XCTAssertEqual(peer.receive(.offer("offer-1")),.respond("offer-1"))
        peer.setOffer("offer-1")
        peer.setAnswer("answer-1")
        XCTAssertEqual(peer.readyForIce(),[ice])
        XCTAssertEqual(peer.receive(.offer("offer-1")),.repeatAnswer("answer-1"))
        XCTAssertEqual(caller.receive(.answer("answer-1")),.accept("answer-1"))
        caller.setAnswer("answer-1")
        XCTAssertEqual(caller.readyForIce(),[])
        XCTAssertEqual(caller.receive(.restart),.reconnect)
        caller.sentOffer("offer-2")
        XCTAssertEqual(caller.receive(.answer("answer-1")),.ignore)
        XCTAssertEqual(caller.receive(ice),.ignore)
        XCTAssertEqual(caller.receive(.answer("answer-2")),.accept("answer-2"))
        caller.setAnswer("answer-2")
        XCTAssertEqual(caller.readyForIce(),[ice])
        XCTAssertEqual(caller.receive(ice),.add(ice))
        caller.advance(55)
        caller.advance(48)
        XCTAssertEqual(caller.cursor,55)
    }
    func testCallSignalsAndExpiration() throws {
        let session:Value = ["id":.text(UUID().uuidString),"chat_id":4,"initiator_id":7,"mode":"audio",
                             "created_at":"2026-12-20T20:15:00+00:00","status":"ringing"]
        let link = try XCTUnwrap(CallLink(session))
        XCTAssertFalse(link.expired(at:link.created.addingTimeInterval(59)))
        XCTAssertTrue(link.expired(at:link.created.addingTimeInterval(60)))
        XCTAssertNil(CallLink(session.updated(["id":"../account"])))
        for item in [CallSignal.offer("v=0"),.answer("v=0"),.candidate("candidate:test",0,"a"),.restart] {
            XCTAssertEqual(CallSignal(item.payload),item)
        }
        XCTAssertNil(CallSignal(["type":"answer","description":["type":"offer","sdp":"v=0"]]))
        XCTAssertNil(CallSignal(["type":"candidate","candidate":["candidate":"candidate:0","sdpMLineIndex":-1]]))
        XCTAssertNil(Route(["urls":"turn:relay.invalid:3478"]))
        XCTAssertNil(Route(["urls":"turn:me@relay.invalid","username":"a","credential":"b"]))
        XCTAssertNil(Route(["urls":"https://relay.invalid"]))
        XCTAssertNil(Route(["urls":["stun:relay.invalid","turn:relay.invalid"]]))
        XCTAssertNotNil(Route(["urls":"stun:stun.l.google.com:19302"]))
        XCTAssertNotNil(Route(["urls":["turn:relay.invalid:3478?transport=udp","turns:relay.invalid:5349?transport=tcp"],
                               "username":"temporary","credential":"temporary"]))
    }
    func testInlineIconsRespectLiteralCode() {
        let text = "Фото :takt_nox_wave: :hots_malfurion_hi: ` :takt_nox_wave: `"
        let pieces = RichText.runs(text).flatMap(RichText.inline)
        XCTAssertEqual(pieces.filter(\.isToken).map(\.text),[":takt_nox_wave:",":hots_malfurion_hi:"])
        XCTAssertTrue(pieces.contains { !$0.isToken && $0.text.contains(":takt_nox_wave:") })
    }
    func testDeliveryResumesInBoundedBatchesWithoutReading() throws {
        let old = Data(#"{"owner":17,"items":[],"drafts":{}}"#.utf8)
        var queue = try JSONDecoder().decode(DeliveryState.self,from:old)
        XCTAssertFalse(queue.acknowledgeLater([-1,0]))
        XCTAssertTrue(queue.acknowledgeLater(Array(1...233)+[15,30]))
        XCTAssertFalse(queue.acknowledgeLater([17,33]))
        let batch = queue.nextReceipts
        XCTAssertEqual(batch,Array(1...100))
        let saved = try JSONEncoder().encode(queue)
        var recovered = try JSONDecoder().decode(DeliveryState.self,from:saved)
        XCTAssertEqual(recovered.nextReceipts,batch)
        recovered.delivered(batch)
        recovered.delivered(batch)
        XCTAssertEqual(recovered.nextReceipts,Array(101...200))
        recovered.delivered(recovered.nextReceipts)
        XCTAssertEqual(recovered.nextReceipts,Array(201...233))
        recovered.delivered(recovered.nextReceipts)
        XCTAssertEqual(recovered,DeliveryState(owner:17))
    }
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
    func testPhotoPresetsNeverEnlargeOrCompressWithoutSavings() {
        XCTAssertEqual(PhotoQuality.allCases.map { $0.target(width:1500,height:5000) },[4096,3072,1920])
        XCTAssertEqual(PhotoQuality.detail.target(width:700,height:1080),1080)
        XCTAssertNil(PhotoQuality.balanced.target(width:30000,height:31000))
        XCTAssertTrue(PhotoQuality.eligible(mime:"image/heic",count:1048576))
        XCTAssertFalse(PhotoQuality.eligible(mime:"image/jpeg",count:1048575))
        XCTAssertFalse(PhotoQuality.eligible(mime:"image/png",count:1048577))
        XCTAssertFalse(PhotoQuality.eligible(mime:"image/gif",count:1048577))
        XCTAssertFalse(PhotoQuality.smaller(920,original:1000))
        XCTAssertTrue(PhotoQuality.smaller(919,original:1000))
    }

    func testPlaybackBackoff() {
        let preparing:Value = ["retry_after_ms":250,"retry_after":3]
        XCTAssertEqual((0...6).map { TaktAPI.playbackDelay(preparing,attempt:$0) },[250,500,1000,2000,3000,3000,3000])
        XCTAssertEqual(TaktAPI.playbackDelay(["retry_after":3],attempt:0),3000)
        XCTAssertEqual(TaktAPI.playbackDelay(["retry_after_ms":0],attempt:0),1000)
        XCTAssertEqual(TaktAPI.playbackDelay(["retry_after_ms":69000],attempt:0),6000)
    }

    func testReentryCannotRestoreAnOldOutboxOrReply() throws {
        let first:Value = ["id":3,"kind":"group","events_after":1,"history_after":0]
        let second:Value = first.updated(["events_after":33])
        let privateHistory = second.updated(["history_after":44])
        XCTAssertFalse(first.sameAdmission(as:second))
        XCTAssertFalse(second.sameAdmission(as:privateHistory))
        var local = LocalDraft(Draft("Первое вступление"))
        local.admission = first.admission
        var state = DeliveryState(owner:1)
        state.edit(chat:3,draft:local)
        try state.enqueue(Outgoing(owner:1,chat:3,draft:local.text).bound(to:first))
        let restored = try JSONDecoder().decode(DeliveryState.self,from:JSONEncoder().encode(state))
        XCTAssertEqual(restored.items.first?.admission,first.admission)
        state.reconcile([],rooms:[second])
        XCTAssertNil(state.drafts[3])
        let visible = Outgoing(owner:1,chat:3,draft:Draft("Второе вступление")).bound(to:second)
        try state.enqueue(visible)
        XCTAssertEqual(state.ready(allowed:{ $0.visible(in:second) }),[visible])
        XCTAssertFalse(Outgoing(owner:1,chat:3,draft:Draft("Цитата",replyingTo:44)).bound(to:second).visible(in:privateHistory))
        state.reconcile([["chat_id":3,"body":"С сервера"]],rooms:[second])
        XCTAssertEqual(state.drafts[3]?.admission,second.admission)
        let prior = state.drafts[3]?.revision
        state.reconcile([["chat_id":3,"body":"С сервера"]],rooms:[second])
        XCTAssertEqual(state.drafts[3]?.revision,prior)
    }

    func testRenditionChoice() {
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"audio/webm; codecs=opus"],choice:"hd"),[.original,.audio])
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"audio/ogg"],choice:"auto"),[.original,.audio])
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"audio/mp4"],choice:"auto"),[.original])
        XCTAssertEqual(MediaVariant.order(["kind":"voice","content_type":"text/html"],choice:"auto"),[.original])
        XCTAssertEqual(MediaVariant.order(["content_type":"video/mp4"],choice:"low"),[.low])
        XCTAssertEqual(MediaVariant.order(["content_type":"video/webm"],choice:"auto"),[.original,.full,.hd,.low])
    }
    func testPreviewPolicyAndCatalog() {
        XCTAssertNil(PreviewLink.first("||https://youtu.be/123456789ab||"))
        XCTAssertNil(PreviewLink.first("https://youtube.com.example.org/watch?v=123456789ab"))
        XCTAssertEqual(PreviewLink.first("https://youtu.be/123456789ab"),.youtube("123456789ab"))
        XCTAssertEqual(PreviewLink.first("[ссылка](https://open.spotify.com/track/01234567890123456789AB)"),.spotify("01234567890123456789AB"))
        XCTAssertNil(Catalog.giphy("https://giphy.com@other.net/file"))
        XCTAssertNil(Catalog.giphy("https://third-party-giphy.com/file"))
        let object:Value = ["id":"a-123","images":["original":["url":"https://media.giphy.com/x.gif","width":"300"]]]
        XCTAssertEqual(Catalog.rendition(object,kind:"gif")?["width"].int,300)
        let svg = #"<svg viewBox="0 0 3 4"><view id="one" viewBox="1 1 2 3"/></svg>"#
        XCTAssertTrue(Catalog.pack("trusted.svg",fragment:"one",source:svg)!.hasPrefix(#"<svg viewBox="1 1 2 3""#))
        XCTAssertNil(Catalog.pack("trusted.svg",fragment:"gone",source:svg))
    }
    func testPinBoundary() {
        XCTAssertEqual(LinkPolicy.pin("https://de.pinterest.com/pin/201/?utm_campaign=hello#frame"),"https://www.pinterest.com/pin/201/")
        for address in ["https://pinterest.com/pin/123/", "https://www.pinterest.com:444/pin/27/",
                        "https://www.pinterest.com/pin/1/x/", "https://user@www.pinterest.com/pin/124/",
                        "https://www.pinterest.com.invalid/pin/7", "http://www.pinterest.com/pin/8/", "https://www.pinterest.com/pin/%31"] {
            XCTAssertNil(LinkPolicy.pin(address))
        }
    }
    func testReviewRequiresConsentAndOnlyReviewedText() throws {
        let row:Value = ["id":17,"chat_id":9,"sender_id":107,"sender":"user1","body":"Вопрос", "attachment":["name":"private.jpg"]]
        var review = ReviewedQuotes([row,row.updated(["id":18,"sender_id":105,"body":"Ответ"]),
                                      row.updated(["id":19,"deleted":true]), row.updated(["media":["id":"abc"]])])
        XCTAssertEqual(review.lines.count,2)
        XCTAssertThrowsError(try review.packet())
        review.confirmed = true
        review.lines[0].text = "Отредактировано"
        XCTAssertFalse(review.confirmed)
        review.confirmed = true
        let data = try review.packet()
        XCTAssertEqual(data,["version":1,"confirmed":true,"question":"","quotes":[
            ["number":1,"participant":"A","text":"Отредактировано"],["number":2,"participant":"B","text":"Ответ"]]])
        review.lines[0].text = String(repeating:"⚡",count:3001)
        XCTAssertThrowsError(try review.packet())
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
