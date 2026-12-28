import SwiftUI
import TaktCore

private enum ConsolePage:String,CaseIterable,Identifiable {
    case overview,queue,registrations,log
    var id:String { rawValue }
    var title:String {
        switch self {
        case .overview: return ui("Обзор")
        case .queue: return ui("Обращения")
        case .registrations: return ui("Регистрации")
        case .log: return ui("Журнал")
        }
    }
}
private var caseKinds: [String: String] { ["account":ui("Аккаунт"),"message":ui("Сообщение"),"bug":ui("Ошибка"),"complaint":ui("Жалоба")] }
private var statusTexts: [String: String] { ["open":ui("Новое"),"in_progress":ui("В работе"),"done":ui("Завершено"),"submitted":ui("Создано"),
                           "dismissed":ui("Отклонено"),"removed":ui("Удалено"),"reviewed":ui("Проверено")] }

private func caseTime(_ row:Value) -> String {
    row["created_at"].string.taktDate?.formatted(date:.abbreviated,time:.shortened) ?? ""
}

struct AdminPanel:View {
    @EnvironmentObject var client:MacClient
    @Environment(\.scenePhase) private var scenePhase
    @LocalState private var page:ConsolePage = .overview
    @LocalState private var kind = ""
    @LocalState private var status = ""
    @LocalState private var stats:Value = .none
    @LocalState private var rows:[Value] = []
    @LocalState private var more = false
    @LocalState private var working = false
    @LocalState private var issue = ""
    @LocalState private var token = UUID()
    @LocalState private var refresh = UUID()
    @LocalState private var edits:[String:AdminEdit] = [:]
    @LocalState private var registrations = RegistrationUpdates()
    @LocalState private var registrationError = false
    @LocalState private var needsVerification = false
    private var active:Bool {
        guard case .admin? = client.panel else { return false }
        return client.currentRecipient && client.active && scenePhase == .active && client.latestSecurity["admin"].flag
    }
    private var requestKey:String { page.rawValue+"-"+kind+"-"+status+"-"+refresh.uuidString }
    var body:some View {
        if client.latestSecurity["admin"].flag {
            VStack(alignment:.leading,spacing:14) {
                HStack {
                    Picker("Раздел",selection:$page) {
                        ForEach(ConsolePage.allCases) { Text($0.title).tag($0) }
                    }.pickerStyle(.segmented).labelsHidden()
                    Glyph("arrow.clockwise",ui("Обновить")) { refresh = UUID() }
                }
                if active && (!needsVerification || registrationError) { registrationNotice }
                if page == .queue {
                    HStack {
                        Picker("Тип",selection:$kind) {
                            Text("Все категории").tag("")
                            ForEach(caseKinds.keys.sorted(),id:\.self) { Text(caseKinds[$0] ?? "").tag($0) }
                        }
                        Picker("Статус",selection:$status) {
                            Text("Все статусы").tag("")
                            ForEach(["open","in_progress","done"],id:\.self) { Text(statusTexts[$0] ?? "").tag($0) }
                        }
                    }
                }
                if !issue.isEmpty { Text(issue).foregroundStyle(.secondary).textSelection(.enabled) }
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:14) {
                        if page == .overview {
                            if stats.present { Metrics(data:stats) }
                        } else if rows.isEmpty && !working && issue.isEmpty { EmptyList(ui("Пока нет записей")) }
                        else {
                            ForEach(rows.indices,id:\.self) { index in
                                let item = rows[index]
                                switch page {
                                case .queue:
                                    AdminCase(row:item,edit:edit(for:item)) { refresh = UUID() }
                                        .id("\(item["source"].string)-\(item.id)-\(item["status"].string)")
                                case .registrations:
                                    VStack(alignment:.leading,spacing:4) {
                                        Text("@"+item["username"].string).fontWeight(.semibold)
                                        Text(verbatim:["method","source","country"].map { item[$0].string }.filter { !$0.isEmpty }.joined(separator:" · "))
                                        Text(caseTime(item)).font(.caption).foregroundStyle(.secondary)
                                    }
                                case .log: LogItem(row:item)
                                case .overview: EmptyView()
                                }
                                Divider()
                            }
                            if more && !working { Button("Загрузить ещё") { Task { await load(next:true) } } }
                        }
                        if working { ProgressView().controlSize(.small) }
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.trailing,6)
                }.id(requestKey).opacity(active && !needsVerification ? 1 : 0)
                    .disabled(!active || needsVerification).accessibilityHidden(!active || needsVerification)
            }.task(id:requestKey) { await load(next:false) }
                .onChange(of:active) { _,visible in if !visible { needsVerification = true } }
                .task(id:active) { if active { await pollRegistrations() } }
                .onDisappear { stats = .none; rows = []; edits = [:]; token = UUID(); registrations = RegistrationUpdates() }
                .privacySensitive()
        } else { EmptyList(ui("Требуются права администратора")) }
    }
    @ViewBuilder private var registrationNotice:some View {
        if registrationError {
            Text("Регистрации временно недоступны").font(.caption).foregroundStyle(.secondary)
        } else if !registrations.sample.isEmpty {
            HStack {
                VStack(alignment:.leading,spacing:3) {
                    Text(ui("Новых регистраций · %@", registrations.count)).font(.headline)
                    ForEach(registrations.sample,id:\.id) { row in
                        let method = row["method"].string
                        let whereFrom = [method,row["source"].string,row["country"].string,caseTime(row)]
                        Text(verbatim:"@" + row["username"].string + " · " + whereFrom.filter { !$0.isEmpty }.joined(separator:" · "))
                            .font(.caption).lineLimit(1)
                    }
                }
                Spacer()
                Button("Все регистрации") {
                    if page == .registrations { refresh = UUID() }
                    else { page = .registrations }
                }
            }
        }
    }
    @MainActor private func pollRegistrations() async {
        while active && !Task.isCancelled {
            let ticket = token
            do {
                let result = try await client.api.send("admin/registrations")
                guard active, !Task.isCancelled else { return }
                registrationError = false
                needsVerification = false
                // Do not replace another tab, a paginated list or a newer manual load.
                let viewing = page == .registrations && !working && ticket == token && rows.count <= 40
                if registrations.observe(result,viewing:viewing) && viewing {
                    rows = result["items"].items
                    more = result["more"].flag
                }
            } catch {
                guard active, !Task.isCancelled else { return }
                if let failure = error as? ServiceError, [401,403].contains(failure.status) {
                    client.confirmation = nil
                    client.panel = nil
                    client.handle(failure)
                    if failure.status == 403 { try? await client.refreshSecurity() }
                    return
                }
                registrationError = true
            }
            do { try await Task.sleep(nanoseconds:20_000_000_000) }
            catch { return }
        }
    }
    // Refreshing a resolved report rebuilds the queue. Preserve other private
    // drafts within this sheet, never in the account cache or in a decision.
    private func edit(for row:Value) -> Binding<AdminEdit> {
        let key = AdminEdit.key(row)
        return Binding(get:{ edits[key]?.refreshed(row) ?? AdminEdit(row) },set:{ draft in
            edits[key] = draft.hasDraft(row) ? draft : nil
        })
    }
    @MainActor private func load(next:Bool) async {
        guard client.latestSecurity["admin"].flag else { return }
        let ticket = UUID()
        token = ticket
        if !next { stats = .none; rows = []; more = false }
        issue = ""
        working = true
        defer { if ticket == token { working = false } }
        do {
            var query:[String:String] = [:]
            if page != .overview { query["offset"] = String(rows.count) }
            if page == .queue { query["status"] = status; query["kind"] = kind }
            let value = try await client.api.send("admin/"+page.rawValue,query:query)
            guard token == ticket, !Task.isCancelled else { return }
            if page == .registrations && !next {
                registrations.observe(value,viewing:true)
                registrationError = false
            }
            if page == .overview { stats = value }
            else { rows += value["items"].items; more = value["more"].flag }
        } catch {
            guard token == ticket, !Task.isCancelled else { return }
            if let problem = error as? ServiceError, [401,403].contains(problem.status) {
                rows = []; stats = .none; more = false; edits = [:]
                try? await client.refreshSecurity()
                client.handle(error)
            }
            issue = error.localizedDescription
        }
    }
}

