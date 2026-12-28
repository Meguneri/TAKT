import SwiftUI
import AppKit
import TaktCore

extension Value {
    var feedRowKey:String { self["id"].string }
    var isGroup:Bool { kind == "group" && !isFeed && !isSaved }
    var detailLine:String {
        if isSaved { return ui("Личные заметки") }
        if isFeed { return ui("Лента") }
        if isGroup {
            let count = ui("Участников · %@", self["member_count"].int)
            return pendingGroupRequests > 0 ? ui("Заявки · %@", pendingGroupRequests) + " · " + count : count
        }
        if self["peer_deleted"].flag { return ui("Аккаунт удалён") }
        if self["blocked_by_me"].flag { return ui("Заблокирован") }
        if self["online"].flag { return ui("В сети") }
        if let date = self["last_seen"].string.taktDate { return ui("В сети ") + date.formatted(.relative(presentation:.named)) }
        let username = self.first("peer_username","username")
        return username.isEmpty ? "" : "@"+username
    }
    var person:Value {
        if kind == "direct" && !isSaved {
            return updated(["id":self["peer_user_id"],"display_name":self["title"],"username":self["peer_username"],
                            "bio":self["peer_bio"],"chat_id":.integer(id)])
        }
        if self["sender_id"].int > 0 {
            return updated(["id":self["sender_id"],"display_name":self["sender"],"title":self["sender"]])
        }
        return self
    }
    func stamp(_ key:String) -> String {
        guard let d = self[key].string.taktDate else { return "" }
        if Calendar.current.isDateInToday(d) { return d.formatted(date:.omitted,time:.shortened) }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }
}

@MainActor extension MacClient {
    var palette: Palette { settings.palette }
    func mainInfo(_ row:Value) {
        if row.isGroup { panel = .members(row.id) }
        else if row.isFeed { panel = .feeds }
        else if row.isSaved { panel = .shared(row.id) }
        else { panel = .profile(row.person) }
    }
    func update(_ path:String, method:TaktCore.Method = .post, payload:Value = [:], success:String = "", reload:Bool = false) {
        let chatID = selected
        perform { [self] in
            try await api.send(path,method,payload)
            try await refresh()
            if reload && selected == chatID { try await loadPage(at:.latest) }
            if !success.isEmpty { show(success) }
        }
    }
    func trash(_ row:Value) {
        confirm(ui("В корзину?"),detail:row.title,button:ui("Переместить")) { [weak self] in
            self?.update("chats/\(row.id)/trash",success:ui("Диалог в корзине"))
        }
    }
}

struct Portrait: View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var size:CGFloat = 36
    var online = false
    var message = false
    @LocalState private var picture:NSImage?
    @LocalState private var displayed = ""
    private var key:String { row.avatarPath?.key ?? "" }
    var body:some View {
        let tone = [0x347275,0x66569a,0x405ca1,0x97556a,0x426756][max(0,row.authorID)%5]
        let a = size*(message ? 0.36 : 0.5), b = size*(message ? 0.43 : 0.5)
        let shape = UnevenRoundedRectangle(topLeadingRadius:a,bottomLeadingRadius:b,bottomTrailingRadius:a,topTrailingRadius:b)
        ZStack {
            shape.fill(LinearGradient(colors:[Pigment(tone).color,Pigment(tone).mixed(.init(0x090d19),0.28).color],startPoint:.topLeading,endPoint:.bottomTrailing))
            if row.isSaved { Image(systemName:"star.fill").foregroundStyle(.white) }
            else if let picture, displayed == key && !key.isEmpty {
                Image(nsImage:picture).resizable().scaledToFill()
            } else {
                Text(verbatim:row.monogram).font(.takt(size:size*0.36,weight:.semibold))
                    .foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.55)
            }
        }
        .frame(width:size,height:size).clipShape(shape)
        .overlay(shape.stroke(.white.opacity(0.18)))
        .overlay(alignment:.bottomTrailing) {
            if online && row["online"].flag {
                Circle().fill(.mint).frame(width:11,height:11).overlay(Circle().stroke(client.palette.panel,lineWidth:2))
            }
        }
        .task(id:key) {
            let original = key
            picture = nil
            if original.isEmpty { return }
            let result = await client.media.portrait(row)
            guard !Task.isCancelled else { return }
            displayed = original
            picture = result
        }.accessibilityHidden(true)
    }
}

