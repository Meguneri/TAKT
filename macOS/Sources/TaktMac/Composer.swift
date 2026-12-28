import SwiftUI
import AppKit
import AVFoundation
import Speech
import UniformTypeIdentifiers
import TaktCore

// Meter samples arrive every 120 ms. Only the progress indicator observes them.
@MainActor final class MemoMeter:ObservableObject {
    @Published var value:Float = 0
}

@MainActor final class VoiceMemo:NSObject,ObservableObject {
    @Published private(set) var recording = false
    @Published private(set) var processing = false
    @Published private(set) var began = Date()
    let meter = MemoMeter()
    private var recorder:AVAudioRecorder?
    private var timer:Task<Void,Never>?
    private var transcription:SFSpeechRecognitionTask?
    private var finishing:Task<Void,Error>?
    private var sequence = 0
    private var chat = 0

    func start(_ client:MacClient) {
        guard !recording && !processing && !client.call.busy else { client.show(ui("Микрофон занят")); return }
        chat = client.selected
        sequence += 1
        let current = sequence
        processing = true
        client.perform { [self] in
            defer { if current == sequence { processing = false } }
            guard await AVCaptureDevice.requestAccess(for:.audio) else {
                throw ServiceError(ui("Разрешите Такту доступ к микрофону в Системных настройках."))
            }
            guard current == sequence, chat == client.selected, !client.call.busy else { return }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("memo-\(String.newID).m4a")
            let settings:[String:Any] = [AVFormatIDKey:kAudioFormatMPEG4AAC, AVSampleRateKey:44100.0, AVNumberOfChannelsKey:1,
                                         AVEncoderBitRateKey:64000,AVEncoderAudioQualityKey:AVAudioQuality.high.rawValue]
            let audio = try AVAudioRecorder(url:file,settings:settings)
            audio.isMeteringEnabled = true
            guard audio.prepareToRecord(), audio.record(forDuration:1800) else { throw ServiceError(ui("Не удалось начать запись")) }
            recorder = audio
            recording = true
            began = Date()
            timer = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for:.milliseconds(120))
                    guard let self, !Task.isCancelled, self.recording, let audio = self.recorder else { break }
                    if !audio.isRecording { self.finish(client); break }
                    audio.updateMeters()
                    self.meter.value = max(0,(audio.averagePower(forChannel:0)+60)/60)
                }
            }
        }
    }
    func cancel() {
        sequence += 1
        finishing?.cancel()
        finishing = nil
        timer?.cancel()
        timer = nil
        transcription?.cancel()
        transcription = nil
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        recording = false
        processing = false
        meter.value = 0
    }
    func finish(_ client:MacClient) {
        guard recording, let audio = recorder else { return }
        timer?.cancel()
        audio.stop()
        recording = false
        processing = true
        let current = sequence, id = String.newID
        let transcribe = client.settings.transcribe, language = client.settings.language
        guard let task = client.prepareAttachments(count:1,{ [self] _ in
            let data = try await Visuals.data(audio.url)
            guard current == sequence, chat == client.selected, !Task.isCancelled else { throw CancellationError() }
            let text = transcribe ? await recognize(audio.url,language:language) : ""
            guard current == sequence, chat == client.selected else { throw CancellationError() }
            return (LocalUpload(id:id,name:ui("Голосовое.m4a"),mime:"audio/mp4",voice:true,transcript:text),data)
        }) else { cancel(); return }
        finishing = task
        Task { [self] in
            let result = await task.result
            guard current == sequence else { return }
            cancel()
            if case .success = result, transcribe, client.composer.files.contains(where:{ $0.id == id && $0.transcript.isEmpty }) {
                client.show(ui("Запись готова. Распознавание на устройстве недоступно."))
            }
        }
    }
    private func recognize(_ url:URL,language:String) async -> String {
        guard let recognizer = SFSpeechRecognizer(locale:Locale(identifier:language == "en" ? "en-US" : "ru-RU")),
              recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { return "" }
        let allowed = await withCheckedContinuation { result in
            SFSpeechRecognizer.requestAuthorization { status in result.resume(returning:status == .authorized) }
        }
        guard allowed, processing, !Task.isCancelled else { return "" }
        let request = SFSpeechURLRecognitionRequest(url:url)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        let events = AsyncStream<String> { stream in
            transcription = recognizer.recognitionTask(with:request) { result,error in
                if let result, result.isFinal {
                    stream.yield(result.bestTranscription.formattedString)
                    stream.finish()
                } else if error != nil { stream.finish() }
            }
            let timeout = Task { try? await Task.sleep(for:.seconds(25)); stream.finish() }
            stream.onTermination = { _ in timeout.cancel() }
        }
        for await text in events { return String(text.prefix(12000)) }
        return ""
    }
}

