import SwiftUI
import AppKit
import Combine
import TaktCore
import Sparkle
import UserNotifications

enum Destination: Hashable, CaseIterable, Identifiable {
    case chats, groups, feeds, inbox, calls
    var id: Self { self }
    var name: String {
        switch self {
        case .chats: return ui("Чаты")
        case .groups: return ui("Группы")
        case .feeds: return ui("Ленты")
        case .inbox: return ui("Входящие")
        case .calls: return ui("Звонки")
        }
    }
    var symbol: String {
        switch self {
        case .chats: return "bubble.left.and.bubble.right"
        case .groups: return "person.2"
        case .feeds: return "newspaper"
        case .inbox: return "tray"
        case .calls: return "phone"
        }
    }
}

enum Panel: Identifiable {
    case settings(SettingsPage), search(Int,query:String = ""), create(Bool), profile(Value), members(Int), feeds
    case shared(Int,restore:SharedReturn? = nil), pins(Int), notifications(Int), summary(Int), later(Value), forward([Value])
    case emoji, report(Value), analysis([Value]), viewer([Value],Int,MediaOrigin), help, transcript(Value)
    case web(URL), sharedLink(String), stickers, reactions(Value), edit(Value), quote(Value)
    case reports(Bool), admin
    #if PRIVATE_REVIEW
    case privateRooms
    #endif
    var id: String { String(describing:Mirror(reflecting:self).children.first?.label ?? label) }
    private var label: String {
        switch self {
        case .emoji: return "emoji"
        case .help: return "help"
        case .feeds: return "feeds"
        case .stickers: return "stickers"
        case .admin: return "admin"
        #if PRIVATE_REVIEW
        case .privateRooms: return "private"
        #endif
        default: return "sheet"
        }
    }
}

/// No duplicate text state. Only the editor and the active sidebar preview
/// need a refresh for each keystroke. The delivery journal owns the draft.
@MainActor final class DraftUpdates:ObservableObject {
    let objectWillChange = ObservableObjectPublisher()
}

@MainActor final class MacClient: Workspace, ObservableObject {
    weak var coordinator: AppState?
    let vault: Vault
    let media: MediaStore
    let call = CallController()
    let settings: Preferences
    let recorder = VoiceMemo()
    let draftUpdates = DraftUpdates()
    @Published var destination: Destination = .chats
    @Published var panel: Panel? {
        didSet {
            if materialsReturn != nil { materialsReturn = nil }
            if !removedMaterials.isEmpty { removedMaterials = [] }
            if case .members? = panel { groupRevision = UUID() }
        }
    }
    @Published private(set) var groupRevision = UUID()
    @Published private(set) var materialsReturn:SharedReturn?
    @Published private(set) var removedMaterials = Set<Int>()
    @Published var editingID = 0
    @Published var selectedMessages = Set<Int>()
    @Published var scrollTarget: Int?
    @Published var searchFocus = 0
    @Published var composerFocus = 0
    @Published var zoom: Double = 1
    @Published var editingText = ""
    @Published var atTail = true
    @Published private(set) var saving = Set<Int>()
    @Published var favorites:[Value] = []
    var favoritesReady = false
    var favoriteChanges = Set<String>()
    @Published var downloads = MediaDownloadQueue()
    var downloadTasks:[UUID:Task<Void,Never>] = [:]
    weak var downloadPanel:NSSavePanel?
    @Published var artInfo: Value = .none
    @Published var confirmation: Confirmation?
    private var observations = Set<AnyCancellable>()
    private var notified = Set<Int>()
    private var lastUnread = -1
    private var isForeground = true

    struct Confirmation: Identifiable {
        let id = UUID()
        let title: String
        let detail: String
        let button: String
        let perform: () -> Void
    }

