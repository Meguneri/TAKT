import SwiftUI
import AppKit
import Combine
import UserNotifications
import TaktCore

struct NotificationSettings: View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var settings:Preferences
    @LocalState private var status:UNAuthorizationStatus = .notDetermined
    @LocalState private var preview:NSSound?
    @LocalState private var problem = ""
    @LocalState private var testing = false
    private let choices = [
        ("default",ui("Системный")),("classic-v1",ui("Классика")),("crystal-v1",ui("Кристалл")),("dew-v1",ui("Роса")),
        ("drop-v1",ui("Капля")),("dusk-v1",ui("Сумерки")),("north-v1",ui("Север")),("orbit-v1",ui("Орбита")),
        ("pulse-v1",ui("Пульс")),("spark-v1",ui("Искра")),("velvet-v1",ui("Бархат"))
    ]
    var body:some View {
        Toggle("Уведомления на этом Mac",isOn:$settings.notifications)
            .onChange(of:settings.notifications) { _,enabled in
                if enabled && status == .notDetermined { allow() }
            }.task { await check() }
            .onReceive(NotificationCenter.default.publisher(for:NSApplication.didBecomeActiveNotification)) { _ in
                Task { await check() }
            }
        if settings.notifications && status == .notDetermined {
            Button("Разрешить уведомления macOS") { allow() }
        }
        if settings.notifications && status == .denied {
            SettingAction(ui("Открыть системные настройки"),"bell.slash",ui("macOS блокирует уведомления Такта")) {
                if let target = URL(string:"x-apple.systempreferences:com.apple.Notifications-Settings.extension") {
                    NSWorkspace.shared.open(target)
                }
            }
        }
        Button("Отправить тест") { test() }
            .disabled(testing || !settings.notifications || !allowed)
        if !problem.isEmpty { Text(problem).foregroundStyle(.secondary) }
        Group {
            Text("В активном окне меняется только счётчик непрочитанных.").font(.caption).foregroundStyle(.secondary)
            Toggle("Скрывать автора и текст на экране",isOn:$settings.privateBanners)
            Toggle("Звук сообщения",isOn:$settings.sound)
            if settings.sound {
                HStack {
                    Picker("Сигнал",selection:$settings.soundName) {
                        ForEach(choices.indices,id:\.self) { index in
                            Text(choices[index].1).tag(choices[index].0)
                        }
                    }
                    Button("Послушать") {
                        preview?.stop()
                        if settings.soundName == "default" { NSSound.beep() }
                        else if let url = Bundle.main.url(forResource:settings.soundName,withExtension:"wav") {
                            preview = NSSound(contentsOf:url,byReference:false)
                            preview?.play()
                        }
                    }
                }.onDisappear { preview?.stop() }
            }
        }.disabled(!settings.notifications)
        Divider()
        NoticeForm(id:0)
    }
    private func allow() {
        Task {
            do {
                _ = try await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.badge,.sound])
                await check()
            } catch { problem = error.localizedDescription }
        }
    }
    private var allowed:Bool { status == .authorized || status == .provisional }
    private func check() async {
        status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }
    private func test() {
        guard !testing, allowed, settings.notifications, client.currentRecipient else { return }
        let owner = client.account.id
        let identifier = NotificationPolicy.testIdentifier(for:owner)
        problem = ""
        testing = true
        Task { @MainActor in
            defer { testing = false }
            await check()
            guard client.currentRecipient, client.account.id == owner, settings.notifications else { return }
            guard allowed else { problem = ui("macOS блокирует уведомления Такта"); return }
            let content = UNMutableNotificationContent()
            content.title = ui("Такт")
            content.body = ui("Тестовое уведомление работает")
            if settings.sound { content.sound = settings.bannerSound }
            let center = UNUserNotificationCenter.current()
            do {
                try await center.add(UNNotificationRequest(identifier:identifier,content:content,trigger:nil))
                guard client.currentRecipient, client.account.id == owner, settings.notifications else {
                    center.removePendingNotificationRequests(withIdentifiers:[identifier])
                    center.removeDeliveredNotifications(withIdentifiers:[identifier])
                    return
                }
                client.show(ui("Тестовое уведомление передано macOS"))
            } catch { problem = error.localizedDescription }
        }
    }
}

