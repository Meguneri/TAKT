import XCTest
@testable import TaktCore

final class SearchPreviewTests:XCTestCase {
    func testIndependentLocalDatesUseTheWholeDayAndRespectDaylightSaving() throws {
        var calendar = Calendar(identifier:.gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier:"America/New_York"))
        let iso = ISO8601DateFormatter()
        let spring = try XCTUnwrap(iso.date(from:"2026-03-08T16:30:00Z"))
        let autumn = try XCTUnwrap(iso.date(from:"2026-11-01T06:00:00Z"))
        func range(_ from:Date?,_ through:Date?) -> SearchDates {
            SearchDates(from:from,through:through,calendar:calendar)
        }
        XCTAssertEqual(range(nil,nil).parameters,[:])
        XCTAssertTrue(range(nil,nil).isEmpty)
        XCTAssertFalse(range(nil,spring).isEmpty)
        XCTAssertFalse(range(autumn,nil).isEmpty)
        XCTAssertEqual(range(spring,nil).parameters,["from":"2026-03-08T05:00:00.000Z"])
        XCTAssertEqual(range(nil,spring).parameters,["until":"2026-03-09T04:00:00.000Z"])
        XCTAssertEqual(range(autumn,autumn).parameters,
                       ["from":"2026-11-01T04:00:00.000Z","until":"2026-11-02T05:00:00.000Z"])
        XCTAssertNil(range(autumn,spring).parameters)
        XCTAssertFalse(range(autumn,spring).isEmpty)
    }

    private func highlighted(_ snippet:SearchPreview) -> String {
        snippet.parts.filter(\.highlighted).map(\.text).joined(separator:"|")
    }

    func testChoosesMatchedFieldWithoutLosingTheMessageOrSpoilingMedia() {
        let row:Value = [
            "id":16, "chat_id":2, "body":"**План** на завтра",
            "transcript":"Около маяка в семь",
            "attachments":[["id":9,"kind":"photo","name":"пляж.jpg"],
                           ["id":10,"name":"План_2026.pdf"],
                           ["id":11,"name":"секрет.jpg","kind":"photo","spoiler":true]]
        ]
        let transcript = SearchPreview(row,query:"МАЯКА")
        XCTAssertEqual(transcript.source,.transcript)
        XCTAssertEqual(highlighted(transcript),"маяка")
        let file = SearchPreview(row,query:"план_2026 pdf")
        XCTAssertEqual(file.source,.file)
        XCTAssertEqual(highlighted(file),"План_2026|pdf")
        XCTAssertEqual(file.row.id,16)
        XCTAssertEqual(file.row["chat_id"].int,2)
        let title = SearchPreview(row,query:"план")
        XCTAssertEqual(title.source,.message)
        XCTAssertEqual(highlighted(title),"План")
        let secret = SearchPreview(row,query:"секрет")
        XCTAssertFalse(secret.matched)
        XCTAssertFalse(secret.text.contains("секрет"))
        XCTAssertEqual(secret.thumbnail?.id,9)
    }

    func testContextAfterLongPrefixIsGraphemeSafe() {
        let row:Value = ["body":.text(String(repeating:"Далеко 🌅 ",count:90) +
            "👩🏽‍🎤 На ёлке Ｔａｋｔ утро е\u{308}лке " + String(repeating:"👩🏽‍🎤",count:300))]
        XCTAssertFalse(row.synopsis.contains("ёлке"))
        let result = SearchPreview(row,query:"елке TAKT елке")
        XCTAssertTrue(result.text.hasPrefix("…"))
        XCTAssertTrue(result.text.hasSuffix("…"))
        XCTAssertLessThanOrEqual(result.text.count,222)
        XCTAssertTrue(result.text.contains("👩🏽‍🎤"))
        XCTAssertEqual(highlighted(result),"ёлке|Ｔａｋｔ|е\u{308}лке")
        XCTAssertFalse(result.text.contains("\u{FFFD}"))
    }

    func testSpoilersDeletedRowsAndTechnicalStickerNamesStayConcealed() {
        let row:Value = ["body":"спроси ||сюрприз|| у Кати", "attachment":["id":3,"name":"сюрприз.jpg","kind":"image","spoiler":true]]
        let hidden = SearchPreview(row,query:"сюрприз")
        XCTAssertFalse(hidden.matched)
        XCTAssertTrue(hidden.text.contains("▰"))
        XCTAssertFalse(hidden.text.contains("сюрприз"))
        XCTAssertNil(hidden.thumbnail)
        let removed = SearchPreview(row.updated(["deleted":true,"transcript":"привет"]),query:"привет")
        XCTAssertFalse(removed.matched)
        XCTAssertFalse(removed.text.contains("привет"))
        XCTAssertNil(removed.thumbnail)
        let sticker = SearchPreview(["body":"__TAKT_STICKER__:1:hots-malfurion"],query:"hots")
        XCTAssertFalse(sticker.text.contains("TAKT"))
        XCTAssertFalse(sticker.matched)
    }

    func testMultipleHitsPunctuationAndMissingBody() {
        XCTAssertEqual(highlighted(SearchPreview(["body":"Привет мир и мир"],query:"мир ир")),"мир|мир")
        XCTAssertEqual(highlighted(SearchPreview(["body":"Готово 👍🏻"],query:"👍🏻")),"👍🏻")
        let legacy = SearchPreview(["attachment":["original_name":"Встреча.pdf"]],query:"встреча")
        XCTAssertEqual(legacy.source,.file)
        XCTAssertEqual(highlighted(legacy),"Встреча")
        XCTAssertEqual(SearchPreview(["body":"**Привет**"],query:" ").text,"Привет")
    }

    func testCursorMustAdvanceAndMissingCursorStops() throws {
        XCTAssertEqual(try SearchPreview.nextCursor(["next_before":18],previous:24),18)
        XCTAssertEqual(try SearchPreview.nextCursor([:],previous:18),0)
        for cursor in [0,-9,24,26] {
            XCTAssertThrowsError(try SearchPreview.nextCursor(["next_before":.integer(cursor)],previous:24))
        }
    }

    func testScopeAndAccessAreBoundToTheOriginalInvitation() async throws {
        let chat:Value = ["id":5,"title":"На озёрах","peer_username":"Elena", "kind":"group",
                          "history_after":19,"events_after":17]
        XCTAssertTrue(SearchPreview.matches(chat:chat,query:"  озЕРАХ   @elena "))
        XCTAssertFalse(SearchPreview.matches(chat:chat,query:"озерах лес"))
        XCTAssertFalse(SearchPreview.matches(chat:chat.updated(["trashed_at":1]),query:"озерах"))
        let rows:[Value] = [
            ["id":19,"chat_id":5,"body":"За границей"],
            ["id":20,"chat_id":6,"body":"В другом чате"],
            ["id":21,"chat_id":5,"body":"Уже удалено","deleted":true],
            ["id":22,"chat_id":5,"transcript":"Вчера днём"]
        ]
        let results = await SearchItem.prepare(rows,query:"",chat:5,owner:7,rooms:[chat])
        XCTAssertEqual(results.map(\.row.id),[22])
        let filtered = await SearchItem.filter(results,query:"днем")
        let item = try XCTUnwrap(filtered.first)
        XCTAssertEqual(item.preview.source,.transcript)
        XCTAssertTrue(item.origin.visible(owner:7,rooms:[chat]))
        XCTAssertFalse(item.origin.visible(owner:6,rooms:[chat]))
        XCTAssertFalse(item.origin.visible(owner:7,rooms:[]))
        XCTAssertFalse(item.origin.visible(owner:7,rooms:[chat.updated(["events_after":19])]))
        XCTAssertFalse(item.origin.visible(owner:7,rooms:[chat.updated(["history_after":22])]))
    }
}
