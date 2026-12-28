import UniformTypeIdentifiers
import SwiftUI
import AppKit
import TaktCore
import UserNotifications

enum SettingsPage:String,CaseIterable,Identifiable {
    case account, appearance, notifications, protection, privacy, devices, data, input, calls, trash, support, updates
    var id:Self { self }
    var name:String {
        switch self {
        case .account: return ui("Мой профиль")
        case .appearance: return ui("Оформление")
        case .notifications: return ui("Уведомления")
        case .protection: return ui("Вход и защита")
        case .privacy: return ui("Приватность")
        case .devices: return ui("Устройства")
        case .data: return ui("Данные и память")
        case .input: return ui("Язык и ввод")
        case .calls: return ui("Звонки")
        case .trash: return ui("Корзина")
        case .support: return ui("Поддержка")
        case .updates: return ui("О приложении")
        }
    }
    var hints:String {
        switch self {
        case .account: return ui("имя логин фото аватар состояние переключить выйти")
        case .appearance: return ui("цвет размер обои фон масштаб яркость тема светлая тёмная")
        case .notifications: return ui("звук тишина не беспокоить уведомления")
        case .protection: return ui("безопасность утечки пароль пин вход ключ код google 2fa passkey восстановление")
        case .privacy: return ui("экспорт приватные данные удалить аккаунт шифрование")
        case .devices: return ui("сеансы компьютеры сессии")
        case .data: return ui("кэш память видео качество")
        case .input: return ui("клавиатура перевод орфография грамотность")
        case .calls: return ui("микрофон голос камера входящие")
        case .trash: return ui("очистить восстановить диалоги")
        case .support: return ui("жалобы ошибка помощь отладка диагностика администрирование")
        case .updates: return ui("версия приложение обновления скачать")
        }
    }
    var symbol:String {
        switch self {
        case .account: return "person.crop.circle"
        case .appearance: return "paintpalette"
        case .notifications: return "bell"
        case .protection: return "lock.shield"
        case .privacy: return "hand.raised"
        case .devices: return "desktopcomputer"
        case .data: return "internaldrive"
        case .input: return "keyboard"
        case .calls: return "phone"
        case .trash: return "trash"
        case .support: return "lifepreserver"
        case .updates: return "info.circle"
        }
    }
}

struct PreferencesView:View {
    @EnvironmentObject var client:MacClient
    @EnvironmentObject var app:AppState
    @LocalState var page:SettingsPage
    @LocalState private var query = ""
    @FocusState private var focus:SettingsPage?
    private var choices:[SettingsPage] {
        SettingsPage.allCases.filter { query.trimmed.isEmpty || ($0.name+" "+$0.hints).localizedCaseInsensitiveContains(query.trimmed) }
    }
    var body:some View {
        HStack(spacing:0) {
            VStack(alignment:.leading,spacing:10) {
                HStack {
                    Portrait(row:client.account,size:36)
                    VStack(alignment:.leading) {
                        Text(verbatim:client.account.title).font(.headline).lineLimit(1)
                        Text("@"+client.account["username"].string).font(.caption).foregroundStyle(.secondary)
                    }
                }
                TextField("Поиск в настройках",text:$query).textFieldStyle(.roundedBorder)
                    .onSubmit { if let entry = choices.first { page = entry; focus = entry } }
                ScrollView {
                    VStack(spacing:3) {
                        ForEach(choices) { entry in
                            Button { page = entry } label: {
                                Label(entry.name,systemImage:entry.symbol)
                                    .font(.callout.weight(page == entry ? .semibold : .regular))
                                    .padding(.horizontal,10).frame(maxWidth:.infinity,minHeight:31,alignment:.leading)
                                    .background(page == entry ? client.palette.primary.opacity(0.16) : Color.clear,in:RoundedRectangle(cornerRadius:10))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain).focused($focus,equals:entry)
                                .onKeyPress(.downArrow) { move(1) }
                                .onKeyPress(.upArrow) { move(-1) }
                                .onKeyPress(.home) { move(-choices.count) }
                                .onKeyPress(.end) { move(choices.count) }
                        }
                    }.padding(4)
                }
            }.padding(13).frame(width:220).background(client.palette.panel)
            Divider()
            VStack(spacing:13) {
                HStack {
                    Text(page.name).font(.system(size:21,weight:.bold,design:.rounded))
                    Spacer()
                    Glyph("xmark",ui("Закрыть")) { client.panel = nil }.keyboardShortcut(.cancelAction)
                }
                ScrollView {
                    VStack(alignment:.leading,spacing:12) { section }
                        .padding(.trailing,7).padding(.bottom,10)
                        .frame(maxWidth:.infinity,alignment:.leading)
                }.id(page)
            }.padding(19).frame(minWidth:444,maxWidth:.infinity)
        }.frame(minWidth:686,idealWidth:798,maxWidth:976,minHeight:444,idealHeight:592,maxHeight:860)
            .task { try? await client.refreshSecurity() }
    }
    private func move(_ by:Int) -> KeyPress.Result {
        guard let start = choices.firstIndex(of:focus ?? page), !choices.isEmpty else { return .ignored }
        let entry = choices[min(choices.count-1,max(0,start+by))]
        focus = entry
        page = entry
        return .handled
    }
    @ViewBuilder private var section:some View {
        switch page {
        case .account: ProfileSettings()
        case .appearance: AppearanceSettings(settings:client.settings)
        case .notifications: NotificationSettings(settings:client.settings)
        case .protection: AccessSettings()
        case .privacy: PrivacySettings()
        case .devices: SessionSettings()
        case .data: DataSettings(settings:client.settings)
        case .input: InputSettings(settings:client.settings)
        case .calls: CallSettings(settings:client.settings)
        case .trash: TrashPanel()
        case .support: SupportSettings()
        case .updates: VersionSettings(updates:app.updates)
        }
    }
}