private struct Metrics:View {
    @EnvironmentObject var client:MacClient
    let data:Value
    private var users:Value { data["users"] }
    var body:some View {
        let series = data["daily"].items
        let most = max(1,series.map { $0["messages"].int }.max() ?? 0)
        VStack(alignment:.leading,spacing:14) {
            if let instant = data["as_of"].string.taktDate {
                Text(instant.formatted(date:.long,time:.shortened)).font(.caption).foregroundStyle(.secondary)
            }
            HStack(spacing:10) {
                amount(ui("В сети"),users["online"].int)
                amount(ui("Активны за сутки"),users["active_24h"].int)
                amount(ui("Всего"),users["total"].int)
            }
            Grid(alignment:.leading,horizontalSpacing:24,verticalSpacing:8) {
                GridRow { Text("Активны за 7 дней"); Text(users["active_7d"].string) }
                GridRow { Text("Активны за 30 дней"); Text(users["active_30d"].string) }
                GridRow { Text("Регистрации за сутки"); Text(data["registrations_24h"].string) }
                GridRow { Text("Сообщения за сутки"); Text(data["messages_24h"].string) }
                GridRow { Text("Новые обращения"); Text(data["queue"]["open"].string) }
                GridRow { Text("В работе"); Text(data["queue"]["in_progress"].string) }
            }.monospacedDigit()
            Divider()
            Text("Последние 7 дней · UTC").font(.headline)
            Grid(alignment:.leading,horizontalSpacing:12,verticalSpacing:8) {
                GridRow { Text("День"); Text("Сообщения"); Color.clear.frame(height:1); Text("Регистрации") }
                    .foregroundStyle(.secondary).font(.caption)
                ForEach(series.indices,id:\.self) { index in
                    let row = series[index]
                    GridRow {
                        Text(verbatim:String(row["date"].string.suffix(5)))
                        Text(row["messages"].string)
                        GeometryReader { box in
                            Capsule().fill(client.palette.primary)
                                .frame(width:box.size.width*CGFloat(row["messages"].int)/CGFloat(most))
                        }.frame(minWidth:48).frame(height:7).accessibilityHidden(true)
                        Text(row["registrations"].string)
                    }
                }
            }.monospacedDigit()
            Text("Активность считается по уникальным аккаунтам. Тестовые собеседники и ленты исключены.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }
    private func amount(_ key:String,_ number:Int) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text(number,format:.number).font(.system(size:26,weight:.bold,design:.rounded))
            Text(key).font(.caption).foregroundStyle(.secondary)
        }.padding(10).frame(maxWidth:.infinity,alignment:.leading)
            .background(client.palette.primary.opacity(0.09),in:RoundedRectangle(cornerRadius:12))
    }
}

private struct LogItem: View {
    let row:Value
    var body:some View {
        VStack(alignment:.leading,spacing:5) {
            let action = statusTexts[row["action"].string] ?? row["action"].string
            let source = row["source"].string == "message" ? ui("Сообщение") : ui("Обращение")
            Text("\(source) №\(row["case_id"].int) · \(action)").font(.headline)
            Text("@"+row["actor"].string+" · "+caseTime(row)).font(.caption).foregroundStyle(.secondary)
            if !row["note"].string.isEmpty { Text(verbatim:row["note"].string).textSelection(.enabled) }
        }
    }
}

private struct AdminCase:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    @Binding var edit:AdminEdit
    let changed:()->Void
    @LocalState private var screenshot:NSImage?
    @LocalState private var entries:[Value] = []
    @LocalState private var more = false
    @LocalState private var pending = false
    @LocalState private var expanded = false
    @LocalState private var errorText = ""
    private var source:String { row["source"].string }
    private var message:Bool { source == "message" }
    private var canAnswer:Bool {
        source == "support" && client.latestSecurity["support_replies"].flag && row.fields.keys.contains("reply")
    }
    @ViewBuilder private var replyControls:some View {
        if row["reply"].present {
            Label("Ответ пользователю",systemImage:"checkmark.circle").font(.headline)
            Text(verbatim:row["reply"].string).textSelection(.enabled)
            if let date = row["reply_at"].string.taktDate {
                Text(date.formatted(date:.abbreviated,time:.shortened)).font(.caption).foregroundStyle(.secondary)
            }
            if !edit.answer.isEmpty {
                DisclosureGroup("Неотправленный черновик") {
                    Text(verbatim:edit.answer).textSelection(.enabled)
                    Button("Убрать") { edit.answer = "" }
                }
            }
        } else {
            Text("Ответ пользователю").font(.headline)
            TextField("Текст ответа",text:$edit.answer,axis:.vertical)
                .textFieldStyle(.roundedBorder).lineLimit(2...8).disabled(pending)
            Text("Ответ увидит автор обращения. После отправки изменить ответ нельзя.")
                .foregroundStyle(.secondary).font(.caption)
            HStack {
                Button("Отправить ответ") { confirmReply() }
                    .disabled(pending || edit.changed(row) || !(1...1500).contains(edit.answer.trimmed.unicodeScalars.count))
                if edit.changed(row) { Text("Сначала сохраните заметку или статус").font(.caption) }
                Spacer()
                Text("\(edit.answer.trimmed.unicodeScalars.count) / 1500").monospacedDigit().font(.caption)
            }
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                Text("\(caseKinds[row.kind] ?? row.kind) №\(row.id)").font(.headline)
                Text(statusTexts[row["status"].string] ?? row["status"].string)
                    .font(.caption).padding(.horizontal,9).padding(.vertical,4)
                    .background(client.palette.primary.opacity(0.14),in:Capsule())
                Spacer()
                Text(caseTime(row)).font(.caption).foregroundStyle(.secondary)
            }
            let subject = row["subject"].string
            Text("@"+row["reporter"].string+(subject.isEmpty ? "" : " → @"+subject)).textSelection(.enabled)
            if !row["reason"].string.isEmpty { Text(row["reason"].string).font(.caption).foregroundStyle(.secondary) }
            if message { Evidence(row:row) }
            Text(verbatim:row["details"].string).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
            if !row["platform"].string.isEmpty {
                Text(row["platform"].string+" "+row["version"].string).font(.caption).foregroundStyle(.secondary)
            }
            if !row["resolution"].string.isEmpty { Text(verbatim:row["resolution"].string).textSelection(.enabled) }
            if !message && row["has_image"].flag {
                if let screenshot {
                    Image(nsImage:screenshot).resizable().scaledToFit().accessibilityLabel("Снимок экрана")
                    Button("Скрыть снимок") { self.screenshot = nil }
                } else { Button("Показать снимок") { showImage() }.disabled(pending) }
            }
            DisclosureGroup("Обработка и история",isExpanded:$expanded) {
                VStack(alignment:.leading,spacing:8) {
                    if canAnswer {
                        replyControls
                        Divider()
                        Text("Видно только команде").foregroundStyle(.secondary).font(.caption)
                    }
                    if !message || row["status"].string != "done" {
                        Picker("Статус",selection:$edit.status) {
                            Text("Новое").tag("open")
                            Text("В работе").tag("in_progress")
                            if !message { Text("Завершено").tag("done") }
                        }.disabled(pending || (canAnswer && row["reply"].present))
                        TextField("Заметка для команды",text:$edit.note,axis:.vertical).lineLimit(2...6)
                            .textFieldStyle(.roundedBorder).disabled(pending)
                        HStack {
                            Button("Сохранить") { save() }
                                .disabled(pending || edit.note.unicodeScalars.count > 1500 || !edit.changed(row))
                            if message && client.latestSecurity["service_moderator"].flag {
                                Button("Отклонить") { confirm(.dismiss) }.disabled(pending)
                                Button("Удалить сообщение",role:.destructive) { confirm(.remove) }.disabled(pending)
                            }
                        }
                    } else if edit.changed(row) {
                        Text("Жалоба уже рассмотрена").foregroundStyle(.secondary)
                        Text(verbatim:edit.note).textSelection(.enabled)
                    }
                    ForEach(entries.indices,id:\.self) { index in LogItem(row:entries[index]) }
                    if more { Button("Ещё записи") { Task { await history(next:true) } }.disabled(pending) }
                }.padding(.top,8).task { await history(next:false) }
            }
            if !errorText.isEmpty { Text(errorText).foregroundStyle(.secondary) }
        }
    }
    private func showImage() {
        pending = true
        Task {
            defer { pending = false }
            do {
                let bytes = try await client.api.bytes("admin/screenshots/\(row.id)")
                guard bytes.count < 6*1024*1024, let image = NSImage(data:bytes) else { throw ServiceError(ui("Снимок недоступен")) }
                screenshot = image
            } catch { errorText = error.localizedDescription }
        }
    }
    private func save() {
        guard !pending, source == "message" || source == "support", edit.changed(row) else { return }
        pending = true
        errorText = ""
        let draft = edit
        let body:Value = ["previous":row["status"],"status":.text(draft.status),"note":.text(draft.note.trimmed)]
        Task {
            defer { pending = false }
            do {
                try await client.api.send("admin/queue/\(source)/\(row.id)",.patch,body)
                if edit == draft {
                    var clean = AdminEdit(row)
                    clean.answer = draft.answer
                    edit = clean
                }
                changed()
            } catch { errorText = error.localizedDescription }
        }
    }
    private func confirmReply() {
        guard canAnswer, !pending, client.currentRecipient else { return }
        do {
            let decision = try SupportReply(row:row,edit:edit,security:client.latestSecurity)
            let generation = client.generation
            let draft = edit
            let preview = "@"+row["reporter"].string+" · №\(row.id)\n\n"+decision.text
            client.confirm(ui("Отправить ответ и закрыть обращение?"),detail:preview,button:ui("Отправить ответ")) {
                guard self.client.generation == generation, self.edit == draft else { return }
                self.submitReply(decision)
            }
        } catch { errorText = error.localizedDescription }
    }
    private func submitReply(_ decision:SupportReply) {
        guard !pending, canAnswer, client.currentRecipient, case .admin? = client.panel else { return }
        pending = true
        errorText = ""
        Task { @MainActor in
            defer { pending = false }
            do {
                guard client.currentRecipient, case .admin? = client.panel else { return }
                try await client.api.replyToSupport(decision)
                guard client.currentRecipient, case .admin? = client.panel else { return }
                edit.answer = ""
                client.show(ui("Ответ отправлен"))
                changed()
            } catch {
                guard client.currentRecipient else { return }
                errorText = error.localizedDescription
                if let issue = error as? ServiceError, [404,405].contains(issue.status) {
                    // The server could have rolled back while this sheet was open.
                    // Keep the draft in place. Never retry through the status API.
                    errorText = ui("Сервер не подтвердил ответ") + ". " + ui("Обновите список обращений")
                } else if let issue = error as? ServiceError, [401,403,409].contains(issue.status) {
                    client.handle(error)
                    changed()
                }
            }
        }
    }
    private func confirm(_ action:AdminReview.Action) {
        guard !pending else { return }
        guard !edit.changed(row) else { errorText = ui("Сначала сохраните заметку или статус"); return }
        let remove = action == .remove
        client.confirm(remove ? ui("Удалить сообщение для всех?") : ui("Отклонить жалобу?"),
                       detail:"№\(row.id)",button:remove ? ui("Удалить сообщение") : ui("Отклонить")) {
            decide(action)
        }
    }
    private func decide(_ action:AdminReview.Action) {
        guard !pending, client.currentRecipient, case .admin? = client.panel else { return }
        pending = true
        errorText = ""
        Task { @MainActor in
            defer { pending = false }
            do {
                guard client.currentRecipient, case .admin? = client.panel else { return }
                let review = try AdminReview(action,row:row,edit:edit,security:client.latestSecurity)
                try await client.api.review(review)
                changed()
                client.perform { try await client.refresh() }
            } catch {
                errorText = error.localizedDescription
                if let issue = error as? ServiceError, [401,403,404,409].contains(issue.status) {
                    client.handle(error)
                    changed()
                    if issue.status == 403 { try? await client.refreshSecurity() }
                }
            }
        }
    }
    private func history(next:Bool) async {
        pending = true
        defer { pending = false }
        do {
            let q = ["source":source,"case_id":String(row.id),"offset":String(next ? entries.count : 0)]
            let data = try await client.api.send("admin/log",query:q)
            if !next { entries = [] }
            entries += data["items"].items
            more = data["more"].flag
        } catch { if !Task.isCancelled { errorText = error.localizedDescription } }
    }
}

