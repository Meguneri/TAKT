import AppKit
import AuthenticationServices
import Network
import Security
import TaktCore

/// The proof lives in a fragment until the browser posts it to the process
/// that allocated the random loopback path. No server cookie is put in a URL.
@MainActor final class GoogleLogin {
    private var listener: NWListener?
    private var callback: SignInReturn?
    private var ticket: Value = .none
    private var waiting: CheckedContinuation<Value,Error>?
    private var timeout: Task<Void,Never>?
    private var starting: Task<Void,Never>?
    private var openConnections = [ObjectIdentifier:NWConnection]()

    func start(_ api: TaktAPI, mode:String) async throws -> Value {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host:"127.0.0.1",port:.any)
        let server = try NWListener(using:parameters)
        listener = server
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                waiting = continuation
                if Task.isCancelled { finish(.failure(CancellationError())); return }
                server.stateUpdateHandler = { [weak self] status in
                    Task { @MainActor in
                        guard let self, self.waiting != nil else { return }
                        switch status {
                        case .ready:
                            guard let port = self.listener?.port, self.callback == nil else { return }
                            let route = SignInReturn(port:port.rawValue)
                            self.callback = route
                            self.starting = Task { [weak self] in
                                do {
                                    let answer = try await api.send("auth/google/start",.post,
                                        ["mode":.text(mode),"return_to":.text(route.target)])
                                    try Task.checkCancellation()
                                    guard let url = URL(string:answer["url"].string), url.scheme == "https",
                                          url.host == "accounts.google.com",url.user == nil,url.password == nil,url.port == nil,
                                          !answer["ticket"].string.isEmpty else { throw ServiceError(ui("Адрес входа Google недоступен")) }
                                    self?.ticket = answer["ticket"]
                                    if !NSWorkspace.shared.open(url) { throw ServiceError(ui("Не удалось открыть браузер")) }
                                } catch { self?.finish(.failure(error)) }
                            }
                        case .failed(let error): self.finish(.failure(error))
                        default: break
                        }
                    }
                }
                server.newConnectionHandler = { [weak self] connection in
                    Task { @MainActor in self?.accept(connection) }
                }
                server.start(queue:.main)
                timeout = Task { [weak self] in
                    try? await Task.sleep(nanoseconds:180_000_000_000)
                    guard !Task.isCancelled else { return }
                    self?.finish(.failure(ServiceError(ui("Время входа истекло. Попробуйте ещё раз."))))
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(.failure(CancellationError())) }
        }
    }

    func cancel() { finish(.failure(CancellationError())) }

    private func accept(_ socket: NWConnection) {
        guard openConnections.count < 5, waiting != nil else { socket.cancel(); return }
        openConnections[ObjectIdentifier(socket)] = socket
        socket.start(queue:.main)
        read(socket,bytes:Data())
        Task { [weak self,weak socket] in
            try? await Task.sleep(nanoseconds:4_000_000_000)
            if let socket { self?.close(socket) }
        }
    }
    private func close(_ socket:NWConnection) {
        openConnections[ObjectIdentifier(socket)] = nil
        socket.cancel()
    }
    private func read(_ socket:NWConnection,bytes:Data) {
        socket.receive(minimumIncompleteLength:1, maximumLength:16384 - bytes.count) { [weak self] part,_,done,error in
            Task { @MainActor in
                guard let self, let part, !part.isEmpty, error == nil, let callback = self.callback else {
                    socket.cancel()
                    return
                }
                var content = bytes
                content.append(part)
                guard let range = content.range(of:Data("\r\n\r\n".utf8)) else {
                    if content.count < 16384 && !done { self.read(socket,bytes:content) }
                    else { self.close(socket) }
                    return
                }
                let reply = callback.check(String(decoding:content[..<range.upperBound],as:UTF8.self))
                let body = reply == .page ? Self.page : ""
                let status = reply == .reject ? "400 Bad Request" : "200 OK"
                let head = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'\r\nConnection: close\r\nContent-Length: \(body.utf8.count)\r\n\r\n"
                socket.send(content:Data((head+body).utf8),completion:.contentProcessed { [weak self] _ in
                    Task { @MainActor in
                        guard let self else { return }
                        self.close(socket)
                        if case .complete(let proof) = reply {
                            guard proof != "cancel", self.ticket.present else { self.cancel(); return }
                            self.finish(.success(["method":"google","ticket":self.ticket,"proof":.text(proof)]))
                            NSApp.activate(ignoringOtherApps:true)
                        }
                    }
                })
            }
        }
    }
    private func finish(_ result:Result<Value,Error>) {
        guard let pending = waiting else { return }
        waiting = nil
        starting?.cancel()
        timeout?.cancel()
        listener?.cancel()
        listener = nil
        openConnections.values.forEach { $0.cancel() }
        openConnections = [:]
        callback = nil
        ticket = .none
        pending.resume(with:result)
    }
    private static var page:String {
        // Only the app has the localization bundle. Keep translated strings
        // in text nodes, never interpolate them into the browser script.
        func escaped(_ text:String) -> String {
            text.replacingOccurrences(of:"&",with:"&amp;")
                .replacingOccurrences(of:"<",with:"&lt;")
                .replacingOccurrences(of:">",with:"&gt;")
        }
        let title = ui("Такт")
        let waiting = ui("Завершаем вход в Такт…")
        let finished = ui("Вернитесь в Такт. Вкладку можно закрыть.")
        let retry = ui("Откройте Такт и повторите вход.")
        return """
        <!doctype html><html lang="\(InterfaceLanguage.current)"><meta charset="utf-8"><title>\(escaped(title))</title>
        <p id="waiting">\(escaped(waiting))</p>
        <p id="finished" hidden>\(escaped(finished))</p>
        <p id="retry" hidden>\(escaped(retry))</p>
        <script>
        const code=location.hash.slice(1)
        history.replaceState(null,"",location.pathname)
        function show(id) {
          document.getElementById("waiting").hidden=true
          document.getElementById(id).hidden=false
        }
        if (/^([a-zA-Z0-9_-]{32}|cancel)$/.test(code)) {
          fetch(location.pathname+"/"+code,{method:"POST",credentials:"omit"}).then(r=>{
            if(!r.ok)throw Error()
            show("finished")
            window.close()
          }).catch(()=>show("retry"))
        } else show("retry")
        </script></html>
        """
    }
}

