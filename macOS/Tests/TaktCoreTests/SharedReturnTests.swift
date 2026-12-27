import XCTest
@testable import TaktCore

final class SharedReturnTests:XCTestCase {
    private let room:Value = ["id":7,"kind":"group","current_role":"member","events_after":12,"history_after":20]
    private let record:Value = ["chat_id":7,"id":68,"body":"Previous text"]

    private func bookmark() async throws -> SharedReturn {
        let rows = await SearchItem.prepare([record.updated(["id":110]),record,record.updated(["id":31])],
                                            query:"",chat:7,owner:3,rooms:[room])
        let target = try XCTUnwrap(rows.first { $0.row.id == 68 })
        return try XCTUnwrap(SharedReturn(item:target,kind:"links",query:"  Лето ",rows:rows,
                                          owner:3,generation:2,rooms:[room]))
    }

    func testOnlyCurrentSessionAndAccessibleMessageCanReturn() async throws {
        let mark = try await bookmark()
        XCTAssertEqual(mark.query,"  Лето ")
        XCTAssertEqual(mark.kind,"links")
        XCTAssertEqual(mark.message,68)
        func allowed(_ rooms:[Value],owner:Int = 3,generation:Int = 2,selected:Int = 7,
                     history:[Value]? = nil,loading:Bool = false) -> Bool {
            mark.visible(owner:owner,generation:generation,selected:selected,rooms:rooms,
                         history:history ?? [record],loading:loading)
        }
        XCTAssertTrue(allowed([room]))
        XCTAssertTrue(allowed([room],history:[],loading:true))
        XCTAssertFalse(allowed([room],history:[]))
        XCTAssertFalse(allowed([room],owner:4))
        XCTAssertFalse(allowed([room],generation:3))
        XCTAssertFalse(allowed([room],selected:8))
        XCTAssertFalse(allowed([]))
        XCTAssertFalse(allowed([room],history:[record.updated(["chat_id":8])]))
        XCTAssertFalse(allowed([room],history:[record.updated(["deleted":true])],loading:true))
        for patch:Value in [["events_after":13],["history_after":21],["current_role":"restricted"],
                            ["current_role":"admin"],["read_only":true],["removed_at":"now"],
                            ["trashed_at":"now"],["peer_deleted":true]] {
            XCTAssertFalse(allowed([room.updated(patch)]))
        }
    }

    @MainActor func testRestoresRangeFromFreshPagesAcrossEmptyLinkScans() async throws {
        let mark = try await bookmark()
        var requests:[Int] = []
        let page = try await mark.reload { before in
            requests.append(before)
            switch before {
            case 111: return ["messages":[["chat_id":7,"id":115],["chat_id":7,"id":110]],"next_before":110]
            case 110: return ["messages":[],"next_before":90]
            case 90: return ["messages":[["chat_id":7,"id":68,"body":"Updated text"],
                                         ["chat_id":7,"id":31,"deleted":true],["chat_id":7,"id":25]]]
            default: XCTFail("Unexpected cursor"); return [:]
            }
        }
        XCTAssertEqual(requests,[111,110,90])
        XCTAssertEqual(page?.rows.map(\.id),[110,68])
        XCTAssertEqual(page?.rows.last?["body"].string,"Updated text")
        XCTAssertEqual(page?.before,31)
    }

    @MainActor func testUnavailableAnchorCannotRestoreAnOldResponse() async throws {
        let mark = try await bookmark()
        for missing:Value in [[:],["id":68,"chat_id":8],["id":68,"chat_id":7,"deleted":true]] {
            let page = try await mark.reload { _ in ["messages":[["id":110,"chat_id":7],missing]] }
            XCTAssertNil(page)
        }
        do {
            _ = try await mark.reload { before in ["messages":[],"next_before":.integer(before)] }
            XCTFail("A non-advancing cursor must not retry indefinitely")
        } catch let failure as ServiceError { XCTAssertFalse(failure.detail.isEmpty) }
    }

    @MainActor func testProfilePreviewResumesAtTheSameDirectChat() async throws {
        let chat:Value = ["kind":"direct","id":8]
        let row:Value = ["id":17,"chat_id":8]
        let rows = await SearchItem.prepare([row],query:"",chat:8,owner:3,rooms:[chat])
        let item = try XCTUnwrap(rows.first)
        let mark = try XCTUnwrap(SharedReturn(item:item,kind:"files",query:"",rows:rows,
                                              owner:3,generation:2,rooms:[chat]))
        XCTAssertNil(SharedReturn(item:item,kind:"files",query:"",rows:rows,owner:9,generation:2,rooms:[chat]))
        XCTAssertNil(SharedReturn(item:item,kind:"all",query:"",rows:rows,owner:3,generation:2,rooms:[chat]))
        let page = try await mark.reload { before in
            XCTAssertEqual(before,18)
            return ["messages":[row,["id":5,"chat_id":8]]]
        }
        XCTAssertEqual(page?.rows,[row])
        XCTAssertEqual(page?.before,17)
    }
}