@MainActor extension MacClient {
    func chooseFiles(asFile:Bool = false) {
        let room = current, token = generation
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK, currentRecipient, token == generation, current.sameAdmission(as:room) else { return }
        pick(panel.urls,asFile:asFile)
    }
    func pick(_ urls:[URL],asFile:Bool = false) {
        let quality = settings.photoQuality
        let compress = settings.photoCompression && !asFile
        prepareAttachments(count:urls.count) { index in
            let url = urls[index]
            let data = try await Visuals.data(url,maximum:100*1024*1024)
            let type = UTType(filenameExtension:url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            var file = LocalUpload(name:url.lastPathComponent,mime:type == "audio/x-m4a" ? "audio/mp4" : type)
            file.asFile = asFile
            return compress ? await quality.prepare(file,data) : (file,data)
        }
    }
    func paste(_ data:Data,mime:String) {
        let ext = UTType(mimeType:mime)?.preferredFilenameExtension ?? "png"
        prepareAttachments(count:1) { _ in (LocalUpload(name:ui("Снимок.%@", ext),mime:mime),data) }
    }
    func addText(_ text:String) {
        var draft = composer.text
        draft.body += text
        updateDraft(draft,announce:true)
        composerFocus += 1
    }
    func reorder(_ id:String,delta:Int) {
        var files = composer.files
        guard let i = files.firstIndex(where: { $0.id == id }), files.indices.contains(i+delta) else { return }
        files.swapAt(i,i+delta)
        updateDraft(composer.text,files:files)
    }
    func spoiler(_ id:String) {
        var files = composer.files
        guard let i = files.firstIndex(where: { $0.id == id }) else { return }
        files[i].spoiler.toggle()
        updateDraft(composer.text,files:files)
    }
}

@MainActor private final class EditorText:NSTextView {
    weak var client:MacClient?
    var chatID = 0
    var current:Bool { chatID > 0 && chatID == client?.selected }
    override func setFrameSize(_ newSize:NSSize) {
        let oldWidth = frame.width
        super.setFrameSize(newSize)
        if abs(oldWidth-frame.width) > 0.5 {
            (delegate as? Editor.Driver)?.requestMeasure(self)
        }
    }
    override func keyDown(with event:NSEvent) {
        guard current else { return }
        let flags = event.modifierFlags.intersection([.shift,.command,.option,.control])
        guard !hasMarkedText(), let client else { super.keyDown(with:event); return }
        if [36,76].contains(event.keyCode) {
            if flags == .command || flags.isEmpty && client.settings.sendOnReturn {
                if !client.composer.text.body.trimmed.isEmpty || !client.composer.files.isEmpty { client.sendComposer() }
            } else { insertNewlineIgnoringFieldEditor(self) }
            return
        }
        if event.keyCode == 53 && client.composer.text.replyingTo > 0 {
            client.updateDraft(Draft(client.composer.text.body))
            return
        }
        if event.keyCode == 126 && string.isEmpty && flags.isEmpty,
           let previous = client.chat.messages.last(where:{ $0.mine && !$0.deleted && !$0["media"].present && !$0["body"].string.isEmpty }) {
            client.panel = .edit(previous)
            return
        }
        if flags == .command, let key = event.charactersIgnoringModifiers?.lowercased(),
           let wrapper = ["b":"**","i":"*","u":"__"][key] { wrap(wrapper); return }
        super.keyDown(with:event)
    }
    func wrap(_ marker:String) {
        guard current, !hasMarkedText() else { return }
        let selected = selectedRange()
        guard selected.location != NSNotFound, NSMaxRange(selected) <= (string as NSString).length else { return }
        let content = (string as NSString).substring(with:selected)
        let replacement = marker+content+(marker == "> " ? "" : marker)
        insertText(replacement,replacementRange:selected)
        setSelectedRange(NSRange(location:selected.location+(marker as NSString).length,length:selected.length))
    }
    override func paste(_ sender:Any?) {
        guard current else { return }
        let board = NSPasteboard.general
        if let files = board.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL], !files.isEmpty {
            client?.pick(files)
        } else if let data = board.data(forType:.png) {
            client?.paste(data,mime:"image/png")
        } else if let data = board.data(forType:.tiff),
                  let png = NSBitmapImageRep(data:data)?.representation(using:.png,properties:[:]) {
            client?.paste(png,mime:"image/png")
        } else { pasteAsPlainText(sender) }
    }
}