private extension Data {
    init?(url64: String) {
        let padded = url64.replacingOccurrences(of:"-",with:"+").replacingOccurrences(of:"_",with:"/") +
            String(repeating:"=",count:(4 - url64.count % 4) % 4)
        self.init(base64Encoded:padded)
    }
    var web: Value {
        .text(base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_")
            .replacingOccurrences(of:"=",with:""))
    }
}

/// Apple requires a signed associated domain matching the server RP.
@MainActor final class Passkey: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var waiting: CheckedContinuation<Value,Error>?
    private var controller: ASAuthorizationController?
    private var retained: Passkey?
    private var anchor: NSWindow?
    static func available(_ origin: String) -> Bool {
        guard let url = URL(string:origin), url.scheme == "https", let host = url.host,
              let process = SecTaskCreateFromSelf(nil),
              let domains = SecTaskCopyValueForEntitlement(process,"com.apple.developer.associated-domains" as CFString,nil) as? [String]
        else { return false }
        return domains.contains("webcredentials:\(host)")
    }
    func credential(_ options:Value, registration:Bool, origin:String) async throws -> Value {
        guard Self.available(origin), let host = URL(string:origin)?.host, let challenge = Data(url64:options["challenge"].string),
              !challenge.isEmpty, let window = NSApp.keyWindow else { throw ServiceError(ui("Ключ доступа недоступен в этой сборке")) }
        anchor = window
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier:host)
        let request: ASAuthorizationRequest
        if registration {
            guard options["rp"]["id"].string == host,let id = Data(url64:options["user"]["id"].string) else { throw ServiceError(ui("Проверьте адрес ключа")) }
            let item = provider.createCredentialRegistrationRequest(challenge:challenge,name:options["user"]["name"].string,userID:id)
            item.userVerificationPreference = .required
            request = item
        } else {
            guard options["rpId"].string == host else { throw ServiceError(ui("Проверьте адрес ключа")) }
            let item = provider.createCredentialAssertionRequest(challenge:challenge)
            item.userVerificationPreference = .required
            request = item
        }
        let auth = ASAuthorizationController(authorizationRequests:[request])
        auth.presentationContextProvider = self
        auth.delegate = self
        controller = auth
        retained = self
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                waiting = continuation
                guard !Task.isCancelled else { finish(.failure(CancellationError())); return }
                auth.performRequests()
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self, let active = self.controller else { return }
                self.finish(.failure(CancellationError()))
                active.cancel()
            }
        }
    }
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { anchor ?? NSWindow() }
    func authorizationController(controller:ASAuthorizationController,didCompleteWithAuthorization authorization:ASAuthorization) {
        let credential: Value
        if let answer = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion {
            let response: Value = ["authenticatorData":answer.rawAuthenticatorData.web,"clientDataJSON":answer.rawClientDataJSON.web,
                                   "signature":answer.signature.web,"userHandle":answer.userID.web]
            credential = ["id":answer.credentialID.web,"rawId":answer.credentialID.web,"type":"public-key","response":response]
        } else if let answer = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
                  let attestation = answer.rawAttestationObject {
            let response: Value = ["attestationObject":attestation.web,"clientDataJSON":answer.rawClientDataJSON.web]
            credential = ["id":answer.credentialID.web,"rawId":answer.credentialID.web,"type":"public-key","response":response]
        } else { finish(.failure(ServiceError(ui("Неподдерживаемый ключ доступа")))); return }
        finish(.success(credential))
    }
    func authorizationController(controller:ASAuthorizationController,didCompleteWithError error:Error) { finish(.failure(error)) }
    private func finish(_ value: Result<Value,Error>) {
        guard let pending = waiting else { return }
        waiting = nil
        controller?.delegate = nil
        controller?.presentationContextProvider = nil
        controller = nil
        anchor = nil
        retained = nil
        pending.resume(with:value)
    }
}
