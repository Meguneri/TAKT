import SwiftUI
import TaktCore
import UniformTypeIdentifiers
import ImageIO

struct HelpPanel:View {
    @EnvironmentObject var client:MacClient
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:14) {
                Text("Быстрые действия").font(.headline)
                Grid(alignment:.leading,horizontalSpacing:24,verticalSpacing:8) {
                    GridRow { Text("Поиск по переписке"); Text(verbatim:"⌘ F") }
                    GridRow { Text("Настройки"); Text(verbatim:"⌘ ,") }
                    GridRow { Text("Меню сообщения"); Text("Правый клик или Control и клик") }
                    GridRow { Text("Перейти к оригиналу"); Text("Нажмите на цитату") }
                    GridRow { Text("Увеличить или уменьшить"); Text(verbatim:"⌘ +   /   ⌘ −") }
                }
                Divider()
                SettingAction(ui("Обратиться в поддержку"),"questionmark.bubble",ui("Сообщить об ошибке или пожаловаться")) {
                    client.panel = .settings(.support)
                }
                SettingAction(ui("Вход и защита"),"lock.shield",ui("Сменить пароль, проверить утечки и включить второй фактор")) {
                    client.panel = .settings(.protection)
                }
                SettingAction(ui("Мои жалобы"),"flag") { client.panel = .reports(false) }
                if client.latestSecurity["admin"].flag {
                    SettingAction(ui("Админ-консоль"),"chart.bar.xaxis",ui("Активность и обращения")) { client.panel = .admin }
                }
                Text("В поддержку не нужно отправлять пароль, одноразовые коды или ключи восстановления.")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }.padding(.trailing,7)
        }.task { try? await client.refreshSecurity() }
    }
}

struct SupportSettings:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var kind = "bug"
    @LocalState private var subject = ""
    @LocalState private var details = ""
    @LocalState private var attachment:Upload?
    @LocalState private var preview:NSImage?
    @LocalState private var pending = false
    @LocalState private var timings = ""
    @LocalState private var attachTimings = false
    @LocalState private var receipt = UUID()
    private var submission: String {
        SupportDetails.compose(details,kind:kind,snapshot:timings,include:attachTimings)
    }
    @LocalState private var result = ""
    private var version:String { Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "" }
    private var valid:Bool {
        (kind != "account" || !subject.trimmed.isEmpty) && (1...2000).contains(submission.unicodeScalars.count) && !pending
    }
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            if client.latestSecurity["support_replies"].flag {
                SupportRequests()
                    .id("\(client.account.id)-\(client.generation)-\(receipt)")
                Divider()
            }
            Picker("Тема",selection:$kind) {
                Text("Ошибка").tag("bug")
                Text("Жалоба").tag("complaint")
                Text("Аккаунт").tag("account")
            }
            if kind == "account" {
                TextField("Логин пользователя",text:$subject).textFieldStyle(.roundedBorder)
            }
            TextField("Что произошло?",text:$details,axis:.vertical)
                .lineLimit(5...15).textFieldStyle(.roundedBorder)
            HStack {
                Button("Приложить снимок") { choose() }
                Spacer()
                Text("\(submission.unicodeScalars.count) / 2000").font(.caption).monospacedDigit()
            }
            if kind == "bug", !timings.isEmpty {
                Toggle("Приложить замеры задержек",isOn:$attachTimings)
                if attachTimings {
                    Text(verbatim:timings).font(.caption).monospacedDigit().textSelection(.enabled)
                        .fixedSize(horizontal:false,vertical:true)
                }
            }
            if submission.unicodeScalars.count > 2000 {
                Text("Сократите описание или уберите замеры.").font(.caption).foregroundStyle(.red)
            }
            if let preview {
                HStack {
                    Image(nsImage:preview).resizable().scaledToFit().frame(maxHeight:160)
                    Button("Убрать") { self.preview = nil; attachment = nil }
                }
            }
            Text(ui("В поддержку уйдут введённые данные, выбранный снимок, платформа macOS и версия %@. Проверьте, что на снимке нет личных переписок и паролей.", version))
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            HStack {
                Button("Отправить обращение") { send() }.disabled(!valid)
                if pending { ProgressView().controlSize(.small) }
            }
            if !result.isEmpty { Text(result).textSelection(.enabled) }
        }.disabled(pending)
            .onAppear { timings = client.supportSnapshot() }
            .onChange(of:kind) { _,_ in attachTimings = false }
    }
    private func choose() {
        let picker = NSOpenPanel()
        picker.allowedContentTypes = [.png,.jpeg,.webP]
        guard picker.runModal() == .OK, let url = picker.url else { return }
        let scope = url.startAccessingSecurityScopedResource()
        defer { if scope { url.stopAccessingSecurityScopedResource() } }
        let max = 4*1024*1024
        guard let size = try? url.resourceValues(forKeys:[.fileSizeKey]).fileSize, size <= max,
              let bytes = try? Data(contentsOf:url), bytes.count <= max,
              let src = CGImageSourceCreateWithData(bytes as CFData,nil), CGImageSourceGetCount(src) == 1,
              let type = CGImageSourceGetType(src) as String?,
              let rule = [UTType.png,.jpeg,.webP].first(where:{ $0.identifier == type }),
              let props = CGImageSourceCopyPropertiesAtIndex(src,0,nil) as? [CFString:Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0, w <= 12_000_000 / h, let image = NSImage(data:bytes) else {
            result = ui("Подойдёт PNG, JPG или WebP до 12 Мп и 4 МБ")
            return
        }
        result = ""
        preview = image
        attachment = Upload("screenshot",name:"screen."+(rule.preferredFilenameExtension ?? "png"),
                            mime:rule.preferredMIMEType ?? "image/png",data:bytes)
    }
    private func send() {
        guard valid else { return }
        pending = true
        result = ""
        let data:Value = ["kind":.text(kind),"details":.text(submission),"platform":"macos",
            "version":.text(version),"subject":.text(kind == "account" ? subject.trimmed : "")]
        Task {
            defer { pending = false }
            do {
                let reply = try await client.api.send("support",.post,data,files:attachment.map { [$0] } ?? [])
                guard client.currentRecipient else { return }
                details = ""; subject = ""; attachment = nil; preview = nil
                attachTimings = false
                timings = client.supportSnapshot()
                result = ui("Обращение №%@ отправлено", reply.id)
                receipt = UUID()
            } catch { result = error.localizedDescription }
        }
    }
}

