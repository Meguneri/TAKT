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
    @LocalState private var picture:NSImage?
    @LocalState private var displayed = ""
    private var key:String { row.avatarPath?.key ?? "" }
    var body:some View {
        let tone = [0x347275,0x66569a,0x405ca1,0x97556a,0x426756][max(0,row.authorID)%5]
        ZStack {
            Circle().fill(LinearGradient(colors:[Pigment(tone).color, Pigment(tone).mixed(.init(0x090d19),0.28).color],startPoint:.topLeading,endPoint:.bottomTrailing))
            if row.isSaved { Image(systemName:"star.fill").foregroundStyle(.white) }
            else if let picture, displayed == key && !key.isEmpty {
                Image(nsImage:picture).resizable().scaledToFill()
            } else {
                Text(verbatim:row.monogram).font(.system(size:size * 0.36,weight:.semibold,design:.rounded))
                    .foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.55)
            }
        }
        .frame(width:size,height:size).clipShape(Circle())
        .overlay(Circle().stroke(.white.opacity(0.14)))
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
            Image(systemName:symbol).font(.system(size:15,weight:.medium)).frame(width:32,height:32)
                .background(.primary.opacity(over ? 0.1 : 0),in:RoundedRectangle(cornerRadius:10))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(label).help(label).onHover { over = $0 }
    }
}