private struct Editor:NSViewRepresentable {
    @ObservedObject var client:MacClient
    @ObservedObject var drafts:DraftUpdates
    @Binding var height:CGFloat
    @Binding var editing:Bool
    @Binding var composing:Bool
    let ink:Pigment
    let wrap:String
    let wrapID:Int
    final class Driver:NSObject,NSTextViewDelegate {
        var host:Editor
        var lastFocus = -1
        var applied = 0
        var updating = false
        var fontSize:CGFloat = 0
        private var measuring = false
        init(_ owner:Editor) { host = owner }
        @MainActor func textDidBeginEditing(_ notification:Notification) {
            if let view = notification.object as? EditorText, view.current { host.editing = true }
        }
        @MainActor func textDidEndEditing(_ notification:Notification) {
            if let view = notification.object as? EditorText, view.current {
                host.editing = false
                host.composing = false
            }
        }
        @MainActor func textDidChange(_ notification:Notification) {
            guard !updating, let view = notification.object as? EditorText, view.current else { return }
            let marked = view.hasMarkedText()
            if host.composing != marked { host.composing = marked }
            if !marked {
                var text = host.client.composer.text
                text.body = view.string
                host.client.updateDraft(text,announce:true)
            }
            requestMeasure(view)
        }
        // Coalesce text and width changes. A queued pass must never resize a
        // replacement composer or force a second layout for the same edit.
        @MainActor func requestMeasure(_ view:EditorText) {
            guard !measuring else { return }
            measuring = true
            DispatchQueue.main.async { [weak self,weak view] in
                guard let self else { return }
                self.measuring = false
                guard let view, view.current, let lm = view.layoutManager,
                      let container = view.textContainer else { return }
                lm.ensureLayout(for:container)
                let needed = min(158,max(34,ceil(lm.usedRect(for:container).height)+13))
                if abs(self.host.height-needed) > 0.5 { self.host.height = needed }
            }
        }
    }
    func makeCoordinator() -> Driver { Driver(self) }
    func makeNSView(context:Context) -> NSScrollView {
        let box = NSScrollView()
        box.hasVerticalScroller = true
        box.autohidesScrollers = true
        box.drawsBackground = false
        let editor = EditorText()
        editor.isRichText = false
        editor.allowsUndo = true
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.isContinuousSpellCheckingEnabled = true
        editor.client = client
        editor.chatID = client.selected
        editor.delegate = context.coordinator
        editor.isHorizontallyResizable = false
        editor.isVerticallyResizable = true
        editor.autoresizingMask = [.width]
        editor.minSize = NSSize(width:0,height:28)
        editor.maxSize = NSSize(width:CGFloat.greatestFiniteMagnitude,height:CGFloat.greatestFiniteMagnitude)
        editor.textContainer?.widthTracksTextView = true
        editor.textContainer?.containerSize = NSSize(width:box.contentSize.width,height:CGFloat.greatestFiniteMagnitude)
        editor.textContainerInset = NSSize(width:1,height:6)
        editor.drawsBackground = false
        editor.setAccessibilityLabel(ui("Сообщение"))
        box.documentView = editor
        return box
    }
    func updateNSView(_ view:NSScrollView,context:Context) {
        guard let editor = view.documentView as? EditorText, editor.current else { return }
        let driver = context.coordinator
        driver.host = self
        let text = client.composer.text.body
        if !editor.hasMarkedText(), text != editor.string {
            driver.updating = true
            editor.string = text
            editor.setSelectedRange(NSRange(location:(text as NSString).length,length:0))
            editor.undoManager?.removeAllActions(withTarget:editor)
            driver.updating = false
            driver.requestMeasure(editor)
        }
        if !editor.hasMarkedText() {
            let size = CGFloat(15*client.zoom), color = ink.channelColor
            if driver.fontSize != size {
                driver.fontSize = size
                editor.font = NSFont.takt(size:size,weight:.regular)
                driver.requestMeasure(editor)
            }
            if editor.textColor != color { editor.textColor = color }
            if editor.insertionPointColor != color { editor.insertionPointColor = color }
            if editor.isContinuousSpellCheckingEnabled != client.settings.spelling {
                editor.isContinuousSpellCheckingEnabled = client.settings.spelling
            }
        }
        if driver.lastFocus != client.composerFocus {
            driver.lastFocus = client.composerFocus
            DispatchQueue.main.async { [weak editor] in if let editor, editor.current { editor.window?.makeFirstResponder(editor) } }
        }
        if driver.applied != wrapID {
            driver.applied = wrapID
            DispatchQueue.main.async { [weak editor] in editor?.wrap(wrap) }
        }
    }
}

