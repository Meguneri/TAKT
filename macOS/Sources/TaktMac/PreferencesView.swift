import UniformTypeIdentifiers
import SwiftUI
import AppKit
import ImageIO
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

private enum SettingsGroup:CaseIterable,Identifiable {
    case account, app, system
    var id:Self { self }
    var title:String {
        switch self {
        case .account: return ui("Аккаунт")
        case .app: return ui("Приложение")
        case .system: return ui("Система")
        }
    }
    var pages:[SettingsPage] {
        switch self {
        case .account: return [.account,.protection,.devices,.privacy]
        case .app: return [.appearance,.notifications,.calls,.trash]
        case .system: return [.data,.input,.support,.updates]
        }
    }
}

// Keep the native Button focus ring and keyboard activation. Use one treatment
// for selection and pointer feedback in both columns of the sheet.
private struct SettingsButton:ButtonStyle {
    let palette:Palette
    var selected = false
    var bordered = false
    @LocalState private var hovered = false
    @Environment(\.isEnabled) private var enabled
    init(palette:Palette,selected:Bool = false,bordered:Bool = false) {
        self.palette = palette
        self.selected = selected
        self.bordered = bordered
    }
    func makeBody(configuration:Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius:11)
        let emphasis = selected || (enabled && hovered)
        let fill:Double = configuration.isPressed ? 0.24 : selected ? 0.15 : emphasis ? 0.08 : 0
        let border = emphasis ? palette.primary.opacity(0.54) : palette.outline
        return configuration.label
            .background(palette.primary.opacity(fill),in:shape)
            .background(palette.ink.opacity(bordered ? 0.05 : 0),in:shape)
            .overlay(shape.strokeBorder(bordered ? border : Color.clear))
            .opacity(enabled ? 1 : 0.52)
            .contentShape(shape)
            .onHover { hovered = $0 }
    }
}