// Show only what the moderation API disclosed at the time of the report.
// Never follow a link from the reported content or load the surrounding chat.
private struct Evidence:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    private var media:Value { row["message"]["media"] }
    private var localSticker:NSImage? {
        guard media["provider"].string == "takt",
              let fragment = URLComponents(string:media["url"].string)?.fragment,
              let sticker = PackLibrary.packs.lookup["hots-"+fragment] else { return nil }
        return PackLibrary.picture(sticker)
    }
    var body:some View {
        let original = row["message"]
        let attachments = original["attachments"].items
        VStack(alignment:.leading,spacing:6) {
            if original["status"].string != "original" {
                Text("Сохранённый фрагмент жалобы. Исходное сообщение изменено или недоступно.")
                    .foregroundStyle(.secondary).font(.caption)
            }
            if media.present {
                if let localSticker { Image(nsImage:localSticker).resizable().scaledToFit().frame(width:112,height:112) }
                Text(verbatim:media["title"].string)
            } else {
                Text(verbatim:original["body"].string.nilIfEmpty ?? row["excerpt"].string)
                    .fixedSize(horizontal:false,vertical:true).textSelection(.enabled)
            }
            ForEach(attachments.indices,id:\.self) { index in
                let info = attachments[index]
                let size = ByteCountFormatter.string(fromByteCount:Int64(info["size"].int),countStyle:.file)
                Label("\(info["name"].string) · \(info["mime_type"].string) · \(size)",systemImage:"paperclip")
                    .font(.caption).textSelection(.enabled)
            }
        }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
            .background(client.palette.primary.opacity(0.08),in:RoundedRectangle(cornerRadius:12))
    }
}
