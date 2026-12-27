import AppKit
import AVFoundation
import SwiftUI
import UserNotifications
import TaktCore
@preconcurrency import WebRTC

@MainActor final class CallController: ObservableObject {
    enum Stage { case idle, incoming, preparing, waiting, connecting, active, reconnecting }
    @Published private(set) var stage:Stage = .idle
    @Published private(set) var title = ""
    @Published private(set) var remote:RTCVideoTrack?
    @Published private(set) var local:RTCVideoTrack?
    @Published private(set) var video = false
    @Published private(set) var muted = false
    @Published private(set) var cameraOn = false
    @Published private(set) var switchingCamera = false
    @Published private(set) var started: Date?
    @Published private(set) var hasRelay = false
    private weak var client:MacClient?
    private var link:CallLink?
    private var bridge:PeerBridge?
    private var negotiation = Negotiation(outgoing:false)
    private var session = UUID()
    private var watch:Task<Void,Never>?
    private var setup:Task<Void,Never>?
    private var wait:Task<Void,Never>?
    private var timeout:Task<Void,Never>?
    private var signalTask:Task<Void,Never>?
    private var localIce:[CallSignal] = []
    private var dismissed:[String] = []
    private var lastOfferAt = Date.distantPast
    private var signedAt = Date.distantPast
    private var retries = 0
    private var activePosted = false
    private var disconnectedAt:Date?
    private var requestRestart = false
    private var lastResponse = Date.now
    var busy:Bool { stage != .idle }
    var mediaReady:Bool { bridge != nil && stage != .preparing }
    var cameraID:String { client?.settings.cameraID ?? "" }
    func attach(_ value:MacClient) { client = value }