private struct AttachmentOptions:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var settings:Preferences
    var body:some View {
        Menu {
            Button("Фото, видео и файлы…") { client.chooseFiles() }
            Button("Отправить как файл без сжатия…") { client.chooseFiles(asFile:true) }
            Divider()
            Toggle("Сжимать фотографии",isOn:$settings.photoCompression)
            if settings.photoCompression {
                Picker("Качество фотографий",selection:$settings.photoQuality) {
                    Text("Больше деталей · до 4096 px").tag(PhotoQuality.detail)
                    Text("Баланс · до 3072 px").tag(PhotoQuality.balanced)
                    Text("Меньше размер · до 1920 px").tag(PhotoQuality.compact)
                }
            }
        } label: {
            TaktIcon(symbol:"paperclip",size:19).frame(width:32,height:32)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .frame(width:32,height:32)
            .accessibilityLabel("Прикрепить файлы").help("Файлы и качество фотографий")
    }
}

private struct DraftReply:View {
    @EnvironmentObject var client:MacClient
    let replyingTo:Int
    let excerpt:String
    @LocalState private var expanded = false
    var body:some View {
        let original:Value = client.chat.messages.first { $0.id == replyingTo } ?? .none
        let preview = MessageExcerpt(original,selection:excerpt,fallback:ui("Перейти к сообщению"))
        let jump = Button { client.jump(replyingTo) } label: {
            Quote(sender:original["sender"].string.nilIfEmpty ?? ui("Ответ"),excerpt:preview.text,
                  swatch:client.palette.quote(true),preview:preview,expanded:expanded)
        }.buttonStyle(.plain).accessibilityHint(ui("Перейти к сообщению"))
        HStack {
            if expanded && preview.canExpand {
                ScrollView { jump.frame(maxWidth:.infinity,alignment:.leading) }.frame(height:124)
            } else { jump }
            Spacer(minLength:0)
            if preview.canExpand {
                Button(expanded ? ui("Свернуть") : ui("Развернуть")) { expanded.toggle() }.font(.caption)
            }
            Glyph("xmark",ui("Отменить ответ")) { client.updateDraft(Draft(client.composer.text.body)) }
        }.onChange(of:excerpt) { _,_ in expanded = false }
    }
}

struct DeliveryRecovery:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var working = false
    var body:some View {
        HStack {
            Label("Черновик пока не сохранён. Проверьте место на диске.",systemImage:"exclamationmark.triangle")
                .font(.callout).fixedSize(horizontal:false,vertical:true)
            Spacer()
            Button("Повторить сохранение") {
                let session = client
                session.perform {
                    guard !working, session.currentRecipient, session.deliveryWriteFailed else { return }
                    working = true
                    defer { working = false }
                    try await session.saveForUserAction()
                }
            }.disabled(working)
        }
    }
}

struct DraftPreview:View {
    @ObservedObject var drafts:DraftUpdates
    let line:()->String
    var body:some View { Text(verbatim:line()) }
}

