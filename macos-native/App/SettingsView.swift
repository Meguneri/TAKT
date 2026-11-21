import AppKit
import SwiftUI
import UniformTypeIdentifiers
import UserNotifications
import TaktClient

struct QuietSettings: Codable {
    var quietEnabled: Bool
    var quietStart: String
    var quietEnd: String
    var timezone: String
}
struct NotificationSettingsResponse: Decodable {
    var settings: QuietSettings
    var chat: NotificationChat?
    struct NotificationChat: Decodable { var id: Int; var mode: String }
}
struct DeviceSession: Decodable, Identifiable {
    var id: String; var label: String; var lastSeen: String; var current: Bool; var revokedAt: String?
}

struct SettingsView: View {
    @ObservedObject var model: ClientModel
    @ObservedObject private var design = DesignSettings.shared
    @Environment(\.dismiss) private var dismiss
    @ViewState private var section = "profile"
    @ViewState private var name = ""
    @ViewState private var bio = ""
    @ViewState private var quiet = QuietSettings(quietEnabled: false, quietStart: "22:00", quietEnd: "08:00", timezone: TimeZone.current.identifier)
    @ViewState private var sessions: [DeviceSession] = []
    @ViewState private var currentPassword = ""
    @ViewState private var newPassword = ""
    @ViewState private var recoveryCode: String?
    @ViewState private var notice: String?
    @ViewState private var error: String?
    @ViewState private var busy = false
    @ViewState private var deletionName = ""
    @ViewState private var confirmDeletion = false
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { Text("Настройки").font(.system(size: 22, weight: .semibold)); Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { dismiss() } }
            Picker("Раздел", selection: $section) {
                Text("Профиль").tag("profile"); Text("Оформление").tag("design"); Text("Уведомления").tag("notifications"); Text("Безопасность").tag("security")
            }.pickerStyle(.segmented).labelsHidden()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    switch section {
                    case "design": appearance
                    case "notifications": notifications
                    case "security": security
                    default: profile
                    }
                }.padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
            }
            if busy { ProgressView().controlSize(.small) }
            if let notice { Text(notice).font(.system(size: 12)).foregroundColor(Atelier.violet).textSelection(.enabled) }
            if let error { Text(error).font(.system(size: 12)).foregroundColor(.red) }
        }.padding(26).frame(width: 570, height: 520).background(Atelier.paper).foregroundColor(Atelier.ink)
            .task {
                name = model.user?.displayName ?? ""; bio = model.user?.bio ?? ""
                let args = CommandLine.arguments
                if model.preview, args.contains("--snapshot"), let index = args.firstIndex(of: "--snapshot-section"), args.indices.contains(index + 1) { section = args[index + 1] }
                await load()
            }
            .alert("Удалить аккаунт навсегда?", isPresented: $confirmDeletion) {
                Button("Отмена", role: .cancel) {}
                Button("Удалить аккаунт", role: .destructive) { run { await CallController.shared.finish(); try await model.deleteAccount(password: currentPassword, confirmation: deletionName); dismiss() } }
            } message: { Text("Профиль и избранное будут удалены, сеансы завершатся. Сообщения у собеседников останутся с обезличенным автором. Отменить удаление нельзя.") }
    }
    private var profile: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 18) {
                RemoteAvatar(api: model.api, name: name, reference: model.user?.avatar, size: 76)
                VStack(alignment: .leading, spacing: 8) {
                    Text("@\(model.user?.username ?? "")").foregroundColor(Atelier.muted)
                    Button("Выбрать фото или GIF…") { chooseAvatar() }.disabled(busy || model.preview)
                    if model.user?.avatar?.hasPrefix("/api/") == true {
                        Button("Убрать аватар") { run { let _: ProfileResponse = try await model.api.request("/api/profile/avatar", method: "DELETE"); await model.refreshChats() } }
                    }
                }
            }
            TextField("Имя", text: $name).textFieldStyle(.roundedBorder)
            TextField("О себе", text: $bio).textFieldStyle(.roundedBorder)
            Text("\(bio.count) / 160").font(.system(size: 11)).foregroundColor(Atelier.muted)
            Button("Сохранить профиль") { run {
                let _: ProfileResponse = try await model.api.request("/api/profile", method: "PATCH", body: ["display_name": name, "bio": bio])
                await model.refreshChats(); notice = "Профиль сохранён"
            } }.buttonStyle(.borderedProminent).disabled(busy || name.count < 2 || name.count > 60 || bio.count > 160 || model.preview)
        }
    }
    private var appearance: some View {
        VStack(alignment: .leading, spacing: 18) {
            Picker("Тема", selection: $design.theme) {
                Text("Как в macOS").tag("system"); Text("Светлая").tag("light"); Text("Тёмная").tag("dark"); Text("Графит").tag("graphite"); Text("Космос").tag("cosmos")
            }.onChange(of: design.theme) { _ in design.apply() }
            Picker("Свои сообщения", selection: $design.messageColor) {
                Text("Авто").tag("auto"); Text("Синий").tag("blue"); Text("Фиолетовый").tag("violet"); Text("Бирюзовый").tag("teal"); Text("Зелёный").tag("green"); Text("Коралловый").tag("coral"); Text("Графит").tag("graphite")
            }.onChange(of: design.messageColor) { _ in design.apply() }
            Picker("Оформление переписки", selection: $design.layout) { Text("Ателье").tag("atelier"); Text("Погружение").tag("immersion") }.onChange(of: design.layout) { _ in design.apply() }
            Toggle("Компактные интервалы", isOn: $design.compact).onChange(of: design.compact) { _ in design.apply() }
            HStack { Spacer(); Text("Сообщения в вашем ритме").padding(14).background(Atelier.mint, in: RoundedRectangle(cornerRadius: 15)) }.padding(.vertical, 12)
            Button("Синхронизировать тему с другими устройствами") { run {
                let theme = design.theme == "system" ? (NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? "dark" : "light") : design.theme
                try await model.saveAppearance(theme: theme, messageColor: design.messageColor); notice = "Оформление сохранено для аккаунта"
            } }.disabled(busy || model.preview)
        }
    }
    private var notifications: some View {
        VStack(alignment: .leading, spacing: 16) {
            Button("Разрешить уведомления macOS") {
                run {
                    let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])
                    notice = granted ? "Уведомления разрешены" : "Уведомления выключены. Изменить разрешение можно в настройках macOS."
                }
            }.disabled(model.preview || busy)
            Text("Уведомления приходят, пока ТАКТ запущен. После полного завершения приложения фоновая доставка пока недоступна.").font(.system(size: 12)).foregroundColor(Atelier.muted)
            Toggle("Тихие часы", isOn: $quiet.quietEnabled)
            HStack { TextField("С 22:00", text: $quiet.quietStart); Text("—"); TextField("До 08:00", text: $quiet.quietEnd) }.textFieldStyle(.roundedBorder)
            TextField("Часовой пояс", text: $quiet.timezone).textFieldStyle(.roundedBorder)
            Text("Исключения для отдельных разговоров находятся в информации о диалоге.").font(.system(size: 12)).foregroundColor(Atelier.muted)
            Button("Сохранить") { run {
                let _: NotificationSettingsResponse = try await model.api.request("/api/notifications/settings", method: "PATCH", body: ["quiet_enabled": quiet.quietEnabled, "quiet_start": quiet.quietStart, "quiet_end": quiet.quietEnd, "timezone": quiet.timezone])
                notice = "Настройки уведомлений сохранены"
            } }.buttonStyle(.borderedProminent).disabled(busy || model.preview)
        }
    }
    private var security: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Устройства").font(.headline)
            ForEach(sessions.filter { $0.revokedAt == nil }) { session in
                HStack {
                    VStack(alignment: .leading, spacing: 4) { Text(session.label); Text(session.current ? "Это устройство" : session.lastSeen).font(.system(size: 11)).foregroundColor(Atelier.muted) }
                    Spacer()
                    if !session.current { Button("Завершить сеанс") { run { let _: OKResponse = try await model.api.request("/api/sessions/\(session.id)", method: "DELETE"); await load() } }.disabled(busy) }
                }
            }
            Divider()
            Text("Пароль и восстановление").font(.headline)
            SecureField("Текущий пароль", text: $currentPassword).textFieldStyle(.roundedBorder)
            SecureField("Новый пароль", text: $newPassword).textFieldStyle(.roundedBorder)
            Text("Смена пароля завершит другие сеансы и аннулирует старый код восстановления.").font(.system(size: 12)).foregroundColor(Atelier.muted)
            Button("Изменить пароль") { run {
                let response: SessionResponse = try await model.api.request("/api/account/password", method: "POST", body: ["current_password": currentPassword, "new_password": newPassword])
                model.api.csrf = response.csrfToken; try model.api.persistSession(); currentPassword = ""; newPassword = ""; notice = "Пароль изменён"; await load()
            } }.disabled(busy || currentPassword.isEmpty || newPassword.count < 8 || model.preview)
            Button("Создать новый код восстановления") { run {
                struct Response: Decodable { var recoveryCode: String }
                let response: Response = try await model.api.request("/api/account/recovery-code", method: "POST", body: ["current_password": currentPassword])
                recoveryCode = response.recoveryCode; currentPassword = ""
            } }.disabled(busy || currentPassword.isEmpty || model.preview)
            if let recoveryCode { Text("Сохраните код в надёжном месте. Старый код больше не действует.").font(.system(size: 12)); Text(recoveryCode).font(.system(size: 13, design: .monospaced)).textSelection(.enabled) }
            Divider()
            Button("Экспортировать данные аккаунта…") { export() }.disabled(busy || model.preview)
            DisclosureGroup("Удаление аккаунта") {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Сначала сохраните нужные данные. Введите текущий пароль выше и свой логин ниже.").font(.system(size: 12)).foregroundColor(Atelier.muted)
                    TextField("Логин для подтверждения", text: $deletionName).textFieldStyle(.roundedBorder)
                    Button("Удалить аккаунт…", role: .destructive) { confirmDeletion = true }.disabled(busy || model.preview || currentPassword.isEmpty || deletionName != model.user?.username)
                }.padding(.top, 10)
            }
        }
    }
    private func chooseAvatar() {
        let panel = NSOpenPanel(); panel.allowedContentTypes = [.jpeg, .png, .gif, .webP]; panel.canChooseDirectories = false
        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }
            run {
                let values = try url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
                guard (values.fileSize ?? Int.max) <= 4 * 1024 * 1024 else { throw ClientError.message("Аватар должен быть не больше 4 МБ.") }
                let data = try Data(contentsOf: url)
                let _: ProfileResponse = try await model.api.upload("/api/profile/avatar", method: "PUT", fields: [:], file: data, name: url.lastPathComponent, contentType: values.contentType?.preferredMIMEType ?? "image/png")
                await model.refreshChats(); notice = "Аватар обновлён"
            }
        }
    }
    private func export() {
        let panel = NSSavePanel(); panel.nameFieldStringValue = "ТАКТ-экспорт.json"
        panel.begin { response in if response == .OK, let url = panel.url { run { let data = try await model.api.data("/api/export", limit: 100 * 1024 * 1024); try data.write(to: url, options: .atomic); notice = "Экспорт сохранён" } } }
    }
    private func load() async {
        guard !model.preview else { return }
        do {
            let response: NotificationSettingsResponse = try await model.api.request("/api/notifications/settings"); quiet = response.settings
            struct Response: Decodable { var sessions: [DeviceSession] }
            let devices: Response = try await model.api.request("/api/sessions"); sessions = devices.sessions
        } catch { self.error = error.localizedDescription }
    }
    private func run(_ operation: @escaping () async throws -> Void) {
        guard !busy else { return }; busy = true; error = nil; notice = nil
        Task { defer { busy = false }; do { try await operation() } catch { self.error = error.localizedDescription } }
    }
}