struct NoticeForm:View {
    @EnvironmentObject var client:MacClient
    let id:Int
    @LocalState private var loaded = false
    @LocalState private var saving = false
    @LocalState private var enabled = false
    @LocalState private var start = Date()
    @LocalState private var end = Date()
    @LocalState private var zone = TimeZone.current.identifier
    @LocalState private var mode = "all"
    @LocalState private var problem = ""
    private var zones:[String] { Array(Set(TimeZone.knownTimeZoneIdentifiers + [TimeZone.current.identifier,zone,"UTC"])).sorted() }
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            if id > 0 {
                Text(verbatim:client.chats.first(where:{$0.id == id})?.title ?? "").font(.headline)
                Picker("Оповещать",selection:$mode) {
                    Text("Всегда").tag("all")
                    Text("Только упоминания").tag("mentions")
                    Text("Без уведомлений").tag("muted")
                }.pickerStyle(.segmented)
            }
            Toggle("Тихие часы для всех чатов",isOn:$enabled)
            if enabled {
                HStack {
                    DatePicker("С",selection:$start,displayedComponents:.hourAndMinute)
                    DatePicker("До",selection:$end,displayedComponents:.hourAndMinute)
                }.environment(\.timeZone,TimeZone(secondsFromGMT:0)!)
                Picker("Часовой пояс",selection:$zone) {
                    ForEach(zones,id:\.self) { Text(verbatim:$0).tag($0) }
                }
                if zone != TimeZone.current.identifier {
                    Button("Использовать местный часовой пояс") { zone = TimeZone.current.identifier }
                }
                if time(start)==time(end) { Text("Уведомления будут выключены круглосуточно.").font(.caption) }
            }
            HStack {
                Button("Сохранить") { save() }.disabled(!loaded || saving)
                if saving { ProgressView().controlSize(.small) }
                if !loaded && !problem.isEmpty { Button("Повторить") { Task { await load() } } }
            }
            if !problem.isEmpty { Text(problem).font(.callout).foregroundStyle(.secondary) }
        }.task(id:id) { await load() }
    }
    private func time(_ value:Date) -> String {
        let seconds = Int(value.timeIntervalSince1970 + 86400) % 86400
        return String(format:"%02d:%02d",seconds/3600,(seconds/60)%60)
    }
    private func parse(_ text:String) -> Date {
        let values = text.split(separator:":").compactMap { Int($0) }
        guard values.count == 2 else { return Date(timeIntervalSince1970:0) }
        return Date(timeIntervalSince1970:Double(values[0]*3600+values[1]*60))
    }
    private func load() async {
        loaded = false
        problem = ""
        do {
            let result = try await client.api.notifySettings(chat:id)
            let item = result["settings"]
            guard item.present && (id == 0 || result["chat"].id == id) else { throw ServiceError(ui("Настройки недоступны")) }
            enabled = item["quiet_enabled"].flag
            start = parse(item["quiet_start"].string)
            end = parse(item["quiet_end"].string)
            zone = item["timezone"].string
            mode = result["chat"]["mode"].string.nilIfEmpty ?? "all"
            loaded = true
        } catch { problem = error.localizedDescription }
    }
    private func save() {
        let data:Value = ["quiet_enabled":.bool(enabled),"quiet_start":.text(time(start)),
                          "quiet_end":.text(time(end)),"timezone":.text(zone)]
        saving = true
        Task {
            defer { saving = false }
            do {
                _ = try await client.api.saveNotifications(data,chat:id,mode:mode)
                try await client.refresh()
                problem = ui("Настройки сохранены")
                if id > 0 { client.panel = nil }
            } catch { problem = error.localizedDescription }
        }
    }
}