struct Glyph:View {
    let symbol:String
    let label:String
    let action:()->Void
    init(_ symbol:String,_ label:String,action:@escaping ()->Void) {
        self.symbol = symbol
        self.label = label
        self.action = action
    }
    @LocalState private var over = false
    var body:some View {
        Button(action:action) {
            TaktIcon(symbol:symbol,size:19).frame(width:32,height:32)
                .background(.primary.opacity(over ? 0.1 : 0),in:RoundedRectangle(cornerRadius:10))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(label).help(label).onHover { over = $0 }
    }
}

private struct ToolbarGlyph:View {
    @EnvironmentObject private var client:MacClient
    let icon:String
    let title:String
    var selected = false
    var action:()->Void
    var body:some View {
        let p = client.palette
        Glyph(icon,title,action:action)
            .foregroundStyle(selected ? p.primary : p.muted)
            .background(selected ? p.primary.opacity(0.15) : p.canvas.opacity(0.35),in:RoundedRectangle(cornerRadius:11))
            .overlay(RoundedRectangle(cornerRadius:11).stroke(selected ? p.primary : p.outline))
    }
}

private struct SidebarGrip:NSViewRepresentable {
    final class Handle:NSView {
        override func resetCursorRects() { addCursorRect(bounds,cursor:.resizeLeftRight) }
    }
    func makeNSView(context:Context) -> Handle { Handle() }
    func updateNSView(_ view:Handle,context:Context) {}
}

struct MainWindow:View {
    @ObservedObject var client:MacClient
    @EnvironmentObject var app:AppState
    @AppStorage("takt.chat-list-width.v1") private var preferredWidth = 0.0
    @GestureState private var change:CGFloat = 0

    private func grip(_ layout:DesktopSplit,_ start:CGFloat,_ width:CGFloat) -> some View {
        SidebarGrip().frame(width:9)
            .overlay(client.palette.outline.frame(width:1))
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance:2,coordinateSpace:.global)
                .updating($change) { value,state,_ in state = value.translation.width }
                .onEnded { value in preferredWidth = Double(layout.width(preferred:start+value.translation.width)) })
            .onTapGesture(count:2) { preferredWidth = 0 }
            .accessibilityLabel("Ширина списка чатов")
            .accessibilityValue(Text(verbatim:String(Int(width))))
            .accessibilityAdjustableAction { direction in
                preferredWidth = Double(layout.width(preferred:width + (direction == .increment ? 10 : -10)))
            }
            .help("Потяните границу. Двойной щелчок вернёт исходную ширину.")
    }
    var body:some View {
        let palette = client.palette
        GeometryReader { window in
            let layout = DesktopSplit(size:window.size)
            let start = layout.width(preferred:(240...560).contains(preferredWidth) ? CGFloat(preferredWidth) : nil)
            let width = layout.width(preferred:start+change)
            HStack(spacing:0) {
                NavigationRail().frame(width:layout.rail).clipped()
                    .background(palette.canvas.opacity(0.46))
                    .overlay(alignment:.trailing) { palette.outline.frame(width:1) }
                Sidebar().id("\(client.account.id)-\(client.generation)")
                    .frame(width:width).clipped()
                    .background(palette.canvas.opacity(palette.base.light ? 0.94 : (client.settings.theme == "cosmos" ? 0.72 : 0.38)))
                ConversationPane(window:window.size).frame(maxWidth:.infinity,maxHeight:.infinity)
            }.overlay(alignment:.leading) {
                grip(layout,start,width).offset(x:layout.rail+width-4.5)
            }
        }.background { TaktBackdrop() }.ignoresSafeArea(.container,edges:.top)
        .foregroundStyle(palette.ink)
        .font(.takt(size:14))
        .overlay(alignment:.topTrailing) { CallSurface(call:client.call) }
        .overlay(alignment:.top) { MainNotice(client:client) }
        .sheet(item:$client.panel) { panel in
            PanelScreen(panel:panel)
                .environmentObject(app).environmentObject(client)
                .modifier(ConfirmAction(client:client,inside:true))
                .overlay(alignment:.top) { MainNotice(client:client) }
                .overlay(alignment:.topTrailing) { CallSurface(call:client.call).environmentObject(client) }
                .tint(palette.primary)
        }
        .modifier(ConfirmAction(client:client,inside:false))
        .environmentObject(client)
        .preferredColorScheme(palette.base.light ? .light : .dark)
        .tint(palette.primary)
        .environment(\.openURL,OpenURLAction { url in client.follow(url); return .handled })
        .onChange(of:client.panel?.id) { _,panel in client.setChatVisible(panel == nil && client.selected > 0) }
    }
}

