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
                details = ""; subject = ""; attachment = nil; preview = nil
                attachTimings = false
                timings = client.supportSnapshot()
                result = ui("Обращение №%@ отправлено", reply.id)
            } catch { result = error.localizedDescription }
        }
    }
}
