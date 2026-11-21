import Foundation
import PrototypeCore

private func XCTAssertEqual<T: Equatable>(_ actual: T, _ expected: T, file: StaticString = #filePath, line: UInt = #line) {
    guard actual == expected else { fatalError("Expected \(expected), got \(actual)", file: file, line: line) }
}
private func XCTAssertTrue(_ value: Bool, file: StaticString = #filePath, line: UInt = #line) {
    guard value else { fatalError("Expected true", file: file, line: line) }
}
private func XCTAssertFalse(_ value: Bool, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(!value, file: file, line: line)
}

// This is only a snapshot of the existing model, not another navigation/focus state.
private struct ComposerSnapshot: Equatable {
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

@main struct ConversationTests {
    static func main() {
        let checks = Self()
        checks.testDraftAndAttachmentSurviveSwitching()
        checks.testSendIsLocalAndClearsOnlyCurrentDraft()
        checks.testEmptyMessageDoesNotSendButPhotoDoes()
        checks.testEditKeepsMessageIdentityAndRejectsOthers()
        checks.testLikeToggleAndInvalidSelection()
        checks.testDraftLengthAndSelectedUnreadOnly()
        checks.testSavedReferenceKeepsIdentityAndTracksEdits()
        checks.testReadingDoesNotRemoveSavedReference()
        checks.testSavedRemovalAndUndoNeverDeleteSourceOrDraft()
        checks.testSavedNavigationPreservesBothDraftsAndAttachments()
        checks.testNotesAndInvalidReferences()
        checks.testMaterialsPointToOriginalMessages()
        checks.testImageMetadataFailsClosed()
        checks.testImageBudgetAndFirstFrameBoundaries()
        checks.testAddressedDraftNeverLeaksToNewConversation()
        checks.testClearingSourceHighlightIsNotNavigation()
        checks.testComposerSnapshotsSurviveSelectionRoundTrips()
        checks.testEditingSessionSurvivesSavedSourceRoundTrips()
        print("PASS: 18 native prototype core regression scenarios")
    }
    func testDraftAndAttachmentSurviveSwitching() {
        var store = PrototypeStore()
        store.setDraft("Не потерять мысль")
        store.updateSelected { $0.attachment = "/demo/photo.jpg"; $0.reply = "Ответ" }
        store.select("olya"); store.setDraft("Другой черновик")
        store.select("mira")
        XCTAssertEqual(store.selected.draft, "Не потерять мысль")
        XCTAssertEqual(store.selected.attachment, "/demo/photo.jpg")
        XCTAssertEqual(store.selected.reply, "Ответ")
    }
    func testSendIsLocalAndClearsOnlyCurrentDraft() {
        var store = PrototypeStore()
        store.select("olya"); store.setDraft("Оля")
        store.select("mira"); store.setDraft("  Привет  ")
        let before = store.selected.messages.count
        XCTAssertTrue(store.send(time: "13:00"))
        XCTAssertEqual(store.selected.messages.count, before + 1)
        XCTAssertEqual(store.selected.messages.last?.text, "Привет")
        XCTAssertEqual(store.selected.draft, "")
        store.select("olya"); XCTAssertEqual(store.selected.draft, "Оля")
    }
    func testEmptyMessageDoesNotSendButPhotoDoes() {
        var store = PrototypeStore()
        store.setDraft(" \n "); XCTAssertFalse(store.send(time: "13:00"))
        store.updateSelected { $0.attachment = "/demo/photo.jpg" }
        XCTAssertTrue(store.send(time: "13:00"))
        XCTAssertEqual(store.selected.messages.last?.imagePath, "/demo/photo.jpg")
    }
    func testEditKeepsMessageIdentityAndRejectsOthers() {
        var store = PrototypeStore()
        let message = store.selected.messages.last!
        store.updateSelected { $0.editing = message.id }
        store.setDraft("Исправлено"); XCTAssertTrue(store.send(time: "13:00"))
        XCTAssertEqual(store.selected.messages.last?.id, message.id)
        XCTAssertEqual(store.selected.messages.last?.text, "Исправлено")
        XCTAssertEqual(store.selected.messages.last?.edited, true)
        store.updateSelected { $0.editing = $0.messages.first!.id }
        store.setDraft("Нельзя"); XCTAssertFalse(store.send(time: "13:00"))
    }
    func testLikeToggleAndInvalidSelection() {
        var store = PrototypeStore()
        let id = store.selected.messages[0].id
        store.toggleLike(id); XCTAssertTrue(store.selected.messages[0].liked)
        store.toggleLike(id); XCTAssertFalse(store.selected.messages[0].liked)
        store.select("missing"); XCTAssertEqual(store.selectedID, "mira")
    }
    func testDraftLengthAndSelectedUnreadOnly() {
        var store = PrototypeStore()
        store.setDraft(String(repeating: "я", count: 5000))
        XCTAssertEqual(store.selected.draft.count, 4000)
        store.select("olya"); XCTAssertEqual(store.selected.unread, 0)
        XCTAssertEqual(store.chats.first { $0.id == "studio" }?.unread, 3)
    }
    func testSavedReferenceKeepsIdentityAndTracksEdits() {
        var store = PrototypeStore()
        let message = store.selected.messages.last!
        XCTAssertTrue(store.saveMessage(message.id, in: "mira"))
        XCTAssertFalse(store.saveMessage(message.id, in: "mira"))
        XCTAssertEqual(store.returnEntries.count, 1)
        store.updateSelected { $0.editing = message.id }
        store.setDraft("Новое содержание")
        XCTAssertTrue(store.send(time: "13:00"))
        let entry = store.returnEntries[0]
        XCTAssertEqual(store.resolve(entry)?.message.id, message.id)
        XCTAssertEqual(store.resolve(entry)?.message.text, "Новое содержание")
    }
    func testReadingDoesNotRemoveSavedReference() {
        var store = PrototypeStore()
        store.select("olya")
        let message = store.selected.messages.last!
        XCTAssertTrue(store.saveMessage(message.id, in: "olya"))
        store.select("mira"); store.select("olya")
        XCTAssertEqual(store.selected.unread, 0)
        XCTAssertEqual(store.returnEntries.count, 1)
    }
    func testSavedRemovalAndUndoNeverDeleteSourceOrDraft() {
        var store = PrototypeStore()
        let message = store.selected.messages[0]
        store.setDraft("Не удалить вместе с закладкой")
        XCTAssertTrue(store.saveMessage(message.id, in: "mira"))
        store.updateNote(message.id, note: "Ответить вечером")
        let before = store.selected.messages
        let removed = store.removeSaved(message.id)!
        XCTAssertEqual(store.returnEntries.count, 0)
        XCTAssertEqual(store.selected.messages, before)
        XCTAssertEqual(store.selected.draft, "Не удалить вместе с закладкой")
        XCTAssertTrue(store.restoreSaved(removed))
        XCTAssertFalse(store.restoreSaved(removed))
        XCTAssertEqual(store.returnEntries[0].note, "Ответить вечером")
    }
    func testSavedNavigationPreservesBothDraftsAndAttachments() {
        var store = PrototypeStore()
        store.setDraft("Черновик Мире")
        store.updateSelected { $0.attachment = "/demo/mira.jpg"; $0.reply = "Контекст Миры" }
        let miraID = store.selected.messages[0].id
        XCTAssertTrue(store.saveMessage(miraID, in: "mira"))
        store.select("olya"); store.setDraft("Черновик Оле")
        store.updateSelected { $0.attachment = "/demo/olya.jpg" }
        XCTAssertTrue(store.selectSource(of: store.returnEntries[0]))
        XCTAssertEqual(store.selectedID, "mira")
        XCTAssertEqual(store.selected.draft, "Черновик Мире")
        XCTAssertEqual(store.selected.attachment, "/demo/mira.jpg")
        XCTAssertEqual(store.selected.reply, "Контекст Миры")
        store.select("olya")
        XCTAssertEqual(store.selected.draft, "Черновик Оле")
        XCTAssertEqual(store.selected.attachment, "/demo/olya.jpg")
    }
    func testNotesAndInvalidReferences() {
        var store = PrototypeStore()
        let id = store.selected.messages[0].id
        XCTAssertFalse(store.saveMessage(UUID(), in: "mira"))
        XCTAssertFalse(store.saveMessage(id, in: "missing"))
        XCTAssertTrue(store.saveMessage(id, in: "mira"))
        store.updateNote(id, note: String(repeating: "я", count: 600))
        XCTAssertEqual(store.returnEntries[0].note.count, PrototypeStore.maxNoteLength)
        let missing = ReturnEntry(conversationID: "missing", messageID: id)
        XCTAssertFalse(store.selectSource(of: missing))
        XCTAssertFalse(store.restoreSaved(missing))
        XCTAssertEqual(store.selectedID, "mira")
    }
    func testMaterialsPointToOriginalMessages() {
        var store = PrototypeStore(skyPath: "/demo/sky.jpg")
        let photos = store.materials(in: "mira")
        XCTAssertEqual(photos.count, 1)
        XCTAssertEqual(photos[0].imagePath, "/demo/sky.jpg")
        XCTAssertEqual(photos[0].id, store.selected.messages[2].id)
        store.select("olya")
        XCTAssertEqual(store.materials(in: "olya").count, 0)
        XCTAssertEqual(store.materials(in: "missing").count, 0)
    }
    func testImageMetadataFailsClosed() {
        XCTAssertFalse(ImageSafety.allows(bytes: nil, width: 100, height: 100, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 10, width: nil, height: 100, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 10, width: 100, height: nil, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 10, width: 100, height: 100, frames: nil))
        XCTAssertFalse(ImageSafety.allows(bytes: 0, width: 100, height: 100, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 10, width: 0, height: 100, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 10, width: 100, height: -1, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 10, width: Int.max, height: Int.max, frames: 1))
    }
    func testImageBudgetAndFirstFrameBoundaries() {
        XCTAssertTrue(ImageSafety.allows(bytes: ImageSafety.maxBytes, width: 6000, height: 4000, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: ImageSafety.maxBytes + 1, width: 6000, height: 4000, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 100, width: 6001, height: 4000, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 100, width: ImageSafety.maxDimension + 1, height: 1, frames: 1))
        XCTAssertFalse(ImageSafety.allows(bytes: 100, width: 100, height: 100, frames: 0))
        XCTAssertTrue(ImageSafety.allows(bytes: 100, width: 100, height: 100, frames: 2))
        XCTAssertTrue(ImageSafety.allows(bytes: 100, width: 100, height: 100, frames: 1000))
        XCTAssertTrue(ImageSafety.allows(bytes: 100, width: ImageSafety.maxDimension, height: 1, frames: 1))
    }
    func testAddressedDraftNeverLeaksToNewConversation() {
        var store = PrototypeStore()
        store.setDraft("Черновик Мире")
        store.select("olya"); store.setDraft("Черновик Оле")
        // Represents a delayed NSTextView/IME Binding from the previous conversation.
        store.setDraft("Поздний коммит Мире", in: "mira")
        XCTAssertEqual(store.selectedID, "olya")
        XCTAssertEqual(store.selected.draft, "Черновик Оле")
        XCTAssertEqual(store.chats.first { $0.id == "mira" }?.draft, "Поздний коммит Мире")
        store.setDraft("Не туда", in: "missing")
        XCTAssertEqual(store.selected.draft, "Черновик Оле")
    }
    func testClearingSourceHighlightIsNotNavigation() {
        var store = PrototypeStore()
        let id = store.selected.messages[0].id
        XCTAssertTrue(store.shouldRevealSource(messageID: id, in: "mira"))
        XCTAssertFalse(store.shouldRevealSource(messageID: nil, in: "mira"))
        XCTAssertFalse(store.shouldRevealSource(messageID: UUID(), in: "mira"))
        store.select("olya")
        XCTAssertFalse(store.shouldRevealSource(messageID: id, in: "mira"))
        XCTAssertFalse(store.shouldRevealSource(messageID: nil, in: "olya"))
    }
    func testComposerSnapshotsSurviveSelectionRoundTrips() {
        var store = PrototypeStore()
        let ids = ["mira", "olya", "studio", "saved"]
        for id in ids {
            store.select(id)
            store.setDraft("Неотправленный текст · \(id)")
            store.updateSelected { conversation in
                conversation.attachment = "/demo/\(id).jpg"
                conversation.reply = "Незавершённый ответ · \(id)"
            }
        }
        let before = Dictionary(uniqueKeysWithValues: store.chats.map { ($0.id, ComposerSnapshot($0)) })
        // These are the real model operations used by chat/group/favourite navigation.
        // Section changes and focus are not modelled in Core and are not claimed here.
        for id in ["mira", "studio", "olya", "saved", "studio", "mira", "missing", "olya", "mira"] {
            store.select(id)
            for conversation in store.chats {
                XCTAssertEqual(ComposerSnapshot(conversation), before[conversation.id]!)
            }
        }
        XCTAssertEqual(store.selectedID, "mira")
    }
    func testEditingSessionSurvivesSavedSourceRoundTrips() {
        var store = PrototypeStore()
        let editingID = store.selected.messages.last!.id
        store.updateSelected { $0.editing = editingID }
        store.setDraft("Правка ещё не отправлена")
        let editingBefore = ComposerSnapshot(store.selected)
        XCTAssertTrue(store.saveMessage(editingID, in: "mira"))
        let entry = store.returnEntries[0]
        store.updateNote(entry.id, note: "Продолжить редактирование позже")
        for id in ["olya", "studio", "saved"] {
            store.select(id)
            store.setDraft("Другой черновик · \(id)")
            store.updateSelected { $0.attachment = "/demo/\(id).jpg"; $0.reply = "Контекст · \(id)" }
        }
        let allBefore = Dictionary(uniqueKeysWithValues: store.chats.map { ($0.id, ComposerSnapshot($0)) })
        XCTAssertTrue(store.selectSource(of: entry))
        XCTAssertEqual(ComposerSnapshot(store.selected), editingBefore)
        let removed = store.removeSaved(entry.id)!
        XCTAssertTrue(store.restoreSaved(removed))
        for conversation in store.chats {
            XCTAssertEqual(ComposerSnapshot(conversation), allBefore[conversation.id]!)
        }
        // Navigation/bookmark operations do not send the pending edit or change its identity.
        XCTAssertEqual(store.selected.editing, editingID)
        XCTAssertEqual(store.selected.messages.last?.id, editingID)
        XCTAssertFalse(store.selected.messages.last!.edited)
    }
}
