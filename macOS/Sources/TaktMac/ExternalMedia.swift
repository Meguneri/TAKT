import SwiftUI
import TaktCore
import WebKit

struct LinkCards:View {
    @EnvironmentObject var client:MacClient
    let source:String
    @State private var item:PreviewLink?
    @State private var title = ""
    @State private var subtitle = ""
    @State private var art:NSImage?
    var body:some View {
        Group {
            if let item {
                Button { open(item) } label: {
                    HStack(spacing:8) {
                        if let art {
                            Image(nsImage:art).resizable().scaledToFill().frame(width:72,height:55).clipped().clipShape(RoundedRectangle(cornerRadius:8))
                        } else { Image(systemName:"arrow.up.right.square").frame(width:34) }
                        VStack(alignment:.leading,spacing:5) {
                            Text(verbatim:title).font(.callout.bold()).lineLimit(2)
                            Text(verbatim:subtitle).font(.caption).lineLimit(1).opacity(0.86)
                        }
                    }.frame(maxWidth:300,alignment:.leading).padding(7).background(.primary.opacity(0.08),in:RoundedRectangle(cornerRadius:12))
                }.buttonStyle(.plain)
            } else { Color.clear.frame(width:0,height:0) }
        }.task(id:source) { await load() }
    }
    private func open(_ link:PreviewLink) {
        switch link {
        case .youtube(let key): client.panel = .web(TaktAPI.origin.appendingPathComponent("embed/youtube/"+key))
        case .spotify(let key):
            if let url = URL(string:"https://open.spotify.com/track/"+key) { client.follow(url) }
        }
    }
    @MainActor private func load() async {
        art = nil
        item = nil
        guard let link = PreviewLink.first(source) else { return }
        let cover:String
        switch link {
        case .youtube(let key):
            cover = "link-preview/youtube/"+key
            let data = try? await client.api.send(cover+"/metadata")
            if Task.isCancelled { return }
            title = data?["title"].string.nilIfEmpty ?? "YouTube"
            subtitle = ui("Смотреть видео")
        case .spotify(let key):
            let endpoint = "link-preview/spotify/track/"+key
            let data = try? await client.api.send(endpoint)
            if Task.isCancelled { return }
            title = data?["title"].string.nilIfEmpty ?? "Spotify"
            subtitle = data?["artist"].string.nilIfEmpty ?? ui("Открыть в браузере")
            cover = endpoint+"/cover"
        }
        item = link
        if let bytes = try? await client.api.bytes(cover), !Task.isCancelled { art = Visuals.image(bytes,limit:260) }
    }
}

/// The only web surfaces are provider documents. No app scripts, app session,
/// messaging bridge or file access are installed in a provider's process.
@MainActor final class ExternalPage:NSObject,ObservableObject,WKNavigationDelegate {
    enum Site { case pinterest, youtube }
    let site:Site
    let source:URL
    let view:WKWebView
    @Published var issue = ""
    @Published var current = ""
    @Published var loading = false
    private var watch:NSKeyValueObservation?
    init(_ source:URL,site:Site,storage:WKWebsiteDataStore) {
        self.site = site
        self.source = source
        let config = WKWebViewConfiguration()
        config.websiteDataStore = storage
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.preferences.isElementFullscreenEnabled = site == .youtube
        view = WKWebView(frame:.zero,configuration:config)
        super.init()
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = true
        watch = view.observe(\.url,options:[.new]) { [weak self] view,_ in
            Task { @MainActor in self?.current = view.url?.absoluteString ?? "" }
        }
    }
    func begin() {
        guard view.url == nil else { return }
        if site == .pinterest {
            guard LinkPolicy.pinterest(source) else { return }
        } else {
            guard source.scheme == "https", source.host == TaktAPI.origin.host, source.port == nil,
                  source.user == nil, source.password == nil, source.query == nil, source.fragment == nil,
                  source.path.hasPrefix("/embed/youtube/"),
                  let id = source.path.split(separator:"/").last,
                  id.count == 11 && id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "-_".contains($0)) }),
                  source.path == "/embed/youtube/"+id else { return }
        }
        view.load(URLRequest(url:source))
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        guard let url = action.request.url, let host = url.host, url.scheme == "https",
              url.port == nil, url.user == nil, url.password == nil, let frame = action.targetFrame else {
            decisionHandler(.cancel)
            return
        }
        let ok:Bool
        switch site {
        case .pinterest: ok = LinkPolicy.pinterest(url)
        case .youtube: ok = frame.isMainFrame ? url == source : ["www.youtube.com","www.youtube-nocookie.com"].contains(host)
        }
        if !ok && frame.isMainFrame { issue = ui("Переход на другой сайт ограничен") }
        decisionHandler(ok ? .allow : .cancel)
    }
    func webView(_ webView:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) { loading = true; issue = "" }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) { loading = false }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        loading = false
        if (error as NSError).code != NSURLErrorCancelled { issue = ui("Не удалось загрузить страницу") }
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        self.webView(webView,didFail:navigation,withError:error)
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) { loading = false; issue = ui("Страница остановлена. Обновите её.") }
}
private struct EmbeddedPage:NSViewRepresentable {
    let page:ExternalPage
    func makeNSView(context:Context) -> WKWebView { page.begin(); return page.view }
    func updateNSView(_ view:WKWebView,context:Context) {}
    static func dismantleNSView(_ view:WKWebView,coordinator:()) {
        view.stopLoading()
        view.navigationDelegate = nil
    }
}