struct SettingAction:View {
    let title:String
    let symbol:String
    let hint:String
    let operation:()->Void
    init(_ title:String,_ symbol:String,_ hint:String = "",action:@escaping ()->Void) {
        self.title = title; self.symbol = symbol; self.hint = hint; self.operation = action
    }
    var body:some View {
        Button(action:operation) {
            HStack(spacing:10) {
                Image(systemName:symbol).font(.system(size:16)).frame(width:25)
                VStack(alignment:.leading,spacing:3) {
                    Text(title).fontWeight(.medium)
                    if !hint.isEmpty { Text(hint).font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.leading) }
                }
                Spacer()
                Image(systemName:"chevron.right").font(.caption).foregroundStyle(.secondary)
            }.frame(minHeight:30).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

private struct AppearanceSettings:View {
    @ObservedObject var settings:Preferences
    @EnvironmentObject var client:MacClient
    @LocalState private var custom = PersonalTheme()
    @LocalState private var creating = false
    var body:some View {
        let p = settings.palette
        VStack(alignment:.leading,spacing:7) {
            Text("Встретимся у маяка?").padding(.horizontal,11).padding(.vertical,7)
                .background(p.incoming.color,in:RoundedRectangle(cornerRadius:12)).foregroundStyle(p.incoming.ink)
            VStack(alignment:.leading,spacing:6) {
                Quote(sender:ui("Лена"),excerpt:ui("Встретимся у маяка?"),swatch:p.quote(true),compact:true)
                Text("Буду в шесть").foregroundStyle(p.outgoing.ink)
            }.padding(8).background(p.outgoing.color,in:RoundedRectangle(cornerRadius:13))
        }.font(.system(size:14*client.zoom)).padding(13)
            .frame(maxWidth:.infinity,alignment:.leading)
            .background(p.panel,in:RoundedRectangle(cornerRadius:16))
        ListPanel {
            Text("Тема").font(.headline)
            LazyVGrid(columns:[GridItem(.adaptive(minimum:104),spacing:7)],spacing:8) {
                ForEach(Preferences.themes,id:\.0) { option in
                    let sample = Palette.make(option.0,choice:"auto",custom:nil)
                    let active = settings.theme == option.0 && settings.chosen == nil
                    Button {
                        settings.customID = ""
                        settings.theme = option.0
                        settings.save("theme",client:client)
                    } label: {
                        VStack(alignment:.leading,spacing:4) {
                            HStack {
                                RoundedRectangle(cornerRadius:3).fill(sample.incoming.color).frame(width:27,height:8)
                                Spacer()
                                if active { Image(systemName:"checkmark.circle.fill").font(.caption) }
                            }
                            Capsule().fill(sample.outgoing.color).frame(width:45,height:8)
                            Text(option.1).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
                        }.foregroundStyle(sample.ink).padding(9).frame(maxWidth:.infinity,minHeight:67,alignment:.leading)
                            .background(sample.canvas,in:RoundedRectangle(cornerRadius:10))
                            .overlay(RoundedRectangle(cornerRadius:10).stroke(active ? p.primary : p.stroke,lineWidth:active ? 2 : 1))
                    }.buttonStyle(.plain)
                }
            }
            Toggle("Только на этом Mac",isOn:$settings.local)
                .onChange(of:settings.local) { _,here in if !here { settings.save("all",client:client) } }
        }
        ListPanel {
            Text("Свои сообщения").font(.headline)
            LazyVGrid(columns:[GridItem(.adaptive(minimum:40),spacing:6)],spacing:6) {
                ForEach(Preferences.colors,id:\.0) { option in
                    Button {
                        settings.customID = ""
                        settings.color = option.0
                        settings.save("message_color",client:client)
                    } label: {
                        Circle().fill(Pigment(option.1).color).frame(width:31,height:31)
                            .overlay { if settings.color == option.0 { Image(systemName:"checkmark").foregroundStyle(Pigment(option.1).ink) } }
                    }.buttonStyle(.plain).help(option.2).accessibilityLabel(option.2)
                }
            }
            HStack {
                Text("Размер текста")
                Slider(value:Binding(get:{ client.zoom },set:{ client.zoom = $0; settings.zoom = $0 }),in:0.85...2,step:0.05)
                Text("\(Int((client.zoom*100).rounded()))%").monospacedDigit()
                Button("Сбросить") { client.resize(0) }
            }
            Toggle("Уменьшить движение",isOn:$settings.reduceMotion)
        }
        wallpaper
        customPalette
    }
    @ViewBuilder private var wallpaper:some View {
        ListPanel {
            Text("Фон диалогов").font(.headline)
            HStack {
                Button("Выбрать фото…") {
                    let sheet = NSOpenPanel()
                    sheet.allowedContentTypes = [.png,.jpeg,.heic,.webP]
                    sheet.canChooseDirectories = false
                    if sheet.runModal() == .OK, let file = sheet.url {
                        client.perform {
                            let data = try await Visuals.data(file,maximum:16*1024*1024)
                            guard Visuals.image(data,limit:512) != nil else { throw ServiceError(ui("Файл не открывается")) }
                            try await client.vault.write(data,to:"wallpaper")
                            settings.imageRevision += 1
                            settings.ownWallpaper = true
                        }
                    }
                }
                if settings.ownWallpaper {
                    Button("Вернуть фон темы") {
                        settings.ownWallpaper = false
                        client.perform { try await client.vault.write(nil,to:"wallpaper") }
                    }
                }
            }
            if settings.ownWallpaper || ["kda-firestar","cosmos","aestryon"].contains(settings.theme) {
                HStack { Text("Затемнение"); Slider(value:$settings.dim,in:0...0.85) }
            }
            if !settings.ownWallpaper && ["kda-firestar","aestryon"].contains(settings.theme) {
                Toggle("Менять фон каждые пять минут",isOn:$settings.rotation)
                HStack {
                    Glyph("chevron.left",ui("Предыдущий фон")) { changeImage(-1) }
                    Glyph("chevron.right",ui("Следующий фон")) { changeImage(1) }
                    if settings.theme == "aestryon" {
                        if let url = LinkPolicy.external(client.artInfo["source_page"].string) { Link("Источник",destination:url) }
                        let download = client.artInfo["download"].string
                        if download.hasPrefix("/api/appearance/aestryon/original/") {
                            let name = MediaSaveRequest.wallpaperName(client.artInfo["original"].string)
                            DownloadButton(file:["name":.text(name)],path:download)
                        }
                    } else {
                        Text("\(settings.wallpaper+1)/\(Preferences.wallpapers.count)").monospacedDigit()
                    }
                }
            }
        }
    }
    private func changeImage(_ delta:Int) {
        if settings.theme == "aestryon" {
            let count = max(1,min(8,client.artInfo["slots"].int))
            settings.artSlot = (settings.artSlot+delta+count)%count
        } else {
            let count = Preferences.wallpapers.count
            settings.wallpaper = (settings.wallpaper+delta+count)%count
        }
    }
    @ViewBuilder private var customPalette:some View {
        ListPanel {
            Text("Мои темы на этом Mac").font(.headline)
            ForEach(settings.customThemes) { theme in
                HStack {
                    Button { settings.customID = theme.id.uuidString } label: {
                        Label(theme.name,systemImage:settings.customID == theme.id.uuidString ? "checkmark.circle.fill" : "circle")
                    }.buttonStyle(.plain)
                    Spacer()
                    Glyph("pencil",ui("Изменить")) { custom = theme; creating = true }
                    Glyph("trash",ui("Удалить")) {
                        client.confirm(ui("Удалить тему?"),detail:theme.name,button:ui("Удалить")) {
                            settings.customThemes.removeAll { $0.id == theme.id }
                            if settings.customID == theme.id.uuidString { settings.customID = "" }
                        }
                    }
                }
            }
            if creating {
                TextField("Название темы",text:$custom.name)
                HStack {
                    swatch(ui("Фон"),$custom.base)
                    swatch(ui("Акцент"),$custom.accent)
                }
                HStack {
                    swatch(ui("Входящие"),$custom.incoming)
                    swatch(ui("Исходящие"),$custom.outgoing)
                }
                HStack {
                    Button("Отмена") { creating = false }
                    Button("Сохранить") {
                        settings.customThemes.removeAll { $0.id == custom.id }
                        settings.customThemes.append(custom)
                        settings.customID = custom.id.uuidString
                        creating = false
                    }.disabled(custom.name.trimmed.isEmpty).buttonStyle(.borderedProminent)
                }
            } else { Button("Создать тему") { custom = PersonalTheme(); creating = true } }
        }
    }
    private func swatch(_ name:String,_ value:Binding<Pigment>) -> some View {
        ColorPicker(name,selection:Binding(get:{ value.wrappedValue.color },set:{ value.wrappedValue = Pigment(color:$0) }),supportsOpacity:false)
    }
}

private struct InputSettings:View {
    @AppStorage(InterfaceLanguage.key) private var language = "ru"
    @ObservedObject var settings:Preferences
    var body:some View {
        ListPanel {
            Picker("Язык",selection:$language) {
                Text(verbatim:"Русский").tag("ru")
                Text("English").tag("en")
            }
            Toggle("Отправлять по Return",isOn:$settings.sendOnReturn)
            Text("⌘ Return всегда отправляет сообщение. Shift Return добавляет строку.").font(.caption).foregroundStyle(.secondary)
            Toggle("Проверять орфографию",isOn:$settings.spelling)
            Toggle("Распознавать голосовые на этом Mac",isOn:$settings.transcribe)
            Text("Если доступна локальная модель, текст отправляется вместе с аудио. Облачное распознавание не используется.").font(.caption)
        }
    }
}

private struct DataSettings:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var settings:Preferences
    @LocalState private var bytes:Int?
    @LocalState private var detail = ""
    var body:some View {
        ListPanel {
            Text("Кэш на этом Mac").font(.headline)
            if let bytes { Text(ByteCountFormatter.string(fromByteCount:Int64(bytes),countStyle:.file)).font(.title2.monospacedDigit()) }
            if !detail.isEmpty { Text(detail).font(.callout) }
            Button("Очистить кэш") {
                client.confirm(ui("Очистить кэш?"),detail:ui("Черновики, очередь, сообщения и сохранённые файлы останутся."),button:ui("Очистить")) {
                    client.perform {
                        try await client.media.flush()
                        bytes = try await client.vault.mediaSize()
                        detail = ui("Кэш очищен")
                    }
                }
            }.disabled(bytes == nil || bytes == 0)
            DisclosureGroup("Ограничение и содержимое") {
                Picker("Лимит",selection:$settings.storageLimit) {
                    ForEach([0,128,256,512,1024,2048],id:\.self) { mb in Text(mb == 0 ? ui("Выключен") : ui("%@ МБ", mb)).tag(mb) }
                }
                Text("Фотографии, аватары, видео и голосовые. Файлы кэша зашифрованы для этого аккаунта.").font(.caption)
            }
        }.task(id:settings.storageLimit) {
            do { bytes = try await client.media.limit(settings.storageLimit*1024*1024) }
            catch { client.handle(error) }
        }
        ListPanel {
            Picker("Видео",selection:$settings.videoQuality) {
                Text("Авто").tag("auto")
                Text("Оригинал").tag("original")
                Text("До 720p").tag("hd")
                Text("До 480p").tag("low")
            }
        }
    }
}

private struct VersionSettings:View {
    @ObservedObject var updates:UpdateCenter
    var body:some View {
        ListPanel {
            HStack {
                TaktMark().frame(width:56,height:56)
                VStack(alignment:.leading) {
                    Text("Такт для macOS").font(.headline)
                    Text(verbatim:Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "SwiftUI")
                }
            }
            if updates.configured {
                Toggle("Проверять автоматически",isOn:Binding(get:{ updates.automatic },set:{ updates.automatic = $0 }))
                Button("Проверить обновления…") { updates.check() }
            } else {
                Text("Локальная сборка. Откройте новый пакет на этом Mac, чтобы обновить приложение.").font(.callout)
            }
            Link("Скачать Такт для других устройств",destination:URL(string:"https://auth.aestryon.com/downloads")!)
        }
    }
}
