import SwiftUI
import TaktCore
import AVKit
import UniformTypeIdentifiers

struct MediaStrip:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    let limit:CGFloat
    var sharedChat = 0
    var body:some View {
        let files = row.attachments
        let origin = MediaOrigin(row,sharedChat:sharedChat,owner:client.account.id,rooms:client.chats)
        if files.count == 1, let file = files.first {
            let width = file.imageFile || file.videoFile ? limit : min(limit,342)
            MediaTile(file:file,width:width,compact:false,crop:false,origin:origin) {
                guard let origin, origin.visible(owner:client.account.id,rooms:client.chats) else { return }
                client.panel = .viewer(files,0,origin)
            }.id(origin).id(file.id)
        } else {
            let cols = files.count >= 5 ? 3 : 2
            let crop = AttachmentPreview.cropsToFill(files)
            let w = (limit - CGFloat(cols-1)*4) / CGFloat(cols)
            LazyVGrid(columns:Array(repeating:GridItem(.fixed(w),spacing:4),count:cols),alignment:.leading,spacing:4) {
                ForEach(Array(files.enumerated()),id:\.element.id) { index,file in
                    MediaTile(file:file,width:w,compact:true,crop:crop,origin:origin) {
                        guard let origin, origin.visible(owner:client.account.id,rooms:client.chats) else { return }
                        client.panel = .viewer(files,index,origin)
                    }
                }
            }.frame(width:limit).id(origin)
        }
    }
}

