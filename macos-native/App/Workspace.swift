import AppKit
import SwiftUI
import UniformTypeIdentifiers
import TaktClient

struct Workspace: View {
    @ObservedObject var model: ClientModel
    @ViewState private var sheet: String?
    @ViewState private var searchFilters = false
    @FocusState private var listFocused: Bool
    @StateObject private var recorder = VoiceRecorder()
    @ObservedObject private var design = DesignSettings.shared
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                HStack(spacing: 6) {
                    // Leave the real traffic lights in AppKit's titlebar: it owns
                    // fullscreen, capture indicators and accessibility placement.
                    Color.clear.frame(width: 62, height: 60)
                    Text("Чаты").font(.system(size: 18, weight: .semibold)).tracking(-0.7)
                    Spacer(minLength: 4)
                    IconButton(symbol: "archivebox", label: "Корзина диалогов") { sheet = "trash" }
                    IconButton(symbol: "plus", label: "Новый диалог") { sheet = "new" }
                    IconButton(symbol: "magnifyingglass", label: "Найти диалог · ⌘K") { listFocused = true }
                }.padding(.leading, 16).padding(.trailing, 14).frame(width: 274, height: 60).background(Atelier.sidebar)
                Rectangle().fill(Atelier.line).frame(width: 1)
                contactHeader
            }.frame(height: 60).background(Atelier.toolbar).background(DragRegion())
            Rectangle().fill(Atelier.line).frame(height: 1)
            HStack(spacing: 0) {
                sidebar.frame(width: 274).background(Atelier.sidebar)
                Rectangle().fill(Atelier.line).frame(width: 1)
                conversation.background(ConversationBackdrop())
            }
        }.background(Atelier.paper).foregroundColor(Atelier.ink)
            .sheet(isPresented: Binding(get: { sheet != nil }, set: { if !$0 { sheet = nil } })) {
                if sheet == "settings" { SettingsView(model: model) }
                else if ["summary", "feeds", "calls", "reports"].contains(sheet ?? "") { ConversationExtras(model: model, mode: sheet ?? "calls", chatId: model.selectedId) }
                else if sheet == "media", let chat = model.selected { MediaPicker(model: model, chatId: chat.id) }
                else if sheet == "info", let chat = model.selected { ChatInfoView(model: model, chatId: chat.id) }
                else if ["inbox", "pins", "shared"].contains(sheet ?? "") {
                    ConversationLibrary(model: model, mode: sheet ?? "inbox", chatId: model.selectedId)
                } else { DirectorySheet(model: model, mode: sheet ?? "new") { sheet = nil } }
            }
            .onReceive(NotificationCenter.default.publisher(for: .taktSearch)) { _ in model.showSearch = true; focusMessageSearch() }
            .onReceive(NotificationCenter.default.publisher(for: .taktFindChat)) { _ in listFocused = true }
            .onReceive(NotificationCenter.default.publisher(for: .taktSettings)) { _ in sheet = "settings" }
            .onReceive(NotificationCenter.default.publisher(for: .taktNewChat)) { _ in sheet = "new" }
            .onReceive(NotificationCenter.default.publisher(for: .taktPrepareToQuit)) { _ in commitComposer(); recorder.finish(model: model) }
            .onDisappear { recorder.finish(model: model) }
            .task {
                let args = CommandLine.arguments
                if model.preview, args.contains("--snapshot"), let index = args.firstIndex(of: "--snapshot-panel"), args.indices.contains(index + 1), ["settings", "new", "trash"].contains(args[index + 1]) { sheet = args[index + 1] }
            }
    }
    private var contactHeader: some View {
        HStack(spacing: 11) {
            if let chat = model.selected {
                RemoteAvatar(api: model.api, name: chat.title, reference: chat.avatar, saved: chat.saved == true, size: 35)
                VStack(alignment: .leading, spacing: 3) {
                    Text(chat.title).font(.system(size: 14, weight: .semibold)).lineLimit(1)
                    Text(model.typing[chat.id] ?? (chat.saved == true ? "Ваше личное пространство" : chat.online == true ? "в сети" : chat.kind == "group" ? "\(chat.memberCount ?? 0) участников" : "Личный диалог"))
                        .font(.system(size: 11)).foregroundColor(chat.online == true ? Atelier.violet : Atelier.muted)
                }
                Spacer()
                if model.preview { Text("Образец оформления").font(.system(size: 11)).foregroundColor(Atelier.muted) }
                if !model.preview, chat.kind == "direct", chat.saved != true, chat.writable {
                    IconButton(symbol: "phone", label: "Позвонить") { CallController.shared.start(chat: chat, video: false) }
                    IconButton(symbol: "video", label: "Видеозвонок") { CallController.shared.start(chat: chat, video: true) }
                }
                IconButton(symbol: "magnifyingglass", label: "Поиск сообщений · ⌘F") { model.showSearch.toggle() }
                Menu {
                    Button("Информация о диалоге") { sheet = "info" }
                    Button("Закреплённые сообщения") { sheet = "pins" }
                    Button("Фото, видео, файлы и ссылки") { sheet = "shared" }
                    Button("Важное в разговоре") { sheet = "summary" }
                    Button("Обновить диалог") { Task { await model.loadHistory(chat.id) } }
                    Divider()
                    Button("Оформление и настройки…") { sheet = "settings" }
                } label: { Image(systemName: "ellipsis").frame(width: 27, height: 28) }.menuStyle(.borderlessButton).fixedSize().help("Оформление и действия")
            } else { Text("ТАКТ").font(.system(size: 14, weight: .semibold)); Spacer() }
        }.padding(.horizontal, 23).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private var sidebar: some View {
        VStack(spacing: 8) {
            // Saved messages remain the first row, independently of search and group filters.
            HStack(spacing: 4) {
                if let favorite = model.favorite { chatRow(favorite, compact: true) }
                IconButton(symbol: "clock.arrow.circlepath", label: "Ответить позже" + (model.inbox.isEmpty ? "" : " · \(model.inbox.count)")) { sheet = "inbox" }
                    .overlay(alignment: .topTrailing) { if !model.inbox.isEmpty { Circle().fill(Atelier.violet).frame(width: 6, height: 6) } }
            }
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").foregroundColor(Atelier.muted)
                TextField("Найти разговор", text: $model.filter).textFieldStyle(.plain).focused($listFocused)
                Text("⌘K").font(.system(size: 11)).foregroundColor(Atelier.muted)
            }.font(.system(size: 12)).padding(9).background(Atelier.surface.opacity(0.85), in: RoundedRectangle(cornerRadius: 10))
            HStack(spacing: 4) {
                filterButton("Все", groups: false); filterButton("Группы", groups: true); Spacer()
            }.padding(.horizontal, 7)
            ScrollView {
                LazyVStack(spacing: 4) {
                    ForEach(model.visibleChats) { chat in chatRow(chat) }
                    if model.visibleChats.isEmpty { Text(model.filter.isEmpty ? "Начните новый разговор" : "Диалоги не найдены").font(.system(size: 12)).foregroundColor(Atelier.muted).padding(16) }
                }
            }
            HStack(spacing: 9) {
                RemoteAvatar(api: model.api, name: model.user?.displayName ?? "Вы", reference: model.user?.avatar, size: 31)
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.user?.displayName ?? "ТАКТ").font(.system(size: 12, weight: .medium)).lineLimit(1)
                    Text(model.preview ? "Swift · предпросмотр" : model.connected ? "На связи" : "Нет соединения").font(.system(size: 10)).foregroundColor(Atelier.muted)
                }; Spacer()
                Menu {
                    Text("ТАКТ для Mac · 0.2.6 alpha")
                    Button("Обновить") { Task { await model.refreshChats() } }
                    Button("Настройки…") { sheet = "settings" }
                    Button("История звонков") { sheet = "calls" }
                    Button("Ленты") { sheet = "feeds" }
                    Button("Мои жалобы") { sheet = "reports" }
                    Divider()
                    if model.preview { Button("Вернуться ко входу") { model.leavePreview() } }
                    else { Button("Выйти из аккаунта") { commitComposer(); recorder.finish(model: model); Task { await CallController.shared.finish(); await model.logout() } } }
                } label: { Image(systemName: "slider.horizontal.3") }.menuStyle(.borderlessButton).fixedSize().help("Аккаунт")
            }.padding(.horizontal, 7).padding(.vertical, 8)
        }.padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 4)
    }
    private func filterButton(_ label: String, groups: Bool) -> some View {
        Button { model.groupsOnly = groups } label: {
            Text(label).font(.system(size: 12, weight: model.groupsOnly == groups ? .semibold : .regular))
                .foregroundColor(model.groupsOnly == groups ? Atelier.violet : Atelier.muted)
                .padding(.horizontal, 11).padding(.vertical, 5).background(model.groupsOnly == groups ? Atelier.surface : .clear, in: Capsule())
        }.buttonStyle(.plain)
    }
    private func chatRow(_ chat: Chat, compact: Bool = false) -> some View {
        let selected = model.selectedId == chat.id
        return Button { commitComposer(); Task { await model.select(chat.id) } } label: {
            HStack(spacing: 10) {
                RemoteAvatar(api: model.api, name: chat.title, reference: chat.avatar, saved: chat.saved == true, size: compact ? 26 : 38, highlighted: selected)
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(chat.title).foregroundColor(selected ? .white : Atelier.ink).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                        Spacer(minLength: 2)
                        if !compact { Text(timeLabel(chat.updatedAt ?? "")).font(.system(size: 10)).foregroundColor(selected ? .white.opacity(0.8) : Atelier.muted) }
                    }
                    if !compact {
                        HStack {
                            let draft = model.draft(chat.id).text
                            Text(draft.isEmpty ? (chat.lastMessage ?? "Начало разговора") : "Черновик: \(draft)")
                                .font(.system(size: 12)).foregroundColor(selected ? .white.opacity(0.88) : draft.isEmpty ? Atelier.muted : Atelier.violet).lineLimit(1)
                            Spacer(minLength: 0)
                            if let count = chat.unreadCount, count > 0 { Text("\(count)").font(.system(size: 10, weight: .semibold)).foregroundColor(selected ? Atelier.activeChat : .white).padding(.horizontal, 6).padding(.vertical, 3).background(selected ? .white : Atelier.violet, in: Capsule()) }
                        }
                    }
                }
            }.padding(.horizontal, 10).padding(.vertical, compact ? 6 : 10).frame(maxWidth: .infinity, alignment: .leading)
                .background(selected ? Atelier.activeChat : .clear, in: RoundedRectangle(cornerRadius: 11))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityLabel(chat.title + (chat.unreadCount.map { ", непрочитанных \($0)" } ?? ""))
            .contextMenu {
                if !model.preview {
                    Button("Отметить непрочитанным") { Task { await model.perform("unread:\(chat.id)") { try await model.unread(chat.id) } } }
                    if chat.saved != true { Button("В корзину") { Task { await model.perform("trash:\(chat.id)") { try await model.moveToTrash(chat.id) } } } }
                }
            }
    }
    private var conversation: some View {
        VStack(spacing: 0) {
            if let date = model.offlineSince { Text("Без подключения · сохранённая история от \(date.formatted(date: .abbreviated, time: .shortened))").font(.system(size: 11)).foregroundColor(Atelier.muted).padding(8) }
            if let error = model.error {
                HStack { Image(systemName: "exclamationmark.circle"); Text(error).font(.system(size: 12)); Spacer(); Button("Повторить") { model.error = nil; Task { await model.refreshChats(); if let id = model.selectedId { await model.loadHistory(id) } } }; Button { model.error = nil } label: { Image(systemName: "xmark") }.buttonStyle(.plain) }
                    .padding(12).background(Atelier.selected)
            }
            if let chat = model.selected {
                if model.showSearch { searchPanel }
                else { Timeline(model: model, chat: chat).id(chat.id) }
                if chat.writable { composer(chat.id) }
                else { Text("В этом диалоге отправка сообщений недоступна").font(.system(size: 12)).foregroundColor(Atelier.muted).padding(20) }
            } else {
                Spacer(); Image(systemName: "bubble.left.and.bubble.right").font(.system(size: 37, weight: .ultraLight)).foregroundColor(Atelier.violet)
                Text("Разговор начинается здесь").font(.system(size: 21, weight: .medium)).padding(.top, 12)
                Text("Выберите диалог или найдите собеседника").font(.system(size: 13)).foregroundColor(Atelier.muted).padding(.top, 2)
                Button("Новый разговор") { sheet = "new" }.buttonStyle(.bordered).padding(.top, 15); Spacer()
            }
            if design.theme == "cosmos" { Text("Небо: ESO/S. Brunier · звёзды: ESA/Gaia/DPAC").font(.system(size: 8)).foregroundColor(Atelier.muted).frame(maxWidth: .infinity, alignment: .trailing).padding(.horizontal, 25).padding(.bottom, 6) }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private var searchPanel: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "magnifyingglass").foregroundColor(Atelier.violet)
                TextField("Найти в этом диалоге", text: $model.searchQuery).textFieldStyle(.plain)
                    .onAppear { focusMessageSearch() }
                    .onSubmit { Task { await model.search() } }.onExitCommand { model.showSearch = false; model.focusToken += 1 }
                if model.searchBusy { ProgressView().controlSize(.small) }
                IconButton(symbol: "line.3.horizontal.decrease", label: "Фильтры поиска") { searchFilters.toggle() }
                IconButton(symbol: "xmark", label: "Закрыть поиск") { model.showSearch = false; model.focusToken += 1 }
            }.padding(16)
            if searchFilters {
                VStack(spacing: 8) {
                    HStack {
                        Picker("Тип", selection: $model.searchKind) { Text("Всё").tag("all"); Text("Медиа").tag("media"); Text("Файлы").tag("files"); Text("Аудио").tag("audio"); Text("Ссылки").tag("links") }.frame(width: 180)
                        TextField("От @username", text: $model.searchSender).textFieldStyle(.roundedBorder)
                    }
                    HStack {
                        Toggle("С даты", isOn: Binding(get: { model.searchFrom != nil }, set: { model.searchFrom = $0 ? Calendar.current.startOfDay(for: Date()) : nil }))
                        if model.searchFrom != nil { DatePicker("", selection: Binding(get: { model.searchFrom ?? Date() }, set: { model.searchFrom = $0 }), displayedComponents: .date).labelsHidden() }
                        Toggle("По дату", isOn: Binding(get: { model.searchUntil != nil }, set: { model.searchUntil = $0 ? endOfDay(Date()) : nil }))
                        if model.searchUntil != nil { DatePicker("", selection: Binding(get: { (model.searchUntil ?? Date()).addingTimeInterval(-1) }, set: { model.searchUntil = endOfDay($0) }), displayedComponents: .date).labelsHidden() }
                    }.font(.system(size: 11))
                }.padding(.horizontal, 16).padding(.bottom, 10)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if !model.searchBusy, model.searchResults.isEmpty { Text(model.searchQuery.isEmpty ? "Поиск по всей истории диалога" : "Сообщения не найдены").foregroundColor(Atelier.muted).padding(16) }
                    ForEach(model.searchResults) { message in
                        Button { Task { await model.reveal(message) } } label: {
                            VStack(alignment: .leading, spacing: 7) {
                                HStack { Text(message.sender).fontWeight(.semibold); Spacer(); Text(timeLabel(message.createdAt)).foregroundColor(Atelier.muted) }.font(.system(size: 11))
                                Text(message.body).font(.system(size: 13)).lineLimit(5).multilineTextAlignment(.leading)
                            }.padding(14).frame(maxWidth: .infinity, alignment: .leading).background(Atelier.surface, in: RoundedRectangle(cornerRadius: 12))
                        }.buttonStyle(.plain)
                    }
                    if model.searchBefore != nil { Button("Ещё результаты") { Task { await model.search(more: true) } }.disabled(model.searchBusy) }
                }.padding(.horizontal, 20).padding(.bottom, 16)
            }
        }.task(id: "\(model.searchQuery)|\(model.searchKind)|\(model.searchSender)|\(String(describing: model.searchFrom))|\(String(describing: model.searchUntil))") {
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard !Task.isCancelled else { return }; await model.search()
        }
    }
    private func composer(_ id: Int) -> some View {
        VStack(spacing: 7) {
            VStack(alignment: .leading, spacing: 0) {
                if model.draft(id).files?.isEmpty == false { ComposerFileList(model: model, chatId: id) }
                if recorder.recording {
                    HStack { Image(systemName: "record.circle.fill").foregroundColor(.red); Text("Запись · \(recorder.seconds) с"); Spacer(); Button("Отмена") { recorder.finish(model: model, discard: true) }; Button("Готово") { recorder.finish(model: model) } }.font(.system(size: 12)).padding(12)
                }
                if let error = recorder.error { Text(error).font(.system(size: 11)).foregroundColor(.red).padding(10) }
                if let reply = model.draft(id).reply {
                    HStack(alignment: .top) {
                        QuoteView(quote: reply)
                        Spacer(); IconButton(symbol: "xmark", label: "Отменить ответ") { model.setReply(nil, in: id) }
                    }.padding(.horizontal, 12).padding(.top, 10)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    IconButton(symbol: "paperclip", label: "Прикрепить файлы") { ComposerFiles.choose(model: model, chatId: id) }.padding(.bottom, 9).disabled(model.preview)
                    IconButton(symbol: "face.smiling", label: "Эмодзи, GIF и стикеры") { sheet = "media" }.padding(.bottom, 9).disabled(model.preview)
                    ZStack(alignment: .topLeading) {
                        if model.draft(id).text.isEmpty { Text("Написать сообщение…").font(.system(size: 14)).foregroundColor(Atelier.muted).padding(.top, 10).allowsHitTesting(false) }
                        NativeComposer(text: Binding(get: { model.draft(id).text }, set: { model.setDraft($0, in: id) }), send: { Task { await model.send(in: id) } }, focusToken: model.focusToken, conversationID: String(id), attachFiles: { ComposerFiles.add($0, model: model, chatId: id) }, attachImage: { data in
                            do { try model.stageFile(data: data, name: "Изображение.png", contentType: "image/png", in: id) } catch { model.error = error.localizedDescription }
                        }).frame(height: 48)
                    }
                    IconButton(symbol: recorder.recording ? "stop.fill" : "mic", label: recorder.recording ? "Закончить запись" : "Записать голосовое") { if recorder.recording { recorder.finish(model: model) } else { Task { await recorder.start(model: model, chatId: id) } } }.padding(.bottom, 9).disabled(model.preview)
                    Button { commitComposer(); Task { await model.send(in: id) } } label: {
                        Image(systemName: "arrow.up").font(.system(size: 16, weight: .semibold)).foregroundColor(.white).frame(width: 34, height: 34).background(Atelier.violet, in: RoundedRectangle(cornerRadius: 11))
                    }.buttonStyle(.plain).padding(.bottom, 7).disabled(model.preview || (model.draft(id).text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && model.draft(id).files?.isEmpty != false)).help("Отправить · Enter").accessibilityLabel("Отправить сообщение")
                }.padding(.horizontal, 10).padding(.vertical, 1)
            }.background(Atelier.surface, in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Atelier.line, lineWidth: 1))
                .shadow(color: .black.opacity(0.035), radius: 12, y: 4)
        }.help("Enter — отправить · Shift Enter — новая строка").padding(.horizontal, 22).padding(.bottom, 16).padding(.top, 10)
            .frame(maxWidth: MessageMetrics.column).frame(maxWidth: .infinity)
            .onDrop(of: [UTType.fileURL], isTargeted: nil) { providers in
                let owner = model.user?.id
                for provider in providers { _ = provider.loadObject(ofClass: URL.self) { url, _ in
                    guard let url else { return }; Task { @MainActor in if model.user?.id == owner { ComposerFiles.add([url], model: model, chatId: id) } }
                } }
                return !providers.isEmpty
            }
    }
    private func endOfDay(_ date: Date) -> Date { Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: date)) ?? date }
    private func commitComposer() {
        guard let id = model.selectedId, let editor = NSApp.keyWindow?.firstResponder as? NativeComposer.Editor else { return }
        // Ordinary input is already committed by NSTextViewDelegate. Copying its
        // string here could resurrect sent text before SwiftUI applies the clear.
        if editor.hasMarkedText() { editor.unmarkText(); model.setDraft(editor.string, in: id) }
    }
    private func focusMessageSearch() {
        DispatchQueue.main.async {
            func find(_ view: NSView) -> NSTextField? {
                if let field = view as? NSTextField, field.placeholderString == "Найти в этом диалоге" { return field }
                return view.subviews.lazy.compactMap { find($0) }.first
            }
            if let window = NSApp.keyWindow, let root = window.contentView, let field = find(root) { window.makeFirstResponder(field) }
        }
    }
}

extension Notification.Name {
    static let taktSearch = Notification.Name("takt.swift.search")
    static let taktFindChat = Notification.Name("takt.swift.find-chat")
    static let taktPrepareToQuit = Notification.Name("takt.swift.prepare-to-quit")
    static let taktSettings = Notification.Name("takt.swift.settings")
    static let taktNewChat = Notification.Name("takt.swift.new-chat")
}