private struct MainNotice:View {
    @ObservedObject var client:MacClient
    var body:some View {
        if !client.notice.isEmpty {
            Text(verbatim:client.notice).font(.callout).lineLimit(4).padding(.horizontal,16).padding(.vertical,9)
                .background(.regularMaterial,in:RoundedRectangle(cornerRadius:14)).frame(maxWidth:450)
                .padding(.top,9).allowsHitTesting(false).accessibilityAddTraits(.isStaticText)
        } else if client.currentRecipient, let failed = client.downloads.failure {
            HStack(spacing:10) {
                Text(verbatim:ui("Не удалось сохранить %@",failed.name)).lineLimit(2).truncationMode(.middle)
                Button("Повторить") {
                    if client.downloads.failure == failed { client.download(failed) }
                }.fixedSize()
                Glyph("xmark",ui("Закрыть")) { client.downloads.dismiss(failed) }
            }.font(.callout).padding(.horizontal,14).padding(.vertical,7)
                .background(.regularMaterial,in:RoundedRectangle(cornerRadius:14)).frame(maxWidth:450)
                .padding(.top,9)
        }
    }
}

private struct ConfirmAction:ViewModifier {
    @ObservedObject var client:MacClient
    let inside:Bool
    func body(content:Content) -> some View {
        content.alert(item:Binding(get:{ inside == (client.panel != nil) ? client.confirmation : nil },
                                   set:{ client.confirmation = $0 })) { item in
            Alert(title:Text(item.title),message:Text(item.detail),
                  primaryButton:.default(Text(item.button),action:item.perform),secondaryButton:.cancel(Text("Отмена")))
        }
    }
}

private struct NavigationRail:View {
    @EnvironmentObject var client:MacClient
    private var themeIcon:String {
        switch client.settings.theme {
        case "light": return "sun"
        case "aurora": return "aurora"
        case "cosmos","kda-firestar": return "stars"
        case "aestryon": return "aestryon"
        default: return "moon"
        }
    }
    private var links:some View {
        Group {
            Button(ui("Настройки")) { client.panel = .settings(.appearance) }
            Button(ui("Мой профиль")) { client.panel = .settings(.account) }
            Button(ui("Справка и поддержка")) { client.panel = .help }
            Button("Pinterest") { client.panel = .web(URL(string:"https://www.pinterest.com/")!) }
        }
    }
    private func destinations(_ compact:Bool, _ p:Palette) -> some View {
        VStack(spacing:3) {
            ForEach(Destination.allCases.filter { $0 != .inbox }) { tab in
                let current = client.destination == tab
                Button { client.destination = tab } label: {
                    VStack(spacing:3) {
                        TaktIcon(symbol:tab.symbol,size:compact ? 21 : 25)
                        Text(tab.name).font(.takt(size:11,weight:.medium)).lineLimit(1).minimumScaleFactor(0.8)
                    }.frame(width:62,height:compact ? 50 : 62)
                        .background(current ? p.primary.opacity(0.14) : Color.clear,in:RoundedRectangle(cornerRadius:15))
                        .overlay(RoundedRectangle(cornerRadius:15).stroke(current ? p.outline : Color.clear))
                        .foregroundStyle(current ? p.ink : p.muted).contentShape(Rectangle())
                }.buttonStyle(.plain).help(tab.name).accessibilityAddTraits(current ? .isSelected : [])
            }
        }.padding(4).background(p.panel.opacity(0.65),in:RoundedRectangle(cornerRadius:20))
            .overlay(RoundedRectangle(cornerRadius:20).stroke(p.outline))
    }
    private func accountTools(_ p:Palette) -> some View {
        VStack(spacing:7) {
            Menu {
                ForEach(Preferences.themes,id:\.0) { theme in
                    Button {
                        client.settings.customID = ""
                        client.settings.theme = theme.0
                        client.settings.save("theme",client:client)
                    } label: {
                        if client.settings.theme == theme.0 && client.settings.chosen == nil {
                            Label(theme.1,systemImage:"checkmark")
                        } else { Text(theme.1) }
                    }
                }
                Divider()
                Button(ui("Оформление")) { client.panel = .settings(.appearance) }
            } label: {
                TaktIcon(symbol:themeIcon,size:25).frame(width:40,height:40)
                    .background(p.panel,in:RoundedRectangle(cornerRadius:12))
                    .overlay(RoundedRectangle(cornerRadius:12).stroke(p.outline))
            }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).frame(width:40,height:40)
                .accessibilityLabel("Тема").help("Тема")
            Button { client.panel = .settings(.account) } label: {
                Portrait(row:client.account,size:40,online:true)
            }.buttonStyle(.plain).help(client.account.title).accessibilityLabel("Мой профиль")
                .contextMenu { links }
        }.padding(6).background(p.panel.opacity(0.64),in:RoundedRectangle(cornerRadius:19))
            .overlay(RoundedRectangle(cornerRadius:19).stroke(p.outline))
    }
    var body:some View {
        let p = client.palette
        GeometryReader { area in
            let compact = area.size.height < 610
            VStack(spacing:9) {
                Menu { links } label: {
                    VStack(spacing:2) {
                        TaktMark(size:compact ? 30 : 40).frame(width:compact ? 30 : 40,height:compact ? 30 : 40)
                        Text("Такт").font(.takt(size:12.5,weight:.bold))
                    }.frame(width:66,height:compact ? 56 : 66)
                        .background(p.panel.opacity(0.62),in:RoundedRectangle(cornerRadius:19))
                        .overlay(RoundedRectangle(cornerRadius:19).stroke(p.outline))
                }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).frame(width:66,height:compact ? 56 : 66)
                    .accessibilityLabel("Настройки").help("Настройки")
                destinations(compact,p)
                Spacer(minLength:2)
                accountTools(p)
            }.padding(.top,41).padding(.bottom,12).frame(maxWidth:.infinity,maxHeight:.infinity)
        }
    }
}