private struct MediaTile:View {
    @EnvironmentObject var client:MacClient
    let file:Value
    let width:CGFloat
    let compact:Bool
    let crop:Bool
    let origin:MediaOrigin?
    let open:()->Void
    @LocalState private var revealed = false
    @LocalState private var picture:NSImage?
    @LocalState private var unavailable = false
    @LocalState private var retry = 0
    var concealed:Bool { file["spoiler"].flag && !revealed }
    var preview:AttachmentPreview { compact ? .thumb : .display }
    @MainActor private func loadPreview() async {
        let token = client.generation
        guard let origin else { unavailable = true; return }
        func current() -> Bool {
            !Task.isCancelled && token == client.generation &&
                origin.visible(owner:client.account.id,rooms:client.chats)
        }
        guard current() else { return }
        unavailable = false
        do {
            let frame = try await preview.load { size in
                guard current() else { throw CancellationError() }
                return try await client.media.picture(file,preview:size)
            }
            if current() { picture = frame }
        } catch {
            if current() { unavailable = true }
        }
    }
    var body:some View {
        let size = compact ? CGSize(width:width,height:width) : AttachmentPreview.size(file,limit:width,decoded:picture?.size)
        Group {
            if concealed {
                Button { revealed = true } label: {
                    VStack(spacing:9) {
                        Image(systemName:"eye.slash").font(.title2)
                        Text("Спойлер").font(.caption.bold())
                    }.frame(width:max(76,size.width),height:max(64,min(160,size.height))).background(.ultraThinMaterial,in:RoundedRectangle(cornerRadius:12))
                }.buttonStyle(.plain)
            } else if file.imageFile || file.videoFile {
                ZStack(alignment:.bottomTrailing) {
                    Button(action:open) {
                        ZStack {
                            Color.black.opacity(0.17)
                            if let picture {
                                Image(nsImage:picture).resizable().aspectRatio(contentMode:crop ? .fill : .fit)
                            } else if unavailable {
                                Image(systemName:file.videoFile ? "film" : "photo")
                            } else { ProgressView().controlSize(.small) }
                            if file.videoFile {
                                Image(systemName:"play.fill").foregroundStyle(.white).font(.title2)
                                    .frame(width:44,height:44).background(.black.opacity(0.56),in:Circle())
                            }
                        }.frame(width:size.width,height:size.height).clipShape(RoundedRectangle(cornerRadius:11))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel(file.safeName)
                    DownloadButton(file:file,origin:origin).foregroundStyle(.white).background(.black.opacity(0.51),in:Capsule()).padding(6)
                }.overlay(alignment:.topLeading) {
                    if unavailable {
                        Button { retry += 1 } label: {
                            Image(systemName:"arrow.clockwise").frame(width:32,height:30)
                        }.buttonStyle(.plain).foregroundStyle(.white).background(.black.opacity(0.55),in:Capsule())
                            .padding(6).accessibilityLabel("Повторить")
                    }
                }.task(id:"\(client.generation)-\(file.id)-\(preview.rawValue)-\(retry)") {
                    await loadPreview()
                }
            } else if file.audioFile && !compact {
                VoicePlayer(file:file,inlineOrigin:origin).frame(width:width)
            } else {
                HStack {
                    Button(action:open) {
                        VStack(alignment:.leading,spacing:5) {
                            Image(systemName:file.audioFile ? "waveform" : "doc.fill")
                            Text(verbatim:file.safeName).lineLimit(2).font(.callout).multilineTextAlignment(.leading)
                            Text(file.prettySize).font(.caption)
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.buttonStyle(.plain)
                    DownloadButton(file:file,origin:origin)
                }.padding(7).frame(width:width)
            }
        }
    }
}

/// AVFoundation sees only an opaque local URL. Credentials, range requests
/// and encrypted offline storage all stay inside the owning account.
private final class PlaybackAsset:NSObject,AVAssetResourceLoaderDelegate {
    let content:PlaybackContent
    let type:UTType
    let resourceURL:URL
    let authorized:@MainActor () -> Bool
    // Delegate callbacks and stop() run on the main queue. Network and
    // block assembly execute on TaktAPI and VideoSource, respectively.
    private var pending:[ObjectIdentifier:Task<Void,Never>] = [:]
    private var stopped = false
    private(set) var denial:ServiceError?
    init(content:PlaybackContent,mime:String,authorized:@escaping @MainActor () -> Bool) throws {
        let type = UTType(mimeType:mime) ?? .data
        let ext = type.preferredFilenameExtension ?? "bin"
        guard content.count > 0, let url = URL(string:"takt-asset://memory/\(String.newID).\(ext)") else { throw ServiceError(ui("Пустой файл")) }
        self.content = content
        self.authorized = authorized
        self.type = type
        resourceURL = url
    }
    func stop() {
        stopped = true
        for task in pending.values { task.cancel() }
        pending.removeAll()
    }
    func resourceLoader(_ resourceLoader:AVAssetResourceLoader,didCancel req:AVAssetResourceLoadingRequest) {
        pending.removeValue(forKey:ObjectIdentifier(req))?.cancel()
    }
    func resourceLoader(_ resourceLoader:AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource req:AVAssetResourceLoadingRequest) -> Bool {
        guard req.request.url == resourceURL, !stopped, !req.isCancelled else { return false }
        let key = ObjectIdentifier(req)
        guard pending[key] == nil else { return true }
        guard pending.count < 12 else { return false }
        pending[key] = Task { @MainActor [weak self] in
            defer { self?.pending[key] = nil }
            do {
                try Task.checkCancellation()
                guard let self, !self.stopped, self.authorized(), !req.isCancelled else { throw CancellationError() }
                if let info = req.contentInformationRequest {
                    info.contentType = self.type.identifier
                    info.contentLength = Int64(self.content.count)
                    info.isByteRangeAccessSupported = true
                }
                if let request = req.dataRequest {
                    let range = try VideoSource.requested(request.requestedOffset,current:request.currentOffset,
                        length:request.requestedLength,toEnd:request.requestsAllDataToEndOfResource,count:self.content.count)
                    var offset = range.lowerBound
                    while offset < range.upperBound {
                        try Task.checkCancellation()
                        let chunk:Data
                        switch self.content {
                        case .local(let data): chunk = data.subdata(in:offset..<min(range.upperBound,offset+256*1024))
                        case .video(let source): chunk = try await source.next(offset..<range.upperBound)
                        }
                        try Task.checkCancellation()
                        guard !chunk.isEmpty, self.authorized(), !req.isCancelled, !req.isFinished else { throw CancellationError() }
                        request.respond(with:chunk)
                        offset += chunk.count
                        if offset < range.upperBound { await Task.yield() }
                    }
                }
                if !req.isCancelled && !req.isFinished { req.finishLoading() }
            } catch {
                if let issue = error as? ServiceError, [401,403,404].contains(issue.status) {
                    self?.denial = issue
                    self?.stop()
                }
                if !req.isCancelled && !req.isFinished { req.finishLoading(with:error) }
            }
        }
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
    private var transport:PlaybackAsset?
    private var options:Task<Void,Never>?
    private var currentFile = 0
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
        options?.cancel()
        options = nil
        observation?.invalidate()
        observation = nil
        if let time { av.removeTimeObserver(time); self.time = nil }
        av.pause()
        av.replaceCurrentItem(with:nil)
        transport?.stop()
        transport = nil
        currentFile = 0
        qualities = []
        error = ""
        elapsed = 0
        length = 0
        rate = 1
        selected = "auto"
        loaded = false
        playing = false
        loading = false
    }
    func start(_ file:Value,client:MacClient,origin:MediaOrigin? = nil,quality:String = "auto",autoPlay:Bool = true) {
        let position = loaded && currentFile == file.id ? elapsed : 0
        let resume = autoPlay && (!loaded || currentFile != file.id || !error.isEmpty || av.timeControlStatus != .paused)
        let prior = currentFile == file.id ? qualities : []
        let playbackRate = rate
        stop()
        currentFile = file.id
        qualities = prior
        rate = playbackRate
        selected = quality
        loading = true
        let token = version
        let owner = client.account.id, generation = client.generation
        let authorized:@MainActor () -> Bool = { [weak self,weak client] in
            guard let client, client.generation == generation, client.phase != .ended else { return false }
            if let origin, client.viewerOrigin != origin { return false }
            return owner > 0 && client.account.id == owner && self?.version == token
        }
        if qualities.isEmpty && file.videoFile {
            options = Task { [weak self] in
                let info = try? await client.api.videoOptions(file.id,owner:owner)
                guard authorized(), !Task.isCancelled else { return }
                self?.qualities = info?["qualities"].items ?? []
            }
        }
        operation = Task { [weak self] in
            guard let self, authorized() else { return }
            let order = MediaVariant.order(file,choice:quality)
            var reason = ui("Этот формат не поддерживается")
            for variant in order {
                do {
                    try Task.checkCancellation()
                    guard authorized() else { return }
                    let data = try await client.media.playback(file,variant:variant,owner:owner)
                    guard authorized() else { return }
                    let mime = variant == .original ? file["content_type"].string.components(separatedBy:";")[0] : file.videoFile ? "video/mp4" : "audio/mp4"
                    let transport = try PlaybackAsset(content:data,mime:mime,authorized:authorized)
                    self.transport = transport
                    defer {
                        if !self.loaded || !authorized() {
                            transport.stop()
                            if self.transport === transport { self.transport = nil }
                        }
                    }
                    let asset = AVURLAsset(url:transport.resourceURL)
                    asset.resourceLoader.setDelegate(transport,queue:.main)
                    let duration:CMTime
                    do {
                        let playable = try await asset.load(.isPlayable)
                        if let denial = transport.denial { throw denial }
                        guard playable else { continue }
                        duration = try await asset.load(.duration)
                    } catch {
                        // AVFoundation wraps loader failures. An access error
                        // must not trigger a second quality or an offline copy.
                        if let denial = transport.denial { throw denial }
                        throw error
                    }
                    guard authorized() else { return }
                    self.length = duration.seconds.isFinite ? max(0,duration.seconds) : 0
                    let item = AVPlayerItem(asset:asset)
                    self.av.replaceCurrentItem(with:item)
                    self.observation = item.observe(\.status,options:[.new,.initial]) { [weak self] item,_ in
                        if item.status == .failed {
                            Task { @MainActor in
                                guard let self, authorized() else { return }
                                self.error = ui("Запись не воспроизводится. Выберите другое качество или сохраните оригинал.")
                                self.loading = false
                                self.playing = false
                                self.transport?.stop()
                            }
                        }
                    }
                    self.time = self.av.addPeriodicTimeObserver(forInterval:CMTime(value:1,timescale:4),queue:.main) { [weak self] value in
                        Task { @MainActor in
                            guard let self, authorized(), value.seconds.isFinite else { return }
                            self.elapsed = max(0,value.seconds)
                            self.playing = self.av.timeControlStatus != .paused
                        }
                    }
                    self.loaded = true
                    self.loading = false
                    self.seek(min(self.length,position))
                    if resume { self.play() }
                    return
                } catch let issue as ServiceError {
                    reason = issue.detail
                    if [401,403,404].contains(issue.status) { break }
                } catch { if Task.isCancelled { return } }
            }
            if authorized() { self.loading = false; self.error = reason }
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
    // Only the full viewer requires a matching open panel for playback.
    var origin:MediaOrigin? = nil
    var inlineOrigin:MediaOrigin? = nil
    @StateObject private var movie = Movie()
    var body:some View {
        VStack(alignment:.leading) {
            HStack {
                if movie.loading { ProgressView().controlSize(.small) }
                else {
                    Glyph(movie.playing ? "pause.fill" : "play.fill",ui("Воспроизведение")) {
                        if movie.loaded && movie.error.isEmpty { movie.play() } else { movie.start(file,client:client,origin:origin) }
                    }
                }
                if movie.length > 0 {
                    Slider(value:Binding(get:{ min(movie.elapsed,movie.length) },set:movie.seek),in:0...movie.length)
                        .accessibilityLabel("Позиция")
                    Text(String(format:"%d:%02d",Int(movie.elapsed)/60,Int(movie.elapsed)%60)).font(.caption.monospacedDigit())
                } else { Text("Голосовое").font(.callout); Spacer() }
                Speed(movie:movie)
                DownloadButton(file:file,origin:inlineOrigin ?? origin)
            }
            if !movie.error.isEmpty { Text(movie.error).font(.caption) }
        }.onDisappear { movie.stop() }
    }
}

struct Viewer:View {
    @EnvironmentObject var client:MacClient
    @Environment(\.accessibilityReduceMotion) private var reduced
    let files:[Value]
    let origin:MediaOrigin
    @LocalState private var position:Int
    @LocalState private var zoom:CGFloat = 1
    @LocalState private var angle:Double = 0
    @LocalState private var revealed = false
    @LocalState private var picture:NSImage?
    @LocalState private var error = ""
    @LocalState private var retry = 0
    @StateObject private var movie = Movie()
    init(_ files:[Value],at:Int,origin:MediaOrigin) {
        self.files = files
        self.origin = origin
        _position = LocalState(initialValue:max(0,min(files.count-1,at)))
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
                Text(verbatim:shouldReveal ? ui("Спойлер") : file.safeName).lineLimit(1).truncationMode(.middle)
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
                        Button("Авто") { movie.start(file,client:client,origin:origin) }
                        ForEach(movie.qualities,id:\.feedRowKey) { item in
                            let id = item["id"].string
                            Button(id == "original" ? ui("Оригинал") : "\(item["height"].int)p") { movie.start(file,client:client,origin:origin,quality:id) }
                        }
                        Button("Совместимый формат") { movie.start(file,client:client,origin:origin,quality:"full") }
                    }.fixedSize()
                    Speed(movie:movie)
                }
                if !shouldReveal { DownloadButton(file:file,origin:origin) }
                Glyph("xmark",ui("Закрыть")) { client.panel = nil }.keyboardShortcut(.cancelAction)
            }
            Group {
                if shouldReveal {
                    Button("Показать вложение") { revealed = true }.buttonStyle(.borderedProminent)
                } else if !error.isEmpty || !movie.error.isEmpty {
                    VStack { Text(error.nilIfEmpty ?? movie.error); Button("Повторить") { retry += 1 } }
                } else if file.audioFile { VoicePlayer(file:file,origin:origin).id(file.id).frame(maxWidth:400) }
                else if file.videoFile && movie.loaded { NativePlayer(player:movie.av) }
                else if let picture {
                    GeometryReader { geo in
                        ScrollView([.horizontal,.vertical]) {
                            Group {
                                if file.animatedGIF {
                                    AnimatedImage(image:picture,motion:client.active && !reduced && !client.settings.reduceMotion)
                                }
                                else { Image(nsImage:picture).resizable().scaledToFit() }
                            }.rotationEffect(.degrees(angle))
                                .frame(width:geo.size.width*zoom,height:geo.size.height*zoom)
                                .onTapGesture(count:2) { zoom = zoom == 1 ? 2 : 1 }
                        }.defaultScrollAnchor(.center)
                    }
                } else if file.imageFile || file.videoFile { ProgressView() }
                else { Label(file.prettySize,systemImage:"doc") }
            }.frame(maxWidth:.infinity,maxHeight:.infinity)
        }.padding(14).frame(minWidth:640,idealWidth:824,maxWidth:.infinity,minHeight:410,idealHeight:578,maxHeight:.infinity)
            .task(id:"\(client.generation)-\(file.id)-\(position)-\(shouldReveal)-\(retry)") {
                movie.stop()
                picture = nil
                error = ""
                guard !shouldReveal, client.viewerOrigin == origin else { return }
                if file.imageFile {
                    let owner = client.account.id, generation = client.generation, current = file
                    do {
                        let loaded = try await client.media.viewerPicture(current)
                        guard !Task.isCancelled, file.id == current.id, client.generation == generation,
                              owner > 0, client.account.id == owner, client.viewerOrigin == origin else { return }
                        picture = loaded
                    } catch {
                        if !Task.isCancelled && file.id == current.id && client.generation == generation { self.error = error.localizedDescription }
                    }
                } else if file.videoFile { movie.start(file,client:client,origin:origin,quality:client.settings.videoQuality) }
            }.onDisappear { movie.stop() }
    }
    private func change(_ step:Int) {
        guard !files.isEmpty else { return }
        angle = 0
        zoom = 1
        picture = nil
        error = ""
        movie.stop()
        revealed = false
        position = (position+files.count+step)%files.count
    }
}
