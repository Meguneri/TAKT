import AppKit
import SwiftUI
import ImageIO
import TaktClient

private struct BottomPosition: PreferenceKey {
    static var defaultValue: CGFloat = .infinity
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}
struct Timeline: View {
    @ObservedObject var model: ClientModel
    let chat: Chat
    @ObservedObject private var design = DesignSettings.shared
    var body: some View {
        GeometryReader { geometry in
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: design.compact ? 3 : 5) {
                        if model.before[chat.id] != nil {
                            Button("Предыдущие сообщения") {
                                let anchor = model.histories[chat.id]?.first?.id
                                Task {
                                    await model.loadHistory(chat.id, older: true)
                                    if let anchor { DispatchQueue.main.async { reader.scrollTo(anchor, anchor: .top) } }
                                }
                            }.buttonStyle(.plain).font(.system(size: 12)).foregroundColor(Atelier.violet).frame(maxWidth: .infinity).disabled(model.loading.contains(chat.id))
                        }
                        if model.loading.contains(chat.id), model.histories[chat.id] == nil { ProgressView().frame(maxWidth: .infinity).padding(30) }
                        let messages = model.histories[chat.id] ?? []
                        if messages.isEmpty, !model.loading.contains(chat.id) {
                            VStack(spacing: 12) {
                                Image(systemName: chat.saved == true ? "star" : "bubble.left").font(.system(size: 27, weight: .light)).foregroundColor(Atelier.violet)
                                Text(chat.saved == true ? "Всё важное — под рукой" : "Первое слово за вами").font(.system(size: 18, weight: .medium))
                                Text(chat.saved == true ? "Заметки, идеи и сообщения для себя" : "Отправьте сообщение, чтобы начать разговор").font(.system(size: 12)).foregroundColor(Atelier.muted)
                            }.frame(maxWidth: .infinity).padding(.vertical, 70)
                        }
                        ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                            if index == 0 || String(messages[index - 1].createdAt.prefix(10)) != String(message.createdAt.prefix(10)) {
                                Text(dateLabel(message.createdAt)).font(.system(size: 10, weight: .medium)).tracking(1).foregroundColor(Atelier.muted).frame(maxWidth: .infinity).padding(.vertical, 6)
                            }
                            MessageView(model: model, message: message,
                                        grouped: index > 0 && sameRun(messages[index - 1], message),
                                        showIdentity: chat.kind == "group")
                                .padding(.top, index > 0 && !sameRun(messages[index - 1], message) ? 5 : 0)
                                .id(message.id)
                        }
                        ForEach(model.local.pending.filter { $0.chatId == chat.id }) { pending in
                            HStack { Spacer(minLength: 48)
                                MessageWidth { VStack(alignment: .trailing, spacing: 7) {
                                    if let quote = pending.reply { QuoteView(quote: quote) }
                                    ForEach(pending.files ?? []) { file in Label(file.name, systemImage: file.voice ? "waveform" : "doc").font(.system(size: 12)) }
                                    Text(pending.text).font(.system(size: 14)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                                    if let error = pending.error {
                                        Text(error).font(.system(size: 11)).foregroundColor(Atelier.muted)
                                        Button("Повторить отправку") { Task { await model.retry(pending.id) } }.font(.system(size: 12)).disabled(model.sending.contains(pending.id))
                                    } else { Label(model.uploadStatus[pending.id] ?? (model.sending.contains(pending.id) ? "Отправляется" : "В очереди"), systemImage: "clock").font(.system(size: 10)).foregroundColor(Atelier.muted) }
                                }.padding(12) }.background(Atelier.mint, in: RoundedRectangle(cornerRadius: 15))
                            }.id(pending.id)
                        }
                        if model.after[chat.id] != nil {
                            Button("Следующие сообщения") { Task { await model.loadHistory(chat.id, newer: true) } }
                                .buttonStyle(.plain).foregroundColor(Atelier.violet).font(.system(size: 12)).frame(maxWidth: .infinity).disabled(model.loading.contains(chat.id))
                        }
                        Color.clear.frame(height: 1).id("bottom").background(GeometryReader { g in Color.clear.preference(key: BottomPosition.self, value: g.frame(in: .named("timeline")).maxY) })
                    }.padding(.horizontal, 22).padding(.top, 18).padding(.bottom, 10)
                        .frame(maxWidth: MessageMetrics.column).frame(maxWidth: .infinity)
                }.coordinateSpace(name: "timeline")
                    .onPreferenceChange(BottomPosition.self) { y in
                        let visible = y <= geometry.size.height + 50 && y >= 0
                        if model.atBottom != visible { model.atBottom = visible }
                        if visible { Task { await model.markVisibleRead() } }
                    }
                    .onChange(of: model.scrollRevision) { _ in
                        DispatchQueue.main.async {
                            if let target = model.scrollTarget { reader.scrollTo(target, anchor: .center) }
                            else { reader.scrollTo("bottom", anchor: .bottom) }
                        }
                    }
                    .onAppear { DispatchQueue.main.async { if let target = model.scrollTarget { reader.scrollTo(target, anchor: .center) } else { reader.scrollTo("bottom", anchor: .bottom) } } }
                    .overlay(alignment: .bottomTrailing) {
                        if !model.atBottom || model.after[chat.id] != nil {
                            Button {
                                if model.after[chat.id] != nil { Task { await model.loadHistory(chat.id, initial: true) } }
                                else { reader.scrollTo("bottom", anchor: .bottom) }
                            } label: {
                                Image(systemName: "arrow.down").font(.system(size: 13, weight: .semibold)).padding(10).background(Atelier.surface, in: Circle()).overlay(Circle().stroke(Atelier.line))
                            }.buttonStyle(.plain).help("К последним сообщениям").padding(16)
                        }
                    }
            }
        }
    }
    private func sameRun(_ previous: Message, _ current: Message) -> Bool {
        guard previous.senderId == current.senderId, previous.sender == current.sender,
              previous.mine == current.mine, previous.kind != "system", current.kind != "system",
              previous.createdAt.prefix(10) == current.createdAt.prefix(10) else { return false }
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let a = formatter.date(from: previous.createdAt) ?? ISO8601DateFormatter().date(from: previous.createdAt), let b = formatter.date(from: current.createdAt) ?? ISO8601DateFormatter().date(from: current.createdAt) else { return false }
        return (0...300).contains(b.timeIntervalSince(a))
    }
    private func dateLabel(_ value: String) -> String {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.locale = Locale(identifier: "en_US_POSIX")
        guard let date = f.date(from: String(value.prefix(10))) else { return "" }
        if Calendar.current.isDateInToday(date) { return "СЕГОДНЯ" }
        f.locale = Locale(identifier: "ru_RU"); f.dateFormat = "d MMMM"; return f.string(from: date).uppercased()
    }
}
struct QuoteView: View {
    let quote: Quote
    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            RoundedRectangle(cornerRadius: 2).fill(Atelier.violet.opacity(0.7)).frame(width: 3)
            VStack(alignment: .leading, spacing: 5) {
                Text(quote.sender ?? "Сообщение").font(.system(size: 11, weight: .semibold)).foregroundColor(Atelier.violet)
                Text(quote.body?.isEmpty == false ? quote.body! : "Вложение").font(.system(size: 12)).foregroundColor(Atelier.muted).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }.fixedSize(horizontal: false, vertical: true).padding(10).background(Atelier.violet.opacity(0.055), in: RoundedRectangle(cornerRadius: 9))
    }
}
struct MessageView: View {
    @ObservedObject var model: ClientModel
    let message: Message
    var grouped: Bool
    var showIdentity = false
    private var plain: Bool { message.inlineMessageTime }
    private var expression: Bool { message.standaloneExpression }
    private var barePhoto: Bool { message.barePhoto }
    private var photoCard: Bool { (message.attachments ?? []).contains { $0.contentType.hasPrefix("image/") || $0.contentType.hasPrefix("video/") } }
    private var metadata: some View {
HStack(spacing: 5) {
                    if message.editedAt != nil { Text("изменено") }
                    Text(timeLabel(message.createdAt))
                    if message.mine {
                        ReceiptIcon(receipt: MessageReceipt(message))
                    }
                }.font(.system(size: 10)).foregroundColor(Atelier.muted)
    }
    @ViewState private var action: MessageAction?
    @ViewState private var confirmDelete = false
    @ObservedObject private var design = DesignSettings.shared
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if message.mine { Spacer(minLength: 55) }
            else if showIdentity && !grouped { RemoteAvatar(api: model.api, name: message.sender, reference: message.avatar, size: 29).padding(.top, 1) }
            else if showIdentity { Color.clear.frame(width: 29, height: 1) }
            MessageWidth { VStack(alignment: .leading, spacing: 6) {
                if !message.mine, showIdentity, !grouped { Text(message.sender).font(.system(size: 12, weight: .semibold)).foregroundColor(Atelier.violet) }
                if let forwarded = message.forward { Label("Переслано · \(forwarded.sender ?? "Сообщение")", systemImage: "arrowshape.turn.up.right").font(.system(size: 11)).foregroundColor(Atelier.muted) }
                if let quote = message.reply {
                    QuoteView(quote: quote).onTapGesture { Task { await model.perform("source:\(quote.id)") { try await model.revealSource(chatId: message.chatId, messageId: quote.id) } } }
                        .accessibilityAction(named: "Открыть исходное сообщение") { Task { try? await model.revealSource(chatId: message.chatId, messageId: quote.id) } }
                }
                ForEach(message.attachments ?? []) { attachment in
                    AttachmentView(api: model.api, attachment: attachment, preview: model.preview, gallery: message.attachments ?? [], timeOverlay: barePhoto ? (message.editedAt == nil ? "" : "изм. ") + timeLabel(message.createdAt) : nil, delivery: barePhoto && message.mine ? MessageReceipt(message) : nil)
                }
                if let media = message.media { ProviderMediaView(api: model.api, media: media) }
                if !message.timelineBody.isEmpty, message.media == nil {
                    if plain { TextAndTime { RichMessageText(api: model.api, text: message.timelineBody).font(.system(size: 14)).lineSpacing(2); metadata } }
                    else { RichMessageText(api: model.api, text: message.timelineBody, emojiScale: expression ? 3 : 1).font(.system(size: expression ? 44 : 14)).lineSpacing(2).padding(.horizontal, photoCard ? 6 : 0) }
                }
                if let transcript = message.transcript, !transcript.isEmpty { DisclosureGroup("Расшифровка") { Text(transcript).font(.system(size: 12)).textSelection(.enabled) }.font(.system(size: 11)).foregroundColor(Atelier.muted) }
                if let reactions = message.reactions, !reactions.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(reactions) { reaction in
                            Button { Task { await model.react(message, emoji: reaction.emoji) } } label: {
                                Text("\(reaction.emoji) \(reaction.count)").font(.system(size: 12)).padding(.horizontal, 7).padding(.vertical, 4)
                                    .background(reaction.mine ? Atelier.selected : Atelier.surface, in: Capsule())
                            }.buttonStyle(.plain).disabled(model.preview || model.actions.contains("reaction:\(message.id):\(reaction.emoji)"))
                                .accessibilityLabel("\(reaction.emoji), \(reaction.count), \(reaction.mine ? "убрать реакцию" : "добавить реакцию")")
                        }
                    }
                }
                if !plain && !barePhoto { metadata.frame(maxWidth: .infinity, alignment: .trailing).padding(.horizontal, photoCard ? 6 : 0).padding(.bottom, photoCard ? 4 : 0) }
            }.padding(barePhoto ? 0 : expression ? 4 : photoCard ? 4 : design.compact ? 8 : 10) }
                .background(barePhoto || expression ? .clear : message.mine ? Atelier.mint : design.layout == "immersion" ? Atelier.selected.opacity(0.8) : Atelier.surface, in: MessageBubble(mine: message.mine))
                .overlay(MessageBubble(mine: message.mine).stroke(message.mine || barePhoto || expression ? .clear : Atelier.line.opacity(0.65), lineWidth: 0.5))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(model.scrollTarget == message.id ? Atelier.violet.opacity(0.65) : .clear, lineWidth: 1))
                .contextMenu {
                    Button("Ответить") { model.setReply(message.quote, in: message.chatId) }
                    Button("Копировать текст") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(message.body, forType: .string) }
                    if !model.preview, message.kind != "system" {
                        Menu("Реакция") { ForEach(["👍", "❤️", "😂", "😮", "😢", "🙏"], id: \.self) { emoji in Button(emoji) { Task { await model.react(message, emoji: emoji) } } } }
                        Button("Переслать…") { action = MessageAction(mode: "forward", message: message) }
                        if let saved = model.favorite, saved.id != message.chatId { Button("В Избранное") { Task { await model.forward(message, to: saved.id) } } }
                        Button("Ответить позже…") { action = MessageAction(mode: "later", message: message) }
                        Button("Закрепить") { Task { await model.pin(message, active: true) } }
                        Divider()
                        if message.mine {
                            if message.media == nil { Button("Изменить…") { action = MessageAction(mode: "edit", message: message) } }
                            Button("Удалить…", role: .destructive) { confirmDelete = true }
                        } else { Button("Пожаловаться…") { action = MessageAction(mode: "report", message: message) } }
                    }
                }
                .sheet(item: $action) { MessageActionSheet(model: model, action: $0) }
                .alert("Удалить сообщение у всех?", isPresented: $confirmDelete) {
                    Button("Отмена", role: .cancel) {}
                    Button("Удалить", role: .destructive) { Task { await model.perform("delete:\(message.id)") { try await model.delete(message) } } }
                } message: { Text("Сообщение исчезнет у участников диалога. Отменить это действие нельзя.") }
            if !message.mine { Spacer(minLength: 35) }
        }
    }
}
struct AttachmentView: View {
    let api: TaktAPI
    let attachment: Attachment
    var preview = false
    var gallery: [Attachment] = []
    var timeOverlay: String?
    var delivery: MessageReceipt?
    @ViewState private var showInfo = false
    @ViewState private var image: NSImage?
    @ViewState private var error: String?
    @ViewState private var busy = false
    @ViewState private var revealed = false
    @ViewState private var viewer = false
    @ViewState private var gif: Data?
    private var visual: Bool { attachment.contentType.hasPrefix("image/") || attachment.contentType.hasPrefix("video/") }
    private var playable: Bool { visual || attachment.contentType.hasPrefix("audio/") }
    private var hidden: Bool { attachment.spoiler == true && !revealed }
    private var mediaSize: CGSize {
        if let image { return MessageMetrics.mediaSize(width: image.size.width, height: image.size.height) }
        return MessageMetrics.mediaSize(width: CGFloat(attachment.width ?? 360), height: CGFloat(attachment.height ?? 240))
    }
    var body: some View {
        MessageWidth(maximum: 360, preferred: visual ? max(150, mediaSize.width) : 300) {
            VStack(alignment: .leading, spacing: 8) {
                if hidden {
                    Button { revealed = true; Task { await loadImage() } } label: {
                        VStack(spacing: 8) { Image(systemName: "eye.slash").font(.system(size: 22)); Text("Показать вложение").font(.system(size: 12)) }
                            .frame(maxWidth: .infinity).frame(height: 160).background(Atelier.selected, in: RoundedRectangle(cornerRadius: 10))
                    }.buttonStyle(.plain)
                } else if gif != nil || image != nil {
                    Button { if !preview { viewer = true } } label: {
                        ZStack {
                            if let gif { AnimatedBitmap(data: gif).aspectRatio(mediaSize.width / mediaSize.height, contentMode: .fit) }
                            else if let image { Image(nsImage: image).resizable().aspectRatio(contentMode: .fit) }
                            if attachment.contentType.hasPrefix("video/") {
                                Image(systemName: "play.fill").font(.system(size: 20)).foregroundColor(.white).padding(15).background(.black.opacity(0.4), in: Circle())
                            }
                        }.aspectRatio(mediaSize.width / mediaSize.height, contentMode: .fit).frame(maxHeight: 300).clipShape(RoundedRectangle(cornerRadius: 10))
                    }.buttonStyle(.plain).help("Открыть оригинал").accessibilityLabel("Открыть \(attachment.name)")
                        .overlay(alignment: .topTrailing) {
                            photoActions.padding(4).background(.black.opacity(0.34), in: Capsule()).foregroundColor(.white).padding(8)
                        }
                        .overlay(alignment: .bottomTrailing) {
                            if let timeOverlay {
                                HStack(spacing: 5) { Text(timeOverlay); if let delivery { ReceiptIcon(receipt: delivery, overMedia: true) } }
                                    .font(.system(size: 10, weight: .medium)).foregroundColor(.white).padding(.horizontal, 7).padding(.vertical, 4)
                                    .background(.black.opacity(0.45), in: Capsule()).padding(8).allowsHitTesting(false)
                            }
                        }
                }
                if !visual || (image == nil && gif == nil) || hidden {
                HStack(spacing: 8) {
                    if image == nil && gif == nil { Image(systemName: attachment.contentType.hasPrefix("audio/") ? "waveform" : visual ? "photo" : "doc.text").foregroundColor(Atelier.violet) }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(attachment.name).lineLimit(1).help(attachment.name)
                        if !visual { Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.size), countStyle: .file)).font(.system(size: 10)) }
                    }
                    Spacer(minLength: 8)
                    if !hidden && playable {
                        Button { viewer = true } label: { Image(systemName: attachment.contentType.hasPrefix("image/") ? "arrow.up.left.and.arrow.down.right" : "play.fill") }
                            .buttonStyle(.plain).help(attachment.contentType.hasPrefix("image/") ? "Открыть оригинал" : "Воспроизвести")
                            .accessibilityLabel(attachment.contentType.hasPrefix("image/") ? "Открыть оригинал" : "Воспроизвести").disabled(preview)
                    }
                    if busy { ProgressView().controlSize(.small) }
                    else { Button { Task { await save() } } label: { Image(systemName: "arrow.down.to.line") }.buttonStyle(.plain).help("Сохранить оригинал").accessibilityLabel("Сохранить оригинал").disabled(preview) }
                }.font(.system(size: 11)).foregroundColor(Atelier.muted)
                }
                if timeOverlay != nil && (hidden || (image == nil && gif == nil)) {
                    HStack { Spacer(); Text(timeOverlay ?? ""); if let delivery { ReceiptIcon(receipt: delivery) } }.font(.system(size: 10)).foregroundColor(Atelier.muted)
                }
                if let error { Text(error).font(.system(size: 11)).foregroundColor(.red).fixedSize(horizontal: false, vertical: true) }
            }
        }.task(id: attachment.id) { if attachment.spoiler != true { await loadImage() } }
            .sheet(isPresented: $viewer) { MediaViewer(api: api, attachment: attachment, gallery: gallery.filter { $0.contentType.hasPrefix("image/") || $0.contentType.hasPrefix("video/") || $0.contentType.hasPrefix("audio/") }) }
    }
    private var photoActions: some View {
        HStack(spacing: 10) {
            Button { showInfo.toggle() } label: { Image(systemName: "info.circle").frame(width: 22, height: 22) }
                .help(attachment.name).accessibilityLabel("Сведения о вложении")
                .popover(isPresented: $showInfo) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(attachment.name).font(.system(size: 12, weight: .medium)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.size), countStyle: .file)).font(.system(size: 11)).foregroundColor(Atelier.muted)
                        Button("Открыть оригинал") { showInfo = false; viewer = true }.disabled(preview)
                    }.padding(16).frame(width: 260)
                }
            if busy { ProgressView().controlSize(.small) }
            else { Button { Task { await save() } } label: { Image(systemName: "arrow.down.to.line").frame(width: 22, height: 22) }.help("Сохранить оригинал").accessibilityLabel("Сохранить оригинал").disabled(preview) }
        }.font(.system(size: 12)).buttonStyle(.plain)
    }
    @MainActor private func loadImage() async {
        guard attachment.contentType.hasPrefix("image/") || attachment.contentType.hasPrefix("video/"), image == nil else { return }
        if preview, attachment.id == 901 { image = PreviewData.portraitFixture(); return }
        do {
            let data: Data
            if preview, let url = Bundle.main.url(forResource: "coast", withExtension: "jpg") { data = try Data(contentsOf: url) }
            else if preview { return }
            else if attachment.contentType == "image/gif", attachment.size <= 20 * 1024 * 1024 { data = try await api.download(attachment); gif = data; return }
            else { data = try await api.download(attachment, preview: true) }
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let w = properties[kCGImagePropertyPixelWidth] as? Int, let h = properties[kCGImagePropertyPixelHeight] as? Int,
                  w > 0, h > 0, w <= 24000, h <= 24000, w * h <= 24_000_000,
                  let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 1200, kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary) else { return }
            image = NSImage(cgImage: thumbnail, size: .zero)
        } catch { if !(error is CancellationError) { self.error = "Предпросмотр недоступен. Оригинал можно сохранить." } }
    }
    @MainActor private func save() async {
        let panel = NSSavePanel(); panel.nameFieldStringValue = URL(fileURLWithPath: attachment.name).lastPathComponent
        guard panel.runModal() == .OK, let url = panel.url else { return }
        busy = true; error = nil; defer { busy = false }
        do { let data = try await api.download(attachment); try data.write(to: url, options: .atomic) }
        catch { self.error = error.localizedDescription }
    }
}
