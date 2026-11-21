import AppKit
import SwiftUI
import AVKit
import ImageIO
import TaktClient

/// Decode one bounded GIF frame at a time, instead of retaining an entire movie of bitmaps.
struct AnimatedBitmap: NSViewRepresentable {
    let data: Data
    var maxPixelSize = 1200
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    final class Coordinator {
        var source: CGImageSource?
        var frame = 0
        var timer: Timer?
        var bytes: Data?
        var paused = false
        var maxPixelSize = 1200
        weak var view: NSImageView?
        func render() {
            guard let source, let view else { return }
            let count = CGImageSourceGetCount(source)
            guard count > 0,
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, frame, nil) as? [CFString: Any],
                  let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int,
                  width > 0, height > 0, width <= 24000, height <= 24000, width * height <= 64_000_000,
                  let bitmap = CGImageSourceCreateThumbnailAtIndex(source, frame, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: maxPixelSize, kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary) else {
                view.image = NSImage(systemSymbolName: "exclamationmark.triangle", accessibilityDescription: "Не удалось показать изображение. Можно сохранить оригинал."); return
            }
            view.image = NSImage(cgImage: bitmap, size: .zero)
            guard count > 1, !paused else { return }
            let gif = properties[kCGImagePropertyGIFDictionary] as? [CFString: Any]
            let delay = max(0.03, gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double ?? gif?[kCGImagePropertyGIFDelayTime] as? Double ?? 0.1)
            timer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
                guard let self else { return }; self.frame = (self.frame + 1) % count; self.render()
            }
        }
        deinit { timer?.invalidate() }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> NSImageView {
        let view = NSImageView(); view.imageScaling = .scaleProportionallyUpOrDown; view.setContentHuggingPriority(.defaultLow, for: .horizontal); view.setContentHuggingPriority(.defaultLow, for: .vertical)
        return view
    }
    func updateNSView(_ view: NSImageView, context: Context) {
        let coordinator = context.coordinator
        guard coordinator.bytes != data || coordinator.paused != reduceMotion || coordinator.maxPixelSize != maxPixelSize else { return }
        coordinator.timer?.invalidate(); coordinator.bytes = data; coordinator.paused = reduceMotion; coordinator.frame = 0
        coordinator.source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        coordinator.maxPixelSize = maxPixelSize; coordinator.view = view; coordinator.render()
    }
    static func dismantleNSView(_ view: NSImageView, coordinator: Coordinator) { coordinator.timer?.invalidate(); coordinator.source = nil; coordinator.bytes = nil; view.image = nil }
}

struct PlaybackQuality: Decodable, Identifiable {
    let id: String
    let height: Int?
    let maxHeight: Int?
    let compatiblePlayback: String?
    var title: String { id == "original" ? "Оригинал" : id == "full" ? "Полное · H.264" : id == "hd" ? "HD · до 720p" : "Совместимое · до 480p" }
    var query: String { id == "hd" ? "1" : id == "low" ? "compat" : id }
}
@MainActor final class PlaybackModel: ObservableObject {
    @Published var player: AVPlayer?
    @Published var status = ""
    @Published var error: String?
    @Published var quality = "original"
    @Published var qualities: [PlaybackQuality] = []
    @Published var loading = false
    @Published var notice: String?
    private var task: Task<Void, Never>?
    private var observer: NSKeyValueObservation?
    private var failureObserver: NSObjectProtocol?
    private var serial = UUID()
    private var position = CMTime.zero
    private var rate: Float = 0
    private var attempted: Set<String> = []