// Match the web composer's surface and keep custom colours readable when
// mixing the surface and text would put them near the contrast threshold.
private struct ComposerPaint {
    let fill, label:Pigment
    let opaque:Bool
    init(_ palette:Palette, highContrast:Bool) {
        let mixed = palette.panelTone.mixed(palette.inkTone,0.06)
        let useBase = mixed.contrast(with:palette.inkTone) < 4.5
        let solid = useBase ? palette.panelTone : mixed
        let muted = solid.mixed(palette.inkTone,0.78)
        fill = solid
        label = highContrast || solid.contrast(with:muted) < 4.5 ? palette.inkTone : muted
        opaque = highContrast || useBase
    }
}

struct Composer:View {
    @EnvironmentObject var client:MacClient
    let drafts:DraftUpdates
    var body:some View {
        ComposerPanel(drafts:drafts,recorder:client.recorder)
    }
}

private struct ComposerPanel:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var drafts:DraftUpdates
    @ObservedObject var recorder:VoiceMemo
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @LocalState private var height:CGFloat = 34
    @LocalState private var editing = false
    @LocalState private var composing = false
    @LocalState private var wrap = ""
    @LocalState private var wrapID = 0
    @LocalState private var hover = false
    var body:some View {
        let palette = client.palette, current = client.composer, draft = current.text
        let paint = ComposerPaint(palette,highContrast:contrast == .increased)
        let outline = editing ? palette.accent.mixed(palette.inkTone,0.4).color : palette.ink.opacity(0.23)
        let shape = RoundedRectangle(cornerRadius:14)
        let words = draft.body.unicodeScalars.count
        let ready = !current.files.isEmpty || !draft.body.trimmed.isEmpty
        VStack(spacing:6) {
            if client.deliveryWriteFailed { DeliveryRecovery() }
            if draft.replyingTo > 0 {
                DraftReply(replyingTo:draft.replyingTo,excerpt:draft.excerpt)
                    .id("\(client.account.id)-\(client.selected)-\(draft.replyingTo)")
            }
            if !current.files.isEmpty { DraftFiles() }
            if client.preparingAttachments && !recorder.processing {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("Подготовка вложений…").font(.caption)
                    Spacer()
                    Glyph("xmark",ui("Отменить")) { client.cancelPreparation() }
                }
            }
            if recorder.recording || recorder.processing {
                Recording(controller:recorder)
            } else {
                HStack(alignment:.bottom,spacing:4) {
                    AttachmentOptions(settings:client.settings)
                    ZStack(alignment:.leading) {
                        if draft.body.isEmpty && !composing {
                            Text("Напишите сообщение…").font(.takt(size:CGFloat(15*client.zoom),weight:.regular))
                                .lineLimit(1).padding(.leading,6).allowsHitTesting(false)
                        }
                        Editor(client:client,drafts:drafts,height:$height,editing:$editing,composing:$composing,ink:palette.inkTone,
                               wrap:wrap,wrapID:wrapID)
                    }.frame(height:height)
                    if words > 10000 {
                        Text("\(12000-words)").font(.caption.monospacedDigit())
                            .foregroundStyle(words > 12000 ? Color.red : palette.muted)
                    }
                    Menu {
                        ForEach(Self.formats,id:\.token) { entry in
                            Button(entry.name) { wrap = entry.token; wrapID += 1 }
                        }
                    } label: { Image(systemName:"textformat").font(.system(size:14)).frame(width:28,height:32) }
                        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().frame(width:32,height:32)
                        .help("Форматирование").accessibilityLabel("Форматирование")
                    Glyph("face.smiling",ui("Эмодзи, GIF и стикеры")) { client.panel = .emoji }
                    actionButton(palette,send:ready || client.preparingAttachments,
                                 disabled:words > 12000 || client.deliveryWriteFailed || client.preparingAttachments)
                }.foregroundStyle(paint.label.color)
            }
        }.padding(.vertical,4).padding(.horizontal,5)
            .background(paint.fill.color.opacity(paint.opaque || reduceTransparency ? 1 : 0.92),in:shape)
            .overlay(shape.strokeBorder(hover ? palette.primary : outline,lineWidth:hover ? 2 : 1))
            .padding(.horizontal,10).padding(.vertical,7)
            .background(palette.panelTone.color.opacity(reduceTransparency ? 1 : palette.panelOpacity))
            .overlay(alignment:.top) { palette.stroke.frame(height:1) }
            .dropDestination(for:URL.self) { urls,_ in
                guard urls.allSatisfy(\.isFileURL) else { return false }
                client.pick(urls)
                return true
            } isTargeted: { hover = $0 }
    }
    private func actionButton(_ palette:Palette,send:Bool,disabled:Bool) -> some View {
        let text = send ? ui("Отправить") : ui("Записать голосовое")
        let fill = send ? palette.accent : palette.panelTone.mixed(palette.accent,0.62)
        return Button {
            if send { client.sendComposer() } else { recorder.start(client) }
        } label: {
            TaktIcon(symbol:send ? "paperplane" : "mic",size:20)
                .frame(width:32,height:32).foregroundStyle(fill.ink)
                .background(fill.color,in:RoundedRectangle(cornerRadius:10))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(send && disabled).help(text).accessibilityLabel(text)
    }
    private struct Format { let token:String; let name:String }
    private static let formats = [
        Format(token:"**",name:ui("Жирный")),Format(token:"*",name:ui("Курсив")),Format(token:"__",name:ui("Подчёркнутый")),
        Format(token:"~~",name:ui("Зачёркнутый")),Format(token:"||",name:ui("Спойлер")),Format(token:"> ",name:ui("Цитата")),
        Format(token:"\u{60}",name:ui("Код")),Format(token:"\u{60}\u{60}\u{60}",name:ui("Блок кода"))
    ]
}