private struct SupportRequests:View {
    @EnvironmentObject var client:MacClient
    @LocalState private var list = SupportHistory()
    @LocalState private var request = UUID()
    @LocalState private var working = false
    @LocalState private var issue = ""
    @LocalState private var expanded = false
    private var visible:Bool {
        expanded && client.active && client.currentRecipient && client.latestSecurity["support_replies"].flag
    }

    var body:some View {
        DisclosureGroup("Мои обращения",isExpanded:$expanded) {
            if visible {
                VStack(alignment:.leading,spacing:10) {
                    HStack {
                        if working { ProgressView().controlSize(.small) }
                        else if !issue.isEmpty { Text(verbatim:issue).foregroundStyle(.secondary) }
                        else if list.entries.isEmpty { Text("Обращений пока нет").foregroundStyle(.secondary) }
                        Spacer()
                        Button("Обновить") { Task { await fetch(next:false) } }.disabled(working)
                    }
                    ForEach(list.entries,id:\.id) { row in
                        SupportTicket(row:row)
                    }
                    if list.more {
                        Button("Загрузить ещё") { Task { await fetch(next:true) } }.disabled(working)
                    }
                }.padding(.top,8).privacySensitive()
            }
        }.task(id:visible) {
            if visible { await fetch(next:false) }
            else { clear() }
        }.onDisappear { clear() }
    }
    private func clear() {
        request = UUID()
        list = SupportHistory()
        issue = ""
        working = false
    }
    @MainActor private func fetch(next:Bool) async {
        guard visible else { return }
        let ticket = UUID(), account = client.account.id, generation = client.generation
        request = ticket
        working = true
        issue = ""
        defer { if request == ticket { working = false } }
        do {
            let offset = next ? list.offset : 0
            let data = try await client.api.send("support",query:["offset":String(offset)])
            guard request == ticket, !Task.isCancelled, visible, client.generation == generation,
                  client.account.id == account else { return }
            if !next { list = SupportHistory() }
            list.receive(data)
        } catch {
            guard request == ticket, !Task.isCancelled, visible, client.generation == generation,
                  client.account.id == account else { return }
            if let problem = error as? ServiceError, [401,403,404].contains(problem.status) {
                clear()
                client.handle(error)
            }
            issue = error.localizedDescription
        }
    }
}

private struct SupportTicket:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    private var status:String {
        switch row["status"].string {
        case "done": return ui("Завершено")
        case "in_progress": return ui("В работе")
        default: return ui("Новое")
        }
    }
    var body:some View {
        let p = client.palette
        VStack(alignment:.leading,spacing:6) {
            HStack {
                Text(verbatim:"№\(row.id) · "+status).font(.takt(size:13,weight:.semibold))
                Spacer()
                if let stamp = row["created_at"].string.taktDate {
                    Text(stamp.formatted(date:.abbreviated,time:.shortened)).font(.caption).foregroundStyle(p.muted)
                }
            }
            Text(verbatim:row["details"].string).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
            if let reply = row["reply"].string.nilIfEmpty {
                Divider()
                HStack {
                    Text("Ответ поддержки").font(.takt(size:13,weight:.semibold)).foregroundStyle(p.primary)
                    Spacer()
                    if let stamp = row["reply_at"].string.taktDate {
                        Text(stamp.formatted(date:.abbreviated,time:.shortened)).font(.caption).foregroundStyle(p.muted)
                    }
                }
                Text(verbatim:reply).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
            }
        }.padding(12).background(p.panel,in:RoundedRectangle(cornerRadius:14))
            .overlay(RoundedRectangle(cornerRadius:14).stroke(p.outline))
    }
}