    func open(api: TaktAPI, attachment: Attachment) {
        choose("original", api: api, attachment: attachment)
    }
    func choose(_ choice: String, api: TaktAPI, attachment: Attachment, fallback: Bool = false) {
        if !fallback { attempted = []; notice = nil }
        attempted.insert(choice)
        if let player { position = player.currentTime(); rate = player.rate; player.pause() }
        observer = nil; if let failureObserver { NotificationCenter.default.removeObserver(failureObserver) }; failureObserver = nil
        serial = UUID(); let token = serial; task?.cancel(); quality = choice; error = nil; loading = true
        task = Task { [self] in
            defer { if token == serial { loading = false } }
            do {
                if attachment.contentType.hasPrefix("video/"), qualities.isEmpty {
                    struct Options: Decodable { var qualities: [PlaybackQuality] }
                    // Failure of optional transcoding metadata must not block the original.
                    let options: Options? = try? await api.request("/api/attachments/\(attachment.id)", query: ["playback_options": "1"])
                    try Task.checkCancellation(); guard token == serial else { return }
                    qualities = options?.qualities ?? [PlaybackQuality(id: "original", height: nil, maxHeight: nil, compatiblePlayback: nil)]
                    if options?.qualities.first(where: { $0.id == "original" })?.compatiblePlayback == "full" {
                        qualities.insert(PlaybackQuality(id: "full", height: nil, maxHeight: nil, compatiblePlayback: nil), at: min(1, qualities.count))
                    }
                }
                let query = choice == "hd" ? "1" : choice == "low" ? "compat" : choice
                if choice != "original" {
                    struct Readiness: Decodable { var state: String }
                    var ready = false
                    for _ in 0..<40 {
                        try Task.checkCancellation(); status = "Подготавливается выбранное качество…"
                        let result: Readiness = try await api.request("/api/attachments/\(attachment.id)", query: ["playback": query, "playback_status": "1"])
                        if result.state == "ready" { ready = true; break }
                        if result.state == "failed" { throw ClientError.message("Сервер не смог подготовить этот вариант. Оригинал доступен в меню качества.") }
                        try await Task.sleep(nanoseconds: 3_000_000_000)
                    }
                    guard ready else { throw ClientError.message("Видео ещё подготавливается. Можно повторить или выбрать оригинал.") }
                }
                status = "Загружается \(choice == "original" ? "оригинал" : "видео")…"
                let data = try await api.download(attachment, quality: query)
                try Task.checkCancellation(); guard token == serial else { return }
                let folder = FileManager.default.temporaryDirectory.appendingPathComponent("TaktSwiftPlayback", isDirectory: true)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                let ext = choice == "original" ? URL(fileURLWithPath: attachment.name).pathExtension : "mp4"
                let url = folder.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext.isEmpty ? "media" : ext)
                try data.write(to: url, options: .atomic); try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
                let item = AVPlayerItem(url: url); let next = AVPlayer(playerItem: item); player = next; status = ""
                observer = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
                    Task { @MainActor in
                        guard let self, self.serial == token else { return }
                        if item.status == .readyToPlay {
                            let resume = self.rate
                            if self.position.isNumeric, self.position.seconds > 0 { await next.seek(to: self.position, toleranceBefore: .zero, toleranceAfter: .zero) }
                            guard self.serial == token else { return }; next.rate = resume
                        } else if item.status == .failed { self.failed(item.error, api: api, attachment: attachment) }
                    }
                }
                failureObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] notification in
                    let failure = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
                    Task { @MainActor in if self?.serial == token { self?.failed(failure, api: api, attachment: attachment) } }
                }
            } catch { if token == serial, !(error is CancellationError), (error as? URLError)?.code != .cancelled { self.error = error.localizedDescription } }
        }
    }
    private func failed(_ failure: Error?, api: TaktAPI, attachment: Attachment) {
        let error = failure as NSError?
        if error?.domain == AVFoundationErrorDomain, [-11821, -11828, -11833, -11839].contains(error?.code ?? 0), attachment.contentType.hasPrefix("video/") {
            if let next = ["full", "low"].first(where: { candidate in !attempted.contains(candidate) && qualities.contains(where: { $0.id == candidate }) }) {
                notice = "Исходный вариант не воспроизводится на этом устройстве. Пробую совместимый формат."
                choose(next, api: api, attachment: attachment, fallback: true); return
            }
        }
        self.error = failure?.localizedDescription ?? "Не удалось воспроизвести файл. Оригинал можно сохранить."
    }
    func stop() {
        serial = UUID(); task?.cancel(); player?.pause(); player = nil; observer = nil
        if let failureObserver { NotificationCenter.default.removeObserver(failureObserver) }; failureObserver = nil
    }
}

