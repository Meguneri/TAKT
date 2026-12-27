import SwiftUI
import TaktCore
import AVKit
import UniformTypeIdentifiers

struct MediaStrip:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    let limit:CGFloat
    var body:some View {
        let files = row.attachments
        let cols = files.count >= 5 ? 3 : files.count > 1 ? 2 : 1
        let compact = cols > 1
        let w = compact ? (limit - CGFloat(cols-1)*4) / CGFloat(cols) : min(limit,342)
        LazyVGrid(columns:Array(repeating:GridItem(.fixed(w),spacing:4),count:cols),alignment:.leading,spacing:4) {
            ForEach(Array(files.enumerated()),id:\.element.id) { index,file in
                MediaTile(file:file,width:w,compact:compact) { client.panel = .viewer(files,index) }
            }
        }.frame(width:compact ? limit : w)
    }
}

private struct MediaTile:View {
    @EnvironmentObject var client:MacClient
    let file:Value
    let width:CGFloat
    let compact:Bool
    let open:()->Void
    @State private var revealed = false
    @State private var picture:NSImage?
    @State private var unavailable = false
    var concealed:Bool { file["spoiler"].flag && !revealed }
    var height:CGFloat {
        if compact { return width }
        let x = max(1,file["width"].int), y = max(1,file["height"].int)
        return min(360,max(100,width*CGFloat(y)/CGFloat(x)))
    }
    var body:some View {
        Group {
            if concealed {
                Button { revealed = true } label: {
                    VStack(spacing:9) {
                        Image(systemName:"eye.slash").font(.title2)
                        Text("Спойлер").font(.caption.bold())
                    }.frame(width:width,height:min(160,height)).background(.ultraThinMaterial,in:RoundedRectangle(cornerRadius:12))
                }.buttonStyle(.plain)
            } else if file.imageFile || file.videoFile {
                ZStack(alignment:.bottomTrailing) {
                    Button(action:open) {
                        ZStack {
                            Color.black.opacity(0.17)
                            if let picture {
                                Image(nsImage:picture).resizable().aspectRatio(contentMode:compact ? .fill : .fit)
                            } else if unavailable {
                                Image(systemName:file.videoFile ? "film" : "photo")
                            } else { ProgressView().controlSize(.small) }
                            if file.videoFile {
                                Image(systemName:"play.fill").foregroundStyle(.white).font(.title2)
                                    .frame(width:44,height:44).background(.black.opacity(0.56),in:Circle())
                            }
                        }.frame(width:width,height:height).clipShape(RoundedRectangle(cornerRadius:11))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel(file.safeName)
                    DownloadButton(file:file).foregroundStyle(.white).background(.black.opacity(0.51),in:Capsule()).padding(6)
                }.task(id:file.id) {
                    do { picture = try await client.media.picture(file,variant:compact ? "thumb" : "display") }
                    catch { if !Task.isCancelled { unavailable = true } }
                }
            } else if file.audioFile && !compact {
                VoicePlayer(file:file)
            } else {
                HStack {
                    Button(action:open) {
                        VStack(alignment:.leading,spacing:5) {
                            Image(systemName:file.audioFile ? "waveform" : "doc.fill")
                            Text(verbatim:file.safeName).lineLimit(2).font(.callout).multilineTextAlignment(.leading)
                            Text(file.prettySize).font(.caption)
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.buttonStyle(.plain)
                    DownloadButton(file:file)
                }.padding(7).frame(width:width)
            }
        }
    }
}

/// AVFoundation reads bounded ranges directly from memory. A local asset
/// never has an API cookie or a plaintext media file in the shared cache.
private final class MemoryAsset:NSObject,AVAssetResourceLoaderDelegate {
    let content:Data
    let type:UTType
    let resourceURL:URL
    init(data:Data,mime:String) throws {
        let type = UTType(mimeType:mime) ?? .data
        let ext = type.preferredFilenameExtension ?? "bin"
        guard !data.isEmpty, let url = URL(string:"takt-asset://memory/\(String.newID).\(ext)") else { throw ServiceError(ui("Пустой файл")) }
        content = data
        self.type = type
        resourceURL = url
    }
    func resourceLoader(_ resourceLoader:AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource req:AVAssetResourceLoadingRequest) -> Bool {
        guard req.request.url == resourceURL, !req.isCancelled else { return false }
        if let info = req.contentInformationRequest {
            info.contentType = type.identifier
            info.contentLength = Int64(content.count)
            info.isByteRangeAccessSupported = true
        }
        if let request = req.dataRequest {
            let start = max(request.currentOffset,request.requestedOffset)
            guard start >= 0, start <= content.count, request.requestedLength >= 0,
                  request.requestedOffset >= 0, request.requestedOffset <= content.count else { return false }
            let stop = request.requestsAllDataToEndOfResource ? content.count :
                Int(request.requestedOffset) + min(request.requestedLength,content.count-Int(request.requestedOffset))
            if stop < start { return false }
            if stop > start { request.respond(with:content.subdata(in:Int(start)..<stop)) }
        }
        req.finishLoading()
        return true
    }
}

@MainActor private final class Movie:ObservableObject {
    let av = AVPlayer()
    @Published var error = ""
    @Published var loading = false
    @Published var loaded = false
    @Published var rate:Float = 1
    @Published var selected = "auto"
    @Published var qualities:[Value] = []
    @Published var elapsed:Double = 0
    @Published var length:Double = 0
    @Published var playing = false
    private var memory:MemoryAsset?
    private var observation:NSKeyValueObservation?
    private var time:Any?
    private var version = 0
    private var operation:Task<Void,Never>?

    func play() {
        if av.timeControlStatus != .paused { av.pause(); playing = false; return }
        if length > 0 && elapsed >= length - 0.07 { seek(0) }
        av.defaultRate = rate
        av.playImmediately(atRate:rate)
        playing = true
    }
    func seek(_ seconds:Double) {
        elapsed = seconds
        av.seek(to:CMTime(seconds:seconds,preferredTimescale:600))
    }
    func stop() {
        version += 1
        operation?.cancel()
        operation = nil
        observation?.invalidate()
        observation = nil
        if let time { av.removeTimeObserver(time); self.time = nil }
        av.pause()
        av.replaceCurrentItem(with:nil)
        memory = nil
        loaded = false
        playing = false
        loading = false
    }
    func start(_ file:Value,client:MacClient,quality:String = "auto",autoPlay:Bool = true) {
        let position = loaded ? elapsed : 0
        stop()
        selected = quality
        loading = true
        error = ""
        let token = version
        operation = Task { [weak self] in
            guard let self else { return }
            if self.qualities.isEmpty && file.videoFile {
                let info = try? await client.api.send("attachments/\(file.id)",query:["playback_options":"1"])
                if token != self.version { return }
                self.qualities = info?["qualities"].items ?? []
            }
            let order = MediaVariant.order(file,choice:quality).map(\.rawValue)
            var reason = ui("Этот формат не поддерживается")
            for key in order {
                do {
                    try Task.checkCancellation()
                    let data = try await client.media.playback(file,quality:key)
                    guard token == self.version else { return }
                    let mime = key == "original" ? file["content_type"].string : file.videoFile ? "video/mp4" : "audio/mp4"
                    let transport = try MemoryAsset(data:data,mime:mime)
                    let asset = AVURLAsset(url:transport.resourceURL)
                    asset.resourceLoader.setDelegate(transport,queue:DispatchQueue(label:"chat.meguneri.takt.playback"))
                    guard try await asset.load(.isPlayable) else { continue }
                    let duration = try await asset.load(.duration)
                    guard token == self.version else { return }
                    self.memory = transport
                    self.length = duration.seconds.isFinite ? max(0,duration.seconds) : 0
                    let item = AVPlayerItem(asset:asset)
                    self.av.replaceCurrentItem(with:item)
                    self.observation = item.observe(\.status,options:[.new,.initial]) { [weak self] item,_ in
                        if item.status == .failed {
                            Task { @MainActor in
                                guard let self, self.version == token else { return }
                                self.error = ui("Запись не воспроизводится. Выберите другое качество или сохраните оригинал.")
                                self.loading = false
                            }
                        }
                    }
                    self.time = self.av.addPeriodicTimeObserver(forInterval:CMTime(value:1,timescale:4),queue:.main) { [weak self] value in
                        Task { @MainActor in
                            guard let self, token == self.version, value.seconds.isFinite else { return }
                            self.elapsed = max(0,value.seconds)
                            self.playing = self.av.timeControlStatus != .paused
                        }
                    }
                    self.loaded = true
                    self.loading = false
                    self.seek(min(self.length,position))
                    if autoPlay { self.play() }
                    return
                } catch let issue as ServiceError {
                    reason = issue.detail
                    if [401,403,404].contains(issue.status) { break }
                } catch { if Task.isCancelled { return } }
            }
            if token == self.version { self.loading = false; self.error = reason }
        }
    }
}

private struct NativePlayer:NSViewRepresentable {
    let player:AVPlayer
    func makeNSView(context:Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.player = player
        view.controlsStyle = .floating
        view.showsFullScreenToggleButton = true
        view.allowsPictureInPicturePlayback = true
        return view
    }
    func updateNSView(_ view:AVPlayerView,context:Context) { if view.player !== player { view.player = player } }
    static func dismantleNSView(_ view:AVPlayerView,coordinator:()) { view.player = nil }
}

private struct Speed:View {
    @ObservedObject var movie:Movie
    var body:some View {
        Menu(String(format:"%g×",movie.rate)) {
            ForEach([0.5,0.75,1,1.25,1.5,1.75,2],id:\.self) { value in
                Button(String(format:"%g×",value)) {
                    movie.rate = Float(value)
                    movie.av.defaultRate = movie.rate
                    if movie.playing { movie.av.rate = movie.rate }
                }
            }
        }.menuStyle(.borderlessButton).fixedSize().help("Скорость воспроизведения")
    }
}

private struct VoicePlayer:View {
    @EnvironmentObject var client:MacClient
    let file:Value
    @StateObject private var movie = Movie()
    var body:some View {
        VStack(alignment:.leading) {
            HStack {
                if movie.loading { ProgressView().controlSize(.small) }
                else {
                    Glyph(movie.playing ? "pause.fill" : "play.fill",ui("Воспроизведение")) {
                        if movie.loaded && movie.error.isEmpty { movie.play() } else { movie.start(file,client:client) }
                    }
                }
                if movie.length > 0 {
                    Slider(value:Binding(get:{ min(movie.elapsed,movie.length) },set:movie.seek),in:0...movie.length)
                        .accessibilityLabel("Позиция")
                    Text(String(format:"%d:%02d",Int(movie.elapsed)/60,Int(movie.elapsed)%60)).font(.caption.monospacedDigit())
                } else { Text("Голосовое").font(.callout); Spacer() }
                Speed(movie:movie)
                DownloadButton(file:file)
            }
            if !movie.error.isEmpty { Text(movie.error).font(.caption) }
        }.onDisappear { movie.stop() }
    }
}

struct Viewer:View {
    @EnvironmentObject var client:MacClient
    let files:[Value]
    @State private var position:Int
    @State private var zoom:CGFloat = 1
    @State private var angle:Double = 0
    @State private var revealed = false
    @State private var picture:NSImage?
    @State private var error = ""
    @State private var retry = 0
    @StateObject private var movie = Movie()
    init(_ files:[Value],at:Int) {
        self.files = files
        _position = State(initialValue:max(0,min(files.count-1,at)))
    }
    var file:Value { files.indices.contains(position) ? files[position] : .none }
    var shouldReveal:Bool { file["spoiler"].flag && !revealed }
    var body:some View {
        VStack(spacing:12) {
            HStack {
                if files.count > 1 {
                    Glyph("chevron.left",ui("Назад")) { change(-1) }.keyboardShortcut(.leftArrow,modifiers:[])
                    Text("\(position+1) / \(files.count)").monospacedDigit()
                    Glyph("chevron.right",ui("Вперёд")) { change(1) }.keyboardShortcut(.rightArrow,modifiers:[])
                }
                Text(verbatim:file.safeName).lineLimit(1).truncationMode(.middle)
                Spacer()
                if file.imageFile && !shouldReveal {
                    Glyph("minus.magnifyingglass",ui("Уменьшить")) { zoom = max(0.5,zoom-0.25) }
                    Glyph("plus.magnifyingglass",ui("Увеличить")) { zoom = min(5,zoom+0.25) }
                    Glyph("rotate.right",ui("Повернуть")) { angle += 90 }
                    Glyph("doc.on.doc",ui("Копировать фото")) {
                        if let picture { NSPasteboard.general.clearContents(); NSPasteboard.general.writeObjects([picture]) }
                    }
                }
                if file.videoFile && !shouldReveal {
                    Menu("Качество") {
                        Button("Авто") { movie.start(file,client:client) }
                        ForEach(movie.qualities,id:\.feedRowKey) { item in
                            let id = item["id"].string
                            Button(id == "original" ? ui("Оригинал") : "\(item["height"].int)p") { movie.start(file,client:client,quality:id) }
                        }
                        Button("Совместимый формат") { movie.start(file,client:client,quality:"full") }
                    }.fixedSize()
                    Speed(movie:movie)
                }
                DownloadButton(file:file)
                Glyph("xmark",ui("Закрыть")) { client.panel = nil }.keyboardShortcut(.cancelAction)
            }
            Group {
                if shouldReveal {
                    Button("Показать вложение") { revealed = true }.buttonStyle(.borderedProminent)
                } else if !error.isEmpty || !movie.error.isEmpty {
                    VStack { Text(error.nilIfEmpty ?? movie.error); Button("Повторить") { retry += 1 } }
                } else if file.audioFile { VoicePlayer(file:file).frame(maxWidth:400) }
                else if file.videoFile && movie.loaded { NativePlayer(player:movie.av) }
                else if let picture {
                    GeometryReader { geo in
                        ScrollView([.horizontal,.vertical]) {
                            Image(nsImage:picture).resizable().scaledToFit().rotationEffect(.degrees(angle))
                                .frame(width:geo.size.width*zoom,height:geo.size.height*zoom)
                                .onTapGesture(count:2) { zoom = zoom == 1 ? 2 : 1 }
                        }.defaultScrollAnchor(.center)
                    }
                } else if file.imageFile || file.videoFile { ProgressView() }
                else { Label(file.prettySize,systemImage:"doc") }
            }.frame(maxWidth:.infinity,maxHeight:.infinity)
        }.padding(14).frame(minWidth:640,idealWidth:824,maxWidth:.infinity,minHeight:410,idealHeight:578,maxHeight:.infinity)
            .task(id:"\(position)-\(shouldReveal)-\(retry)") {
                movie.stop()
                picture = nil
                error = ""
                guard !shouldReveal else { return }
                if file.imageFile {
                    do {
                        let loaded = try await client.media.picture(file,variant:"original")
                        if !Task.isCancelled { picture = loaded }
                    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
                } else if file.videoFile { movie.start(file,client:client,quality:client.settings.videoQuality) }
            }.onDisappear { movie.stop() }
    }
    private func change(_ step:Int) {
        guard !files.isEmpty else { return }
        angle = 0
        zoom = 1
        picture = nil
        movie.stop()
        revealed = false
        position = (position+files.count+step)%files.count
    }
}
