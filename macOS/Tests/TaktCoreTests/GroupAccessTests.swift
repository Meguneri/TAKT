import XCTest
@testable import TaktCore

private actor GroupStore:LocalStorage {
    func read(_ key:String) async throws -> Data? { nil }
    func write(_ data:Data?,to key:String) async throws {}
}

@MainActor private final class GroupWorkspace:Workspace {
    override var inspectedGroupID:Int { 42 }
    var changes:[Bool] = []
    override func groupChanged(_ id:Int,revoked:Bool) {
        XCTAssertEqual(id,42)
        changes.append(revoked)
    }
}

final class GroupAccessTests:XCTestCase {
    private let direct:Value = ["id":3,"kind":"direct"]
    private let group:Value = ["id":42,"kind":"group","current_role":"admin","pending_requests":2,
                               "member_count":5,"events_after":100,"history_after":10]
    @MainActor private func workspace() -> GroupWorkspace {
        let result = GroupWorkspace(api:TaktAPI(),disk:GroupStore())
        result.account = ["id":7]
        result.state = ["current_user":result.account,"chats":[direct,group]]
        result.selected = 3
        result.pending = DeliveryState(owner:7)
        return result
    }

    @MainActor func testBackgroundGroupSheetFollowsStateEvenWithoutEvents() async {
        let client = workspace()
        defer { client.snapshotJob?.cancel() }
        func receive(_ room:Value) {
            client.applyState(["current_user":client.account,"chats":[direct,room]],mergeDrafts:false)
        }
        receive(group.updated(["unread_count":4]))
        XCTAssertTrue(client.changes.isEmpty)
        XCTAssertEqual(group.pendingGroupRequests,2)
        receive(group.updated(["pending_requests":1]))
        let member = group.updated(["current_role":"member","pending_requests":1])
        XCTAssertTrue(member.writable)
        XCTAssertEqual(member.pendingGroupRequests,0)
        receive(member)
        receive(member.updated(["read_only":true]))
        XCTAssertEqual(client.changes,[false,false,false])
        let rejoined = member.updated(["events_after":150])
        receive(rejoined)
        receive(rejoined.updated(["history_after":100]))
        client.applyState(["current_user":client.account,"chats":[direct]],mergeDrafts:false)
        XCTAssertEqual(client.changes,[false,false,false,true,true,true])
        XCTAssertEqual(client.selected,direct.id)
    }

    @MainActor func testGroupPolicyBatchAndReset() async {
        let client = workspace()
        func event(_ action:String,_ sequence:Int = 101,_ id:Int = 42) -> Value {
            ["id":.integer(sequence),"kind":"chat","chat_id":.integer(id),"payload":["action":.text(action)]]
        }
        client.reconcileGroupEvents([event("access-revoked",100),event("group-policy",101,3),event("unread")])
        XCTAssertTrue(client.changes.isEmpty)
        client.reconcileGroupEvents([event("group-policy"),event("group-members",102),event("group-requests",103)])
        client.reconcileGroupEvents([event("group-requests")])
        client.reconcileGroupEvents([event("group-members"),event("access-revoked",103),event("group-requests",104)])
        client.reconcileGroupEvents([],reset:true)
        XCTAssertEqual(client.changes,[false,false,true,false])
    }

    @MainActor func testForwardSelectionCannotSilentlyMoveToNewMembership() async {
        let client = workspace()
        client.phase = .offline
        var selected = ForwardTargets()
        selected.toggle(direct)
        selected.toggle(group)
        selected.reconcile([direct,group.updated(["pending_requests":10])])
        XCTAssertEqual(selected.count,2)
        for invalid in [group.updated(["events_after":101]),group.updated(["history_after":55]),
                        group.updated(["current_role":"restricted"]),.none] {
            client.state = ["chats":[direct,invalid]]
            XCTAssertThrowsError(try client.queueForwards([["id":1,"chat_id":3]],targets:selected))
            XCTAssertTrue(client.pending.items.isEmpty)
            var current = selected
            current.reconcile(client.chats)
            XCTAssertFalse(current.contains(42))
            XCTAssertTrue(current.contains(3))
        }
    }
}