struct ProviderView:View {
    @EnvironmentObject var client:MacClient
    @StateObject private var page:ExternalPage
    @State private var pasted = ""
    @State private var share = 0
    @State private var sending = false
    init(url:URL) {
        let site:ExternalPage.Site = LinkPolicy.pinterest(url) ? .pinterest : .youtube
        _page = StateObject(wrappedValue:ExternalPage(url,site:site,storage:.nonPersistent()))
    }
    var body:some View {
        VStack(spacing:10) {
            HStack {
                if page.site == .pinterest {
                    Glyph("chevron.left",ui("Назад")) { page.view.goBack() }
                    Glyph("chevron.right",ui("Вперёд")) { page.view.goForward() }
                }
                Text(page.site == .pinterest ? "Pinterest" : "YouTube").font(.headline)
                if page.loading { ProgressView().controlSize(.mini) }
                Spacer()
                if !page.issue.isEmpty { Text(page.issue).font(.caption) }
                Glyph("arrow.clockwise",ui("Обновить")) { page.view.reload() }
                Glyph("safari",ui("Открыть в браузере")) {
                    if page.site == .youtube, let key = page.source.path.split(separator:"/").last, let link = URL(string:"https://youtu.be/\(key)") {
                        client.follow(link)
                    } else { client.follow(page.view.url ?? page.source) }
                }
                Glyph("xmark",ui("Закрыть")) { client.panel = nil }.keyboardShortcut(.cancelAction)
            }
            EmbeddedPage(page:page).clipShape(RoundedRectangle(cornerRadius:14))
            if page.site == .pinterest {
                HStack {
                    TextField("Ссылка на пин",text:$pasted)
                    Picker("Куда",selection:$share) {
                        Text("Выбрать чат").tag(0)
                        ForEach(client.chats.filter(\.writable),id:\.id) { chat in Text(verbatim:chat.title).tag(chat.id) }
                    }.frame(maxWidth:220)
                    Button("В черновик") {
                        do {
                            let destination = share
                            let generation = client.generation
                            guard let chat = client.chats.first(where:{ $0.id == destination }) else { return }
                            try client.insertPin(pasted,into:destination)
                            sending = true
                            client.perform {
                                defer { sending = false }
                                try await client.waitForWrites()
                                guard generation == client.generation, client.chats.contains(where: {
                                    $0.writable && $0.sameAdmission(as:chat)
                                }) else { return }
                                client.enter(destination)
                            }
                        } catch { client.handle(error) }
                    }.buttonStyle(.borderedProminent).disabled(LinkPolicy.pin(pasted) == nil || share == 0 || sending)
                }.onChange(of:page.current) { _,url in pasted = LinkPolicy.pin(url) ?? "" }
                Text("Вставляется только ссылка. Вход на Pinterest действует в этом окне до его закрытия.").font(.caption).foregroundStyle(.secondary)
            }
        }.padding(14).frame(minWidth:620,idealWidth:816,minHeight:410,idealHeight:566)
            .onAppear { if client.current.writable { share = client.selected } }
    }
}