struct MediaViewer: View {
    let api: TaktAPI
    let attachments: [Attachment]
    @ViewState private var index: Int
    @ViewState private var revealed: Set<Int>
    @Environment(\.dismiss) private var dismiss
    init(api: TaktAPI, attachment: Attachment, gallery: [Attachment]) {
        self.api = api; attachments = gallery.isEmpty ? [attachment] : gallery
        _index = ViewState(initialValue: attachments.firstIndex(where: { $0.id == attachment.id }) ?? 0)
        _revealed = ViewState(initialValue: [attachment.id])
    }
    var body: some View {
        VStack(spacing: 12) {
            HStack {
                if attachments.count > 1 {
                    Button { index = max(0, index - 1) } label: { Image(systemName: "chevron.left") }.disabled(index == 0)
                    Text("\(index + 1) / \(attachments.count)").foregroundColor(Atelier.muted)
                    Button { index = min(attachments.count - 1, index + 1) } label: { Image(systemName: "chevron.right") }.disabled(index == attachments.count - 1)
                }
                Text(attachments[index].name).lineLimit(1); Spacer()
                IconButton(symbol: "xmark", label: "Закрыть просмотр") { dismiss() }
            }
            if attachments[index].spoiler == true, !revealed.contains(attachments[index].id) {
                Spacer(); Button("Показать скрытое вложение") { revealed.insert(attachments[index].id) }; Spacer()
            } else { MediaDetail(api: api, attachment: attachments[index]).id(attachments[index].id) }
        }.padding(20).frame(width: 730, height: 510).background(Atelier.paper).foregroundColor(Atelier.ink)
    }
}

private struct MediaDetail: View {
    let api: TaktAPI
    let attachment: Attachment
    @StateObject private var playback = PlaybackModel()
    @ViewState private var imageData: Data?
    @ViewState private var error: String?
    @ViewState private var zoom = 1.0
    private var audiovisual: Bool { attachment.contentType.hasPrefix("video/") || attachment.contentType.hasPrefix("audio/") }
    var body: some View {
        VStack(spacing: 10) {
            if audiovisual {
                if let player = playback.player { VideoPlayer(player: player) }
                else { Spacer(); if playback.loading { ProgressView(playback.status) }; Spacer() }
                if playback.loading, playback.player != nil { ProgressView(playback.status).controlSize(.small) }
                if let notice = playback.notice { Text(notice).font(.system(size: 12)).foregroundColor(Atelier.muted) }
                if let error = playback.error { Text(error).foregroundColor(.red); Button("Повторить") { playback.choose(playback.quality, api: api, attachment: attachment) } }
                if !playback.qualities.isEmpty {
                    Picker("Качество", selection: Binding(get: { playback.quality }, set: { playback.choose($0, api: api, attachment: attachment) })) {
                        ForEach(playback.qualities) { Text($0.title).tag($0.id) }
                    }.frame(maxWidth: 300)
                }
            } else if let imageData {
                ScrollView([.horizontal, .vertical]) { AnimatedBitmap(data: imageData, maxPixelSize: 2400).frame(width: 680 * zoom, height: 370 * zoom) }
                HStack { Text("Масштаб"); Slider(value: $zoom, in: 1...3); Text("\(Int(zoom * 100))%") }.font(.system(size: 12))
            } else { Spacer(); if let error { Text(error).foregroundColor(.red) } else { ProgressView("Загружается оригинал…") }; Spacer() }
            HStack { Spacer(); Button("Сохранить оригинал…") { Task { await save() } } }
            if audiovisual, let error { Text(error).foregroundColor(.red) }
        }.task {
            if audiovisual { playback.open(api: api, attachment: attachment) }
            else { do { imageData = try await api.download(attachment) } catch { if !Task.isCancelled { self.error = error.localizedDescription } } }
        }.onDisappear { playback.stop() }
    }
    private func save() async {
        let panel = NSSavePanel(); panel.nameFieldStringValue = URL(fileURLWithPath: attachment.name).lastPathComponent
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do { let data = try await api.download(attachment); try data.write(to: url, options: .atomic) } catch { self.error = error.localizedDescription }
    }
}
