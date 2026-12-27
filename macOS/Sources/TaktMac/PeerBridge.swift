import AppKit
import AVFoundation
import Foundation
import SwiftUI
import TaktCore
@preconcurrency import WebRTC

// The Objective-C delegate is called on WebRTC threads. The peer identity is
// checked on the main actor, including after a hangup or an account switch.
final class PeerEvents: NSObject, RTCPeerConnectionDelegate {
    @MainActor weak var owner: CallController?
    func peerConnection(_ peer: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnectionShouldNegotiate(_ peer: RTCPeerConnection) {}
    func peerConnection(_ peer: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    func peerConnection(_ peer: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peer: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) { dataChannel.close() }
    func peerConnection(_ peer: RTCPeerConnection, didAdd stream: RTCMediaStream) {
        if let track = stream.videoTracks.first {
            Task { @MainActor [weak self] in self?.owner?.display(track, from: peer) }
        }
    }
    func peerConnection(_ peer: RTCPeerConnection, didRemove stream: RTCMediaStream) {
        Task { @MainActor [weak self] in self?.owner?.display(nil, from: peer) }
    }
    func peerConnection(_ peer: RTCPeerConnection, didStartReceivingOn transceiver: RTCRtpTransceiver) {
        if let track = transceiver.receiver.track as? RTCVideoTrack {
            Task { @MainActor [weak self] in self?.owner?.display(track, from: peer) }
        }
    }
    func peerConnection(_ peer: RTCPeerConnection, didAdd rtpReceiver: RTCRtpReceiver, streams: [RTCMediaStream]) {
        if let track = rtpReceiver.track as? RTCVideoTrack {
            Task { @MainActor [weak self] in self?.owner?.display(track, from: peer) }
        }
    }
    func peerConnection(_ peer: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        Task { @MainActor [weak self] in self?.owner?.connectionChanged(peer) }
    }
    func peerConnection(_ peer: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        Task { @MainActor [weak self] in self?.owner?.connectionChanged(peer) }
    }
    func peerConnection(_ peer: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        let signal = CallSignal.candidate(candidate.sdp, candidate.sdpMLineIndex, candidate.sdpMid)
        Task { @MainActor [weak self] in self?.owner?.generated(signal, from: peer) }
    }
}

@MainActor final class PeerBridge {
    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory(encoderFactory:RTCDefaultVideoEncoderFactory(),decoderFactory:RTCDefaultVideoDecoderFactory())
    }()
    private let events: PeerEvents
    let connection: RTCPeerConnection
    let microphone: RTCAudioTrack
    private(set) var local: RTCVideoTrack?
    private var camera: RTCCameraVideoCapturer?
    private var stopped = false
    private var cameraRevision = 0
    private var constraints: RTCMediaConstraints { RTCMediaConstraints(mandatoryConstraints:nil,optionalConstraints:nil) }

    private static func servers(_ routes:[TaktCore.Route]) -> [RTCIceServer] {
        routes.map { RTCIceServer(urlStrings:$0.urls,username:$0.username,credential:$0.password) }
    }

    init(_ owner:CallController, routes:[TaktCore.Route], video:Bool) throws {
        let configuration = RTCConfiguration()
        configuration.sdpSemantics = .unifiedPlan
        configuration.iceServers = Self.servers(routes)
        let observer = PeerEvents()
        let constraints = RTCMediaConstraints(mandatoryConstraints:nil,optionalConstraints:nil)
        let factory = Self.factory
        guard let peer = factory.peerConnection(with:configuration,constraints:constraints,delegate:observer) else {
            throw ServiceError(ui("Не удалось открыть соединение"))
        }
        events = observer
        connection = peer
        microphone = factory.audioTrack(withTrackId:"takt-audio")
        guard peer.add(microphone,streamIds:["takt"]) != nil else {
            peer.close()
            throw ServiceError(ui("Не удалось подключить микрофон"))
        }
        if video {
            let source = factory.videoSource()
            let track = factory.videoTrack(with:source,trackId:"takt-camera")
            guard peer.add(track,streamIds:["takt"]) != nil else {
                peer.close()
                throw ServiceError(ui("Не удалось подключить видео"))
            }
            local = track
            camera = RTCCameraVideoCapturer(delegate:source)
        }
        observer.owner = owner
    }

    func refresh(_ routes:[TaktCore.Route]) {
        guard !stopped else { return }
        let next = connection.configuration
        next.iceServers = Self.servers(routes)
        _ = connection.setConfiguration(next)
    }

    static var cameras:[AVCaptureDevice] { RTCCameraVideoCapturer.captureDevices() }

    func capture(_ selected:String) async throws {
        guard !stopped, let camera else { return }
        let devices = Self.cameras
        guard let id = CallCamera.resolve(selected,available:devices.map(\.uniqueID)),
              let device = devices.first(where:{$0.uniqueID == id}) else {
            throw ServiceError(selected.isEmpty ? ui("Нет доступной камеры") : ui("Выбранная камера отключена. Подключите её или выберите другую в настройках звонков."))
        }
        let formats = RTCCameraVideoCapturer.supportedFormats(for:device)
        let choices = formats.compactMap { format -> (AVCaptureDevice.Format,Int,Int)? in
            let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
            guard size.width > 0, size.height > 0,
                  let fps = format.videoSupportedFrameRateRanges.compactMap({ range -> Int? in
                      let valid = min(30,Int(range.maxFrameRate))
                      return valid >= 1 && Double(valid) >= range.minFrameRate ? valid : nil
                  }).max() else { return nil }
            let cost = abs(Int(size.width)-1280) + abs(Int(size.height)-720) + (30-fps)*10
            return (format,fps,cost)
        }
        guard let choice = choices.min(by:{$0.2 < $1.2}) else { throw ServiceError(ui("Камера не поддерживает формат звонка")) }
        cameraRevision += 1
        let ticket = cameraRevision
        try await withCheckedThrowingContinuation { (reply:CheckedContinuation<Void,Error>) in
            camera.startCapture(with:device,format:choice.0,fps:choice.1) { error in
                if let error { reply.resume(throwing:error) } else { reply.resume() }
            }
        }
        guard !stopped, cameraRevision == ticket else {
            if stopped || local?.isEnabled == false { await camera.stopCapture() }
            throw CancellationError()
        }
    }

    func pauseCamera() {
        cameraRevision += 1
        local?.isEnabled = false
        camera?.stopCapture()
    }
    func close() {
        guard !stopped else { return }
        stopped = true
        events.owner = nil
        pauseCamera()
        microphone.isEnabled = false
        connection.delegate = nil
        connection.close()
    }

    func createDescription(offer:Bool, restart:Bool = false) async throws -> String {
        guard !stopped else { throw CancellationError() }
        let options = restart ? RTCMediaConstraints(mandatoryConstraints:["IceRestart":"true"],optionalConstraints:nil) : constraints
        let sdp = try await withCheckedThrowingContinuation { (reply:CheckedContinuation<RTCSessionDescription,Error>) in
            let done: (RTCSessionDescription?, Error?) -> Void = { result, error in
                if let result { reply.resume(returning:result) }
                else { reply.resume(throwing:error ?? ServiceError(ui("Не удалось согласовать параметры звонка"))) }
            }
            if offer { connection.offer(for:options,completionHandler:done) }
            else { connection.answer(for:options,completionHandler:done) }
        }
        guard !stopped else { throw CancellationError() }
        try await withCheckedThrowingContinuation { (reply:CheckedContinuation<Void,Error>) in
            connection.setLocalDescription(sdp) { error in
                if let error { reply.resume(throwing:error) } else { reply.resume() }
            }
        }
        guard !stopped else { throw CancellationError() }
        return sdp.sdp
    }
    func remote(_ sdp:String, offer:Bool) async throws {
        guard !stopped else { throw CancellationError() }
        let source = RTCSessionDescription(type:offer ? .offer : .answer,sdp:sdp)
        try await withCheckedThrowingContinuation { (reply:CheckedContinuation<Void,Error>) in
            connection.setRemoteDescription(source) { error in
                if let error { reply.resume(throwing:error) } else { reply.resume() }
            }
        }
    }
    func apply(_ candidate: CallSignal) {
        if !stopped, case let .candidate(text,index,mid) = candidate {
            connection.add(RTCIceCandidate(sdp:text,sdpMLineIndex:index,sdpMid:mid)) { _ in }
        }
    }
}

struct VideoDisplay:NSViewRepresentable {
    let track:RTCVideoTrack
    final class Handle {
        var track: RTCVideoTrack?
        func replace(_ next:RTCVideoTrack?, in view:RTCMTLNSVideoView) {
            guard next !== track else { return }
            track?.remove(view)
            track = next
            next?.add(view)
        }
    }
    func makeCoordinator() -> Handle { Handle() }
    func makeNSView(context:Context) -> RTCMTLNSVideoView {
        let view = RTCMTLNSVideoView(frame:.zero)
        context.coordinator.replace(track,in:view)
        return view
    }
    func updateNSView(_ view:RTCMTLNSVideoView,context:Context) { context.coordinator.replace(track,in:view) }
    static func dismantleNSView(_ view:RTCMTLNSVideoView,coordinator:Handle) { coordinator.replace(nil,in:view) }
}