struct ChatActions:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var body:some View {
        Button("Искать в переписке",systemImage:"magnifyingglass") { client.panel = .search(row.id) }
        Button("Материалы",systemImage:"photo.on.rectangle") { client.panel = .shared(row.id) }
        Button("Сводка",systemImage:"list.bullet.rectangle") { client.panel = .summary(row.id) }
        Button("Закреплённые",systemImage:"pin") { client.panel = .pins(row.id) }
        if !row.isSaved {
            Divider()
            Button("Уведомления",systemImage:"bell") { client.panel = .notifications(row.id) }
            if let action = ChatReadAction(row,owner:client.account.id) {
                Button(action.marksRead ? ui("Отметить прочитанным") : ui("Отметить непрочитанным"),
                       systemImage:action.marksRead ? "envelope.open" : "envelope.badge") {
                    client.perform { try await client.applyReadAction(action) }
                }
            }
            if row.isGroup {
                let label = row.pendingGroupRequests > 0 ? ui("Заявки · %@", row.pendingGroupRequests) : ui("Участники и приглашения")
                Button(label,systemImage:"person.2") { client.panel = .members(row.id) }
            }
            if row.isFeed { Button("Ленты",systemImage:"newspaper") { client.panel = .feeds } }
            if row.kind == "direct" {
                Button("Профиль",systemImage:"person.crop.circle") { client.mainInfo(row) }
                Button("В корзину",systemImage:"trash",role:.destructive) { client.trash(row) }
            }
        }
    }
}

