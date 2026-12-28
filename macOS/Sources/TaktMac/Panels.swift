import SwiftUI
import TaktCore
import AppKit

extension Panel {
    var title:String {
        switch self {
        case .settings: return ui("Настройки")
        case .search: return ui("Поиск в Такте")
        case .create(let group): return group ? ui("Новая группа") : ui("Новый диалог")
        case .profile: return ui("Профиль")
        case .members: return ui("Участники")
        case .feeds: return ui("Каталог лент")
        case .shared: return ui("Материалы")
        case .pins: return ui("Закреплённые сообщения")
        case .notifications: return ui("Уведомления")
        case .summary: return ui("Сводка")
        case .later: return ui("Напомнить позже")
        case .forward: return ui("Переслать")
        case .emoji,.stickers: return ui("Эмодзи и стикеры")
        case .report: return ui("Пожаловаться")
        case .analysis: return ui("Разобрать ситуацию с ИИ")
        case .viewer: return ui("Просмотр")
        case .help: return ui("Поддержка")
        case .transcript: return ui("Расшифровка")
        case .web: return ui("Медиа")
        case .sharedLink: return ui("Приглашение в группу")
        case .reactions: return ui("Реакции")
        case .edit: return ui("Изменить сообщение")
        case .quote: return ui("Цитата")
        case .reports(let team): return team ? ui("Модерация") : ui("Мои жалобы")
        case .admin: return ui("Администрирование")
        #if PRIVATE_REVIEW
        case .privateRooms: return ui("Приватные чаты")
        #endif
        }
    }
}

struct PanelScreen:View {
    @EnvironmentObject var client:MacClient
    let panel:Panel
    var body:some View {
        Group {
            switch panel {
            case .settings(let page): PreferencesView(page:page)
            case .web(let link): ProviderView(url:link)
            case .viewer(let items,let index,let origin): Viewer(items,at:index,origin:origin).id(origin)
            default:
                VStack(alignment:.leading,spacing:15) {
                    HStack {
                        Text(panel.title).font(.system(size:20,weight:.bold,design:.rounded))
                        Spacer()
                        Glyph("xmark",ui("Закрыть")) { client.panel = nil }.keyboardShortcut(.cancelAction)
                    }
                    Divider()
                    content
                }
                .padding(20)
                .frame(minWidth:498,idealWidth:622,maxWidth:920,minHeight:310,idealHeight:500,maxHeight:790,alignment:.topLeading)
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity).foregroundStyle(client.palette.ink)
            .background(client.palette.canvas)
    }
    @ViewBuilder private var content:some View {
        switch panel {
        case .search(let id,let query): FindPanel(chat:id,query:query)
        case .create(let group): StartChat(group:group)
        case .profile(let profile): ProfilePanel(profile:profile)
        case .members(let id): GroupPanel(id:id)
        case .feeds: FeedsPanel()
        case .shared(let id,let bookmark):
            if bookmark.map({ client.canRestore($0) }) != false {
                FindPanel(chat:id,shared:true,restore:bookmark)
            }
        case .pins(let id): PinsPanel(chat:id)
        case .notifications(let id): NoticeForm(id:id)
        case .summary(let id): SummaryPanel(chat:id)
        case .later(let row): LaterPanel(row:row)
        case .forward(let rows): ForwardPanel(rows:rows)
        case .emoji: EmojiPanel()
        case .stickers: EmojiPanel(source:"sticker")
        case .report(let row): ReportPanel(row:row)
        case .analysis(let rows): AnalysisPanel(rows:rows)
        case .help: HelpPanel()
        case .transcript(let row):
            ScrollView { Text(verbatim:row["transcript"].string).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) }
            Button("Копировать") { client.copy(row["transcript"].string) }
        case .sharedLink(let key): JoinPanel(token:key)
        case .reactions(let row): Reactors(row:row)
        case .edit(let row): EditPanel(row:row)
        case .quote(let row): ExcerptPanel(row:row)
        case .reports(let all): ReportsPanel(team:all)
        case .admin: AdminPanel()
        #if PRIVATE_REVIEW
        case .privateRooms: PrivateRoomsPanel()
        #endif
        case .web,.settings,.viewer: EmptyView()
        }
    }
}

