import SwiftUI
import AppKit
import TaktCore

private enum MethodChange:String {
    case password, recovery, delete
    case setupOTP = "otp-start", confirmOTP = "otp-confirm", removeOTP = "otp-off"
    case connectGoogle = "google-link", disconnectGoogle = "google-off"
    case createKey = "key-start", removeKey = "key-off"
    case enable = "check-password", extra = "enable-xon", removeExtra = "disable-xon"
    var title:String {
        switch self {
        case .password: return ui("Смена пароля")
        case .recovery: return ui("Новый код восстановления")
        case .delete: return ui("Удаление аккаунта")
        case .setupOTP,.confirmOTP: return ui("Подключение аутентификатора")
        case .removeOTP: return ui("Отключение второго фактора")
        case .connectGoogle: return ui("Подключение Google")
        case .disconnectGoogle: return ui("Отключение Google")
        case .createKey: return ui("Создание ключа доступа")
        case .removeKey: return ui("Удаление ключа доступа")
        case .enable: return ui("Включение проверки пароля")
        case .extra: return ui("Подключение XposedOrNot")
        case .removeExtra: return ui("Отключение XposedOrNot")
        }
    }
}

struct AccessSettings:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var method:MethodChange?
    @LocalState private var checking = false
    @LocalState private var waitUntil = Date.distantPast
    @LocalState private var detail = ""
    private var info:Value { client.latestSecurity }
    private var watch:Value { info["password_monitor"] }
    private var extra:Value { watch["xon"] }
    var body:some View {
        if let method {
            MethodForm(operation:method) { self.method = nil }.id(method.rawValue)
        } else if !info.present {
            Button("Обновить данные о защите") { client.perform { try await client.refreshSecurity() } }
        } else {
            ListPanel {
                Text("Способы входа").font(.headline)
                SettingAction(ui("Пароль Такта"),"key",ui("Смена пароля завершит остальные сеансы")) { method = .password }
                if info["google_available"].flag || info["google_linked"].flag {
                    let linked = info["google_linked"].flag
                    SettingAction("Google","globe",linked ? ui("Подключён") : ui("Подключить")) { method = linked ? .disconnectGoogle : .connectGoogle }
                }
                if info["has_passkey"].flag || !info["passkey_origin"].string.isEmpty {
                    let active = info["has_passkey"].flag, available = Passkey.available(info["passkey_origin"].string)
                    SettingAction(ui("Ключ доступа"),"person.badge.key",active ? ui("Подключён") : available ? ui("Подключить") : ui("Нужна сборка с правом на домен авторизации")) {
                        method = active ? .removeKey : .createKey
                    }.disabled(!active && !available)
                }
            }
            ListPanel {
                Text("Дополнительная защита").font(.headline)
                let otp = info["two_factor"].flag
                SettingAction(ui("Аутентификатор"),"lock.shield",otp ? ui("Подключён") : ui("Включить второй фактор")) { method = otp ? .removeOTP : .setupOTP }
                SettingAction(ui("Код восстановления"),"lifepreserver",info["recovery_ready"].flag ? ui("Создан. Можно выпустить новый.") : ui("Создать и сохранить отдельно")) { method = .recovery }
                Toggle("Оповещения о новых входах",isOn:Binding(get:{ info["login_alerts"].flag },set:{ value in
                    client.perform {
                        _ = try await client.api.identity("alerts",fields:["enabled":.bool(value)])
                        try await client.refreshSecurity()
                    }
                }))
            }
            ListPanel {
                HStack {
                    Text("Проверка утечек").font(.headline)
                    Spacer()
                    if checking { ProgressView().controlSize(.small) }
                    else { manualAction }
                }
                if info["password_leaked"].flag || extra["possible"].flag || !watch["common"].items.isEmpty {
                    Label(info["password_leaked"].flag ? ui("Пароль встречался в утечках. Смените его.") :
                            extra["possible"].flag ? ui("Возможное совпадение. Лучше сменить пароль.") : ui("Слишком распространённый пароль."),
                          systemImage:"exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Button("Сменить пароль") { method = .password }
                }
                if watch["status"].string == "disabled" {
                    Text("Проверка отключена на сервере.").foregroundStyle(.secondary)
                } else if watch["status"].string == "needs_password" {
                    Text("Для регулярной проверки один раз подтвердите текущий пароль.").font(.callout)
                } else {
                    let status = watch["status"].string
                    dataLine("Pwned Passwords",info["password_leaked"].flag ? ui("Есть совпадение") :
                        status == "active" ? ui("Совпадений нет") : status == "pending" ? ui("Ожидаем результат") : ui("Нет ответа"))
                    dataLine(ui("Часто используемые пароли"),!watch["common"].present ? ui("Нет данных") :
                             watch["common"].items.isEmpty ? ui("Совпадений нет") : ui("Есть совпадение"))
                    dataLine("XposedOrNot",!extra["enabled"].flag ? ui("По желанию") : extra["unavailable"].flag ?
                             ui("Нет ответа") : extra["possible"].flag ? ui("Возможное совпадение") :
                                extra["checked_at"].present ? ui("Совпадений нет") : ui("Ожидаем результат"))
                    let date = watch["checked_at"].int
                    Text("Каждые 6 ч" + (date > 0 ? " · " + Date(timeIntervalSince1970:Double(date)).formatted() : ""))
                        .font(.caption).foregroundStyle(.secondary)
                    if extra["enabled"].flag && extra["checked_at"].int > 0 {
                        Text("XposedOrNot · "+Date(timeIntervalSince1970:Double(extra["checked_at"].int)).formatted())
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Button(extra["enabled"].flag ? ui("Отключить XposedOrNot") : ui("Подключить XposedOrNot")) {
                        method = extra["enabled"].flag ? .removeExtra : .extra
                    }
                }
                if !detail.isEmpty { Text(detail).font(.caption) }
                Text("Источники охватывают разные утечки. Если другой менеджер паролей сообщил об утечке, смените пароль везде, где его использовали.").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
    private func dataLine(_ source:String,_ value:String) -> some View {
        HStack { Text(source); Spacer(); Text(value).foregroundStyle(.secondary) }.font(.callout)
    }
    @ViewBuilder private var manualAction:some View {
        if watch["status"].string == "needs_password" {
            Button("Включить") { method = .enable }
        } else if watch["status"].string != "disabled" {
            TimelineView(.periodic(from:.now,by:1)) { tick in
                let left = max(0,Int(ceil(waitUntil.timeIntervalSince(tick.date))))
                Button(left > 0 ? ui("Через %@ с", left) : ui("Проверить сейчас")) { requestCheck() }
                    .disabled(left > 0 || checking)
            }
        }
    }
    private func requestCheck() {
        guard waitUntil <= Date.now, !checking else { return }
        checking = true
        detail = ""
        client.perform {
            defer { checking = false }
            do {
                _ = try await client.api.identity("check-password-now")
                waitUntil = .now.addingTimeInterval(60)
                try await client.refreshSecurity()
            } catch let error as ServiceError where error.status == 429 {
                waitUntil = .now.addingTimeInterval(Double(max(1,error.retryAfter > 0 ? error.retryAfter : 60)))
            } catch let error as ServiceError where error.code == "PASSWORD_MONITOR_REQUIRED" {
                method = .enable
            } catch {
                detail = ui("Проверка не завершена. Показан прошлый результат.")
                if (error as? ServiceError)?.status == 401 { client.handle(error) }
            }
        }
    }
}

private struct MethodForm:View {
    @EnvironmentObject var client:MacClient
    @LocalState var operation:MethodChange
    let done:()->Void
    @LocalState private var old = ""
    @LocalState private var new = ""
    @LocalState private var verify = ""
    @LocalState private var confirmation = ""
    @LocalState private var otp = ""
    @LocalState private var consent = false
    @LocalState private var issue = ""
    @LocalState private var risk = false
    @LocalState private var accept = false
    @LocalState private var busy = false
    @LocalState private var recovery = ""
    @LocalState private var ticket:Value = .none
    @LocalState private var task:Task<Void,Never>?
    @Environment(\.scenePhase) private var scenePhase
    private var twoFactor:Bool { client.latestSecurity["two_factor"].flag || operation == .confirmOTP }
    private var ready:Bool {
        if busy || old.isEmpty || (twoFactor && otp.count != 6) { return false }
        switch operation {
        case .password: return (8...1024).contains(new.unicodeScalars.count) && new == verify && new != old && (!risk || accept)
        case .delete: return confirmation == client.account["username"].string && !confirmation.isEmpty
        case .extra: return consent
        default: return true
        }
    }
    var body:some View {
        ListPanel {
            Text(operation.title).font(.headline)
            if !recovery.isEmpty {
                Text("Сохраните код отдельно. Он показывается один раз.")
                if scenePhase == .active {
                    Text(verbatim:recovery).font(.system(.body,design:.monospaced)).textSelection(.enabled).privacySensitive()
                }
                Button("Я сохранил код") { recovery = ""; done() }
            } else {
                details
                if operation != .confirmOTP {
                    SecureField("Текущий пароль",text:$old).textContentType(.password)
                }
                if twoFactor {
                    SecureField("6 цифр из аутентификатора",text:$otp)
                        .onChange(of:otp) { _,value in otp = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6)) }
                }
                if !issue.isEmpty { Text(issue).foregroundStyle(.orange).font(.callout) }
                if risk { Toggle("Понимаю риск и всё равно хочу использовать этот пароль",isOn:$accept) }
                HStack {
                    Button("Отмена") { cancel(); done() }.disabled(busy && operation == .delete)
                    Spacer()
                    if busy { ProgressView().controlSize(.small) }
                    Button(operation == .delete ? ui("Удалить аккаунт") : ui("Продолжить"),role:operation == .delete ? .destructive : nil) {
                        if operation == .delete {
                            client.confirm(ui("Окончательно удалить аккаунт?"),detail:ui("Действие необратимо."),button:ui("Удалить")) { submit() }
                        } else { submit() }
                    }.disabled(!ready).buttonStyle(.borderedProminent)
                }
            }
        }.privacySensitive().onDisappear { cancel() }
    }
    @ViewBuilder private var details:some View {
        switch operation {
        case .password:
            Text("Выйдут другие устройства, старый код восстановления перестанет действовать.").font(.callout)
            SecureField("Новый пароль",text:$new).textContentType(.newPassword)
                .onChange(of:new) { _,_ in risk = false; accept = false; issue = "" }
            SecureField("Ещё раз",text:$verify).textContentType(.newPassword)
        case .recovery:
            Text("Прежний код восстановления перестанет действовать.").font(.callout)
        case .delete:
            Text("Выйдут все устройства. Ваш профиль будет удалён. Сведения в переписке могут сохраниться у других участников.")
            Text("После подтверждения сервером с этого Mac удалятся настройки, черновики, очередь и кэш этого профиля. Экспортированные файлы сохранятся.").font(.callout)
            #if PRIVATE_REVIEW
            Text("Отдельное хранилище приватных чатов сохранится.").font(.callout)
            #endif
            TextField(ui("Для подтверждения введите %@", client.account["username"].string),text:$confirmation)
        case .extra:
            Text("Такт отправляет XposedOrNot короткий префикс хеша. Сам пароль и логин туда не передаются. Совпадения возможны и для других паролей.").font(.callout)
            Toggle("Согласен на регулярную проверку через XposedOrNot",isOn:$consent)
        case .confirmOTP:
            Text("Отсканируйте код в приложении-аутентификаторе и введите число в течение пяти минут.")
            if scenePhase == .active {
                if let bytes = Data(base64Encoded:ticket["qr"].string), let image = NSImage(data:bytes) {
                    Image(nsImage:image).resizable().interpolation(.none).scaledToFit().frame(width:210,height:210)
                }
                Text(verbatim:ticket["secret"].string).font(.system(.callout,design:.monospaced)).textSelection(.enabled)
            }
        case .enable: Text("Подтвердите пароль, чтобы включить проверку каждые шесть часов.").font(.callout)
        default: EmptyView()
        }
    }
    private func cancel() {
        // Once submitted, an irreversible server action cannot be cancelled
        // by simply closing the sheet. Finish processing its acknowledgement.
        if operation != .delete || !busy { task?.cancel() }
        task = nil
        old = ""; new = ""; verify = ""; confirmation = ""; recovery = ""; otp = ""; ticket = .none
    }
    private func submit() {
        guard ready else { return }
        issue = ""
        busy = true
        let mode = operation
        let runtime = client.generation
        task = Task { @MainActor in
            defer { busy = false }
            guard !Task.isCancelled, runtime == client.generation else { return }
            do {
                var fields:Value = ["current_password":.text(old),"otp":.text(otp)]
                switch mode {
                case .password:
                    fields["new_password"] = .text(new)
                    if risk && accept { fields["accept_risk"] = true }
                    try await client.api.send("account/password",.post,fields)
                case .delete:
                    fields["confirmation"] = .text(confirmation)
                    let app = client.coordinator
                    let removal = try await client.api.deleteProfile(account:client.account,credentials:fields)
                    client.finish(revoked:false)
                    if let removal {
                        client.settings.retire(removal)
                        let completed = await client.vault.retire(removal)
                        if !completed, app?.client == nil {
                            app?.launchNotice = ui("Аккаунт удалён. Не удалось полностью очистить данные этого профиля на Mac.")
                        }
                    } else if app?.client == nil {
                        app?.launchNotice = ui("Сервер не подтвердил удаление. Локальные данные сохранены.")
                    }
                    return
                case .recovery:
                    let data = try await client.api.send("account/recovery-code",.post,fields)
                    if Task.isCancelled { return }
                    recovery = data["recovery_code"].string
                    old = ""
                    otp = ""
                    try? await client.refreshSecurity()
                    return
                case .setupOTP:
                    ticket = try await client.api.identity(mode.rawValue,fields:fields)
                    otp = ""
                    operation = .confirmOTP
                    return
                case .confirmOTP:
                    fields["ticket"] = ticket["ticket"]
                    _ = try await client.api.identity(mode.rawValue,fields:fields)
                case .connectGoogle:
                    let grant = try await GoogleLogin().start(client.api,mode:"link")
                    try Task.checkCancellation()
                    guard runtime == client.generation else { return }
                    _ = try await client.api.identity(mode.rawValue,fields:fields.updated(grant))
                case .createKey:
                    let data = try await client.api.identity(mode.rawValue,fields:fields)
                    let attestation = try await Passkey().credential(data["options"],registration:true,origin:client.latestSecurity["passkey_origin"].string)
                    try Task.checkCancellation()
                    guard runtime == client.generation else { return }
                    fields = fields.updated(["credential":attestation,"ticket":data["ticket"]])
                    _ = try await client.api.identity("key-confirm",fields:fields)
                case .extra:
                    fields["consent"] = .bool(consent)
                    _ = try await client.api.identity(mode.rawValue,fields:fields)
                default:
                    _ = try await client.api.identity(mode.rawValue,fields:fields)
                }
                guard !Task.isCancelled, runtime == client.generation else { return }
                try await client.refreshSecurity()
                client.show(ui("Настройки защиты обновлены"))
                done()
            } catch let problem as ServiceError {
                guard !Task.isCancelled, runtime == client.generation else { return }
                if ["PASSWORD_LEAKED","PASSWORD_COMMON"].contains(problem.code) { risk = true; accept = false }
                if problem.status == 401 { client.handle(problem) }
                issue = problem.detail
                otp = ""
            } catch { if !Task.isCancelled, runtime == client.generation { issue = error.localizedDescription } }
        }
    }
}

struct PrivacySettings:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var deleting = false
    @LocalState private var exporting = false
    var body:some View {
        if deleting { MethodForm(operation:.delete) { deleting = false } }
        else {
            ListPanel {
                SettingAction(ui("Экспорт данных"),"square.and.arrow.up",ui("Личная копия в JSON, включая сообщения. Храните её в безопасном месте.")) {
                    exporting = true
                    client.perform {
                        defer { exporting = false }
                        let bytes = try await client.api.bytes("export")
                        client.exportFile(name:"Takt-\(client.account.id).json",data:bytes)
                    }
                }.disabled(exporting)
                if client.latestSecurity["admin"].flag {
                    SettingAction(ui("Админ-консоль"),"chart.bar.xaxis",ui("Статистика, обращения, регистрации и журнал")) { client.panel = .admin }
                }
                SettingAction(ui("Мои жалобы"),"flag") { client.panel = .reports(false) }
                if client.latestSecurity["service_moderator"].flag {
                    SettingAction(ui("Модерация"),"checkmark.shield") { client.panel = .reports(true) }
                }
                #if PRIVATE_REVIEW
                SettingAction(ui("Приватные чаты"),"lock.fill",ui("Изолированная тестовая среда")) { client.panel = .privateRooms }
                #endif
            }
            ListPanel {
                Text("Обычные переписки хранятся на сервере Такта. На этом Mac локальные черновики и загруженный кэш зашифрованы с ключом из Связки ключей.")
                    .font(.callout)
                Button("Удалить аккаунт…",role:.destructive) { deleting = true }
            }
        }
    }
}