private struct Sidebar:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var search = ""
    @LocalState private var inboxFilter = "active"
    @LocalState private var clearing = false
    @LocalState private var unread = false
    @LocalState private var filtering = false
    @FocusState private var focused:Bool
    private func rows(_ review:InboxReview?) -> [Value] {
        let source:[Value]
        switch client.destination {
        case .chats: source = client.chats.filter { !$0.isSaved && !$0.isFeed }
        case .groups: source = client.chats.filter(\.isGroup)
        case .feeds: source = client.chats.filter(\.isFeed)
        case .inbox:
            guard let review else { return [] }
            switch inboxFilter {
            case "reply": source = review.replies
            case "later": source = review.later
            default: source = review.active
            }
        case .calls: source = client.calls
        }
        let needle = search.trimmed
        if !unread && needle.isEmpty { return source }
        return source.filter {
            (!unread || $0["unread_count"].int > 0 || $0["attention_count"].int > 0)
            && (needle.isEmpty || [$0.title,$0.synopsis,$0.first("peer_username","sender","username")].contains {
                $0.localizedCaseInsensitiveContains(needle)
            })
        }
    }
    private func quickFilter(_ enabled:Bool) {
        filtering = enabled
        if !enabled { search = ""; return }
        Task { @MainActor in await Task.yield(); if filtering { focused = true } }
    }
    private var header:some View {
        let tab = client.destination, p = client.palette
        let showFilter = tab == .chats || tab == .groups || tab == .feeds
        let count = client.inboxReview.active.count
        return HStack(spacing:7) {
            Menu {
                if showFilter {
                    Toggle("Только непрочитанные",isOn:$unread)
                }
                Button(ui("Быстрый поиск")) { quickFilter(true) }
                Button(ui("Настройки")) { client.panel = .settings(.appearance) }
            } label: {
                HStack(spacing:5) {
                    Text(tab.name).font(.takt(size:21,weight:.bold)).lineLimit(1).minimumScaleFactor(0.76)
                    if unread { Image(systemName:"line.3.horizontal.decrease.circle.fill").foregroundStyle(p.primary) }
                }
            }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).foregroundStyle(p.ink)
                .frame(maxWidth:.infinity,alignment:.leading)
            ToolbarGlyph(icon:"tray",title:ui("Входящие"),selected:tab == .inbox) {
                client.destination = tab == .inbox ? .chats : .inbox
            }.overlay(alignment:.topTrailing) {
                if count > 0 {
                    Text(verbatim:count > 99 ? "99+" : String(count))
                        .font(.takt(size:11,weight:.bold)).foregroundStyle(p.accent.ink)
                        .padding(.horizontal,4).frame(minWidth:18,minHeight:18)
                        .background(p.primary,in:Capsule()).offset(x:4,y:-5).allowsHitTesting(false)
                }
            }
            if showFilter {
                ToolbarGlyph(icon:"plus",title:ui("Добавить")) {
                    client.panel = tab == .feeds ? .feeds : .create(tab == .groups)
                }
            }
            ToolbarGlyph(icon:"magnifyingglass",title:ui("Поиск по сообщениям"),selected:filtering) {
                client.panel = .search(0,query:search)
            }.contextMenu { Button(ui("Быстрый поиск")) { quickFilter(true) } }
        }.frame(height:48)
    }
    private var searchField:some View {
        HStack {
            TaktIcon(symbol:"search",size:17)
            TextField("Быстрый поиск",text:$search).textFieldStyle(.plain).focused($focused)
                .onSubmit { client.panel = .search(0,query:search) }
                .onExitCommand { quickFilter(false) }
            Button { quickFilter(false) } label: { TaktIcon(symbol:"close",size:17) }
                .buttonStyle(.plain).accessibilityLabel("Закрыть")
        }.font(.takt(size:14)).padding(9).foregroundStyle(client.palette.muted)
            .background(client.palette.panel,in:RoundedRectangle(cornerRadius:11))
    }
    private var saved:some View {
        let p = client.palette, chosen = client.selected == client.savedID
        let shape = RoundedRectangle(cornerRadius:17)
        return Button { client.enter(client.savedID) } label: {
            HStack(spacing:10) {
                TaktIcon(symbol:"star",size:17).foregroundStyle(p.primary)
                    .frame(width:34,height:34).background(p.primary.opacity(0.14),in:Circle())
                Text("Избранное").font(.takt(size:14,weight:.semibold))
                Spacer()
            }.padding(.horizontal,12).frame(minHeight:50)
                .background(p.panel.opacity(0.78),in:shape)
                .background(chosen ? p.primary.opacity(0.2) : Color.clear,in:shape)
                .overlay(shape.strokeBorder(chosen ? p.primary : p.outline))
                .contentShape(shape)
        }.buttonStyle(.plain)
    }
    var body:some View {
        let tab = client.destination, p = client.palette
        let review = tab == .inbox ? client.inboxReview : nil
        let filtered = rows(review)
        VStack(spacing:7) {
            header
            if filtering { searchField }
            if let review {
                Picker("Статус",selection:$inboxFilter) {
                    Text(ui("Новые") + " \(review.active.count)").tag("active")
                    if inboxFilter == "reply" || (!review.replies.isEmpty && review.replies.count < review.active.count) {
                        Text(ui("К ответу") + " \(review.replies.count)").tag("reply")
                    }
                    Text(ui("Позже") + " \(review.later.count)").tag("later")
                }.labelsHidden().pickerStyle(.segmented).controlSize(.small)
                if inboxFilter == "active" && search.trimmed.isEmpty && (review.active.count >= 2 || clearing) {
                    HStack {
                        Text(ui("Сообщений · %@",review.active.count)).font(.caption).foregroundStyle(p.muted)
                        Spacer()
                        if clearing { ProgressView().controlSize(.small) }
                        Button("Разобрать") { confirmInbox(review) }
                            .disabled(clearing || review.active.count < 2 || client.phase == .offline)
                    }
                }
            }
            if tab == .chats && client.savedID > 0 { saved }
            if filtered.isEmpty {
                Spacer()
                ContentUnavailableView(search.isEmpty ? ui("Здесь пока пусто") : ui("Ничего не найдено"),systemImage:tab.symbol)
                if tab == .feeds { Button("Каталог лент") { client.panel = .feeds } }
                if !search.isEmpty { Button("Искать везде") { client.panel = .search(0,query:search) } }
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(spacing:6) {
                        ForEach(filtered,id:\.feedRowKey) { row in
                            SidebarRow(row:row,tab:tab).disabled(tab == .inbox && clearing)
                            if tab == .inbox && !row["note"].string.isEmpty {
                                DisclosureGroup("Личная заметка") {
                                    Text(verbatim:row["note"].string).textSelection(.enabled)
                                        .frame(maxWidth:.infinity,alignment:.leading)
                                }.font(.caption).padding(.horizontal,12).padding(.bottom,6)
                            }
                        }
                    }
                }.scrollIndicators(.automatic)
            }
            if client.phase == .offline {
                HStack {
                    Label("Нет связи",systemImage:"wifi.slash")
                    Spacer()
                    Button("Повторить") { client.perform { try await client.refresh() } }
                }.font(.caption)
            }
        }.padding(.horizontal,15).padding(.top,7).padding(.bottom,12)
            .onChange(of:tab) { _,_ in quickFilter(false); unread = false }
            .onChange(of:client.searchFocus) { _,_ in quickFilter(true) }
    }
    private func confirmInbox(_ review:InboxReview) {
        let session = client
        let detail = ui("Сообщений · %@",review.active.count) + "\n" +
            ui("Отложенные останутся во входящих. Сообщения сохранятся в чатах.")
        session.confirm(ui("Разобрать все новые входящие?"),detail:detail,button:ui("Разобрать")) {
            session.perform {
                guard !clearing, session.currentRecipient,
                      review.belongs(to:session.account.id,generation:session.generation) else { return }
                clearing = true
                defer { clearing = false }
                try await session.dismissInbox(review)
            }
        }
    }
}

