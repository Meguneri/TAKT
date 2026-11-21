import AppKit
import SwiftUI

/// A real NSTextView: native selection, clipboard, IME and Shift-Return.
struct NativeComposer: NSViewRepresentable {
    @Binding var text: String
    let send: () -> Void
    let focusToken: Int
    let conversationID: String

    final class Editor: NSTextView {
        var submit: (() -> Void)?
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func keyDown(with event: NSEvent) {
            if event.keyCode == 36, !event.modifierFlags.contains(.shift), !hasMarkedText() {
                submit?(); return
            }
            super.keyDown(with: event)
        }
    }
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: NativeComposer
        var focusToken: Int
        var conversationID: String
        var loading = false
        init(_ parent: NativeComposer) { self.parent = parent; focusToken = parent.focusToken; conversationID = parent.conversationID }
        func textDidChange(_ notification: Notification) {
            guard !loading, let view = notification.object as? NSTextView, !view.hasMarkedText() else { return }
            parent.text = view.string
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        let editor = Editor()
        editor.isRichText = false; editor.drawsBackground = false; editor.allowsUndo = true
        editor.font = .systemFont(ofSize: 14); editor.textColor = .white
        editor.insertionPointColor = .white
        editor.textContainerInset = NSSize(width: 0, height: 10)
        editor.textContainer?.lineFragmentPadding = 0
        editor.isVerticallyResizable = true; editor.isHorizontallyResizable = false
        editor.autoresizingMask = [.width]
        editor.textContainer?.widthTracksTextView = true
        editor.minSize = NSSize(width: 0, height: 40)
        editor.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        editor.delegate = context.coordinator
        editor.setAccessibilityLabel("Сообщение, демонстрационный чат")
        editor.submit = send
        scroll.documentView = editor; scroll.drawsBackground = false
        scroll.hasVerticalScroller = true; scroll.autohidesScrollers = true
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let editor = scroll.documentView as? Editor else { return }
        let changingChat = context.coordinator.conversationID != conversationID
        if changingChat {
            // The state commits any composition before normal navigation. Cancel a stale
            // marked range defensively without forwarding it to the new chat's Binding.
            context.coordinator.loading = true
            if editor.hasMarkedText() { editor.unmarkText() }
            editor.breakUndoCoalescing()
            editor.undoManager?.removeAllActions()
            context.coordinator.conversationID = conversationID
            context.coordinator.loading = false
        }
        context.coordinator.parent = self; editor.submit = send
        if editor.string != text, !editor.hasMarkedText() || changingChat {
            context.coordinator.loading = true
            editor.breakUndoCoalescing()
            editor.undoManager?.removeAllActions()
            editor.string = text
            // Loading another chat's draft should not leave the caret at offset 0
            // from an empty previous draft. Ordinary typing doesn't replace the string.
            editor.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
            context.coordinator.loading = false
        }
        if context.coordinator.focusToken != focusToken {
            context.coordinator.focusToken = focusToken
            DispatchQueue.main.async { editor.window?.makeFirstResponder(editor) }
        }
    }
}
