import SwiftUI
import TaktCore

struct SignInView: View {
    @ObservedObject var app: AppState
    @AppStorage(InterfaceLanguage.key) private var language = "ru"
    @LocalState private var mode: AccessMode = .login
    @LocalState private var form = AccessForm()
    @LocalState private var error = ""
    @LocalState private var risk = false
    @LocalState private var busy = false
    @LocalState private var task: Task<Void,Never>?
    @FocusState private var focused: Field?
    enum Field { case name, password, code }
    private var action: String {
        switch mode {
        case .register: return ui("Создать аккаунт")
        case .recover: return ui("Сменить пароль и войти")
        case .login: return ui("Войти")
        }
    }
    private var external: Bool { mode == .login && form.grant.present }

    var body: some View {
        ZStack {
            LinearGradient(colors:[Color(red:0.05,green:0.08,blue:0.16),Color(red:0.15,green:0.13,blue:0.29)],
                           startPoint:.topLeading,endPoint:.bottomTrailing)
            HStack(spacing:48) {
                VStack(alignment:.leading,spacing:14) {
                    TaktMark().frame(width:66,height:66)
                    Text("Такт").font(.system(size:46,weight:.bold,design:.rounded))
                    Text("Личные сообщения, группы и звонки").font(.title3).foregroundStyle(.secondary)
                    Picker("Язык",selection:$language) {
                        Text(verbatim:"Русский").tag("ru")
                        Text(verbatim:"English").tag("en")
                    }.pickerStyle(.segmented).labelsHidden().frame(width:200)
                }.frame(width:250,alignment:.leading)
                ScrollView {
                    VStack(alignment:.leading,spacing:16) {
                        Picker("Режим",selection:$mode) {
                            Text("Вход").tag(AccessMode.login)
                            Text("Регистрация").tag(AccessMode.register)
                            Text("Восстановление").tag(AccessMode.recover)
                        }.pickerStyle(.segmented).labelsHidden().disabled(busy || app.loading)
                        if !external {
                            TextField("Логин",text:$form.username).textContentType(.username).focused($focused,equals:.name)
                            if mode == .register { TextField("Имя в Такте",text:$form.name) }
                            if mode == .recover {
                                TextField("Код восстановления",text:$form.recovery)
                                Text("Восстановление завершит остальные сеансы.").font(.callout).foregroundStyle(.secondary)
                            }
                            SecureField(mode == .recover ? ui("Новый пароль") : ui("Пароль"),text:$form.password)
                                .textContentType(mode == .login ? .password : .newPassword).focused($focused,equals:.password)
                        }
                        if form.grant.present {
                            Label("Способ входа подтверждён",systemImage:"checkmark.seal.fill").foregroundStyle(.mint)
                            Button("Другой способ") { reset() }.buttonStyle(.link).disabled(busy || app.loading)
                        }
                        if form.requiresOTP {
                            TextField("Код из приложения",text:$form.otp).textContentType(.oneTimeCode).focused($focused,equals:.code)
                        }
                        if !error.isEmpty || !app.launchNotice.isEmpty {
                            Text(error.isEmpty ? app.launchNotice : error).foregroundStyle(.red).fixedSize(horizontal:false,vertical:true)
                        }
                        if risk {
                            Toggle("Понимаю риск и всё равно хочу использовать этот пароль",isOn:$form.acceptRisk)
                            Text("Лучше выбрать уникальный пароль, который вы больше нигде не используете.").foregroundStyle(.secondary)
                        }
                        Button { send() } label: {
                            Text(action).frame(maxWidth:.infinity)
                        }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                            .disabled(busy || app.loading || (risk && !form.acceptRisk) || (form.requiresOTP && form.otp.count != 6))
                        if busy && !app.loading {
                            Button("Отменить подтверждение") { reset() }
                        } else if !form.grant.present && mode != .recover {
                            if app.capabilities["google_available"].flag {
                                Button { externalSignIn(google:true) } label: {
                                    Label(mode == .register ? ui("Привязать Google") : ui("Войти через Google"),systemImage:"person.crop.circle")
                                        .frame(maxWidth:.infinity)
                                }
                            }
                            if mode == .login && Passkey.available(app.capabilities["passkey_origin"].string) {
                                Button { externalSignIn(google:false) } label: {
                                    Label("Ключ доступа",systemImage:"key").frame(maxWidth:.infinity)
                                }
                            }
                        }
                        if app.client != nil {
                            Button("Вернуться к аккаунту") { reset(); app.cancelSwitch() }
                                .keyboardShortcut(.cancelAction).disabled(app.loading)
                        }
                    }
                    .textFieldStyle(.roundedBorder).controlSize(.large).padding(24)
                }
                .scrollBounceBehavior(.basedOnSize).frame(width:419).frame(maxHeight:565)
                .background(.regularMaterial,in:RoundedRectangle(cornerRadius:24))
            }
        }
        .preferredColorScheme(.dark)
        .onAppear { focused = .name }
        .onChange(of:mode) { _,_ in reset() }
        .onChange(of:form.password) { _,_ in risk = false; form.acceptRisk = false; error = "" }
        .onDisappear { task?.cancel() }
    }
    private func reset() {
        task?.cancel()
        form = AccessForm()
        app.launchNotice = ""
        error = ""
        risk = false
        busy = false
        focused = .name
    }
    private func send() {
        guard !busy else { return }
        busy = true
        error = ""
        task = Task { @MainActor in
            defer { busy = false }
            do { try await app.submit(mode,form:form) }
            catch let issue as ServiceError {
                if issue.code == "OTP_REQUIRED" {
                    form.requestOTP()
                    focused = .code
                }
                if ["PASSWORD_LEAKED","PASSWORD_COMMON"].contains(issue.code) {
                    risk = true
                    form.acceptRisk = false
                }
                self.error = issue.detail
            } catch is CancellationError {} catch { self.error = error.localizedDescription }
        }
    }
    private func externalSignIn(google: Bool) {
        guard !busy else { return }
        busy = true
        error = ""
        task = Task { @MainActor in
            do {
                let grant: Value
                if google {
                    grant = try await GoogleLogin().start(app.loginAPI,mode:mode.rawValue)
                } else {
                    let result = try await app.loginAPI.send("auth/passkey/start",.post,[:])
                    let key = try await Passkey().credential(result["options"],registration:false,
                                                            origin:app.capabilities["passkey_origin"].string)
                    grant = ["method":"passkey","ticket":result["ticket"],"credential":key]
                }
                try Task.checkCancellation()
                form.useGrant(grant)
                busy = false
                if mode == .login { send() }
            } catch {
                guard !Task.isCancelled else { return }
                busy = false
                self.error = error is CancellationError ? "" : error.localizedDescription
            }
        }
    }
}
