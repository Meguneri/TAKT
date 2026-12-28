import SwiftUI
import AppKit
import AVFoundation
import TaktCore

struct CallSurface:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var call:CallController
    @LocalState private var compact = false
    private var status:String {
        switch call.stage {
        case .idle: return ""
        case .incoming: return call.video ? ui("Входящий видеозвонок") : ui("Входящий звонок")
        case .preparing: return ui("Подключаем устройства…")
        case .waiting: return ui("Ждём ответа…")
        case .connecting: return ui("Подключение…")
        case .active: return ui("На связи")
        case .reconnecting: return ui("Восстанавливаем связь…")
        }
    }
    var body:some View {
        if call.busy {
            VStack(alignment:.leading,spacing:12) {
                HStack(spacing:12) {
                    Image(systemName:call.video ? "video.fill" : "phone.fill")
                        .foregroundStyle(client.palette.primary).imageScale(.large)
                    VStack(alignment:.leading,spacing:3) {
                        Text(verbatim:call.title).font(.headline).lineLimit(1)
                        HStack(spacing:7) {
                            Text(status).lineLimit(1)
                            if let date = call.started { Text(date,style:.timer).monospacedDigit().fixedSize() }
                        }.foregroundStyle(.secondary).font(.caption)
                    }
                    Spacer(minLength:0)
                    if call.mediaReady && call.stage != .incoming {
                        Glyph(compact ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left",
                              compact ? ui("Развернуть") : ui("Свернуть")) { compact.toggle() }
                    }
                }
                if !compact && call.video && call.mediaReady {
                    videoArea
                } else if !compact && !call.video && client.settings.callWaves {
                    HStack(spacing:3) {
                        ForEach(0..<38,id:\.self) { index in
                            Capsule().fill(client.palette.primary.opacity(0.65))
                                .frame(width:4,height:CGFloat(5 + (index*7+index*index)%15))
                        }
                    }.frame(maxWidth:.infinity).accessibilityHidden(true)
                }
                HStack(spacing:12) {
                    if call.stage == .incoming {
                        Button { call.accept() } label: {
                            Label("Ответить",systemImage:"phone.fill")
                        }.buttonStyle(.borderedProminent).tint(.green)
                    } else if call.mediaReady {
                        Glyph(call.muted ? "mic.slash.fill" : "mic.fill",call.muted ? ui("Включить микрофон") : ui("Выключить микрофон")) {
                            call.toggleMic()
                        }.foregroundStyle(call.muted ? Color.red : client.palette.ink)
                        if call.video {
                            Glyph(call.cameraOn ? "video.fill" : "video.slash.fill",call.cameraOn ? ui("Выключить камеру") : ui("Включить камеру")) {
                                call.toggleCamera()
                            }.disabled(call.switchingCamera)
                            Menu {
                                ForEach(PeerBridge.cameras,id:\.uniqueID) { device in
                                    Button(device.localizedName) { call.selectCamera(device.uniqueID) }
                                }
                            } label: { Image(systemName:"chevron.down") }
                            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("Камера")
                                .accessibilityLabel("Камера").disabled(call.switchingCamera)
                        }
                    }
                    Spacer(minLength:4)
                    Button { call.end() } label: {
                        Label(call.stage == .incoming ? ui("Отклонить") : ui("Завершить"),systemImage:"phone.down.fill")
                    }.buttonStyle(.borderedProminent).tint(.red)
                }
            }
            .padding(14).frame(width:!compact && call.video && call.mediaReady ? 412 : 330)
            .background(client.palette.panel,in:RoundedRectangle(cornerRadius:18))
            .overlay { RoundedRectangle(cornerRadius:18).stroke(client.palette.stroke) }
            .shadow(color:.black.opacity(0.18),radius:16,y:5)
            .padding(14).onDisappear { compact = false }
        }
    }
    private var videoArea:some View {
        ZStack {
            Color.black
            if let track = call.remote {
                VideoDisplay(track:track).accessibilityLabel("Видео собеседника")
            } else if call.cameraOn, let local = call.local {
                VideoDisplay(track:local).scaleEffect(x:-1,y:1).accessibilityLabel("Ваша камера")
            } else {
                Image(systemName:"video.slash").font(.title).foregroundStyle(.white)
            }
        }.aspectRatio(16/9,contentMode:.fit)
            .overlay(alignment:.bottomTrailing) {
                if call.remote != nil, call.cameraOn, let local = call.local {
                    VideoDisplay(track:local).scaleEffect(x:-1,y:1).frame(width:106,height:67)
                        .clipShape(RoundedRectangle(cornerRadius:9)).padding(9)
                        .accessibilityLabel("Ваша камера")
                }
            }.clipShape(RoundedRectangle(cornerRadius:12))
    }
}

struct CallSettings:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var settings:Preferences
    @LocalState private var cameras:[AVCaptureDevice] = []
    var body:some View {
        Toggle("Начинать звонок с выключенным микрофоном",isOn:$settings.startMuted)
        Toggle("Показывать узор во время аудиозвонка",isOn:$settings.callWaves)
        Divider()
        Picker("Камера",selection:$settings.cameraID) {
            Text("Выбирать автоматически").tag("")
            ForEach(cameras,id:\.uniqueID) { Text(verbatim:$0.localizedName).tag($0.uniqueID) }
            if !settings.cameraID.isEmpty && !cameras.contains(where:{$0.uniqueID == settings.cameraID}) {
                Text("Отключённое устройство").tag(settings.cameraID)
            }
        }.disabled(client.call.busy).onAppear { cameras = PeerBridge.cameras }
        SettingAction(ui("Микрофон и динамики"),"speaker.wave.2",ui("Выбрать устройства в настройках звука macOS")) {
            if let url = URL(string:"x-apple.systempreferences:com.apple.Sound-Settings.extension") { NSWorkspace.shared.open(url) }
        }
        SettingAction(ui("Доступ к камере и микрофону"),"hand.raised",ui("Проверить настройки конфиденциальности macOS")) {
            if let url = URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone") { NSWorkspace.shared.open(url) }
        }
        Text("При входящем звонке устройства подключаются после вашего ответа. Для звонка с видео можно выбрать другую камеру прямо во время разговора.")
            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
    }
}