private struct RecordingMeter:View {
    @ObservedObject var meter:MemoMeter
    var body:some View {
        ProgressView(value:Double(meter.value),total:1).frame(maxWidth:110).tint(.mint)
    }
}

private struct Recording:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var controller:VoiceMemo
    var body:some View {
        HStack {
            Glyph("trash",ui("Отменить")) { controller.cancel() }
            if controller.recording {
                Circle().fill(.red).frame(width:9,height:9)
                Text(controller.began,style:.timer).monospacedDigit().frame(width:65)
                RecordingMeter(meter:controller.meter)
                Spacer()
                Button("Завершить",systemImage:"stop.fill") { controller.finish(client) }
            } else {
                ProgressView().controlSize(.small)
                Text("Подготовка записи…")
                Spacer()
            }
        }
    }
}

private struct DraftFiles:View {
    @EnvironmentObject var client:MacClient
    var body:some View {
        ScrollView(.horizontal) {
            HStack(spacing:10) {
                ForEach(Array(client.composer.files.enumerated()),id:\.element.id) { index,file in
                    HStack(spacing:6) {
                        UploadPicture(file:file)
                        Text(verbatim:file.name).lineLimit(1).frame(maxWidth:138)
                        Menu {
                            Button(file.spoiler ? ui("Снять спойлер") : ui("Скрыть под спойлером")) { client.spoiler(file.id) }
                            Button("Левее") { client.reorder(file.id,delta:-1) }.disabled(index == 0)
                            Button("Правее") { client.reorder(file.id,delta:1) }.disabled(index == client.composer.files.count-1)
                        } label: { Image(systemName:"ellipsis") }.menuStyle(.borderlessButton).fixedSize()
                        Glyph("xmark",ui("Убрать файл")) { client.perform { try await client.unstage(file) } }
                    }.font(.caption).padding(6).background(client.palette.primary.opacity(0.11),in:RoundedRectangle(cornerRadius:12))
                }
            }
        }.frame(height:64)
    }
}

private struct UploadPicture:View {
    @EnvironmentObject var client:MacClient
    let file:LocalUpload
    @LocalState private var image:NSImage?
    var body:some View {
        Group {
            if file.spoiler { Image(systemName:"eye.slash") }
            else if let image { Image(nsImage:image).resizable().scaledToFill() }
            else { Image(systemName:file.voice ? "waveform" : "doc") }
        }.frame(width:42,height:42).clipShape(RoundedRectangle(cornerRadius:8))
            .task(id:file.id) {
                if file.mime.hasPrefix("image/"), let data = try? await client.vault.read("blob-"+file.id) {
                    image = Visuals.image(data,limit:96)
                }
            }
    }
}