    private func current(_ ticket:UUID) -> Bool {
        busy && session == ticket && client?.phase != .ended && client != nil
    }
    private func check(_ ticket:UUID) throws {
        if !current(ticket) || Task.isCancelled { throw CancellationError() }
    }
    func start(_ row:Value,video:Bool) {
        guard !busy, let client else { return }
        guard !client.recorder.recording && !client.recorder.processing else {
            client.show(ui("Сначала завершите голосовую запись"))
            return
        }
        guard row.id > 0, row.kind == "direct", row.writable, !row.isSaved,
              !row["test_companion"].flag, client.phase == .ready else {
            client.show(ui("В этом чате звонок сейчас недоступен"))
            return
        }
        stage = .preparing
        self.video = video
        title = row.title
        negotiation = Negotiation(outgoing:true)
        prepare(chat:row.id)
    }
    func incoming(_ value:Value) {
        guard let client, let call = CallLink(value), !call.ended,
              !busy, call.origin != client.account.id, !dismissed.contains(call.id),
              call.status == "ringing", !call.expired(),
              let chat = client.chats.first(where:{$0.id == call.chat && $0.writable && $0.kind == "direct"}) else { return }
        link = call
        title = value["initiator_name"].string.nilIfEmpty ?? chat.title
        stage = .incoming
        video = call.video
        negotiation = Negotiation(outgoing:false)
        scheduleTimeout(call)
        listen()
        let token = session
        Task { [weak self,weak client] in
            guard let settings = try? await client?.api.notifySettings(chat:call.chat),
                  let self, let client, current(token), stage == .incoming,
                  client.currentRecipient, client.settings.notifications,
                  NotificationPolicy.allow(chat:chat,payload:.none,settings:settings["settings"]) else { return }
            if NSApp.isActive {
                if client.settings.sound { NSSound(named:"Glass")?.play() }
                return
            }
            let content = UNMutableNotificationContent()
            content.title = client.settings.privateBanners ? ui("Такт") : title
            content.body = call.video ? ui("Входящий видеозвонок") : ui("Входящий звонок")
            content.userInfo = ["account":client.account.id,"chat":call.chat]
            if client.settings.sound { content.sound = client.settings.bannerSound }
            let id = "call-"+call.id
            let hub = UNUserNotificationCenter.current()
            try? await hub.add(UNNotificationRequest(identifier:id,content:content,trigger:nil))
            if !current(token) || stage != .incoming || !client.currentRecipient {
                hub.removePendingNotificationRequests(withIdentifiers:[id])
                hub.removeDeliveredNotifications(withIdentifiers:[id])
            }
        }
    }
    func accept() {
        guard stage == .incoming, let call = link, let client else { return }
        if client.recorder.recording || client.recorder.processing { client.show(ui("Сначала завершите голосовую запись")); return }
        stage = .preparing
        clearAlert()
        prepare(chat:call.chat)
    }
    private func clearAlert() {
        guard let id = link?.id else { return }
        let hub = UNUserNotificationCenter.current()
        hub.removePendingNotificationRequests(withIdentifiers:["call-"+id])
        hub.removeDeliveredNotifications(withIdentifiers:["call-"+id])
    }
    private func scheduleTimeout(_ call:CallLink) {
        let token = session
        let seconds = min(call.lifetime,max(0.2,call.created.addingTimeInterval(call.lifetime).timeIntervalSinceNow))
        timeout?.cancel()
        timeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds:UInt64(seconds*1e9))
            guard let self, !Task.isCancelled, current(token), started == nil, !activePosted else { return }
            end()
        }
    }

    private func prepare(chat:Int) {
        let token = session
        setup = Task { [weak self] in
            guard let self, let client else { return }
            do {
                guard await AVCaptureDevice.requestAccess(for:.audio) else { throw ServiceError(ui("Разрешите доступ к микрофону в настройках macOS")) }
                try check(token)
                if video {
                    guard await AVCaptureDevice.requestAccess(for:.video) else { throw ServiceError(ui("Разрешите доступ к камере в настройках macOS")) }
                    try check(token)
                }
                if negotiation.outgoing {
                    let fresh = try await client.api.dial(chat,video:video)
                    guard current(token) else {
                        Task { try? await client.api.callStatus(fresh,"ended") }
                        return
                    }
                    link = fresh
                    scheduleTimeout(fresh)
                }
                guard let call = link else { throw CancellationError() }
                if !negotiation.outgoing {
                    let fresh = try await client.api.checkCall(call)
                    try check(token)
                    guard fresh.status == "ringing", !fresh.expired() else {
                        reset()
                        client.show(fresh.ended || fresh.expired() ? ui("Звонок завершён") : ui("Ответили на другом устройстве"))
                        return
                    }
                }
                let routes = try await client.api.callRoutes(call)
                try check(token)
                hasRelay = routes.contains(where:\.relay)
                signedAt = .now
                let rtc = try PeerBridge(self,routes:routes,video:video)
                bridge = rtc
                muted = client.settings.startMuted
                rtc.microphone.isEnabled = !muted
                if video {
                    try await rtc.capture(client.settings.cameraID)
                    try check(token)
                    cameraOn = true
                    local = rtc.local
                }
                if negotiation.outgoing {
                    try await offer(call,rtc,token:token,restart:false)
                    try check(token)
                    stage = .waiting
                } else { stage = .connecting }
                listen()
            } catch {
                if current(token) {
                    end()
                    client.show((error as? ServiceError)?.detail ?? ui("Не удалось начать звонок"))
                }
            }
        }
    }

    private func offer(_ call:CallLink,_ rtc:PeerBridge,token:UUID,restart:Bool) async throws {
        guard let client else { return }
        let sdp:String
        if let previous = negotiation.pendingOffer { sdp = previous }
        else {
            sdp = try await rtc.createDescription(offer:true,restart:restart)
            try check(token)
            negotiation.sentOffer(sdp)
        }
        try await client.api.signal(call,.offer(sdp))
        try check(token)
        lastOfferAt = .now
    }

    func consume(_ event:Value) {
        guard let call = link, call.id == event["payload"]["call_id"].string else { return }
        let state = event["payload"]["status"].string
        if negotiation.answeredElsewhere(state) {
            reset()
            client?.show(ui("Ответили на другом устройстве"))
            return
        }
        if state == "ended" || state == "declined" {
            reset()
            client?.show(state == "declined" ? ui("Звонок отклонён") : ui("Звонок завершён"))
            return
        }
        wait?.cancel()
    }
    func display(_ track:RTCVideoTrack?,from peer:RTCPeerConnection) {
        if peer === bridge?.connection && video { remote = track }
    }

    func generated(_ signal:CallSignal, from peer:RTCPeerConnection) {
        guard peer === bridge?.connection, localIce.count < 128 else { return }
        localIce.append(signal)
        sendCandidates()
    }
    private func sendCandidates() {
        guard signalTask == nil, !localIce.isEmpty, let call = link else { return }
        let token = session
        signalTask = Task { [weak self] in
            guard let self, let client else { return }
            defer { if current(token) { signalTask = nil } }
            while let first = localIce.first, current(token) && !Task.isCancelled {
                do { try await client.api.signal(call,first) }
                catch { return }
                guard current(token) else { return }
                localIce.removeFirst()
            }
        }
    }
    func connectionChanged(_ peer:RTCPeerConnection) {
        guard peer === bridge?.connection else { return }
        switch peer.connectionState {
        case .connected:
            started = started ?? .now
            stage = .active
            retries = 0
            disconnectedAt = nil
            timeout?.cancel()
        case .disconnected, .failed:
            if stage != .reconnecting { disconnectedAt = .now }
            stage = .reconnecting
            wait?.cancel()
        case .closed: reset()
        default: break
        }
    }

    private func listen() {
        wait?.cancel()
        guard watch == nil, let call = link else { return }
        let token = session
        lastResponse = .now
        watch = Task { [weak self] in
            guard let self, let client else { return }
            while current(token), !Task.isCancelled {
                var delay = stage == .active ? 6000 : 900
                do {
                    let fresh = try await client.api.checkCall(call)
                    try check(token)
                    if fresh.ended || fresh.expired() || negotiation.answeredElsewhere(fresh.status) {
                        reset()
                        client.show(fresh.ended || fresh.expired() ? ui("Звонок завершён") : ui("Ответили на другом устройстве"))
                        return
                    }
                    if fresh.status == "active" { acknowledged(token) }
                    if mediaReady, let rtc = bridge {
                        sendCandidates()
                        let signals = try await client.api.signals(call,after:negotiation.cursor)
                        try check(token)
                        for row in signals {
                            guard row.id > negotiation.cursor else { continue }
                            if let signal = CallSignal(row["payload"]) {
                                try await receive(signal,call,rtc,token:token)
                                try check(token)
                            }
                            negotiation.advance(row.id)
                        }
                        if signals.count == 100 { delay = 10 }
                        if let since = disconnectedAt, Date.now.timeIntervalSince(since) > 35 {
                            end()
                            client.show(ui("Не удалось восстановить связь"))
                            return
                        }
                        if Date.now.timeIntervalSince(signedAt) > 3000 && hasRelay {
                            let routes = try await client.api.callRoutes(call)
                            try check(token)
                            rtc.refresh(routes)
                            signedAt = .now
                        }
                        let disconnected = disconnectedAt.map { Date.now.timeIntervalSince($0) >= 3 } ?? false
                        if (requestRestart || disconnected) && retries < 4 &&
                            Date.now.timeIntervalSince(lastOfferAt) >= (requestRestart ? 2 : 6) {
                            requestRestart = false
                            if disconnected { retries += 1 }
                            if negotiation.outgoing {
                                try await offer(call,rtc,token:token,restart:true)
                            } else {
                                try await client.api.signal(call,.restart)
                                try check(token)
                                lastOfferAt = .now
                            }
                        }
                    }
                    lastResponse = .now
                } catch {
                    guard current(token), !Task.isCancelled else { return }
                    if let failure = error as? ServiceError, [401,403,404,409,410].contains(failure.status) {
                        reset()
                        client.handle(failure)
                        return
                    }
                    if Date.now.timeIntervalSince(lastResponse) > 40 {
                        end()
                        client.show(ui("Потеряна связь с сервером звонков"))
                        return
                    }
                    delay = max(1500,min(10000,((error as? ServiceError)?.retryAfter ?? 0)*1000))
                }
                guard current(token) else { return }
                let pause = Task<Void,Never> {
                    do { try await Task.sleep(nanoseconds:UInt64(delay)*1_000_000) } catch {}
                }
                wait = pause
                await pause.value
            }
        }
    }

    private func receive(_ signal:CallSignal,_ call:CallLink,_ rtc:PeerBridge,token:UUID) async throws {
        guard let client else { throw CancellationError() }
        let reply:String
        switch negotiation.receive(signal) {
        case .ignore: return
        case .add(let ice): rtc.apply(ice); return
        case .reconnect: requestRestart = true; return
        case .accept(let text):
            try await rtc.remote(text,offer:false)
            try check(token)
            negotiation.setAnswer(text)
            if stage == .waiting { stage = .connecting }
            for ice in negotiation.readyForIce() { rtc.apply(ice) }
            return
        case .repeatAnswer(let answer): reply = answer
        case .respond(let offer):
            if negotiation.lastOffer != offer {
                try await rtc.remote(offer,offer:true)
                try check(token)
                negotiation.setOffer(offer)
            }
            reply = try await rtc.createDescription(offer:false)
            try check(token)
            negotiation.setAnswer(reply)
            for ice in negotiation.readyForIce() { rtc.apply(ice) }
        }
        try await client.api.signal(call,.answer(reply))
        try check(token)
        if !activePosted {
            try await client.api.callStatus(call,"active")
            try check(token)
            acknowledged(token)
        }
    }

    // The server can accept an answer even if ICE never establishes a path.
    // Repeated status polls must not extend the media deadline.
    private func acknowledged(_ token:UUID) {
        guard !activePosted, current(token) else { return }
        activePosted = true
        timeout?.cancel()
        guard started == nil else { return }
        timeout = Task { [weak self] in
            do { try await Task.sleep(nanoseconds:45_000_000_000) } catch { return }
            guard let self, current(token), started == nil else { return }
            end()
            client?.show(ui("Не удалось соединиться. Проверьте доступ к сети и повторите звонок."))
        }
    }

    func toggleMic() {
        guard let bridge else { return }
        muted.toggle()
        bridge.microphone.isEnabled = !muted
    }
    func toggleCamera() {
        guard let bridge, !switchingCamera else { return }
        if cameraOn {
            bridge.pauseCamera()
            cameraOn = false
        } else { selectCamera(cameraID) }
    }
    func selectCamera(_ id:String) {
        guard let bridge, video, !switchingCamera else { return }
        let token = session
        switchingCamera = true
        Task {
            defer { if current(token) { switchingCamera = false } }
            do {
                try await bridge.capture(id)
                try check(token)
                bridge.local?.isEnabled = true
                cameraOn = true
                client?.settings.cameraID = id
            } catch {
                if current(token) {
                    bridge.pauseCamera()
                    cameraOn = false
                    client?.show(ui("Камера недоступна. Звук остаётся включён по вашим настройкам."))
                }
            }
        }
    }
    func end() {
        let api = client?.api, call = link
        let status = !negotiation.outgoing && !activePosted && started == nil ? "declined" : "ended"
        reset()
        if let api, let call { Task { try? await api.callStatus(call,status) } }
    }
    func reset() {
        clearAlert()
        if let id = link?.id {
            dismissed.append(id)
            if dismissed.count > 100 { dismissed.removeFirst() }
        }
        session = UUID()
        // Leave an in-flight dial able to end its own server-side call after
        // user cancellation. Its token no longer permits any local capture.
        if link != nil { setup?.cancel() }
        setup = nil
        watch?.cancel()
        watch = nil
        timeout?.cancel()
        timeout = nil
        wait?.cancel()
        wait = nil
        signalTask?.cancel()
        signalTask = nil
        localIce.removeAll()
        bridge?.close()
        bridge = nil
        remote = nil
        local = nil
        link = nil
        negotiation = Negotiation(outgoing:false)
        lastOfferAt = .distantPast
        signedAt = .distantPast
        cameraOn = false
        switchingCamera = false
        muted = false
        video = false
        hasRelay = false
        activePosted = false
        retries = 0
        requestRestart = false
        disconnectedAt = nil
        started = nil
        stage = .idle
        title = ""
    }
}