@MainActor private extension MacClient {
    var inboxReview:InboxReview {
        InboxReview(owner:account.id,generation:generation,items:inbox,rooms:chats)
    }
    func dismissInbox(_ review:InboxReview) async throws {
        func valid() -> Bool { currentRecipient && review.belongs(to:account.id,generation:generation) }
        try await refresh()
        guard valid() else { return }
        var completed = 0
        for action in review.confirmed(in:inboxReview) {
            guard valid() else { return }
            do {
                try await api.send("inbox/\(action.id)",.patch,action.payload)
                completed += 1
            } catch let issue as ServiceError where issue.status == 409 && issue.code == "INBOX_STATUS_CHANGED" {
                continue
            } catch {
                // Earlier cards may have succeeded before a connection loss.
                if valid() { try? await refresh() }
                throw error
            }
        }
        guard valid() else { return }
        try await refresh()
        if valid() { show(ui("Обработано · %@",completed)) }
    }
}

private struct SidebarRow:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    let tab:Destination
    @LocalState private var over = false
    var chatID:Int { tab == .inbox || tab == .calls ? row["chat_id"].int : row.id }
    var chat:Value { tab == .inbox || tab == .calls ? client.chats.first { $0.id == chatID } ?? row : row }
    var line:String {
        if tab == .calls {
            let incoming = row["initiator_id"].int != client.account.id
            let direction = row["missed"].flag || row["status"].string == "missed" ? ui("Пропущенный") : (incoming ? ui("Входящий") : ui("Исходящий"))
            return direction + (row["mode"].string == "video" ? ui(" видеозвонок") : ui(" звонок"))
        }
        if tab == .inbox {
            let author = row["chat_kind"].string == "group" ? row["sender"].string : ""
            return (author.isEmpty ? "" : author + " · ") + row.synopsis
        }
        if let pending = client.pending.drafts[chatID], !pending.text.empty || !pending.files.isEmpty {
            return ui("Черновик · ") + (RichText.preview(pending.text.body).nilIfEmpty ?? ui("Вложение"))
        }
        if client.selected == chatID && !client.typing.isEmpty { return client.typing }
        let own = row["last_sender_id"].int == client.account.id
        let sender = own ? ui("Вы · ") : (row.isGroup && !row["last_sender"].string.isEmpty ? row["last_sender"].string + " · " : "")
        return sender + (row.synopsis.nilIfEmpty ?? ui("Начните переписку"))
    }
    private var card:some View {
        let chosen = client.selected == chatID, p = client.palette
        let count = row["unread_count"].int
        let shape = RoundedRectangle(cornerRadius:18)
        let fill = chosen ? p.panelTone.mixed(p.accent,0.135).color.opacity(0.96)
                          : p.panel.opacity(over ? 0.94 : 0.78)
        return HStack(spacing:10) {
            Portrait(row:chat,size:35,online:true)
            VStack(alignment:.leading,spacing:6) {
                HStack(spacing:4) {
                    Text(verbatim:row.title).font(.takt(size:15,weight:.bold)).lineLimit(1)
                    if row["muted"].flag { Image(systemName:"bell.slash.fill").font(.caption2).foregroundStyle(p.muted) }
                    Spacer(minLength:3)
                    Text(row.stamp(tab == .calls || tab == .inbox ? "created_at" : "updated_at")).font(.takt(size:11.5,weight:.medium)).foregroundStyle(p.muted).fixedSize()
                }
                HStack(spacing:6) {
                    Group {
                        if chosen && tab != .inbox && tab != .calls {
                            DraftPreview(drafts:client.draftUpdates,line:{ line })
                        } else { Text(verbatim:line) }
                    }.lineLimit(1).font(.takt(size:14,weight:count > 0 ? .semibold : .regular)).foregroundStyle(count > 0 ? p.ink : p.muted)
                    Spacer(minLength:0)
                    if count > 0 {
                        Text("\(count)").font(.caption.bold().monospacedDigit())
                            .foregroundStyle(p.accent.ink).padding(.horizontal,6).frame(minWidth:20,minHeight:20)
                            .background(row["muted"].flag ? p.muted : p.primary,in:Capsule())
                    }
                }
                if tab == .chats || tab == .groups {
                    let status = row.detailLine
                    if !status.isEmpty {
                        Text(verbatim:status).font(.takt(size:12,weight:.semibold)).foregroundStyle(p.muted)
                            .lineLimit(1)
                    }
                }
                if tab == .inbox && (row["remind_at"].present || row.kind == "reminder") {
                    let when = row["remind_at"].string
                    let label = when.hasPrefix("next-session:") ? ui("При следующем открытии Такта")
                        : when.taktDate?.formatted(date:.abbreviated,time:.shortened) ?? ui("Напоминание")
                    Label(label,systemImage:"clock").font(.caption2).foregroundStyle(p.primary)
                }
            }
        }.padding(.horizontal,12).padding(.vertical,10)
            .frame(maxWidth:.infinity,minHeight:tab == .chats || tab == .groups ? 88 : 68,alignment:.leading)
            .background(fill,in:shape)
            .overlay(shape.strokeBorder(chosen ? p.primary.opacity(0.8) : p.outline))
            .overlay(alignment:.leading) {
                if chosen { shape.strokeBorder(p.primary,lineWidth:3).mask(alignment:.leading) { Rectangle().frame(width:4) } }
            }.contentShape(shape)
    }
    var body:some View {
        Button { client.enter(chatID,message:row["message_id"].int) } label: { card }
            .buttonStyle(.plain).onHover { over = $0 }
            .contextMenu {
                if tab == .inbox {
                    if row["status"].string == "active", row["message_id"].int > 0, chat.writable {
                        Button("Ответить",systemImage:"arrowshape.turn.up.left") {
                            guard client.inbox.contains(row), client.chats.contains(where:{ $0.id == chatID && $0.writable }) else { return }
                            client.enter(chatID,message:row["message_id"].int)
                            client.reply(row.updated(["id":row["message_id"]]))
                        }
                    }
                    Button("Выполнено",systemImage:"checkmark") { client.update("inbox/\(row.id)",method:.patch,payload:["status":"done"]) }
                    if row["status"].string == "later" {
                        Button("Вернуть в работу",systemImage:"arrow.uturn.backward") { client.update("inbox/\(row.id)",method:.patch,payload:["status":"active"]) }
                    }
                    if row["message_id"].int > 0 {
                        Button("Напомнить позже",systemImage:"clock") { client.panel = .later(row) }
                    }
                } else if tab == .calls {
                    Button("Перезвонить",systemImage:"phone") { client.call.start(chat,video:row["mode"].string == "video") }
                } else { ChatActions(row:row) }
            }
    }
}

