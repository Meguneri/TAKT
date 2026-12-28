import SwiftUI
import TaktCore
import AppKit

struct EditPanel:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    @LocalState private var bodyText = ""
    @LocalState private var busy = false
    var body:some View {
        VStack(alignment:.leading) {
            TextEditor(text:$bodyText).font(.body).frame(minHeight:180).padding(7)
                .background(client.palette.panel,in:RoundedRectangle(cornerRadius:10))
            HStack {
                Text("\(bodyText.unicodeScalars.count) / 12000").foregroundStyle(.secondary)
                Spacer()
                Button("Сохранить") {
                    guard client.current.writable, client.selected == row["chat_id"].int else { return }
                    let admission = client.current.admission
                    busy = true
                    client.perform {
                        defer { busy = false }
                        _ = try await client.api.edit(row.id,text:bodyText,admission:admission)
                        client.panel = nil
                        try await client.reloadVisible(row)
                        try await client.refresh()
                    }
                }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                    .disabled(bodyText.trimmed.isEmpty || bodyText.unicodeScalars.count > 12000 || bodyText == row["body"].string || busy)
            }
        }.onAppear { bodyText = row["body"].string }
    }
}

struct ExcerptPanel:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    @LocalState private var quote = ""
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Выделите фрагмент, на который отвечаете").font(.callout).foregroundStyle(.secondary)
            ReadSelection(source:RichText.runs(row["body"].string).map(\.text).joined(),quote:$quote)
                .frame(minHeight:116).padding(9).background(client.palette.panel,in:RoundedRectangle(cornerRadius:12))
            if !quote.trimmed.isEmpty {
                let detail = MessageExcerpt(row,selection:quote)
                Quote(sender:row["sender"].string,excerpt:detail.text,swatch:client.palette.quote(true),preview:detail)
            }
            HStack {
                Spacer()
                Button("Ответить на фрагмент") {
                    client.reply(row,excerpt:quote)
                    client.panel = nil
                }.disabled(quote.trimmed.isEmpty || quote.unicodeScalars.count > 12000)
                    .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }
        }
    }
}

private struct ReadSelection:NSViewRepresentable {
    let source:String
    @Binding var quote:String
    final class Driver:NSObject,NSTextViewDelegate {
        let binding:Binding<String>
        init(_ binding:Binding<String>) { self.binding = binding }
        func textViewDidChangeSelection(_ notification:Notification) {
            guard let view = notification.object as? NSTextView, let range = Range(view.selectedRange(),in:view.string)
            else { return }
            binding.wrappedValue = String(view.string[range])
        }
    }
    func makeCoordinator() -> Driver { Driver($quote) }
    func makeNSView(context:Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        if let view = scroll.documentView as? NSTextView {
            view.string = source
            view.isEditable = false
            view.isSelectable = true
            view.isRichText = false
            view.font = .systemFont(ofSize:15)
            view.drawsBackground = false
            view.delegate = context.coordinator
        }
        scroll.drawsBackground = false
        return scroll
    }
    func updateNSView(_ view:NSScrollView,context:Context) {}
}

struct LaterPanel:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    @LocalState private var when = Date.now.addingTimeInterval(3600)
    @LocalState private var note = ""
    @LocalState private var onLaunch = false
    @LocalState private var busy = false
    private var inbox:Bool { row["message_id"].int > 0 }
    var body:some View {
        ListPanel {
            Text(verbatim:row.synopsis).lineLimit(3)
            HStack {
                Button("Через час") { when = Date.now.addingTimeInterval(3600); onLaunch = false }
                Button("Завтра в 9") {
                    let calendar = Calendar.current
                    let start = calendar.startOfDay(for:.now)
                    if let next = calendar.date(byAdding:.day,value:1,to:start),
                       let nine = calendar.date(bySettingHour:9,minute:0,second:0,of:next) { when = nine; onLaunch = false }
                }
            }
            DatePicker("Напомнить",selection:$when,in:Date.now...).disabled(onLaunch)
            Toggle("При следующем открытии Такта",isOn:$onLaunch)
            TextField("Заметка",text:$note,axis:.vertical).lineLimit(2...5)
            HStack {
                Text("\(note.count) / 500").foregroundStyle(.secondary)
                Spacer()
                Button("Запомнить") {
                    busy = true
                    client.perform {
                        defer { busy = false }
                        if onLaunch {
                            let path = inbox ? "inbox/\(row.id)" : "messages/\(row.id)/later"
                            try await client.api.send(path,inbox ? .patch : .post,["remind_at":.text("next-session:"+String.newID),
                                                                                  "note":.text(note),"status":"later"])
                        } else { try await client.api.schedule(row,at:when,note:note) }
                        client.panel = nil
                        client.show(ui("Напоминание добавлено во входящие"))
                        try await client.refresh()
                    }
                }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                    .disabled(busy || note.unicodeScalars.count > 500 || (!onLaunch && when <= Date.now))
            }
        }.onAppear {
            note = row["note"].string
            if let saved = row["remind_at"].string.taktDate, saved > .now { when = saved }
            onLaunch = row["remind_at"].string.hasPrefix("next-session:")
        }
    }
}