struct PreferencesView:View {
    @EnvironmentObject var client:MacClient
    @EnvironmentObject var app:AppState
    @LocalState var page:SettingsPage
    @LocalState private var query = ""
    @FocusState private var focus:SettingsPage?
    @FocusState private var searching:Bool
    private var palette:Palette { client.palette }
    private var choices:[SettingsPage] {
        let term = query.trimmed
        return SettingsGroup.allCases.flatMap { group in
            group.pages.filter { entry in
                let contents = [group.title,entry.name,entry.hints,navTitle(entry)].joined(separator:" ")
                return term.isEmpty || contents.localizedCaseInsensitiveContains(term)
            }
        }
    }
    private func navTitle(_ entry:SettingsPage) -> String {
        switch entry {
        case .account: return client.account.title.isEmpty ? entry.name : client.account.title
        case .devices: return ui("Активные сеансы")
        default: return entry.name
        }
    }
    var body:some View {
        let available = NSScreen.main?.visibleFrame.size ?? CGSize(width:1024,height:768)
        let width = min(960,max(686,available.width-60))
        let height = min(740,max(444,available.height-84))
        GeometryReader { bounds in
            let side = max(222,min(298,bounds.size.width * 0.31))
            HStack(spacing:0) {
                sidebar.frame(width:side)
                palette.outline.frame(width:1).accessibilityHidden(true)
                details.padding(.horizontal,side >= 275 ? 30 : 19)
            }.background(palette.panel)
        }.frame(minWidth:686,idealWidth:width,maxWidth:976,minHeight:444,idealHeight:height,maxHeight:860)
            .foregroundStyle(palette.ink)
            .task { try? await client.refreshSecurity() }
    }
    private var sidebar:some View {
        let results = choices
        return VStack(alignment:.leading,spacing:15) {
            Text("Настройки").font(.takt(size:22,weight:.bold))
                .padding(.leading,8).accessibilityAddTraits(.isHeader)
            search
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment:.leading,spacing:10) {
                        if results.isEmpty {
                            Text("Ничего не найдено").font(.takt(size:13))
                                .foregroundStyle(palette.muted).padding(10)
                        }
                        ForEach(SettingsGroup.allCases) { group in
                            let entries = group.pages.filter { results.contains($0) }
                            if !entries.isEmpty { navigationGroup(group,entries:entries) }
                        }
                    }.padding(.vertical,5).frame(maxWidth:.infinity,alignment:.leading)
                }
                .onAppear { proxy.scrollTo(page) }
                .onChange(of:page) { _,entry in proxy.scrollTo(entry) }
                .onChange(of:query) { _,_ in
                    if let first = choices.first { proxy.scrollTo(query.trimmed.isEmpty ? page : first) }
                }
            }
        }
        .padding(.horizontal,16).padding(.top,28).padding(.bottom,10)
        .background(palette.primary.opacity(palette.base.light ? 0.035 : 0.045))
    }
    private var search:some View {
        let shape = RoundedRectangle(cornerRadius:11)
        return HStack(spacing:6) {
            TextField("Поиск в настройках",text:$query)
                .textFieldStyle(.plain).font(.takt(size:13)).focused($searching)
                .onSubmit { if let entry = choices.first { page = entry; focus = entry } }
                .onKeyPress(.downArrow) {
                    guard let entry = choices.first else { return .ignored }
                    page = entry
                    focus = entry
                    return .handled
                }
            if !query.isEmpty {
                Button { query = ""; searching = true } label: {
                    Image(systemName:"xmark.circle.fill").font(.system(size:14))
                        .foregroundStyle(palette.muted).frame(width:20,height:24)
                }.buttonStyle(.plain).accessibilityLabel(ui("Очистить"))
            }
        }.padding(.horizontal,12).frame(minHeight:39)
            .background(palette.ink.opacity(0.04),in:shape)
            .overlay(shape.strokeBorder(searching ? palette.primary : palette.outline))
    }
    private func navigationGroup(_ group:SettingsGroup,entries:[SettingsPage]) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text(group.title).font(.takt(size:12)).foregroundStyle(palette.muted)
                .padding(.horizontal,12).accessibilityAddTraits(.isHeader)
            ForEach(entries) { entry in
                Button { page = entry } label: { navigationLabel(entry) }
                    .buttonStyle(SettingsButton(palette:palette,selected:page == entry))
                    .accessibilityAddTraits(page == entry ? .isSelected : [])
                    .focused($focus,equals:entry)
                    .onKeyPress(.downArrow) { move(1) }
                    .onKeyPress(.upArrow) { move(-1) }
                    .onKeyPress(.home) { move(-choices.count) }
                    .onKeyPress(.end) { move(choices.count) }
                    .id(entry)
            }
        }
    }
    private func navigationLabel(_ entry:SettingsPage) -> some View {
        HStack(spacing:10) {
            if entry == .account {
                Portrait(row:client.account,size:26)
                VStack(alignment:.leading,spacing:3) {
                    Text(verbatim:navTitle(entry)).font(.takt(size:14,weight:.bold))
                    if !client.account["username"].string.isEmpty {
                        Text(verbatim:"@"+client.account["username"].string)
                            .font(.takt(size:12)).foregroundStyle(palette.muted)
                    }
                }.lineLimit(1).accessibilityElement(children:.combine).accessibilityHint(entry.name)
            } else {
                Image(systemName:entry.symbol).font(.system(size:15,weight:.medium))
                    .foregroundStyle(palette.primary).frame(width:18).accessibilityHidden(true)
                Text(navTitle(entry)).font(.takt(size:14,weight:page == entry ? .semibold : .regular))
                    .lineLimit(2).multilineTextAlignment(.leading)
                if entry == .devices && client.state["session_count"].int > 0 {
                    Spacer(minLength:0)
                    Text(verbatim:String(client.state["session_count"].int)).font(.takt(size:12))
                        .foregroundStyle(palette.muted)
                }
            }
        }.padding(.horizontal,12)
            .frame(maxWidth:.infinity,minHeight:entry == .account ? 51 : 37,alignment:.leading)
    }
    private var details:some View {
        VStack(alignment:.leading,spacing:22) {
            HStack(alignment:.top) {
                VStack(alignment:.leading,spacing:1) {
                    Text(ui("Такт").uppercased()).font(.takt(size:14,weight:.semibold))
                        .foregroundStyle(palette.muted).accessibilityHidden(true)
                    Text(page.name).font(.takt(size:21,weight:.bold)).accessibilityAddTraits(.isHeader)
                }
                Spacer()
                Glyph("xmark",ui("Закрыть")) { client.panel = nil }
                    .foregroundStyle(palette.muted)
                    .background(palette.ink.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
                    .keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment:.leading,spacing:14) { section }
                    .font(.takt(size:14)).padding(.vertical,4)
                    .padding(.trailing,8).padding(.bottom,16)
                    .frame(maxWidth:.infinity,alignment:.leading)
            }.id(page)
        }.padding(.top,22).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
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

private extension Text {
    func settingsHeading() -> some View {
        font(.takt(size:14,weight:.bold)).accessibilityAddTraits(.isHeader)
    }
}

struct SettingAction:View {
    @EnvironmentObject private var client:MacClient
    let title:String
    let symbol:String
    let hint:String
    let operation:()->Void
    init(_ title:String,_ symbol:String,_ hint:String = "",action:@escaping ()->Void) {
        self.title = title; self.symbol = symbol; self.hint = hint; self.operation = action
    }
    var body:some View {
        let palette = client.palette
        Button(action:operation) {
            HStack(spacing:11) {
                Image(systemName:symbol).font(.system(size:15,weight:.medium))
                    .foregroundStyle(palette.primary).frame(width:31,height:31)
                    .background(palette.primary.opacity(0.09),in:RoundedRectangle(cornerRadius:10))
                    .accessibilityHidden(true)
                VStack(alignment:.leading,spacing:3) {
                    Text(title).font(.takt(size:14,weight:.semibold))
                    if !hint.isEmpty {
                        Text(hint).font(.takt(size:12)).foregroundStyle(palette.muted)
                            .fixedSize(horizontal:false,vertical:true)
                    }
                }.multilineTextAlignment(.leading)
                Spacer(minLength:4)
                Image(systemName:"chevron.right").font(.system(size:11,weight:.semibold))
                    .foregroundStyle(palette.muted).accessibilityHidden(true)
            }.padding(.horizontal,6).padding(.vertical,5).frame(minHeight:43)
        }.buttonStyle(SettingsButton(palette:palette))
    }
}

// Only packaged wallpapers are shared between accounts. Aestryon thumbnails
// come from the active frame or this account's encrypted media cache.
private actor ThemeThumbnails {
    static let shared = ThemeThumbnails()
    private var icons:[String:CGImage] = [:]
    private var lastPreview:(key:String,image:CGImage)?
    func image(named name:String,size:Int) -> CGImage? {
        let key = "\(size)-\(name)"
        if let saved = icons[key] { return saved }
        if lastPreview?.key == key { return lastPreview?.image }
        guard !name.contains("/"),let url = Bundle.main.url(forResource:name,withExtension:nil),
              let source = CGImageSourceCreateWithURL(url as CFURL,nil),
              let result = thumbnail(source,size:size) else { return nil }
        if size <= 88 { icons[key] = result } else { lastPreview = (key,result) }
        return result
    }
    func image(bytes:Data,size:Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(bytes as CFData,nil) else { return nil }
        return thumbnail(source,size:size)
    }
    private func thumbnail(_ source:CGImageSource,size:Int) -> CGImage? {
        let options:[CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
            kCGImageSourceCreateThumbnailWithTransform:true,kCGImageSourceThumbnailMaxPixelSize:size,
            kCGImageSourceShouldCacheImmediately:true]
        return CGImageSourceCreateThumbnailAtIndex(source,0,options as CFDictionary)
    }
}

private struct ThemePicture:View {
    @EnvironmentObject var client:MacClient
    @ObservedObject var settings:Preferences
    let key:String
    let miniature:Bool
    @LocalState private var photo:NSImage?
    @LocalState private var loaded = ""
    private var source:String {
        if !miniature && settings.ownWallpaper { return "wallpaper" }
        switch key {
        case "aurora": return "aurora-desktop.webp"
        case "cosmos": return "cosmos-real-sky-fast.jpg"
        case "kda-firestar": return Preferences.wallpapers[settings.wallpaper]
        case "aestryon": return settings.aestryonArtwork == nil ? "media-wallpaper" : ""
        default: return ""
        }
    }
    private var identity:String {
        let file = source
        let revision = file == "wallpaper" ? settings.imageRevision : 0
        return "\(client.account.id)/\(file)/\(revision)"
    }
    private var displayed:NSImage? {
        if key == "aestryon" && source.isEmpty { return settings.aestryonArtwork }
        return loaded == identity ? photo : nil
    }
    var body:some View {
        Color.clear.overlay {
            if let displayed {
                Image(nsImage:displayed).resizable().scaledToFill()
            }
        }.clipped().accessibilityHidden(true).task(id:identity) { await load() }
    }
    @MainActor private func load() async {
        let file = source, token = identity
        guard loaded != token else { return }
        photo = nil
        loaded = ""
        guard !file.isEmpty else { return }
        let size = miniature ? 88 : 1180
        let thumbnail:CGImage?
        if file == "wallpaper" || file == "media-wallpaper" {
            guard let data = try? await client.vault.read(file), !Task.isCancelled else { return }
            thumbnail = await ThemeThumbnails.shared.image(bytes:data,size:size)
        } else {
            thumbnail = await ThemeThumbnails.shared.image(named:file,size:size)
        }
        guard let thumbnail, !Task.isCancelled, token == identity else { return }
        photo = NSImage(cgImage:thumbnail,size:NSSize(width:thumbnail.width,height:thumbnail.height))
        loaded = token
    }
}

private struct ThemeSample:View {
    let key:String
    let name:String
    let active:Bool
    @ObservedObject var settings:Preferences
    private var symbol:String {
        switch key {
        case "light": return "sun.max"
        case "aurora": return "waveform.path"
        case "aestryon": return "photo.artframe"
        case "cosmos","kda-firestar": return "sparkles"
        default: return "moon"
        }
    }
    var body:some View {
        let p = settings.palette
        let sample = settings.preview(key)
        let shape = RoundedRectangle(cornerRadius:8)
        HStack(spacing:7) {
            ZStack {
                sample.canvas
                ThemePicture(settings:settings,key:key,miniature:true)
                sample.canvas.opacity(0.32)
                Image(systemName:symbol).font(.system(size:14,weight:.medium))
                    .foregroundStyle(sample.ink).shadow(color:sample.canvas,radius:2)
            }.frame(width:29,height:29).clipShape(shape)
                .overlay(shape.strokeBorder(sample.ink.opacity(0.16))).accessibilityHidden(true)
            Text(name).font(.takt(size:12,weight:.bold)).lineLimit(1).minimumScaleFactor(0.84)
                .foregroundStyle(active ? p.ink : p.muted)
            Spacer(minLength:0)
            if active {
                Image(systemName:"checkmark").font(.system(size:13,weight:.bold))
                    .foregroundStyle(p.primary).accessibilityHidden(true)
            }
        }.padding(.horizontal,9).frame(maxWidth:.infinity,minHeight:48,alignment:.leading)
    }
}

private struct ConversationPreview:View {
    @ObservedObject var settings:Preferences
    @EnvironmentObject var client:MacClient
    var body:some View {
        let p = settings.palette
        let shape = RoundedRectangle(cornerRadius:16)
        VStack(alignment:.leading,spacing:7) {
            Text("Встретимся у маяка?").padding(.horizontal,11).padding(.vertical,7)
                .background(p.bubble(false),in:RoundedRectangle(cornerRadius:12)).foregroundStyle(p.incoming.ink)
            VStack(alignment:.leading,spacing:5) {
                Quote(sender:ui("Лена"),excerpt:ui("Встретимся у маяка?"),swatch:p.quote(true),compact:true)
                Text("Буду в шесть").foregroundStyle(p.outgoing.ink)
            }.padding(8).background(p.bubble(true),in:RoundedRectangle(cornerRadius:13))
        }.font(.takt(size:14*client.zoom)).padding(14)
            .frame(maxWidth:.infinity,minHeight:134,alignment:.leading)
            .background {
                ZStack {
                    p.canvas
                    ThemePicture(settings:settings,key:settings.theme,miniature:false)
                    if settings.ownWallpaper || ["kda-firestar","cosmos","aestryon"].contains(settings.theme) {
                        p.canvas.opacity(settings.dim)
                    }
                }
            }
            .clipShape(shape).overlay(shape.strokeBorder(p.outline))
    }
}

private struct ColorSample:View {
    let choice:String
    let palette:Palette
    let selected:Bool
    private let shape = RoundedRectangle(cornerRadius:6)
    var body:some View {
        ZStack {
            if let paint = Palette.colorSample(choice,light:palette.base.light) {
                shape.fill(LinearGradient(colors:[paint.start.color,paint.end.color],
                                          startPoint:UnitPoint(x:0.15,y:0),endPoint:UnitPoint(x:0.85,y:1)))
            } else {
                let colors = [0x315f99,0x604497,0x176d69,0x8a453f,0x315f99].map { Pigment($0).color }
                shape.fill(AngularGradient(colors:colors,center:.center,angle:.degrees(-55)))
            }
        }.frame(width:21,height:21).overlay(shape.strokeBorder(palette.ink.opacity(0.22)))
            .frame(width:44,height:44)
            .overlay(alignment:.bottomTrailing) {
                if selected {
                    Circle().fill(palette.primary).frame(width:11,height:11)
                        .overlay(Circle().strokeBorder(palette.canvas,lineWidth:2)).padding(2)
                }
            }
    }
}

private struct AppearanceSettings:View {
    @ObservedObject var settings:Preferences
    @EnvironmentObject var client:MacClient
    @LocalState private var custom = PersonalTheme()
    @LocalState private var creating = false
    var body:some View {
        scope.padding(.bottom,10)
        themes
        ConversationPreview(settings:settings)
        colors
        ListPanel {
            HStack {
                Text("Размер текста")
                Slider(value:Binding(get:{ client.zoom },set:{ client.zoom = $0; settings.zoom = $0 }),in:0.85...2,step:0.05)
                    .accessibilityLabel(ui("Размер текста"))
                Text("\(Int((client.zoom*100).rounded()))%").monospacedDigit()
                Button("Сбросить") { client.resize(0) }
            }
            Toggle("Уменьшить движение",isOn:$settings.reduceMotion)
        }
        wallpaper
        customPalette
    }
    private var scope:some View {
        let p = settings.palette
        let shape = RoundedRectangle(cornerRadius:11)
        let selected = settings.local ? ui("Только на этом Mac") : ui("На всех устройствах")
        return VStack(alignment:.leading,spacing:8) {
            Text("Применять тему и цвет сообщений")
            Menu {
                Picker("Применять тему и цвет сообщений",selection:$settings.local) {
                    Text("На всех устройствах").tag(false)
                    Text("Только на этом Mac").tag(true)
                }.pickerStyle(.inline).labelsHidden()
            } label: {
                HStack {
                    Text(selected)
                    Spacer()
                    Image(systemName:"chevron.down").font(.system(size:10,weight:.bold))
                }.foregroundStyle(p.ink).padding(.horizontal,14)
                    .frame(maxWidth:.infinity,minHeight:44)
                    .background(p.ink.opacity(0.05),in:shape)
                    .overlay(shape.strokeBorder(p.outline))
                    .contentShape(shape)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden)
            .accessibilityLabel(ui("Применять тему и цвет сообщений")).accessibilityValue(selected)
            .onChange(of:settings.local) { _,here in if !here { settings.save("all",client:client) } }
        }.font(.takt(size:13))
    }
    private var themes:some View {
        VStack(alignment:.leading,spacing:6) {
            Text("Тема").settingsHeading()
            LazyVGrid(columns:[GridItem(.adaptive(minimum:162),spacing:6)],spacing:6) {
                ForEach(Preferences.themes,id:\.0) { option in
                    let active = settings.theme == option.0 && settings.chosen == nil
                    Button {
                        settings.customID = ""
                        settings.theme = option.0
                        settings.save("theme",client:client)
                    } label: {
                        ThemeSample(key:option.0,name:option.1,active:active,settings:settings)
                    }.buttonStyle(SettingsButton(palette:settings.palette,selected:active,bordered:true))
                        .accessibilityLabel(option.1)
                        .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
        }
    }
    private var colors:some View {
        let p = settings.palette
        let selectedColor = settings.chosen?.outgoingChoice ?? settings.color
        return VStack(alignment:.leading,spacing:6) {
            Text("Цвет моих сообщений").settingsHeading()
            LazyVGrid(columns:[GridItem(.adaptive(minimum:44,maximum:44),spacing:6)],alignment:.leading,spacing:6) {
                ForEach(Preferences.colors,id:\.0) { option in
                    let active = selectedColor == option.0
                    Button { selectColor(option.0) } label: {
                        ColorSample(choice:option.0,palette:p,selected:active)
                    }.buttonStyle(SettingsButton(palette:p,selected:active,bordered:active))
                        .help(option.2).accessibilityLabel(option.2)
                        .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
        }
    }
    private func selectColor(_ choice:String) {
        if let index = settings.customThemes.firstIndex(where:{ $0.id.uuidString == settings.customID }) {
            settings.customThemes[index].outgoingChoice = choice
        }
        settings.color = choice
        settings.save("message_color",client:client)
    }

    @ViewBuilder private var wallpaper:some View {
        ListPanel {
            Text("Фон диалогов").settingsHeading()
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
            Text("Мои темы на этом Mac").settingsHeading()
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
            Text("Кэш на этом Mac").settingsHeading()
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
                    Text("Такт для macOS").settingsHeading()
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
