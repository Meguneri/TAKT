import XCTest
@testable import TaktCore

final class MessageExcerptTests:XCTestCase {
    func testStandaloneLinkKeepsTheHostButOmitsQueryAndFragment() {
        let preview = MessageExcerpt(["body":"https://www.example.org:8443/path/meeting-notes_2.html?token=x#fragment"])
        XCTAssertEqual(preview.host,"example.org:8443")
        XCTAssertEqual(preview.text,"meeting notes 2")
        XCTAssertNil(MessageExcerpt(["body":"Смотри https://example.org"]).host)
        XCTAssertNil(MessageExcerpt(["body":"https://example.org","quote":"example"]).host)
        XCTAssertNil(MessageExcerpt(["body":"https://user@example.org/path"]).host)
        XCTAssertNil(MessageExcerpt(["body":"https://example.org"],selection:"https://example.org").host)
    }

    func testLongReplyKeepsItsEndAndDoesNotRecursivelyQuoteAPreviousMessage() {
        let body = String(repeating:"🙂",count:420) + " ||закрыто|| конец"
        let result = MessageExcerpt(["body":.text(body)])
        XCTAssertTrue(result.canExpand)
        XCTAssertTrue(result.text.hasSuffix("конец"))
        XCTAssertFalse(result.text.contains("закрыто"))
        XCTAssertEqual(MessageExcerpt(["body":.text(body)],selection:"фрагмент").text,"фрагмент")
        XCTAssertTrue(MessageExcerpt(["body":"Один\nДва"]).canExpand)
        let nested:Value = ["reply":["body":"старый ответ","attachments":[["id":84,"content_type":"image/png"]]]]
        let flat = MessageExcerpt(nested,fallback:"одно сообщение")
        XCTAssertEqual(flat.text,"одно сообщение")
        XCTAssertNil(flat.attachment)
    }

    func testSpoilersAndDeletedCopiesHaveNoNameImageOrProviderPreview() {
        let secret:Value = ["id":42,"name":"secret.jpg","spoiler":true,"content_type":"image/jpeg"]
        let row:Value = ["body":"secret.jpg","attachment":secret,"media":["provider":"takt","provider_id":"sample"]]
        for item in [MessageExcerpt(row),MessageExcerpt(row,forwarding:true),
                     MessageExcerpt(row,selection:"secret.jpg"),MessageExcerpt(row.updated(["deleted":true]))] {
            XCTAssertFalse(item.text.contains("secret"))
            XCTAssertNil(item.attachment)
            XCTAssertNil(item.media)
        }
        XCTAssertTrue(MessageExcerpt(row).concealed)
        let visible = secret.updated(["spoiler":false])
        let photo:Value = ["body":"secret.jpg","attachments":[visible]]
        XCTAssertEqual(MessageExcerpt(photo).attachment?.id,42)
        XCTAssertEqual(MessageExcerpt(photo,forwarding:true).text,"secret.jpg")
        XCTAssertEqual(MessageExcerpt(photo.updated(["body":"Подпись"])).text,"Подпись")
    }

    func testPublicGifPreviewCannotFallBackToTheOriginal() {
        let gif:Value = ["kind":"gif","provider":"giphy","url":"https://media.giphy.com/media/original/giphy.gif"]
        XCTAssertNil(MessageExcerpt(["media":gif]).media)
        let thumb = "https://media.giphy.com/media/sample/100w.gif"
        let compact = MessageExcerpt(["media":gif.updated(["preview_url":.text(thumb)])])
        XCTAssertEqual(compact.media?["url"].string,thumb)
        XCTAssertNotNil(MessageExcerpt(["media":["provider":"takt","kind":"sticker"]]).media)
    }
}
