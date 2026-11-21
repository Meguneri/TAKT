import SwiftUI
import TaktClient

/// Measures the content's natural width before wrapping it to the available
/// space. A flexible metadata row must not widen a short message to the limit.
struct MessageWidth: Layout {
    var maximum: CGFloat = 520
    var preferred: CGFloat? = nil
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let content = subviews.first else { return .zero }
        let ideal = preferred ?? content.sizeThatFits(.unspecified).width
        let width = max(1, min(maximum, proposal.width ?? maximum, ideal))
        return CGSize(width: width, height: content.sizeThatFits(ProposedViewSize(width: width, height: nil)).height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}

enum MessageMetrics {
    static let column: CGFloat = 960
    static func mediaSize(width: CGFloat, height: CGFloat) -> CGSize {
        let w = max(1, width), h = max(1, height)
        let scale = min(360 / w, 300 / h, 1)
        return CGSize(width: w * scale, height: h * scale)
    }
}

/// A short line and its timestamp share a row. Wrapped text keeps a separate
/// metadata row so neither text nor the delivery indicator gets clipped.
struct TextAndTime: Layout {
    private func sizes(_ proposal: ProposedViewSize, _ subviews: Subviews) -> (CGSize, CGSize, Bool) {
        let text = subviews[0].sizeThatFits(.unspecified)
        let time = subviews[1].sizeThatFits(.unspecified)
        let width = proposal.width ?? .infinity
        let inline = text.width + time.width + 12 <= width && text.height <= 22
        return (inline ? text : subviews[0].sizeThatFits(ProposedViewSize(width: width, height: nil)), time, inline)
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let (text, time, inline) = sizes(proposal, subviews)
        return inline ? CGSize(width: text.width + time.width + 12, height: max(text.height, time.height)) : CGSize(width: max(text.width, time.width), height: text.height + time.height + 5)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (text, time, inline) = sizes(ProposedViewSize(width: bounds.width, height: nil), subviews)
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(text))
        subviews[1].place(at: CGPoint(x: bounds.maxX - time.width, y: inline ? bounds.minY + max(0, text.height - time.height) : bounds.minY + text.height + 5), anchor: .topLeading, proposal: ProposedViewSize(time))
    }
}

// Empty optional fields are emitted by the live API as empty strings/arrays.
// Decide presentation from meaningful content, without changing message data.
extension Message {
    var standaloneExpression: Bool {
        guard reply == nil, forward == nil, (attachments ?? []).isEmpty,
              (transcript ?? "").isEmpty else { return false }
        if let media { return media.kind == "sticker" || media.kind == "emoji" || media.provider == "emoji" }
        let value = timelineBody.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.range(of: "^(?::hots_[a-z0-9_]+:\\s*){1,3}$", options: .regularExpression) != nil { return true }
        let characters = value.filter { !$0.isWhitespace }
        return (1...3).contains(characters.count) && characters.allSatisfy { character in
            let scalars = character.unicodeScalars
            return scalars.contains { $0.properties.isEmojiPresentation || $0.value == 0xFE0F || $0.value == 0x20E3 } &&
                scalars.allSatisfy { $0.properties.isEmoji || $0.value == 0x200D || $0.value == 0xFE0F || $0.value == 0x20E3 || (0xE0020...0xE007F).contains($0.value) }
        }
    }
    var inlineMessageTime: Bool {
        reply == nil && forward == nil && (attachments ?? []).isEmpty && media == nil &&
        (reactions ?? []).isEmpty && (transcript ?? "").isEmpty && !timelineBody.isEmpty && !standaloneExpression
    }
    var barePhoto: Bool {
        guard reply == nil, forward == nil, media == nil, (reactions ?? []).isEmpty,
              (transcript ?? "").isEmpty, timelineBody.isEmpty,
              let attachments, attachments.count == 1 else { return false }
        return attachments[0].contentType.hasPrefix("image/") || attachments[0].contentType.hasPrefix("video/")
    }
}


/// A small directional corner identifies the speaker without a protruding tail.
struct MessageBubble: Shape {
    var mine: Bool
    func path(in rect: CGRect) -> Path {
        let r = min(15.0, min(rect.width, rect.height) / 2)
        let left = mine ? r : min(5, r), right = mine ? min(5, r) : r
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + r, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        p.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY + r), control: CGPoint(x: rect.maxX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - right))
        p.addQuadCurve(to: CGPoint(x: rect.maxX - right, y: rect.maxY), control: CGPoint(x: rect.maxX, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.minX + left, y: rect.maxY))
        p.addQuadCurve(to: CGPoint(x: rect.minX, y: rect.maxY - left), control: CGPoint(x: rect.minX, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        p.addQuadCurve(to: CGPoint(x: rect.minX + r, y: rect.minY), control: CGPoint(x: rect.minX, y: rect.minY))
        p.closeSubpath(); return p
    }
}
