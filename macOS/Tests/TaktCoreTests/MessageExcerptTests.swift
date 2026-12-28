import XCTest
@testable import TaktCore

final class MessageExcerptTests:XCTestCase {
    func testAutomaticAttachmentNamesAreNotCaptionsOrChatTitles() {
        let file:Value = ["id":35,"name":"camera_file-53.jpg","content_type":"image/jpeg"]
        let original:Value = ["body":file["name"],"attachment":file,"kind":"text"]
        let card:Value = ["last_message":file["name"],"last_attachment":file,"kind":"direct","last_kind":"text"]
        XCTAssertEqual(original.synopsis,"Фото")
        XCTAssertEqual(original.displayBody,"")
        XCTAssertEqual(original.updated(["body":"Морской бриз"]).displayBody,"Морской бриз")
        XCTAssertEqual(original.updated(["body":"camera_file-53.jpg — оригинал"]).displayBody,"camera_file-53.jpg — оригинал")
        XCTAssertEqual(original.updated(["body":"Медиа"]).displayBody,"Медиа")
        XCTAssertEqual(original.updated(["attachments":[file,file],"body":"Медиа · 2"]).displayBody,"")
        XCTAssertEqual(original.updated(["attachments":[file,file],"body":"Медиа · 20"]).displayBody,"Медиа · 20")
        let long = String(repeating:"🪻",count:240)
        let legacy:Value = ["body":.text(long),"attachment":["name":.text(long + "-01.jpg"),"content_type":"image/jpeg"]]
        XCTAssertEqual(legacy.displayBody,"")
        XCTAssertEqual(MessageExcerpt(legacy).text,"Фото")
        XCTAssertEqual(legacy["body"].string,long)
        XCTAssertEqual(card.synopsis,"Фото")
        XCTAssertEqual(card.updated(["last_attachment":file.updated(["spoiler":true])]).synopsis,"Вложение под спойлером")
        XCTAssertEqual(original.updated(["body":"Смотри, какой рассвет"]).synopsis,"Смотри, какой рассвет")
        XCTAssertEqual(original.updated(["body":"Медиа"]).synopsis,"Медиа")
        XCTAssertEqual(Value.object(["body":file["name"]]).synopsis,"camera_file-53.jpg")
        XCTAssertEqual(card.updated(["last_attachment_count":2,"last_message":"Media · 2"]).synopsis,"Медиа · 2")
        XCTAssertEqual(card.updated(["last_attachment_count":2,"last_message":"Медиа · 20"]).synopsis,"Медиа · 20")
        XCTAssertEqual(MessageExcerpt(original,forwarding:true).text,"camera_file-53.jpg")
        XCTAssertEqual(MessageExcerpt(original,selection:"camera_file-53.jpg").text,"camera_file-53.jpg")
    }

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