struct EmptyList:View {
    let prompt:String
    init(_ prompt:String) { self.prompt = prompt }
    var body:some View {
        Text(prompt).font(.callout).foregroundStyle(.secondary)
            .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.center)
    }
}

struct ListPanel<Content:View>:View {
    @EnvironmentObject var client:MacClient
    let content:Content
    init(@ViewBuilder _ builder:()->Content) { content = builder() }
    var body:some View {
        VStack(alignment:.leading,spacing:10) { content }.padding(13)
            .frame(maxWidth:.infinity,alignment:.leading).background(client.palette.panel,in:RoundedRectangle(cornerRadius:15))
    }
}

private struct SearchThumbnail:View {
    @EnvironmentObject var client:MacClient
    let file:Value
    let origin:MediaOrigin
    @LocalState private var image:NSImage?
    var body:some View {
        ZStack {
            if let image {
                Image(nsImage:image).resizable().scaledToFill()
            } else {
                Image(systemName:file.videoFile ? "film" : "photo").foregroundStyle(.secondary)
            }
        }.frame(width:48,height:48).clipShape(RoundedRectangle(cornerRadius:9))
            .accessibilityHidden(true).task(id:file.id) {
                image = nil
                guard !file["spoiler"].flag, origin.visible(owner:client.account.id,rooms:client.chats) else { return }
                let result = try? await client.media.picture(file)
                guard !Task.isCancelled, origin.visible(owner:client.account.id,rooms:client.chats) else { return }
                image = result
            }
    }
}

