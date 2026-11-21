import AppKit
import SwiftUI
import TaktClient

private struct LayoutBounds: PreferenceKey {
    static var defaultValue: [String: CGSize] = [:]
    static func reduce(value: inout [String: CGSize], nextValue: () -> [String: CGSize]) { value.merge(nextValue(), uniquingKeysWith: { _, new in new }) }
}
private extension View {
    func measure(_ key: String) -> some View {
        background(GeometryReader { geometry in Color.clear.preference(key: LayoutBounds.self, value: [key: geometry.size]) })
    }
}
@MainActor enum LayoutChecks {
    static func recovery(snapshot: String?) async throws {
        let window = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 520, height: 330), styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "ТАКТ"; window.isReleasedWhenClosed = false
        defer { window.orderOut(nil) }
        for access in [false, true] {
            var frames: [String: CGRect] = [:]
            var actions = 0
            RecoveryPanel.install(in: window, needsAccess: access, message: String(repeating: "Описание ошибки для проверки длинного текста. ", count: 50), close: { actions += 1 }, retry: { actions += 1 }, authorize: { actions += 1 }, measured: { frames = $0 })
            window.orderBack(nil)
            try await Task.sleep(nanoseconds: 500_000_000)
            let expected: Set<String> = access ? ["close", "retry", "authorize"] : ["close", "retry"]
            let bounds = CGRect(origin: .zero, size: RecoveryPanel.size)
            guard Set(frames.keys) == expected, frames.values.allSatisfy({ $0.width > 0 && $0.height > 0 && bounds.contains($0) }),
                  window.contentView?.bounds.size == RecoveryPanel.size, window.frame.height < 400, actions == 0 else {
                throw NSError(domain: "RecoveryLayout", code: 1, userInfo: [NSLocalizedDescriptionKey: "Recovery buttons outside fixed window or action fired automatically: \(frames), window \(window.frame)"])
            }
            print("PASS: \(access ? "access recovery" : "long startup error") window stays compact; every action is visible; no automatic action")
        }
        if let snapshot, let content = window.contentView?.superview, let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds) {
            content.cacheDisplay(in: content.bounds, to: bitmap)
            guard let data = bitmap.representation(using: .png, properties: [:]) else { throw NSError(domain: "RecoveryLayout", code: 2) }
            try data.write(to: URL(fileURLWithPath: snapshot))
        }
    }
    static func run() async throws {
        var measurements: [String: CGSize] = [:]
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        let message = try decoder.decode(Message.self, from: Data("""
        {"id":1,"chat_id":20,"body":"Привет!","kind":"text","mine":true,"sender":"Тест","created_at":"2026-10-23T08:14:00Z","transcript":"","attachments":[],"reactions":[],"read_at":"2026-10-23T08:15:00Z"}
        """.utf8))
        let vault = MemoryVault()
        let model = ClientModel(api: try TaktAPI(origin: URL(string: "http://127.0.0.1:1")!, vault: vault), vault: vault)
        PreviewData.install(in: model)
        let paragraph = String(repeating: "Полная цитата остаётся читаемой даже в узком окне. ", count: 18)
        var emoji = message; emoji.body = "☀️"
        let root = VStack(alignment: .leading, spacing: 10) {
            MessageView(model: model, message: message, grouped: false).measure("serverShort")
            MessageView(model: model, message: emoji, grouped: false).measure("emoji")
            MessageWidth {
                VStack { TextAndTime { Text("Привет!").font(.system(size: 14)); HStack(spacing: 5) { Text("15:05").font(.system(size: 10)); ReceiptIcon(receipt: .read) } } }.padding(11)
            }.measure("short")
            MessageWidth { VStack { Text(paragraph).fixedSize(horizontal: false, vertical: true); Text("15:05").frame(maxWidth: .infinity, alignment: .trailing) }.padding(11) }.measure("long")
            MessageWidth { QuoteView(quote: .init(id: 1, body: paragraph, sender: "Мира")) }.measure("wideQuote")
            MessageWidth { QuoteView(quote: .init(id: 1, body: paragraph, sender: "Мира")) }.measure("narrowQuote").frame(width: 240)
            MessageWidth { VStack { TextAndTime { Text(paragraph).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true); HStack(spacing: 5) { Text("15:05").font(.system(size: 10)); ReceiptIcon(receipt: .read) } } }.padding(11) }.measure("wrapped").frame(width: 240)
        }.frame(width: 800, alignment: .leading).onPreferenceChange(LayoutBounds.self) { measurements = $0 }
        let window = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 800, height: 2000), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = NSHostingView(rootView: root); window.orderBack(nil)
        defer { window.orderOut(nil) }
        for _ in 0..<30 { if measurements.count == 7 { break }; try await Task.sleep(nanoseconds: 100_000_000) }
        func check(_ condition: Bool, _ label: String) throws {
            guard condition else { throw NSError(domain: "LayoutChecks", code: 1, userInfo: [NSLocalizedDescriptionKey: "\(label): \(measurements)"]) }
            print("PASS: \(label)")
        }
        try check(measurements.count == 7, "native layout measurements available")
        try check((measurements["serverShort"]?.height ?? 999) < 44, "real server short message keeps time inline with empty transcript")
        try check((measurements["short"]?.width ?? 999) < 180 && (measurements["short"]?.height ?? 999) < 48, "short message and time remain compact")
        try check((measurements["long"]?.width ?? 999) <= 520 && (measurements["long"]?.height ?? 0) > 100, "long text wraps inside message width")
        try check((measurements["narrowQuote"]?.width ?? 999) <= 240 && (measurements["narrowQuote"]?.height ?? 0) > (measurements["wideQuote"]?.height ?? 999), "full quote grows vertically in narrow space")
        try check((measurements["wrapped"]?.width ?? 999) <= 240 && (measurements["wrapped"]?.height ?? 0) > 200, "wrapped text retains space for delivery metadata")
        try check((measurements["emoji"]?.height ?? 0) >= 65 && (measurements["emoji"]?.height ?? 999) < 110, "standalone emoji is legible and keeps its timestamp")
        var receiptMessage = message
        for (read, delivered, expected) in [(false, false, MessageReceipt.sent), (false, true, .delivered), (true, true, .read), (true, false, .read)] {
            receiptMessage.readAt = read ? "2026-10-23T08:15:00Z" : nil
            receiptMessage.deliveredAt = delivered ? "2026-10-23T08:14:30Z" : nil
            let receipt = MessageReceipt(receiptMessage)
            try check(receipt == expected && receipt.symbol == (read ? "envelope.open" : "envelope"), "envelope receipt preserves delivery/read semantics: \(expected)")
        }
        try check(MessageReceipt.sent.label != MessageReceipt.delivered.label, "sent and delivered retain distinct accessible descriptions")
        try check(["envelope", "envelope.open"].allSatisfy { NSImage(systemSymbolName: $0, accessibilityDescription: nil) != nil }, "both envelope symbols exist on this macOS")
        var content = message
        try check(content.inlineMessageTime, "empty server transcript does not create an extra metadata row")
        content.transcript = "Полная расшифровка"
        try check(!content.inlineMessageTime, "nonempty transcript retains separate expandable content")
        content.transcript = ""
        for value in ["☀️", "👨‍👩‍👧‍👦", "👍🏽", ":hots_abathur_happy:"] {
            content.body = value
            try check(content.standaloneExpression && !content.inlineMessageTime && content.body == value, "standalone expression preserves original content: \(value)")
        }
        for value in ["123", "Привет ☀️", "1.5", "☀️☀️☀️☀️"] {
            content.body = value
            try check(!content.standaloneExpression && content.inlineMessageTime, "ordinary text stays ordinary: \(value)")
        }
        content.body = "☀️"; content.reply = .init(id: 2, body: paragraph, sender: "Мира")
        try check(!content.standaloneExpression && !content.inlineMessageTime && content.reply?.body == paragraph, "emoji reply keeps the complete quote")
        var photo = try decoder.decode(Message.self, from: Data("""
        {"id":2,"chat_id":20,"body":"image.png","kind":"text","mine":true,"sender":"Тест","created_at":"2026-10-23T08:14:00Z","transcript":"","attachments":[{"id":901,"name":"image.png","content_type":"image/png","size":100,"url":"/api/attachments/901","spoiler":true}]}
        """.utf8))
        try check(photo.barePhoto && photo.attachments?.first?.spoiler == true && photo.quote.body == "image.png", "photo chrome preserves spoiler state and original quote text")
        photo.body = "Настоящая подпись"
        try check(!photo.barePhoto && photo.timelineBody == "Настоящая подпись", "photo caption remains in the message")
        let portrait = MessageMetrics.mediaSize(width: 600, height: 800)
        let landscape = MessageMetrics.mediaSize(width: 1800, height: 900)
        try check(portrait == CGSize(width: 225, height: 300) && landscape == CGSize(width: 360, height: 180), "portrait and landscape preserve aspect within media bounds")
    }
}