struct ForwardPanel:View {
    @EnvironmentObject var client:MacClient
    let rows:[Value]
    @LocalState private var filter = ""
    @LocalState private var selected = ForwardTargets()
    @LocalState private var busy = false
    private var dialogs:[Value] { client.chats.filter { $0.writable && (filter.isEmpty || $0.title.localizedCaseInsensitiveContains(filter)) } }
    var body:some View {
        VStack {
            ScrollView {
                LazyVStack(alignment:.leading,spacing:5) {
                    ForEach(rows,id:\.id) { row in
                        let detail = MessageExcerpt(row,forwarding:true)
                        Quote(sender:row["sender"].string.nilIfEmpty ?? ui("Сообщение"),excerpt:detail.text,
                              swatch:client.palette.quote(row.mine),preview:detail,forwarding:true)
                    }
                }
            }.frame(height:rows.count > 1 ? 144 : 78)
            TextField("Найти чат",text:$filter)
            ScrollView {
                LazyVStack {
                    ForEach(dialogs,id:\.id) { row in
                        Button {
                            selected.toggle(row)
                        } label: {
                            HStack {
                                Portrait(row:row,size:35)
                                Text(verbatim:row.title)
                                Spacer()
                                Image(systemName:selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                            }.padding(.vertical,5).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
            }
            HStack {
                Text(ui("Сообщений · %@", rows.count)).foregroundStyle(.secondary)
                Spacer()
                Button(ui("Переслать в чаты · %@", selected.count)) {
                    let targets = selected
                    busy = true
                    client.perform {
                        defer { busy = false }
                        try client.queueForwards(rows,targets:targets)
                        try await client.waitForWrites()
                        client.selectedMessages = []
                        client.panel = nil
                        client.show(ui("Добавлено в очередь отправки"))
                    }
                }.buttonStyle(.borderedProminent).disabled(selected.isEmpty || busy)
            }
        }.onChange(of:client.chats) { _,chats in selected.reconcile(chats) }
    }
}

struct ReportPanel:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    @LocalState private var reason = "harassment"
    @LocalState private var details = ""
    @LocalState private var busy = false
    var body:some View {
        ListPanel {
            Text(verbatim:row["sender"].string).font(.headline)
            Text(verbatim:row.synopsis).lineLimit(5)
            Picker("Причина",selection:$reason) {
                Text("Травля").tag("harassment")
                Text("Спам").tag("spam")
                Text("Мошенничество").tag("scam")
                Text("Другое").tag("other")
            }
            TextField("Что произошло?",text:$details,axis:.vertical).lineLimit(3...6)
            Text("Модераторы получат жалобу и содержимое этого сообщения.").font(.caption).foregroundStyle(.secondary)
            Button("Отправить жалобу") {
                let owner = client.account.id, token = client.generation, room = client.current
                busy = true
                client.perform {
                    defer { busy = false }
                    guard room.sameAdmission(as:client.current), client.canSubmitReport(for:row) else { return }
                    let data = try await client.api.send("messages/\(row.id)/reports",.post,["reason":.text(reason),"details":.text(details)])
                    guard client.acceptReport(data,for:row,in:room,owner:owner,generation:token) else { return }
                    if case .report(let shown)? = client.panel, shown.id == row.id { client.panel = nil }
                    client.show(data["duplicate"].flag ? ui("Жалоба уже рассматривается") : ui("Жалоба №%@ принята", data["report_id"].int))
                }
            }.disabled(details.unicodeScalars.count > 500 || busy || !client.canSubmitReport(for:row)).buttonStyle(.borderedProminent)
        }
    }
}

struct AnalysisPanel:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var quotes:ReviewedQuotes
    @LocalState private var config:Value = .none
    @LocalState private var result:Value = .none
    @LocalState private var loading = false
    @LocalState private var failure = ""
    init(rows:[Value]) { _quotes = LocalState(initialValue:ReviewedQuotes(rows)) }
    var body:some View {
        ScrollView {
            if result.present { response }
            else {
                VStack(alignment:.leading,spacing:12) {
                    if !failure.isEmpty { Text(failure).foregroundStyle(.orange) }
                    if config.present && !config["available"].flag {
                        Text("Разбор с ИИ на этом сервере недоступен. Ничего не отправлено.")
                    }
                    Text(verbatim:config["privacy_notice"].string).font(.callout).foregroundStyle(.secondary)
                    TextField("Вопрос",text:$quotes.question,axis:.vertical).lineLimit(2...5)
                    ForEach($quotes.lines) { $line in
                        HStack(alignment:.top) {
                            Text(verbatim:line.participant).font(.headline)
                            TextField("Текст цитаты",text:$line.text,axis:.vertical).lineLimit(1...8)
                            Glyph("xmark",ui("Убрать цитату")) { quotes.lines.removeAll { $0.id == line.id } }
                        }
                    }
                    Text(ui("До 40 цитат по 3000 символов · %@ / 24000 · до 8 участников", quotes.total)).font(.caption)
                    Text("Проверьте текст. Уберите личные сведения, которые вы не хотите передавать. Вложения и соседние сообщения не включаются.").font(.caption)
                    Toggle("Разрешаю отправить показанный текст в OpenAI для одного разбора",isOn:$quotes.confirmed)
                    Button("Начать разбор") { submit() }
                        .buttonStyle(.borderedProminent).disabled(!config["available"].flag || !quotes.valid || !quotes.confirmed || loading)
                    if loading { ProgressView().controlSize(.small) }
                }.disabled(loading)
                    .onChange(of:quotes.question) { _,_ in quotes.confirmed = false }
                    .onChange(of:quotes.lines) { _,_ in quotes.confirmed = false }
            }
        }.task {
            do { config = try await client.api.send("dispute-analysis/config") }
            catch { failure = error.localizedDescription }
        }
    }
    private func submit() {
        guard config["available"].flag && !loading, let packet = try? quotes.packet() else { return }
        quotes.confirmed = false
        loading = true
        failure = ""
        client.perform {
            defer { loading = false }
            do {
                let data = try await client.api.send("dispute-analysis",.post,packet)
                result = data["analysis"]
            } catch { failure = error.localizedDescription }
        }
    }
    private var response:some View {
        VStack(alignment:.leading,spacing:12) {
            Text("Разбор может содержать ошибки. Сверяйте выводы с цитатами.").font(.caption)
            Text(verbatim:result["summary"].string).font(.headline)
            ForEach(result["positions"].items,id:\.participantKey) { row in
                ListPanel {
                    Text(ui("Участник %@", row["participant"].string)).bold()
                    Text(verbatim:row["position"].string)
                    evidence(row)
                }
            }
            ListPanel {
                Text("Вывод").bold()
                Text(verbatim:result["assessment"]["conclusion"].string)
                evidence(result["assessment"])
                ForEach(Array(result["uncertainties"].items.enumerated()),id:\.offset) { _,note in Text(verbatim:note.string) }
            }
            Text("Следующий шаг").font(.headline)
            Text(verbatim:result["next_step"].string)
        }.textSelection(.enabled)
    }
    @ViewBuilder private func evidence(_ row:Value) -> some View {
        ForEach(row["evidence"].items,id:\.int) { number in
            if quotes.lines.indices.contains(number.int-1) {
                let line = quotes.lines[number.int-1]
                Button("№\(number.int) · \(line.text)") { client.jump(line.id) }.lineLimit(2).buttonStyle(.link)
            }
        }
    }
}

private extension Value {
    var participantKey:String { self["participant"].string }
}
