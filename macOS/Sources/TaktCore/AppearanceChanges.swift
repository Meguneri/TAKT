import Foundation

/// One account's unacknowledged theme and message colour. Only the masked
/// fields are written. A revision belongs to the values fetched with it.
public struct AppearanceChanges: Sendable {
    private static let keys = ["theme","message_color"]
    private struct Journal: Codable, Sendable {
        var base: Value = .none
        var desired: [String:String] = [:]
        var submitted: [String:String] = [:]
    }
    private var journal = Journal()
    public var pending: Bool { !journal.desired.isEmpty }
    public var persisted: Data? { pending ? try? JSONEncoder().encode(journal) : nil }

    public init(restoring data: Data? = nil) {
        guard let data, data.count <= 4096,
              let saved = try? JSONDecoder().decode(Journal.self,from:data),
              saved.desired.keys.allSatisfy(Self.keys.contains),
              saved.submitted.keys.allSatisfy(Self.keys.contains) else { return }
        journal = saved
    }
    public func value(_ key: String) -> String {
        journal.desired[key] ?? journal.base[key].string
    }
    public mutating func choose(_ key: String, theme: String, color: String) {
        for field in Self.keys where key == field || key == "all" {
            let selection = field == "theme" ? theme : color
            // Reverting while an earlier PATCH is in flight is also an edit.
            if selection == journal.base[field].string && journal.submitted[field] == nil {
                journal.desired[field] = nil
            } else {
                journal.desired[field] = selection
            }
        }
    }
    public mutating func clearPending() {
        journal.desired = [:]
        journal.submitted = [:]
    }

    public mutating func request(theme: String, color: String) -> Value? {
        guard pending else { return nil }
        journal.submitted = journal.desired
        // On the very first write the server initializes both fields.
        if !journal.base["updated_at"].present {
            journal.submitted["theme"] = journal.desired["theme"] ?? theme
            journal.submitted["message_color"] = journal.desired["message_color"] ?? color
        }
        return ["theme": .text(journal.desired["theme"] ?? theme),
                "message_color": .text(journal.desired["message_color"] ?? color),
                "fields": .list(journal.desired.keys.sorted().map(Value.text)),
                "expected_updated_at": journal.base["updated_at"]]
    }

    /// Returns true if a newer edit to the *same* field took precedence.
    @discardableResult
    public mutating func receive(_ incoming: Value) -> Bool {
        guard incoming.fields.keys.contains("updated_at") else { return false }
        let revision = incoming["updated_at"]
        let last = journal.base["updated_at"]
        // The API returns UTC ISO timestamps of fixed precision.
        if last.present && (!revision.present || revision.string < last.string) { return false }
        if journal.base.present && revision == last { return false }
        var conflict = false
        for key in Self.keys {
            guard let desired = journal.desired[key] else { continue }
            let remote = incoming[key].string
            if desired == remote {
                journal.desired[key] = nil
            } else if remote != journal.base[key].string && remote != journal.submitted[key] {
                journal.desired[key] = nil
                conflict = true
            }
        }
        journal.base = ["theme":incoming["theme"],"message_color":incoming["message_color"],"updated_at":revision]
        journal.submitted = [:]
        return conflict
    }
}
