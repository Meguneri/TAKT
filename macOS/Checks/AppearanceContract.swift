import Foundation
import TaktCore

extension Contract {
    static func checkAppearance(_ api:TaktAPI) async throws {
        let endpoint = "preferences/appearance"
        let initial = try await api.state()["appearance"]
        let base = try await api.send(endpoint,.patch,["theme":"dark","message_color":"teal",
            "fields":["theme","message_color"],"expected_updated_at":initial["updated_at"]])["appearance"]
        var changes = AppearanceChanges()
        changes.receive(base)
        changes.choose("theme",theme:"light",color:"teal")
        guard let deferred = changes.request(theme:"light",color:"teal"),
              let journal = changes.persisted else { throw ServiceError("Missing offline preference") }
        // Advance only the other field while the first PATCH is offline.
        let other = try await api.send(endpoint,.patch,["theme":"dark","message_color":"rose",
            "fields":["message_color"],"expected_updated_at":base["updated_at"]])["appearance"]
        do {
            try await api.send(endpoint,.patch,deferred)
            throw ServiceError("Stale write accepted")
        } catch let error as ServiceError where error.code == "APPEARANCE_CONFLICT" {}
        var restarted = AppearanceChanges(restoring:journal)
        try require(!restarted.receive(try await api.state()["appearance"]),"Independent edit to colour")
        guard let retry = restarted.request(theme:"light",color:"rose") else { throw ServiceError("Theme was lost") }
        try require(retry["fields"] == ["theme"] && retry["expected_updated_at"] == other["updated_at"],"Rebased only the theme")
        let saved = try await api.send(endpoint,.patch,retry)["appearance"]
        restarted.receive(saved)
        try require(saved["theme"] == "light" && saved["message_color"] == "rose" && !restarted.pending,"Merged preferences")
        restarted.choose("theme",theme:"graphite",color:"rose")
        let latest = try await api.send(endpoint,.patch,["theme":"aurora","message_color":"rose",
            "fields":["theme"],"expected_updated_at":saved["updated_at"]])["appearance"]
        try require(restarted.receive(latest) && !restarted.pending && restarted.value("theme") == "aurora","Newer remote theme takes priority")
        print("Offline theme, independent colour, conflict and durable replay OK")
    }
}