private struct ConversationPane:View {
    @EnvironmentObject var client:MacClient
    let window:CGSize
    var body:some View {
        ZStack {
            Color.clear
            if client.selected > 0 {
                VStack(spacing:0) {
                    ConversationTop()
                    Divider()
                    if let bookmark = client.materialsReturn, !client.loading, client.canRestore(bookmark) {
                        Button("Назад к материалам",systemImage:"arrow.uturn.backward") {
                            client.reopenMaterials(bookmark)
                        }.buttonStyle(.bordered).padding(.vertical,5)
                    }
                    MessageList(window:window).id(client.selected)
                    if !client.typing.isEmpty {
                        Text(verbatim:client.typing).font(.caption.bold()).foregroundStyle(client.palette.primary)
                            .frame(maxWidth:.infinity,alignment:.leading).padding(.horizontal,20).padding(.bottom,4)
                    }
                    if client.selectedMessages.isEmpty {
                        if client.current.writable { Composer(drafts:client.draftUpdates).id(client.selected) }
                        else if client.current.isFeed {
                            Button("Управление лентами") { client.panel = .feeds }.padding()
                        } else if client.current.readOnly {
                            Label("В этой группе вам доступно только чтение",systemImage:"eye").font(.callout).padding(14)
                        } else {
                            Button("Открыть профиль") { client.mainInfo(client.current) }.padding()
                        }
                    } else { SelectionBar() }
                }.onAppear { client.setChatVisible(true) }.onDisappear { client.setChatVisible(false) }
            } else {
                VStack(spacing:14) {
                    TaktMark().frame(width:72,height:72)
                    Text("Такт").font(.takt(size:30,weight:.bold))
                    Text("Выберите диалог в боковом меню").font(.callout).foregroundStyle(.secondary)
                    Button("Новая переписка") { client.panel = .create(false) }.buttonStyle(.borderedProminent)
                }.padding(28).background(.regularMaterial,in:RoundedRectangle(cornerRadius:24))
            }
        }.clipped()
    }
}