    init(api:TaktAPI,vault:Vault,user:Int,coordinator:AppState) {
        self.coordinator = coordinator
        self.vault = vault
        media = MediaStore(api:api,vault:vault)
        settings = Preferences(owner:user)
        super.init(api:api,disk:vault)
        zoom = settings.zoom
        call.attach(self)
        for stream in [settings.objectWillChange,call.objectWillChange] {
            stream.sink { [weak self] _ in self?.objectWillChange.send() }.store(in:&observations)
        }
    }
    var currentRecipient: Bool {
        phase != .ended && coordinator?.client === self && coordinator?.acceptsAlert(for:account.id) == true
    }
    override func draftChanged(_ chatID:Int) {
        guard chatID == selected else { changed(); return }
        draftUpdates.objectWillChange.send()
    }
    override func changed() {
        if !downloads.empty {
            let owner = account.id, token = generation, rooms = chats
            cancelDownloads { !$0.visible(owner:owner,generation:token,rooms:rooms) }
        }
        if let bookmark = materialsReturn, !canRestore(bookmark,loading:loading) { materialsReturn = nil }
        if case .shared(_,let bookmark?)? = panel, !canRestore(bookmark) { panel = nil }
        if let viewerOrigin, !viewerOrigin.visible(owner:account.id,rooms:chats) { panel = nil }
        settings.resumeAppearance(self)
        objectWillChange.send()
        if unread != lastUnread && currentRecipient {
            lastUnread = unread
            NSApp.dockTile.badgeLabel = unread > 0 ? String(unread) : nil
        }
    }
    override func accessChanged(_ chatID:Int) {
        cancelDownloads { $0.origin?.chat == chatID }
        if materialsReturn?.chat == chatID { materialsReturn = nil }
        recorder.cancel()
        selectedMessages = []
        editingID = 0
        editingText = ""
        scrollTarget = nil
        if viewerOrigin == nil || viewerOrigin?.chat == chatID { panel = nil }
        confirmation = nil
    }
    override func messagesDeleted(_ ids:Set<Int>,in chatID:Int) {
        cancelDownloads { $0.origin?.removed(in:chatID,ids:ids) == true }
        if let bookmark = materialsReturn, bookmark.chat == chatID, ids.contains(bookmark.message) {
            materialsReturn = nil
        }
        if selected == chatID {
            selectedMessages.subtract(ids)
            if ids.contains(editingID) { editingID = 0; editingText = "" }
            if let scrollTarget, ids.contains(scrollTarget) { self.scrollTarget = nil }
        }
        switch panel {
        case .shared(let id,let bookmark)? where id == chatID:
            if let bookmark, ids.contains(bookmark.message) { panel = nil }
            else { removedMaterials.formUnion(ids) }
        case .profile(let person)? where person.sharedRoom(owner:account.id,rooms:chats)?.id == chatID:
            removedMaterials.formUnion(ids)
        case .viewer(_,_,let origin)? where origin.removed(in:chatID,ids:ids): panel = nil
        default: break
        }
    }
    var viewerOrigin:MediaOrigin? {
        if case .viewer(_,_,let origin)? = panel { return origin }
        return nil
    }
    override var inspectedGroupID:Int {
        switch panel {
        case .viewer(_,_,let origin)?: return origin.chat
        case .members(let id)?, .shared(let id,_)?, .search(let id,_)?, .pins(let id)?, .summary(let id)?, .notifications(let id)?:
            return id
        default: return materialsReturn?.chat ?? 0
        }
    }
    override func groupChanged(_ id:Int,revoked:Bool) {
        guard inspectedGroupID == id, id > 0 else { return }
        if revoked {
            confirmation = nil
            panel = nil
        } else if case .members? = panel {
            confirmation = nil
            groupRevision = UUID()
        }
    }
    func showingMembers(_ id:Int,revision:UUID) -> Bool {
        guard case .members(let current)? = panel else { return false }
        return current == id && groupRevision == revision
    }
    override func appearanceChanged(_ next:Value) { settings.matchRemote(next,client:self) }
    override func authenticated() {
        settings.changeWallpaper(self)
        settings.matchRemote(state["appearance"],client:self)
        perform { [self] in _ = try await media.limit(settings.storageLimit*1024*1024) }
        perform { [weak self] in try await self?.refreshSecurity() }
    }
    override func received(_ notification: Notice) {
        guard !isForeground, currentRecipient, notification.id > 0, settings.notifications,
              notified.insert(notification.id).inserted else { return }
        if notified.count > 1024 { notified = [notification.id] }
        let content = UNMutableNotificationContent()
        content.title = settings.privateBanners ? ui("Такт") : notification.name
        content.body = settings.privateBanners ? ui("Новое сообщение") : String(notification.text.prefix(240))
        content.userInfo = ["chat":notification.chat,"message":notification.id,"account":account.id]
        content.threadIdentifier = "channel-\(account.id)-\(notification.chat)"
        if settings.sound { content.sound = settings.bannerSound }
        let request = UNNotificationRequest(identifier:"\(account.id)-\(notification.id)",content:content,trigger:nil)
        let hub = UNUserNotificationCenter.current()
        hub.add(request) { [weak self] error in
            guard error == nil else { return }
            Task { @MainActor [weak self] in
                guard self?.currentRecipient != true else { return }
                hub.removePendingNotificationRequests(withIdentifiers:[request.identifier])
                hub.removeDeliveredNotifications(withIdentifiers:[request.identifier])
            }
        }
    }
    override func incomingCall(_ value: Value) {
        if currentRecipient { call.incoming(value) }
    }
    override func receivedSignal(_ event: Value) { call.consume(event) }
    override func signedOut(revoked: Bool) {
        cancelDownloads { _ in true }
        coordinator?.drainDownloads(self)
        settings.stopWallpapers()
        settings.stopAppearance()
        recorder.cancel()
        call.reset()
        panel = nil
        selectedMessages = []
        confirmation = nil
        let local = vault
        Task { [weak self] in
            try? await self?.waitForWrites()
            await local.close()
        }
        coordinator?.disconnected(self,revoked:revoked)
    }
    func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        let token = generation
        Task { [weak self] in
            guard let self, generation == token, phase != .ended else { return }
            do { try await operation() }
            catch { if token == generation { handle(error) } }
        }
    }
    func enter(_ chatID: Int, message: Int = 0) {
        guard chatID > 0 else { return }
        if selected != chatID { recorder.cancel() }
        selectedMessages = []
        editingID = 0
        editingText = ""
        panel = nil
        destination = .chats
        scrollTarget = message == 0 ? nil : message
        atTail = message == 0
        openChat(chatID,focus:message)
        composerFocus += 1
    }
    func openMaterial(_ item:SearchItem,kind:String,query:String,rows:[SearchItem]) {
        guard currentRecipient, !removedMaterials.contains(item.row.id),
              let bookmark = SharedReturn(item:item,kind:kind,query:query,rows:rows,
            owner:account.id,generation:generation,rooms:chats) else { return }
        switch panel {
        case .shared(let id,_)? where id == bookmark.chat: break
        case .profile?: break
        default: return
        }
        enter(bookmark.chat,message:bookmark.message)
        if canRestore(bookmark,loading:true) { materialsReturn = bookmark }
    }
    func canRestore(_ bookmark:SharedReturn,loading:Bool = false) -> Bool {
        currentRecipient && bookmark.visible(owner:account.id,generation:generation,selected:selected,
                                              rooms:chats,history:chat.messages,loading:loading)
    }
    func reopenMaterials(_ bookmark:SharedReturn) {
        guard materialsReturn == bookmark, !loading, canRestore(bookmark) else { return }
        panel = .shared(bookmark.chat,restore:bookmark)
    }
    func jump(_ id: Int) {
        guard id > 0 else { return }
        panel = nil
        if chat.messages.contains(where: { $0.id == id }) { scrollTarget = id }
        else { enter(selected,message:id) }
    }
    func react(_ row: Value, emoji: String) {
        let source = current
        guard source.canReact, !row.deleted, row.id > 0, selected == source.id, selected == row["chat_id"].int else {
            show(ui("Вам доступно только чтение"))
            return
        }
        let existing = row["reactions"].items.first { $0["emoji"].string == emoji }
        perform { [self] in
            guard current.sameAdmission(as:source), current.canReact else { return }
            _ = try await api.react(to:row.id,emoji:emoji,active:!(existing?["mine"].flag ?? false),admission:source.admission)
            guard current.sameAdmission(as:source), current.canReact else { return }
            try await reloadVisible(row)
        }
    }
    func reloadVisible(_ row: Value) async throws {
        guard selected == row["chat_id"].int else { return }
        try await loadPage(at:chat.newer == nil ? .latest : .focus(row.id))
    }
    func reply(_ row: Value, excerpt: String = "") {
        guard row["chat_id"].int == selected else { return }
        var text = composer.text
        text.replyingTo = row.id
        text.excerpt = excerpt
        updateDraft(text)
        composerFocus += 1
    }
    func saved(_ row:Value,displayed:SavedMessageAction?) {
        let source = current, owner = account.id, destination = savedID
        guard destination > 0, destination != selected, row.id > 0, !row.deleted, row.kind != "system",
              row["chat_id"].int == selected, source.id == selected,
              displayed?.matches(owner:owner,source:row.id) != false else { return }
        perform { [self] in
            guard saving.insert(row.id).inserted else { return }
            defer { saving.remove(row.id) }
            let action:SavedMessageAction
            if let displayed { action = displayed }
            else { action = try await api.savedAction(row.id,owner:owner) }
            guard owner == account.id, current.sameAdmission(as:source), savedID == destination,
                  !pending.items.contains(where:{ $0.chat == destination && $0.forward == row.id }) else { return }
            if action.removes {
                // Native menus can be invoked before the status lookup finishes.
                // A neutral label is never permission to remove an existing copy.
                if displayed == nil {
                    confirm(ui("Убрать из избранного"),detail:row.synopsis,button:ui("Убрать из избранного")) { [weak self] in
                        guard let self, self.current.sameAdmission(as:source) else { return }
                        self.saved(row,displayed:action)
                    }
                    return
                }
                do { try await api.removeSaved(action) }
                catch let issue as ServiceError where issue.status == 409 {
                    show(ui("Избранное изменилось на другом устройстве. Откройте меню ещё раз."))
                    return
                }
                show(ui("Убрано из «Избранного»"))
            } else {
                try enqueue(Outgoing(owner:owner,chat:destination,forward:row.id))
                try await waitForWrites()
                if owner == account.id { show(ui("Добавлено в очередь отправки")) }
            }
        }
    }
    func confirm(_ title:String, detail:String, button:String, then:@escaping () -> Void) {
        confirmation = Confirmation(title:title,detail:detail,button:button,perform:then)
    }
    func visibility(_ on: Bool) {
        guard !on || currentRecipient else { return }
        isForeground = on
        setActive(on)
        if on {
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
            if atTail, let id = chat.lastReadCandidate {
                Task { [weak self] in await self?.readVisible(through:id) }
            }
        }
    }
    func resize(_ amount: Double) {
        zoom = min(2,max(0.85,amount == 0 ? 1 : zoom + amount))
        settings.zoom = zoom
    }
}

@MainActor final class UpdateCenter: ObservableObject {
    private let controller: SPUStandardUpdaterController?
    init() {
        if Bundle.main.object(forInfoDictionaryKey:"SUPublicEDKey") as? String != nil,
           Bundle.main.object(forInfoDictionaryKey:"SUFeedURL") as? String != nil {
            controller = SPUStandardUpdaterController(startingUpdater:true,updaterDelegate:nil,userDriverDelegate:nil)
        } else { controller = nil }
    }
    var configured: Bool { controller != nil }
    func check() { controller?.checkForUpdates(nil) }
    var automatic: Bool {
        get { controller?.updater.automaticallyChecksForUpdates ?? false }
        set { controller?.updater.automaticallyChecksForUpdates = newValue; objectWillChange.send() }
    }
}