struct ResultLine:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var preview:SearchPreview?
    var origin:MediaOrigin?
    var openMaterial:(() -> Void)? = nil
    private var excerpt:Text {
        guard let preview else { return Text(verbatim:row.synopsis) }
        let label:String
        switch preview.source {
        case .message: label = ""
        case .file: label = ui("Имя файла") + " · "
        case .transcript: label = ui("Расшифровка") + " · "
        }
        var text = AttributedString(label)
        for part in preview.parts {
            var item = AttributedString(part.text)
            if part.highlighted {
                item.backgroundColor = client.palette.primary.opacity(0.26)
                item.inlinePresentationIntent = .stronglyEmphasized
            }
            text += item
        }
        return Text(text)
    }

    var body:some View {
        let chat = origin?.chat ?? row["chat_id"].int
        Button {
            if let origin, !origin.visible(owner:client.account.id,rooms:client.chats) { return }
            if let openMaterial { openMaterial() }
            else { client.enter(chat,message:row.id) }
        } label: {
            HStack(alignment:.top,spacing:10) {
                Portrait(row:row,size:33)
                if let file = preview?.thumbnail, let origin {
                    SearchThumbnail(file:file,origin:origin).id(origin)
                }
                VStack(alignment:.leading,spacing:5) {
                    HStack {
                        Text(verbatim:row["sender"].string).font(.headline).lineLimit(1)
                        if row["chat_title"].present { Text(verbatim:row["chat_title"].string).foregroundStyle(.secondary).lineLimit(1) }
                        Spacer()
                        Text(row.stamp("created_at")).font(.caption)
                    }
                    excerpt.font(.callout).lineLimit(4)
                }
            }.frame(maxWidth:.infinity,alignment:.leading).multilineTextAlignment(.leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

private struct FindPanel:View {
    @EnvironmentObject var client:MacClient
    let shared:Bool
    @LocalState private var chat:Int
    @LocalState private var query:String
    init(chat:Int,shared:Bool = false,query:String = "",restore:SharedReturn? = nil) {
        self.shared = shared
        _chat = LocalState(initialValue:chat)
        _query = LocalState(initialValue:query)
        _kind = LocalState(initialValue:restore?.kind ?? (shared ? "media" : "all"))
        _restore = LocalState(initialValue:restore)
    }
    @LocalState private var sender = ""
    @LocalState private var kind:String
    @LocalState private var restore:SharedReturn?
    @LocalState private var anchor:Int?
    @LocalState private var failed = false
    @LocalState private var useFrom = false
    @LocalState private var useUntil = false
    @LocalState private var from = Calendar.current.date(byAdding:.day,value:-7,to:.now) ?? Date.now
    @LocalState private var until = Date.now
    @LocalState private var rows = [SearchItem]()
    @LocalState private var filteredShared = [SearchItem]()
    @LocalState private var before = 0
    @LocalState private var busy = false
    @LocalState private var token = UUID()
    @FocusState private var focus:Bool
    private struct Filters:Equatable {
        let generation:Int, chat:Int, kind:String, query:String, sender:String, dates:SearchDates
        var isEmpty:Bool { chat == 0 && kind == "all" && query.isEmpty && sender.isEmpty && dates.isEmpty }
    }
    private struct FilteredMedia:Equatable {
        let count:Int, query:String, token:UUID
    }
    private var version:Filters {
        Filters(generation:client.generation,chat:chat,kind:kind,query:shared ? "" : query.trimmed,
                sender:sender.trimmed,dates:SearchDates(from:useFrom ? from : nil,through:useUntil ? until : nil))
    }
    private var choices:[String] { shared ? ["media","photos","videos","gifs","stickers","files","links"] : ["all","media","files","audio","links"] }
    private var filtered:[SearchItem] {
        let items = shared && !query.trimmed.isEmpty ? filteredShared : rows
        return items.filter { !client.removedMaterials.contains($0.row.id) && $0.origin.visible(owner:client.account.id,rooms:client.chats) }
    }
    private var scopes:[Value] {
        client.chats.filter { $0.id > 0 && !$0["removed_at"].present && !$0["trashed_at"].present }
    }
    private var matchingChats:[Value] {
        guard !shared, chat == 0, !query.trimmed.isEmpty, sender.trimmed.isEmpty, kind == "all", version.dates.isEmpty else { return [] }
        return Array(scopes.filter { SearchPreview.matches(chat:$0,query:query) }.prefix(8))
    }
    private var startDay:some View {
        HStack(spacing:6) {
            Toggle("С",isOn:$useFrom)
            DatePicker("С",selection:$from,displayedComponents:.date).labelsHidden().disabled(!useFrom)
        }.fixedSize()
    }
    private var endDay:some View {
        HStack(spacing:6) {
            Toggle("По",isOn:$useUntil)
            DatePicker("По",selection:$until,displayedComponents:.date).labelsHidden().disabled(!useUntil)
        }.fixedSize()
    }
    private static var names: [String: String] { ["all":ui("Все"),"media":ui("Медиа"),"photos":ui("Фото"),"videos":ui("Видео"),"gifs":"GIF","stickers":ui("Стикеры"),
                                "files":ui("Файлы"),"audio":ui("Аудио"),"links":ui("Ссылки")] }
    var body:some View {
        VStack(spacing:11) {
            HStack {
                TextField(shared ? ui("Среди загруженных") : ui("Сообщение или файл"),text:$query).focused($focus)
                    .disabled(restore != nil)
                if !shared { TextField("Автор",text:$sender).frame(maxWidth:156) }
            }
            Picker("Тип",selection:$kind) {
                ForEach(choices,id:\.self) { option in Text(Self.names[option] ?? "").tag(option) }
            }.pickerStyle(.segmented).labelsHidden()
            if !shared {
                Picker("Искать в",selection:$chat) {
                    Text("Все диалоги").tag(0)
                    ForEach(scopes,id:\.id) { room in
                        Text(verbatim:room.title).lineLimit(1).tag(room.id)
                    }
                }.pickerStyle(.menu)
                ViewThatFits(in:.horizontal) {
                    HStack(spacing:16) { Text("Период"); startDay; endDay }.fixedSize()
                    VStack(alignment:.leading,spacing:6) { startDay; endDay }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
            let matches = matchingChats
            let results = filtered
            if !shared && !version.dates.isValid {
                EmptyList(ui("Дата начала позже даты окончания"))
            }
            else if busy && rows.isEmpty { ProgressView().controlSize(.small) }
            else if failed && rows.isEmpty {
                Button("Повторить") { Task { await load(next:false) } }
            }
            else if results.isEmpty && matches.isEmpty && before == 0 {
                EmptyList(!shared && version.isEmpty ? ui("Введите текст или выберите фильтр") : ui("Здесь ничего нет"))
            }
            ScrollViewReader { proxy in
              ScrollView {
                LazyVStack(spacing:6) {
                    if !matches.isEmpty {
                        Text("Найденные диалоги").font(.caption).foregroundStyle(.secondary)
                        ForEach(matches,id:\.id) { room in
                            Button { client.enter(room.id) } label: {
                                ListPanel {
                                    HStack {
                                        Portrait(row:room,size:32)
                                        Text(verbatim:room.title).lineLimit(1)
                                        Spacer()
                                        Image(systemName:"chevron.right").foregroundStyle(.secondary)
                                    }.contentShape(Rectangle())
                                }
                            }.buttonStyle(.plain).help("Открыть диалог")
                        }
                        if !results.isEmpty { Text("Совпадения в сообщениях").font(.caption).foregroundStyle(.secondary) }
                    }
                    ForEach(results,id:\.row.id) { item in
                        let row = item.row
                        ListPanel {
                            ResultLine(row:row,preview:shared && query.trimmed.isEmpty ? nil : item.preview,origin:item.origin,
                                       openMaterial:shared ? { client.openMaterial(item,kind:kind,query:query,rows:rows) } : nil)
                            if shared && !row.attachments.isEmpty { MediaStrip(row:row,limit:380,sharedChat:chat) }
                            if shared && row["media"].present { StickerMessage(media:row["media"]) }
                            if shared && kind == "links" {
                                ForEach(row["links"].items,id:\.string) { item in
                                    if let url = LinkPolicy.external(item.string) { Link(item.string,destination:url).lineLimit(1) }
                                }
                            }
                        }.id(row.id)
                    }
                    if before > 0 { Button("Загрузить ещё") { Task { await load(next:true) } }.disabled(busy) }
                }
              }.onChange(of:anchor.flatMap { id in results.contains(where:{ $0.row.id == id }) ? id : nil }) { _,target in
                  guard let target else { return }
                  proxy.scrollTo(target,anchor:.center)
                  anchor = nil
              }
            }
        }.task(id:version) {
            if let restore, kind != restore.kind { self.restore = nil }
            await load(next:false)
        }.task(id:FilteredMedia(count:rows.count,query:query,token:token)) {
            guard shared else { return }
            filteredShared = []
            guard !query.trimmed.isEmpty else { return }
            let matches = await SearchItem.filter(rows,query:query)
            if !Task.isCancelled { filteredShared = matches }
        }.onAppear { if !shared { focus = true } }
            .onDisappear { token = UUID() }
            .onChange(of:scopes.map(\.id)) { _, ids in
                if chat > 0 && !ids.contains(chat) { client.panel = nil }
            }
    }
    @MainActor private func load(next:Bool) async {
        let request = UUID(), filter = version, owner = client.account.id, rooms = client.chats
        token = request
        busy = true
        failed = false
        if !next { before = 0; rows = []; filteredShared = []; anchor = nil }
        defer { if token == request { busy = false } }
        do {
            var params = ["kind":filter.kind]
            if shared {
                params["limit"] = "24"
            } else {
                guard !filter.isEmpty, let bounds = filter.dates.parameters else { return }
                if !next { try await Task.sleep(for:.milliseconds(270)) }
                guard !Task.isCancelled, token == request, filter == version else { return }
                params.merge(bounds) { _, date in date }
                params["q"] = String(filter.query.unicodeScalars.prefix(200))
                params["sender"] = String(filter.sender.unicodeScalars.prefix(80))
                if filter.chat > 0 { params["chat_id"] = String(filter.chat) }
            }
            var cursor = before
            let route = shared ? "chats/\(chat)/shared" : "search"
            if let bookmark = restore, !next {
                let page = try await bookmark.reload { before in
                    guard request == token, version == filter, client.canRestore(bookmark) else { throw CancellationError() }
                    return try await client.api.send(route,query:["before":String(before),"kind":bookmark.kind,"limit":"50"])
                }
                guard request == token, version == filter, !Task.isCancelled, client.canRestore(bookmark) else { return }
                guard let page else {
                    client.panel = nil
                    client.show(ui("Сообщение недоступно"))
                    return
                }
                let restored = await SearchItem.prepare(page.rows,query:"",chat:chat,owner:owner,rooms:rooms)
                guard request == token, version == filter, !Task.isCancelled, client.canRestore(bookmark) else { return }
                rows = restored
                before = page.before
                query = bookmark.query
                anchor = bookmark.message
                restore = nil
                return
            }
            while request == token && version == filter && !Task.isCancelled {
                if cursor > 0 { params["before"] = String(cursor) }
                let result = try await client.api.send(route,query:params)
                guard request == token, version == filter, !Task.isCancelled else { return }
                let candidates = result[shared ? "messages" : "results"].items
                cursor = try SearchPreview.nextCursor(result,previous:cursor)
                let hits = await SearchItem.prepare(candidates,query:filter.query,chat:chat,owner:owner,rooms:rooms)
                guard request == token, version == filter, !Task.isCancelled else { return }
                var ids = Set(rows.map(\.row.id))
                let fresh = hits.filter { $0.origin.visible(owner:client.account.id,rooms:client.chats) && ids.insert($0.row.id).inserted }
                if !fresh.isEmpty || !candidates.isEmpty || cursor == 0 {
                    rows += fresh
                    before = cursor
                    break
                }
            }
        } catch {
            guard token == request, !Task.isCancelled, !(error is CancellationError) else { return }
            if restore != nil, let failure = error as? ServiceError, [403,404].contains(failure.status) {
                client.panel = nil
            }
            failed = true
            client.handle(error)
        }
    }
}

private struct PinsPanel:View {
    @EnvironmentObject var client:MacClient
    let chat:Int
    @LocalState private var pins = [Value]()
    @LocalState private var busy = true
    var body:some View {
        if busy { ProgressView().controlSize(.small) }
        else if pins.isEmpty { EmptyList(ui("Нет закреплённых сообщений")) }
        ScrollView {
            LazyVStack {
                ForEach(pins,id:\.id) { row in
                    HStack {
                        ResultLine(row:row)
                        if !row.deleted, let channel = client.chats.first(where:{ $0.id == chat && $0.writable }) {
                            Glyph("pin.slash",ui("Открепить")) {
                                client.perform {
                                    pins = try await client.api.setPinned(row.id,on:false,admission:channel.admission)
                                    try await client.reloadVisible(row)
                                }
                            }
                        }
                    }.padding(.vertical,5)
                    Divider()
                }
            }
        }.task {
            defer { busy = false }
            do { pins = try await client.api.send("chats/\(chat)/pinned")["pinned_messages"].items }
            catch { client.handle(error) }
        }
    }
}

private struct SummaryPanel:View {
    @EnvironmentObject var client:MacClient
    let chat:Int
    @LocalState private var result:Value = .none
    private var labels: [String: String] { ["decisions":ui("Решения"),"actions":ui("Следующие шаги"),"files":ui("Материалы")] }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:11) {
                Text(ui("По последним сообщениям · %@", result["source_count"].int)).foregroundStyle(.secondary)
                ForEach(["decisions","actions","files"],id:\.self) { section in
                    if !result[section].items.isEmpty {
                        ListPanel {
                            Text(labels[section] ?? "").font(.headline)
                            ForEach(result[section].items,id:\.summaryKey) { entry in
                                Button {
                                    client.enter(chat,message:entry["message_id"].int)
                                } label: {
                                    HStack {
                                        Text(verbatim:entry.first("text","name","body")).lineLimit(4)
                                        Spacer()
                                        Text(verbatim:entry["sender"].string).font(.caption).foregroundStyle(.secondary)
                                        Image(systemName:"chevron.right")
                                    }.multilineTextAlignment(.leading)
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }.task {
            do { result = try await client.api.send("chats/\(chat)/summary") }
            catch { client.handle(error) }
        }
    }
}

extension Value {
    var summaryKey:String { self["message_id"].string + "-" + first("attachment_id","text","name") }
}

private struct Reactors:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var body:some View {
        ScrollView {
            VStack {
                ForEach(row["reactions"].items,id:\.emoji) { entry in
                    ListPanel {
                        Text("\(entry.emoji)  \(entry["count"].int)").font(.title3)
                        ForEach(entry["users"].items,id:\.id) { person in
                            HStack {
                                Portrait(row:person,size:30)
                                Text(verbatim:person.title)
                                Spacer()
                                if person.id == client.account.id && client.current.canReact {
                                    Button("Убрать") { client.react(row,emoji:entry.emoji); client.panel = nil }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