private struct ConversationTop:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var index = 0
    private func tools(_ row:Value,_ p:Palette) -> some View {
        let callable = row.kind == "direct" && !row.isSaved && row.writable && !row["test_companion"].flag
        let shape = RoundedRectangle(cornerRadius:11)
        return HStack(spacing:8) {
            if callable {
                ToolbarGlyph(icon:"phone",title:ui("Позвонить")) { client.call.start(row,video:false) }
                    .contextMenu {
                        Button(ui("Позвонить")) { client.call.start(row,video:false) }
                        Button(ui("Видеозвонок")) { client.call.start(row,video:true) }
                    }
            }
            if !row.isSaved {
                ToolbarGlyph(icon:row["muted"].flag ? "bell.slash" : "bell",title:ui("Уведомления")) {
                    client.panel = .notifications(row.id)
                }
            }
            Menu {
                if callable {
                    Button(ui("Видеозвонок"),systemImage:"video") { client.call.start(row,video:true) }
                }
                ChatActions(row:row)
            } label: {
                TaktIcon(symbol:"ellipsis",size:19).frame(width:32,height:32)
                    .foregroundStyle(p.muted).background(p.canvas.opacity(0.35),in:shape)
                    .overlay(shape.stroke(p.outline))
            }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).frame(width:32,height:32).help("Действия с чатом")
                .accessibilityLabel("Действия с чатом")
        }.fixedSize()
    }
    var body:some View {
        let row = client.current, p = client.palette, pins = client.chat.pins
        VStack(spacing:0) {
            HStack(spacing:8) {
                Button { client.mainInfo(row) } label: {
                    HStack(spacing:9) {
                        Portrait(row:row,size:36,online:true)
                        VStack(alignment:.leading,spacing:2) {
                            Text(verbatim:row.title).font(.takt(size:15,weight:.bold)).lineLimit(1)
                            Text(verbatim:row.detailLine).font(.takt(size:13)).foregroundStyle(p.muted).lineLimit(1)
                        }
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
                Spacer(minLength:0)
                tools(row,p)
            }.padding(.horizontal,13).frame(height:54)
            if !pins.isEmpty {
                let pin = pins[index % pins.count]
                HStack {
                    Button {
                        client.jump(pin.id)
                        index = (index+1)%pins.count
                    } label: {
                        HStack(spacing:10) {
                            TaktIcon(symbol:"pin.fill",size:17).foregroundStyle(p.primary)
                            Text(ui("Закреплено · %@", pins.count)).bold().foregroundStyle(p.primary)
                            Text(verbatim:pin.synopsis).foregroundStyle(p.muted).lineLimit(1)
                            Spacer(minLength:0)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    Glyph("list.bullet",ui("Все закреплённые")) { client.panel = .pins(row.id) }
                }.padding(.leading,12).padding(.trailing,6).padding(.vertical,2)
                    .font(.takt(size:12,weight:.medium)).background(p.panel,in:RoundedRectangle(cornerRadius:13))
                    .overlay(RoundedRectangle(cornerRadius:13).stroke(p.outline))
                    .padding(.horizontal,12).padding(.bottom,7)
            }
        }.background(p.canvas.opacity(p.base.light ? 0.95 : 0.68)).onChange(of:client.selected) { _,_ in index = 0 }
    }
}
