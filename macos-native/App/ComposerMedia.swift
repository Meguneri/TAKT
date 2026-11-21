import AppKit
import SwiftUI
import UniformTypeIdentifiers
import AVFoundation
import TaktClient

@MainActor enum ComposerFiles {
    static func choose(model: ClientModel, chatId: Int) {
        let owner = model.user?.id
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = true; panel.canChooseDirectories = false
        panel.prompt = "Прикрепить"
        panel.begin { response in if response == .OK, owner == model.user?.id { add(panel.urls, model: model, chatId: chatId) } }
    }
    static func add(_ urls: [URL], model: ClientModel, chatId: Int) {
        let userId = model.user?.id
        Task {
            for url in urls {
                do {
                    let granted = url.startAccessingSecurityScopedResource()
                    defer { if granted { url.stopAccessingSecurityScopedResource() } }
                    let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .contentTypeKey])
                    guard values.isRegularFile == true, let size = values.fileSize, size <= 100 * 1024 * 1024 else { throw ClientError.message("Выберите обычный файл до 100 МБ.") }
                    let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url) }.value
                    guard userId == model.user?.id else { return }
                    let mime = values.contentType?.preferredMIMEType ?? UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                    try model.stageFile(data: data, name: url.lastPathComponent, contentType: mime, in: chatId)
                } catch { model.error = error.localizedDescription; return }
            }
        }
    }
}

struct ComposerFileList: View {
    @ObservedObject var model: ClientModel
    let chatId: Int
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(model.draft(chatId).files ?? []) { file in
                    HStack(spacing: 8) {
                        Image(systemName: file.voice ? "waveform" : file.contentType.hasPrefix("image/") ? "photo" : "doc")
                        VStack(alignment: .leading, spacing: 3) {
                            Text(file.name).lineLimit(1).frame(maxWidth: 150)
                            Text(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file)).foregroundColor(Atelier.muted)
                        }.font(.system(size: 11))
                        if file.contentType.hasPrefix("image/") {
                            Button { model.spoilerFile(file.id, in: chatId) } label: { Image(systemName: file.spoiler ? "eye.slash.fill" : "eye") }
                                .buttonStyle(.plain).help(file.spoiler ? "Убрать спойлер" : "Скрыть под спойлером")
                        }
                        Button { model.removeFile(file.id, in: chatId) } label: { Image(systemName: "xmark") }.buttonStyle(.plain).help("Убрать вложение")
                    }.padding(10).background(Atelier.selected.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
                }
            }
        }.padding(.horizontal, 12).padding(.top, 10)
    }
}

@MainActor final class VoiceRecorder: NSObject, ObservableObject, AVAudioRecorderDelegate {
    @Published var recording = false
    @Published var preparing = false
    @Published var seconds = 0
    @Published var error: String?
    private var recorder: AVAudioRecorder?
    private var timer: Timer?
    private var chatId: Int?
    private var userId: Int?
    private var attempt = UUID()
    func start(model: ClientModel, chatId: Int) async {
        guard !recording, !preparing, !model.preview else { return }
        preparing = true; defer { preparing = false }
        attempt = UUID(); let token = attempt
        let owner = model.user?.id
        guard await AVCaptureDevice.requestAccess(for: .audio) else { error = "Разрешите доступ к микрофону в настройках конфиденциальности macOS."; return }
        guard model.user?.id == owner, attempt == token else { return }
        do {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("TaktSwiftVoice", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let file = folder.appendingPathComponent(UUID().uuidString + ".m4a")
            let recorder = try AVAudioRecorder(url: file, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96000])
            recorder.delegate = self
            guard recorder.record() else { throw ClientError.message("Не удалось включить запись.") }
            self.recorder = recorder; self.chatId = chatId; userId = owner; seconds = 0; recording = true; error = nil
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                Task { @MainActor in self?.seconds += 1; if (self?.seconds ?? 0) >= 1800 { self?.finish(model: model) } }
            }
        } catch { self.error = error.localizedDescription }
    }
    func finish(model: ClientModel, discard: Bool = false) {
        attempt = UUID(); preparing = false
        timer?.invalidate(); timer = nil; recorder?.stop(); recording = false
        defer { recorder = nil; chatId = nil; userId = nil }
        guard !discard, userId == model.user?.id, let chatId, let url = recorder?.url else { return }
        do { try model.stageFile(data: Data(contentsOf: url), name: "Голосовое сообщение.m4a", contentType: "audio/mp4", in: chatId, voice: true) }
        catch { self.error = error.localizedDescription }
    }
    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self, self.recorder === recorder else { return }
            self.timer?.invalidate(); self.timer = nil; self.recording = false
            self.error = error?.localizedDescription ?? "Запись прервалась. Попробуйте записать голосовое ещё раз."
            recorder.stop(); self.recorder = nil
        }
    }
}