struct MainWindow:View {
    @ObservedObject var client:MacClient
    @EnvironmentObject var app:AppState
    var body:some View {
        let palette = client.palette
        GeometryReader { window in
            HStack(spacing:0) {
                NavigationRail().frame(width:72)
                Divider()
                HSplitView {
                    Sidebar().id("\(client.account.id)-\(client.generation)")
                        .frame(minWidth:236,idealWidth:306,maxWidth:460)
                    ConversationPane(window:window.size).frame(minWidth:486,maxWidth:.infinity,maxHeight:.infinity)
                }
            }
        }.background(palette.canvas).foregroundStyle(palette.ink)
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
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didMiniaturizeNotification)) { _ in client.visibility(false) }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didDeminiaturizeNotification)) { _ in client.visibility(NSApp.isActive) }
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
    var body:some View {
        let p = client.palette
        VStack(spacing:9) {
            TaktMark().frame(width:43,height:43).padding(.bottom,12)
            ForEach(Destination.allCases) { tab in
                let current = client.destination == tab
                Button { client.destination = tab } label: {
                    VStack(spacing:6) {
                        Image(systemName:tab.symbol).font(.system(size:17,weight:.medium))
                        Text(tab.name).font(.system(size:10,weight:.medium)).lineLimit(1).minimumScaleFactor(0.8)
                    }.frame(width:62,height:54)
                        .background(current ? p.primary.opacity(0.14) : Color.clear,in:RoundedRectangle(cornerRadius:14))
                        .foregroundStyle(current ? p.primary : p.muted).contentShape(Rectangle())
                }.buttonStyle(.plain).help(tab.name)
                    .accessibilityAddTraits(current ? .isSelected : [])
            }
            Spacer()
            Glyph("pin.circle","Pinterest") { client.panel = .web(URL(string:"https://www.pinterest.com/")!) }
            Glyph("questionmark.circle",ui("Справка и поддержка")) { client.panel = .help }
            Glyph("gearshape",ui("Настройки")) { client.panel = .settings(.appearance) }
            Button { client.panel = .settings(.account) } label: {
                Portrait(row:client.account,size:36)
            }.buttonStyle(.plain).help(client.account.title).accessibilityLabel("Мой профиль")
        }.padding(.top,14).padding(.bottom,18)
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
        return source.filter {
            (!unread || $0["unread_count"].int > 0 || $0["attention_count"].int > 0)
            && (search.trimmed.isEmpty || [$0.title,$0.synopsis,$0.first("peer_username","sender","username")].contains {
                $0.localizedCaseInsensitiveContains(search.trimmed)
            })
        }
    }
    var body:some View {
        let tab = client.destination, p = client.palette
        let review = tab == .inbox ? client.inboxReview : nil
        let filtered = rows(review)
        VStack(spacing:12) {
            HStack(spacing:5) {
                Text(tab.name).font(.system(size:21,weight:.bold,design:.rounded))
                Spacer()
                if tab == .chats || tab == .groups || tab == .feeds {
                    Glyph(unread ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle",ui("Только непрочитанные")) { unread.toggle() }
                    Glyph("plus",ui("Добавить")) {
                        client.panel = tab == .feeds ? .feeds : .create(tab == .groups)
                    }
                }
                Glyph("magnifyingglass",ui("Поиск по сообщениям")) { client.panel = .search(0,query:search) }
            }
            HStack {
                Image(systemName:"magnifyingglass")
                TextField("Быстрый поиск",text:$search).textFieldStyle(.plain).focused($focused)
                if !search.isEmpty { Button { search = "" } label: { Image(systemName:"xmark.circle.fill") }.buttonStyle(.plain) }
            }.font(.callout).padding(9).foregroundStyle(p.muted).background(p.panel,in:RoundedRectangle(cornerRadius:11))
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
            if tab == .chats && client.savedID > 0 {
                Button { client.enter(client.savedID) } label: {
                    HStack {
                        Image(systemName:"star.fill").foregroundStyle(p.primary)
                        Text("Избранное").fontWeight(.semibold)
                        Spacer()
                        Image(systemName:"chevron.right").font(.caption2)
                    }.padding(.horizontal,13).padding(.vertical,10)
                        .background(p.primary.opacity(client.selected == client.savedID ? 0.18 : 0.08),in:RoundedRectangle(cornerRadius:12))
                }.buttonStyle(.plain)
            }
            if filtered.isEmpty {
                Spacer()
                ContentUnavailableView(search.isEmpty ? ui("Здесь пока пусто") : ui("Ничего не найдено"),systemImage:tab.symbol)
                if tab == .feeds { Button("Каталог лент") { client.panel = .feeds } }
                if !search.isEmpty { Button("Искать везде") { client.panel = .search(0,query:search) } }
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(spacing:4) {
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
        }.padding(.horizontal,12).padding(.vertical,14)
            .onChange(of:tab) { _,_ in search = ""; unread = false }
            .onChange(of:client.searchFocus) { _,_ in focused = true }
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
    var body:some View {
        let chosen = client.selected == chatID, p = client.palette
        let count = row["unread_count"].int
        Button { client.enter(chatID,message:row["message_id"].int) } label: {
            HStack(spacing:10) {
                Portrait(row:chat,size:41,online:true)
                VStack(alignment:.leading,spacing:6) {
                    HStack(spacing:4) {
                        Text(verbatim:row.title).font(.system(size:14,weight:.semibold)).lineLimit(1)
                        if row["muted"].flag { Image(systemName:"bell.slash.fill").font(.caption2).foregroundStyle(p.muted) }
                        Spacer(minLength:3)
                        Text(row.stamp(tab == .calls || tab == .inbox ? "created_at" : "updated_at")).font(.caption2).foregroundStyle(p.muted)
                    }
                    HStack(spacing:6) {
                        Text(verbatim:line).lineLimit(2).font(.callout).foregroundStyle(p.muted)
                        Spacer(minLength:0)
                        if count > 0 {
                            Text("\(count)").font(.caption.bold().monospacedDigit())
                                .foregroundStyle(p.accent.ink).padding(.horizontal,6).frame(minWidth:20,minHeight:20)
                                .background(row["muted"].flag ? p.muted : p.primary,in:Capsule())
                        }
                    }
                    if tab == .inbox && (row["remind_at"].present || row.kind == "reminder") {
                        let when = row["remind_at"].string
                        let label = when.hasPrefix("next-session:") ? ui("При следующем открытии Такта")
                            : when.taktDate?.formatted(date:.abbreviated,time:.shortened) ?? ui("Напоминание")
                        Label(label,systemImage:"clock").font(.caption2).foregroundStyle(p.primary)
                    }
                }
            }.padding(10).frame(maxWidth:.infinity,minHeight:68,alignment:.leading)
                .background(chosen ? p.primary.opacity(0.13) : (over ? p.ink.opacity(0.06) : Color.clear),in:RoundedRectangle(cornerRadius:15))
                .overlay(alignment:.leading) {
                    if chosen { Capsule().fill(p.primary).frame(width:3,height:30) }
                }.contentShape(Rectangle())
        }.buttonStyle(.plain).onHover { over = $0 }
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
            TaktBackdrop()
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
                        if client.current.writable { Composer().id(client.selected) }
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
                    Text("Такт").font(.system(size:30,weight:.bold,design:.rounded))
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
    var body:some View {
        let row = client.current, p = client.palette, pins = client.chat.pins
        VStack(spacing:0) {
            HStack(spacing:10) {
                Button { client.mainInfo(row) } label: {
                    HStack(spacing:11) {
                        Portrait(row:row,size:41,online:true)
                        VStack(alignment:.leading,spacing:4) {
                            Text(verbatim:row.title).font(.headline).lineLimit(1)
                            Text(verbatim:row.detailLine).font(.caption).foregroundStyle(p.muted).lineLimit(1)
                        }
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
                Spacer(minLength:0)
                if row.kind == "direct" && !row.isSaved && row.writable && !row["test_companion"].flag {
                    Glyph("phone",ui("Позвонить")) { client.call.start(row,video:false) }
                    Glyph("video",ui("Видеозвонок")) { client.call.start(row,video:true) }
                }
                Glyph("magnifyingglass",ui("Искать в переписке")) { client.panel = .search(row.id) }
                if !row.isSaved { Glyph(row["muted"].flag ? "bell.slash" : "bell",ui("Уведомления")) { client.panel = .notifications(row.id) } }
                Menu { ChatActions(row:row) } label: {
                    Image(systemName:"ellipsis").font(.system(size:17,weight:.medium)).frame(width:30,height:30)
                }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("Действия с чатом")
            }.padding(.horizontal,19).padding(.vertical,12)
            if !pins.isEmpty {
                let pin = pins[index % pins.count]
                HStack {
                    Button {
                        client.jump(pin.id)
                        index = (index+1)%pins.count
                    } label: {
                        HStack(spacing:10) {
                            Image(systemName:"pin.fill").foregroundStyle(p.primary)
                            Text(ui("Закреплено · %@", pins.count)).bold().foregroundStyle(p.primary)
                            Text(verbatim:pin.synopsis).foregroundStyle(p.muted).lineLimit(1)
                            Spacer(minLength:0)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    Glyph("list.bullet",ui("Все закреплённые")) { client.panel = .pins(row.id) }
                }.padding(.leading,12).padding(.trailing,6).padding(.vertical,2)
                    .font(.caption).background(p.ink.opacity(0.04),in:RoundedRectangle(cornerRadius:10))
                    .padding(.horizontal,14).padding(.bottom,10)
            }
        }.background(p.canvas.opacity(0.88)).onChange(of:client.selected) { _,_ in index = 0 }
    }
}
