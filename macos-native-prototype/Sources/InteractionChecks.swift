import AppKit
import PrototypeCore

/// Checks the real observable state, without opening windows or synthesising events.
/// These checks do not exercise NSTextView mounting, IME, Undo, drag or rendered layout.
@MainActor enum InteractionChecks {
    static func run() {
        // PrototypeState's composition guard uses NSApp. Initialising the application
        // does not create a window; the normal ApplicationDelegate must not be launched here.
        _ = NSApplication.shared
        ordinarySectionRoundTrips()
        pendingEditRoundTrips()
        materialsDismissOnNavigation()
        validSourceKeepsComposerContexts()
        invalidSourceIsNoOp()
        focusRoundTrips()
        print("PASS: 6 native PrototypeState interaction scenarios (no windows, IME or GUI events)")
    }

    private struct ComposerRecord: Equatable {
        let draft: String
        let attachment: String?
        let reply: String?
        let editing: UUID?
        let messages: [Message]

        init(_ conversation: Conversation) {
            draft = conversation.draft; attachment = conversation.attachment
            reply = conversation.reply; editing = conversation.editing; messages = conversation.messages
        }
    }
    private static func records(_ state: PrototypeState) -> [String: ComposerRecord] {
        Dictionary(uniqueKeysWithValues: state.store.chats.map { ($0.id, ComposerRecord($0)) })
    }
    private static func require(_ condition: Bool, _ description: String) {
        guard condition else { fatalError("PrototypeState interaction regression: \(description)") }
    }
    private static func requireUnchanged(_ state: PrototypeState, _ before: [String: ComposerRecord], _ description: String) {
        require(records(state) == before, description)
    }
    private static func freshOrdinaryState() -> PrototypeState {
        let state = PrototypeState()
        for id in ["mira", "olya", "studio", "saved"] {
            state.select(id)
            state.draft.wrappedValue = "Неотправленный текст · \(id)"
            state.reply(state.selected.messages[0])
            // The attachment picker is deliberately not opened. This verifies retention
            // of an existing attachment path, not native file access or decoding.
            state.store.updateSelected { $0.attachment = "/demo/\(id).jpg" }
        }
        state.select("mira")
        return state
    }
    private static func ordinarySectionRoundTrips() {
        let state = freshOrdinaryState()
        let before = records(state)
        for section in Section.allCases {
            state.openSection(section)
            require(state.section == section, "openSection must enter \(section.rawValue)")
            require(!state.focused, "opening a section must exit focus")
            requireUnchanged(state, before, "section \(section.rawValue) changed a composer")
            state.select("olya")
            state.select("mira")
            requireUnchanged(state, before, "selection after \(section.rawValue) changed a composer")
            if section != .calls {
                state.toggleFocus(); state.toggleFocus()
                require(!state.focused, "focus round trip did not exit")
                requireUnchanged(state, before, "focus in \(section.rawValue) changed a composer")
            }
        }
        state.openSection(.chats)
        requireUnchanged(state, before, "returning to chats changed a composer")
    }
    private static func pendingEditRoundTrips() {
        let state = PrototypeState()
        let message = state.selected.messages.last!
        state.edit(message)
        state.draft.wrappedValue = "Незавершённая правка, не отправлять"
        require(state.selected.editing == message.id, "edit did not establish the source identity")
        state.toggleSaved(message)
        let before = records(state)
        for section in Section.allCases {
            state.openSection(section)
            state.select("olya")
            state.reveal(message.id, in: "mira")
            require(state.selected.id == "mira", "source reveal must select the editing conversation")
            require(state.destination?.messageID == message.id, "source reveal lost message identity")
            if section != .calls { state.toggleFocus(); state.toggleFocus() }
            requireUnchanged(state, before, "section/source/focus round trip committed or discarded an edit")
        }
        state.openSection(.chats)
        state.select("mira")
        require(state.selected.editing == message.id, "pending edit was cleared by navigation")
        require(state.selected.messages.last?.edited == false, "navigation sent the pending edit")
        requireUnchanged(state, before, "pending edit final context changed")
    }
    private static func materialsDismissOnNavigation() {
        let state = freshOrdinaryState()
        let before = records(state)
        for section in Section.allCases {
            state.showMaterials = true
            state.openSection(section)
            require(!state.showMaterials, "section navigation left Materials presented")
        }
        state.showMaterials = true
        state.select("olya")
        require(!state.showMaterials, "chat selection left Materials presented")
        state.openSection(.chats)
        let source = state.store.chats.first { $0.id == "mira" }!.messages[0]
        state.showMaterials = true
        state.reveal(source.id, in: "mira")
        require(!state.showMaterials, "source reveal left Materials presented")
        state.showMaterials = true
        state.toggleFocus()
        require(!state.showMaterials, "entering focus left Materials presented")
        state.showMaterials = true
        state.toggleFocus()
        require(!state.showMaterials, "exiting focus left Materials presented")
        requireUnchanged(state, before, "Materials dismissal changed a composer")
    }
    private static func validSourceKeepsComposerContexts() {
        let state = freshOrdinaryState()
        let source = state.selected.messages[0]
        state.toggleSaved(source)
        let before = records(state)
        state.openSection(.returnLater)
        state.select("olya")
        state.reveal(source.id, in: "mira")
        require(state.selected.id == "mira", "valid source did not select its conversation")
        require(state.destination?.conversationID == "mira", "valid source has a wrong conversation")
        require(state.destination?.messageID == source.id, "valid source has a wrong message")
        requireUnchanged(state, before, "valid source reveal changed a composer")
        state.removeSaved(source.id); state.undoRemoval()
        require(state.store.isSaved(source.id), "bookmark undo did not restore the reference")
        requireUnchanged(state, before, "bookmark removal/undo changed a composer")
        state.select("olya")
        require(state.destination == nil, "ordinary chat selection must clear the old source highlight")
        requireUnchanged(state, before, "leaving the source changed a composer")
    }
    private static func invalidSourceIsNoOp() {
        let state = freshOrdinaryState()
        let source = state.selected.messages[0]
        state.reveal(source.id, in: "mira")
        state.openSection(.returnLater)
        state.toggleFocus()
        state.showMaterials = true
        state.query = "Сохранить поиск"
        let before = records(state)
        let selectedID = state.selected.id
        let section = state.section
        let focused = state.focused
        let destination = state.destination
        let focusToken = state.focusToken
        for (messageID, conversationID) in [(UUID(), "mira"), (source.id, "missing"), (source.id, "olya")] {
            state.reveal(messageID, in: conversationID)
            require(state.selected.id == selectedID && state.section == section && state.focused == focused,
                    "invalid source changed navigation")
            require(state.destination == destination && state.focusToken == focusToken,
                    "invalid source changed highlight or keyboard focus token")
            require(state.showMaterials && state.query == "Сохранить поиск", "invalid source changed transient UI state")
            requireUnchanged(state, before, "invalid source changed a composer")
        }
    }
    private static func focusRoundTrips() {
        let state = freshOrdinaryState()
        let before = records(state)
        for section in [Section.chats, .returnLater, .groups] {
            state.openSection(section)
            let selectedID = state.selected.id
            state.toggleFocus()
            require(state.focused, "focus did not enter in \(section.rawValue)")
            require(state.selected.id == selectedID, "focus changed selected conversation")
            state.toggleFocus()
            require(!state.focused, "focus did not exit in \(section.rawValue)")
            require(state.selected.id == selectedID, "exiting focus changed selected conversation")
            requireUnchanged(state, before, "focus round trip changed a composer")
            state.toggleFocus()
            state.openSection(.chats)
            require(!state.focused, "section change did not exit focus")
            requireUnchanged(state, before, "section change from focus changed a composer")
        }
        state.openSection(.calls)
        state.toggleFocus()
        require(!state.focused, "calls incorrectly entered conversation focus")
        requireUnchanged(state, before, "focus rejection on calls changed a composer")
    }
}
