import SwiftUI
import TaktCore
import AppKit

extension Panel {
    var title:String {
        switch self {
        case .settings: return ui("Настройки")
        case .search(let id): return id > 0 ? ui("Поиск в диалоге") : ui("Поиск в Такте")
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
        case .search(let id): FindPanel(chat:id)
        case .create(let group): StartChat(group:group)
        case .profile(let profile): ProfilePanel(profile:profile)
        case .members(let id): GroupPanel(id:id)
        case .feeds: FeedsPanel()
        case .shared(let id): FindPanel(chat:id,shared:true)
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

private struct ResultLine:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var body:some View {
        let chat = row["chat_id"].int
        Button { client.enter(chat,message:row.id) } label: {
            HStack(alignment:.top,spacing:10) {
                Portrait(row:row,size:33)
                VStack(alignment:.leading,spacing:5) {
                    HStack {
                        Text(verbatim:row["sender"].string).font(.headline)
                        if row["chat_title"].present { Text(verbatim:row["chat_title"].string).foregroundStyle(.secondary).lineLimit(1) }
                        Spacer()
                        Text(row.stamp("created_at")).font(.caption)
                    }
                    Text(verbatim:row.synopsis).font(.callout).lineLimit(3)
                }
            }.frame(maxWidth:.infinity,alignment:.leading).multilineTextAlignment(.leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

private struct FindPanel:View {
    @EnvironmentObject var client:MacClient
    let chat:Int
    var shared = false
    @State private var query = ""
    @State private var sender = ""
    @State private var kind = "all"
    @State private var useDates = false
    @State private var from = Date.now.addingTimeInterval(-7*86400)
    @State private var until = Date.now
    @State private var rows = [Value]()
    @State private var before = 0
    @State private var busy = false
    @State private var token = UUID()
    @FocusState private var focus:Bool
    private var version:String { "\(kind)/\(query)/\(sender)/\(useDates)/\(from)/\(until)" }
    private var choices:[String] { shared ? ["media","photos","videos","gifs","stickers","files","links"] : ["all","media","files","audio","links"] }
    private var filtered:[Value] {
        if !shared || query.trimmed.isEmpty { return rows }
        return rows.filter { row in
            row.synopsis.localizedCaseInsensitiveContains(query) || row.attachments.contains { $0.safeName.localizedCaseInsensitiveContains(query) }
        }
    }
    private static var names: [String: String] { ["all":ui("Все"),"media":ui("Медиа"),"photos":ui("Фото"),"videos":ui("Видео"),"gifs":"GIF","stickers":ui("Стикеры"),
                                "files":ui("Файлы"),"audio":ui("Аудио"),"links":ui("Ссылки")] }
    var body:some View {
        VStack(spacing:11) {
            HStack {
                TextField(shared ? ui("Среди загруженных") : ui("Сообщение или файл"),text:$query).focused($focus)
                if !shared { TextField("Автор",text:$sender).frame(maxWidth:156) }
            }
            Picker("Тип",selection:$kind) {
                ForEach(choices,id:\.self) { option in Text(Self.names[option] ?? "").tag(option) }
            }.pickerStyle(.segmented).labelsHidden()
            if !shared {
                HStack {
                    Toggle("Период",isOn:$useDates)
                    if useDates {
                        DatePicker("С",selection:$from,displayedComponents:.date).fixedSize()
                        DatePicker("По",selection:$until,in:from...,displayedComponents:.date).fixedSize()
                    }
                    Spacer()
                }
            }
            if busy && rows.isEmpty { ProgressView().controlSize(.small) }
            else if filtered.isEmpty && before == 0 {
                EmptyList(!shared && chat == 0 && query.isEmpty && sender.isEmpty && kind == "all" ? ui("Введите текст или выберите фильтр") : ui("Здесь ничего нет"))
            }
            ScrollView {
                LazyVStack(spacing:6) {
                    ForEach(filtered,id:\.id) { row in
                        ListPanel {
                            ResultLine(row:row)
                            if shared && !row.attachments.isEmpty { MediaStrip(row:row,limit:380,sharedChat:chat) }
                            if shared && row["media"].present { StickerMessage(media:row["media"]) }
                            if shared && kind == "links" {
                                ForEach(row["links"].items,id:\.string) { item in
                                    if let url = LinkPolicy.external(item.string) { Link(item.string,destination:url).lineLimit(1) }
                                }
                            }
                        }
                    }
                    if before > 0 { Button("Загрузить ещё") { Task { await load(next:true) } }.disabled(busy) }
                }
            }
        }.task(id:shared ? kind : version) {
            if shared && kind == "all" { kind = "media"; return }
            await load(next:false)
        }.onAppear { if !shared { focus = true } }
    }
    @MainActor private func load(next:Bool) async {
        let request = UUID()
        token = request
        busy = true
        if !next { before = 0; rows = [] }
        defer { if token == request { busy = false } }
        do {
            var params = ["kind":kind]
            if before > 0 { params["before"] = String(before) }
            let result:Value
            if shared {
                params["limit"] = "24"
                result = try await client.api.send("chats/\(chat)/shared",query:params)
            } else {
                if !next { try await Task.sleep(for:.milliseconds(270)) }
                if useDates {
                    let c = Calendar.current
                    let iso = ISO8601DateFormatter()
                    iso.formatOptions.insert(.withFractionalSeconds)
                    params["from"] = iso.string(from:c.startOfDay(for:from))
                    params["until"] = iso.string(from:c.date(byAdding:.day,value:1,to:c.startOfDay(for:until)) ?? until)
                }
                params["q"] = query.trimmed
                params["sender"] = sender.trimmed
                if chat > 0 { params["chat_id"] = String(chat) }
                result = try await client.api.send("search",query:params)
            }
            guard request == token, !Task.isCancelled else { return }
            let candidates = result[shared ? "messages" : "results"].items
            var ids = Set(rows.map(\.id))
            rows += candidates.filter { ids.insert($0.id).inserted }
            before = result["next_before"].int
        } catch { if token == request && !Task.isCancelled { client.handle(error) } }
    }
}

private struct PinsPanel:View {
    @EnvironmentObject var client:MacClient
    let chat:Int
    @State private var pins = [Value]()
    @State private var busy = true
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
    @State private var result:Value = .none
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
                                if person.id == client.account.id {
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
