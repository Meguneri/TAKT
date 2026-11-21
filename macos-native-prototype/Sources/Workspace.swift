import AppKit
import SwiftUI
import PrototypeCore

struct Workspace: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                WorkspaceToolbar(state: state)
                HStack(spacing: 8) {
                    if !state.focused {
                        Group {
                            if state.section == .returnLater {
                                ReturnList(state: state).frame(width: 268)
                            } else {
                                ConversationList(state: state).frame(width: geometry.size.width < 1050 ? 248 : 268)
                            }
                        }.clipShape(RoundedRectangle(cornerRadius: 16))
                    }
                    Group {
                        if state.section == .calls { CallsPlaceholder(state: state) }
                        else { ConversationPane(state: state) }
                    }.clipShape(RoundedRectangle(cornerRadius: 16))
                }.padding(.horizontal, 8).padding(.bottom, 8)
                    .background(ChatBackground(cosmos: state.cosmos))
            }
            .background(TaktStyle.ink)
            .foregroundStyle(.white.opacity(0.92))
            .preferredColorScheme(.dark)
            .alert("Такт · прототип", isPresented: Binding(get: { state.notice != nil }, set: { if !$0 { state.notice = nil } })) {
                Button("Понятно", role: .cancel) { state.notice = nil }
            } message: { Text(state.notice ?? "") }
            .sheet(isPresented: $state.showInfo) { PrototypeInfo() }
            .sheet(item: $state.editingSaved) { entry in SavedNoteEditor(entry: entry, state: state) }
            .sheet(isPresented: Binding(get: { state.viewedImage != nil }, set: { if !$0 { state.viewedImage = nil } })) {
                ImagePreview(path: state.viewedImage ?? "", dismiss: { state.viewedImage = nil })
            }
            .overlay(alignment: .bottomTrailing) {
                if let feedback = state.feedback {
                    HStack(spacing: 10) {
                        Image(systemName: "bookmark").foregroundStyle(TaktStyle.violet)
                        Text(feedback).font(.system(size: 11)).fixedSize(horizontal: false, vertical: true)
                        if state.removedSaved != nil {
                            Button("Отменить") { state.undoRemoval() }.buttonStyle(.plain).foregroundStyle(TaktStyle.mint)
                        }
                        ChromeButton(symbol: "xmark", label: "Скрыть подтверждение") { state.feedback = nil; state.removedSaved = nil }
                    }.padding(.leading, 13).padding(.trailing, 5).padding(.vertical, 5)
                        .background(RoundedRectangle(cornerRadius: 15).fill(TaktStyle.panel))
                        .overlay(RoundedRectangle(cornerRadius: 15).strokeBorder(TaktStyle.violet.opacity(0.28)))
                        .shadow(color: .black.opacity(0.35), radius: 16, y: 5)
                        .frame(maxWidth: 410).padding(.trailing, 22).padding(.bottom, 112)
                }
            }
        }.ignoresSafeArea()
    }
}

/// One compact window toolbar replaces the permanent third navigation column.
/// The first 94 points stay empty for AppKit traffic lights, including in focus mode.
private struct WorkspaceToolbar: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        HStack(spacing: 12) {
            Color.clear.frame(width: 82)
            Menu {
                ForEach(Section.allCases, id: \.self) { section in
                    Button { state.openSection(section) } label: {
                        Label(sectionTitle(section), systemImage: sectionSymbol(section))
                    }
                }
                Divider()
                Button(state.cosmos ? "Убрать космический фон" : "Включить космический фон") { state.cosmos.toggle() }
                Button("О нативном прототипе") { state.showInfo = true }
            } label: {
                Text(state.section.rawValue).font(.system(size: 14, weight: .semibold))
            }.menuStyle(.borderlessButton).fixedSize()
                .help("Разделы: чаты, личные закладки, группы и звонки")
                .accessibilityLabel("Разделы Такта: \(state.section.rawValue)")
            if !state.store.returnEntries.isEmpty {
                Button { state.openSection(.returnLater) } label: {
                    Label("\(state.store.returnEntries.count)", systemImage: "bookmark")
                        .font(.system(size: 11)).foregroundStyle(TaktStyle.mint)
                        .padding(.horizontal, 4).frame(height: 30)
                }.buttonStyle(.plain).help("Личные закладки · Вернуться")
                    .accessibilityLabel("Вернуться, личных закладок: \(state.store.returnEntries.count)")
            }
            Spacer(minLength: 20)
            ChromeButton(symbol: "square.and.pencil", label: "Новый диалог") {
                state.notice = "Это дизайн-прототип. Создание настоящего диалога появится после подключения аккаунта Такта."
            }
            Button { state.showInfo = true } label: {
                Avatar(initials: "В", color: 0, size: 25)
                    .frame(width: 34, height: 34)
            }.buttonStyle(.plain).help("О нативном прототипе").accessibilityLabel("Профиль · о прототипе")
        }.padding(.trailing, 14).frame(height: 44)
            .background(DragSurface()).background(TaktStyle.ink)
    }
    private func sectionTitle(_ section: Section) -> String {
        section == .returnLater && !state.store.returnEntries.isEmpty ? "Вернуться (\(state.store.returnEntries.count))" : section.rawValue
    }
    private func sectionSymbol(_ section: Section) -> String {
        switch section {
        case .chats: return "bubble.left.and.bubble.right"
        case .returnLater: return "bookmark"
        case .groups: return "square.grid.2x2"
        case .calls: return "phone"
        }
    }
}

private struct ConversationList: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundStyle(TaktStyle.secondary)
                TextField("Поиск", text: $state.query).textFieldStyle(.plain).font(.system(size: 13))
                    .accessibilityLabel("Поиск демонстрационных диалогов")
                if !state.query.isEmpty { ChromeButton(symbol: "xmark", label: "Очистить поиск") { state.query = "" }.frame(width: 18, height: 22) }
                else { Text("⌘F").font(.system(size: 10)).foregroundStyle(TaktStyle.secondary.opacity(0.7)).accessibilityHidden(true) }
            }.padding(.horizontal, 12).frame(height: 36)
                .background(RoundedRectangle(cornerRadius: 11).fill(.white.opacity(0.045)))
                .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(TaktStyle.border))
                .padding(.horizontal, 12).padding(.top, 15).padding(.bottom, 12)
            Button { state.openSection(.chats); state.select("saved") } label: {
                HStack(spacing: 12) {
                    Image(systemName: "star.fill").font(.system(size: 16)).foregroundStyle(TaktStyle.violet)
                        .frame(width: 34, height: 34).background(Circle().fill(TaktStyle.violet.opacity(0.12)))
                    Text("Избранное").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(TaktStyle.secondary.opacity(0.6))
                }.padding(.horizontal, 16).padding(.vertical, 8)
                    .background(RoundedRectangle(cornerRadius: 13).fill(state.selected.favorite ? TaktStyle.violet.opacity(0.12) : .clear))
            }.buttonStyle(.plain).padding(.horizontal, 8)
            HStack {
                Text("СООБЩЕНИЯ").font(.system(size: 9, weight: .semibold)).tracking(1.5)
                Spacer(); Text("\(state.visibleChats.count)").font(.system(size: 10))
            }.foregroundStyle(TaktStyle.secondary.opacity(0.65)).padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 10)
            ScrollView {
                LazyVStack(spacing: 6) {
                    ForEach(state.visibleChats) { chat in
                        ChatRow(chat: chat, selected: state.selected.id == chat.id) { state.select(chat.id) }
                    }
                    if state.visibleChats.isEmpty { Text("Ничего не найдено").font(.system(size: 13)).foregroundStyle(TaktStyle.secondary).padding(.top, 24) }
                }.padding(.horizontal, 6)
            }
            HStack(spacing: 6) {
                Circle().fill(TaktStyle.mint.opacity(0.7)).frame(width: 5, height: 5)
                Text("Демонстрационные данные").font(.system(size: 10))
                Spacer()
                Button { state.showInfo = true } label: { Image(systemName: "info.circle").font(.system(size: 12)) }.buttonStyle(.plain).help("О прототипе")
            }.foregroundStyle(TaktStyle.secondary).padding(16)
        }.background(TaktStyle.panel.opacity(0.64))
    }
}

private struct ReturnList: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Личные закладки").font(.system(size: 16, weight: .semibold))
                    Text("Сохранённое вами, не непрочитанное").font(.system(size: 10)).foregroundStyle(TaktStyle.secondary)
                }
                Spacer()
            }.padding(.horizontal, 16).frame(height: 65).background(DragSurface())
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundStyle(TaktStyle.secondary)
                TextField("Найти сохранённое", text: $state.query).textFieldStyle(.plain).font(.system(size: 13))
                    .accessibilityLabel("Поиск личных закладок")
                if !state.query.isEmpty { ChromeButton(symbol: "xmark", label: "Очистить поиск") { state.query = "" } }
            }.padding(.horizontal, 12).frame(height: 36)
                .background(RoundedRectangle(cornerRadius: 11).fill(.white.opacity(0.045)))
                .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(TaktStyle.border))
                .padding(.horizontal, 16).padding(.bottom, 20)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(state.visibleSaved) { entry in
                        if let source = state.store.resolve(entry) {
                            SavedCard(entry: entry, source: source, state: state)
                        }
                    }
                    if state.visibleSaved.isEmpty {
                        VStack(alignment: .leading, spacing: 14) {
                            Image(systemName: "bookmark").font(.system(size: 28, weight: .light)).foregroundStyle(TaktStyle.violet)
                            Text(state.query.isEmpty ? "Продолжите, когда захотите" : "Ничего не найдено")
                                .font(.system(size: 16, weight: .semibold, design: .rounded))
                            Text(state.query.isEmpty ? "Оставьте сообщение здесь через значок закладки или меню сообщения. Чтение чата не удаляет закладку." : "Попробуйте имя, текст сообщения или личной заметки.")
                                .font(.system(size: 12)).lineSpacing(5).foregroundStyle(TaktStyle.secondary)
                        }.padding(18).frame(maxWidth: .infinity, alignment: .leading)
                            .background(RoundedRectangle(cornerRadius: 18).fill(.white.opacity(0.025)))
                    }
                }.padding(.horizontal, 15).padding(.bottom, 18)
            }
            VStack(alignment: .leading, spacing: 5) {
                Text("Не надо отвечать на всё сразу.").font(.system(size: 11, weight: .medium))
                Text("Вы решаете, что оставить. Без таймеров и автоматических напоминаний. В этом демо — только в памяти.")
                    .font(.system(size: 10)).lineSpacing(3).foregroundStyle(TaktStyle.secondary)
            }.padding(20)
        }.background(LinearGradient(colors: [TaktStyle.panel, TaktStyle.panel.opacity(0.72)], startPoint: .top, endPoint: .bottom))
    }
}

private struct SavedCard: View {
    let entry: ReturnEntry
    let source: MessageSource
    @ObservedObject var state: PrototypeState
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 9) {
                Avatar(initials: source.conversation.initials, color: source.conversation.color, size: 29)
                Text(source.conversation.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                Spacer(minLength: 2)
                Menu {
                    Button("Изменить личную заметку", systemImage: "pencil") { state.editingSaved = entry }
                    Button("Убрать из «Вернуться»", systemImage: "bookmark.slash") { state.removeSaved(entry.id) }
                } label: { Image(systemName: "ellipsis").frame(width: 25, height: 27) }
                    .menuStyle(.borderlessButton).fixedSize().help("Действия с закладкой")
            }
            Button { state.reveal(entry.messageID, in: entry.conversationID) } label: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(source.message.text.isEmpty ? "Фотография" : source.message.text)
                        .font(.system(size: 12)).lineSpacing(4).lineLimit(4).frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 5) {
                        if source.message.imagePath != nil { Image(systemName: "photo") }
                        Text("\(source.message.mine ? "Вы" : source.conversation.name) · \(source.message.time)")
                        Spacer()
                        Image(systemName: "arrow.up.right")
                    }.font(.system(size: 10)).foregroundStyle(TaktStyle.secondary)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).help("Перейти к исходному сообщению")
                .accessibilityLabel("Открыть исходное сообщение, \(source.conversation.name), \(source.message.text)")
            Button { state.editingSaved = entry } label: {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: entry.note.isEmpty ? "plus" : "text.alignleft").font(.system(size: 10))
                    Text(entry.note.isEmpty ? "Добавить личную заметку" : entry.note).font(.system(size: 11)).lineSpacing(3).lineLimit(3)
                    Spacer(minLength: 0)
                }.foregroundStyle(entry.note.isEmpty ? TaktStyle.secondary : TaktStyle.mint.opacity(0.86))
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 10).fill(TaktStyle.mint.opacity(0.035)))
            }.buttonStyle(.plain).help("Заметка видна только вам, в памяти демо")
        }.padding(14)
            .background(RoundedRectangle(cornerRadius: 18).fill(Color.white.opacity(0.038)))
            .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(state.destination?.messageID == entry.messageID ? TaktStyle.violet.opacity(0.55) : TaktStyle.border))
    }
}

private struct SavedNoteEditor: View {
    let entry: ReturnEntry
    @ObservedObject var state: PrototypeState
    @ViewState private var note: String
    init(entry: ReturnEntry, state: PrototypeState) {
        self.entry = entry; self.state = state; _note = ViewState(initialValue: entry.note)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Image(systemName: "bookmark").foregroundStyle(TaktStyle.violet)
                Text("Личная заметка").font(.system(size: 21, weight: .semibold, design: .rounded))
            }
            if let source = state.store.resolve(entry) {
                Text("\(source.conversation.name) · \(source.message.text.isEmpty ? "Фотография" : source.message.text)")
                    .font(.system(size: 12)).lineLimit(3).foregroundStyle(TaktStyle.secondary)
            }
            TextEditor(text: $note).font(.system(size: 14)).scrollContentBackground(.hidden)
                .padding(9).frame(height: 110).background(RoundedRectangle(cornerRadius: 12).fill(TaktStyle.ink))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(TaktStyle.border))
                .accessibilityLabel("Личная заметка к закладке")
            HStack {
                Text("Только в памяти демо · \(note.count)/\(PrototypeStore.maxNoteLength)")
                    .font(.system(size: 10)).foregroundStyle(note.count > PrototypeStore.maxNoteLength ? .orange : TaktStyle.secondary)
                Spacer()
                Button("Отмена") { state.editingSaved = nil }.keyboardShortcut(.cancelAction)
                Button("Сохранить") { state.saveNote(entry, text: note) }.keyboardShortcut(.defaultAction).tint(TaktStyle.violet)
                    .disabled(note.count > PrototypeStore.maxNoteLength)
            }
            if note.count > PrototypeStore.maxNoteLength {
                Text("Сократите заметку до 400 символов. Текст не обрезается во время ввода.")
                    .font(.system(size: 10)).foregroundStyle(.orange)
            }
        }.padding(28).frame(width: 440).background(TaktStyle.panel).preferredColorScheme(.dark)
    }
}

private struct ChatRow: View {
    let chat: Conversation
    let selected: Bool
    let action: () -> Void
    @ViewState private var hovered = false
    var body: some View {
        Button(action: action) {
            HStack(alignment: .center, spacing: 12) {
                Avatar(initials: chat.initials, color: chat.color, size: 42, online: chat.typing)
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(chat.name).font(.system(size: 14, weight: .semibold)).lineLimit(1)
                        Spacer(minLength: 4)
                        Text(chat.messages.last?.time ?? "").font(.system(size: 10)).foregroundStyle(TaktStyle.secondary)
                    }
                    Text(chat.preview).font(.system(size: 12)).foregroundStyle(TaktStyle.secondary).lineLimit(1)
                    HStack {
                        if chat.typing { TypingLabel() }
                        else { Text(chat.group ? "Групповой диалог" : "Личный диалог").font(.system(size: 10)).foregroundStyle(TaktStyle.secondary.opacity(0.65)) }
                        Spacer()
                        if chat.unread > 0 {
                            Text("\(chat.unread)").font(.system(size: 10, weight: .bold)).foregroundStyle(TaktStyle.ink)
                                .padding(.horizontal, 6).frame(height: 17).background(Capsule().fill(TaktStyle.violet))
                        }
                    }
                }
            }.padding(.horizontal, 12).padding(.vertical, 14)
                .background(RoundedRectangle(cornerRadius: 17).fill(selected ? TaktStyle.violet.opacity(0.12) : Color.white.opacity(hovered ? 0.04 : 0)))
                .overlay(alignment: .leading) {
                    if selected { Capsule().fill(TaktStyle.violet.opacity(0.9)).frame(width: 3, height: 27).padding(.leading, 1) }
                }
        }.buttonStyle(.plain).onHover { hovered = $0 }.accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct ConversationPane: View {
    @ObservedObject var state: PrototypeState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Avatar(initials: state.selected.initials, color: state.selected.color, size: 39, online: !state.selected.favorite)
                VStack(alignment: .leading, spacing: 5) {
                    Text(state.selected.name).font(.system(size: 15, weight: .semibold))
                    if state.selected.typing { TypingLabel() }
                    else { Text(state.selected.status).font(.system(size: 11)).foregroundStyle(TaktStyle.secondary) }
                }
                Spacer()
                if state.focused {
                    Button { state.toggleFocus() } label: {
                        Label("К диалогам", systemImage: "sidebar.left").font(.system(size: 11, weight: .medium))
                            .padding(.horizontal, 10).padding(.vertical, 8)
                            .background(RoundedRectangle(cornerRadius: 10).fill(TaktStyle.violet.opacity(0.10)))
                    }.buttonStyle(.plain).help("Показать список, черновик останется на месте")
                } else {
                    ChromeButton(symbol: "rectangle.center.inset.filled", label: "Сосредоточиться на разговоре") { state.toggleFocus() }
                }
                ChromeButton(symbol: "photo.on.rectangle", label: "Материалы диалога", active: state.showMaterials) { state.showMaterials.toggle() }
                    .popover(isPresented: $state.showMaterials, arrowEdge: .bottom) { MaterialsPopover(state: state) }
                ChromeButton(symbol: "phone", label: "Позвонить") { state.notice = "Звонки пока не подключены. Прототип не обращается к серверу и не использует микрофон." }
                ChromeButton(symbol: "sidebar.right", label: "Информация о диалоге") { state.notice = "\(state.selected.name) — вымышленный диалог для проверки дизайна. Реальные сообщения здесь не используются." }
                Menu {
                    Button("О нативном прототипе") { state.showInfo = true }
                    Button(state.cosmos ? "Убрать космический фон" : "Включить космический фон") { state.cosmos.toggle() }
                    Button("Демонстрация печатания") { state.store.updateSelected { $0.typing.toggle() } }
                } label: { Image(systemName: "ellipsis").frame(width: 28, height: 30) }
                    .menuStyle(.borderlessButton).fixedSize().help("Действия")
            }.padding(.horizontal, 20).frame(height: 64)
                .background(TaktStyle.panel.opacity(0.8)).background(DragSurface())
                .overlay(alignment: .bottom) { Rectangle().fill(TaktStyle.border).frame(height: 1) }
            GeometryReader { geometry in
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack { Spacer(); Text("Сегодня").font(.system(size: 10, weight: .medium)).foregroundStyle(TaktStyle.secondary)
                                    .padding(.horizontal, 13).padding(.vertical, 5).background(Capsule().fill(TaktStyle.panel.opacity(0.8))); Spacer() }
                                .padding(.top, 24).padding(.bottom, 5)
                            ForEach(state.selected.messages) { message in
                                MessageRow(message: message, state: state, maxWidth: min(geometry.size.width * 0.78, 460))
                                    .id(message.id)
                            }
                            Color.clear.frame(height: 1).id("bottom")
                        }.padding(.horizontal, 28).padding(.bottom, 18)
                    }.onAppear { scrollToDestination(proxy) }
                        .onChange(of: state.selected.id) { _ in scrollToDestination(proxy) }
                        .onChange(of: state.destination) { destination in
                            if state.store.shouldRevealSource(messageID: destination?.messageID, in: destination?.conversationID ?? state.selected.id) {
                                scrollToDestination(proxy)
                            }
                        }
                        .onChange(of: state.selected.messages.count) { _ in if state.destination == nil { proxy.scrollTo("bottom", anchor: .bottom) } }
                }
            }.background(ChatBackground(cosmos: state.cosmos))
            ComposerBar(state: state)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private func scrollToDestination(_ proxy: ScrollViewProxy) {
        // Schedule after the new conversation's IDs enter the ScrollView. A destination
        // always wins over scrolling to the bottom when switching chats.
        let destination = state.destination
        let conversationID = state.selected.id
        DispatchQueue.main.async {
            guard state.selected.id == conversationID, state.destination == destination else { return }
            if let destination, destination.conversationID == conversationID {
                if reduceMotion { proxy.scrollTo(destination.messageID, anchor: .center) }
                else { withAnimation(.easeInOut(duration: 0.25)) { proxy.scrollTo(destination.messageID, anchor: .center) } }
            } else { proxy.scrollTo("bottom", anchor: .bottom) }
        }
    }
}

private struct MaterialsPopover: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Материалы").font(.system(size: 18, weight: .semibold, design: .rounded))
                Spacer()
                ChromeButton(symbol: "xmark", label: "Закрыть материалы") { state.showMaterials = false }
            }
            Text(state.selected.name).font(.system(size: 11)).foregroundStyle(TaktStyle.secondary)
            if state.store.materials(in: state.selected.id).isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "photo.on.rectangle").font(.system(size: 27, weight: .light)).foregroundStyle(TaktStyle.violet)
                    Text("В этом демо пока нет фотографий").font(.system(size: 12)).foregroundStyle(TaktStyle.secondary)
                }.frame(maxWidth: .infinity).padding(.vertical, 36)
            } else {
                ScrollView {
                    LazyVStack(spacing: 12) {
                        ForEach(state.store.materials(in: state.selected.id)) { message in
                            HStack(spacing: 12) {
                                Button { state.viewedImage = message.imagePath; state.showMaterials = false } label: {
                                    if let path = message.imagePath, let image = TaktImages.load(path, maxPixelSize: 320) {
                                        Image(nsImage: image).resizable().scaledToFill().frame(width: 88, height: 72).clipped().clipShape(RoundedRectangle(cornerRadius: 11))
                                    } else {
                                        Image(systemName: "photo").frame(width: 88, height: 72).background(TaktStyle.ink)
                                    }
                                }.buttonStyle(.plain).help("Открыть исходное изображение")
                                VStack(alignment: .leading, spacing: 7) {
                                    Text(message.text.isEmpty ? "Фотография" : message.text).font(.system(size: 12)).lineLimit(2)
                                    Text(message.time).font(.system(size: 10)).foregroundStyle(TaktStyle.secondary)
                                    Button("К сообщению ↗") { state.reveal(message.id, in: state.selected.id) }
                                        .buttonStyle(.plain).font(.system(size: 11, weight: .medium)).foregroundStyle(TaktStyle.mint)
                                }
                                Spacer(minLength: 0)
                            }.padding(10).background(RoundedRectangle(cornerRadius: 14).fill(.white.opacity(0.035)))
                        }
                    }
                }.frame(maxHeight: 260)
            }
            Text("Фотографии текущего демо-диалога.\nОткройте оригинал или вернитесь к его контексту.")
                .font(.system(size: 10)).lineSpacing(3).foregroundStyle(TaktStyle.secondary)
        }.padding(20).frame(width: 320).background(TaktStyle.panel).preferredColorScheme(.dark)
    }
}

private struct MessageRow: View {
    let message: Message
    @ObservedObject var state: PrototypeState
    let maxWidth: CGFloat
    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            if message.mine { Spacer(minLength: 50) }
            VStack(alignment: .leading, spacing: 6) {
                if state.destination?.messageID == message.id {
                    HStack {
                        Image(systemName: "arrow.turn.down.right")
                        Text("Исходное сообщение").font(.system(size: 10, weight: .medium))
                        Spacer()
                        Button { state.destination = nil } label: { Image(systemName: "xmark").font(.system(size: 9)).frame(width: 20, height: 20) }
                            .buttonStyle(.plain).help("Убрать выделение источника")
                    }.foregroundStyle(TaktStyle.mint)
                }
                if let reply = message.reply {
                    HStack(spacing: 8) {
                        Capsule().fill(TaktStyle.mint).frame(width: 2)
                        Text(reply).font(.system(size: 11)).foregroundStyle(.white.opacity(0.65)).lineLimit(2)
                    }.frame(maxHeight: 34)
                }
                if let path = message.imagePath, let image = TaktImages.load(path) {
                    Button { state.viewedImage = path } label: {
                        Image(nsImage: image).resizable().scaledToFit().frame(maxWidth: min(310, maxWidth - 26), maxHeight: 170)
                            .clipShape(RoundedRectangle(cornerRadius: 12))
                    }.buttonStyle(.plain).help("Открыть изображение").accessibilityLabel("Открыть фотографию")
                    if path == TaktStyle.resource("cosmos-real-sky.jpg") {
                        Text("ESO/S. Brunier · CC BY 4.0").font(.system(size: 8)).foregroundStyle(TaktStyle.secondary)
                    }
                }
                if !message.text.isEmpty {
                    Text(message.text).font(.system(size: 14)).lineSpacing(4).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 5) {
                    Button { state.toggleSaved(message) } label: {
                        Image(systemName: state.store.isSaved(message.id) ? "bookmark.fill" : "bookmark")
                            .font(.system(size: 11)).foregroundStyle(state.store.isSaved(message.id) ? TaktStyle.mint : TaktStyle.secondary)
                            .frame(width: 24, height: 24)
                    }.buttonStyle(.plain).help(state.store.isSaved(message.id) ? "Убрать из «Вернуться»" : "Оставить в «Вернуться»")
                        .accessibilityLabel(state.store.isSaved(message.id) ? "Убрать личную закладку" : "Сохранить личную закладку")
                    if message.liked {
                        Image(systemName: "heart.fill").foregroundStyle(Color(red: 0.98, green: 0.53, blue: 0.62)).font(.system(size: 11))
                        Text("1").font(.system(size: 10)).foregroundStyle(.white.opacity(0.7))
                    }
                    Spacer(minLength: 12)
                    if message.edited { Text("изменено").font(.system(size: 9)) }
                    Text(message.time).font(.system(size: 10))
                    if message.mine { Image(systemName: "checkmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(TaktStyle.mint) }
                }.foregroundStyle(.white.opacity(0.47))
            }.padding(11).frame(maxWidth: maxWidth, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 18).fill(message.mine ? Color(red: 0.085, green: 0.235, blue: 0.25).opacity(0.98) : TaktStyle.panel.opacity(0.96)))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(state.destination?.messageID == message.id ? TaktStyle.mint.opacity(0.65) : .clear, lineWidth: 1.5))
                .contextMenu {
                    Button(state.store.isSaved(message.id) ? "Убрать из «Вернуться»" : "Оставить в «Вернуться»", systemImage: "bookmark") { state.toggleSaved(message) }
                    Button("Ответить", systemImage: "arrowshape.turn.up.left") { state.reply(message) }
                    Button(message.liked ? "Убрать лайк" : "Нравится", systemImage: "heart") { state.store.toggleLike(message.id) }
                    if !message.text.isEmpty { Button("Копировать", systemImage: "doc.on.doc") { state.copy(message) } }
                    if message.mine { Button("Редактировать", systemImage: "pencil") { state.edit(message) } }
                }
            Menu {
                Button(state.store.isSaved(message.id) ? "Убрать из «Вернуться»" : "Оставить в «Вернуться»", systemImage: "bookmark") { state.toggleSaved(message) }
                Button("Ответить", systemImage: "arrowshape.turn.up.left") { state.reply(message) }
                Button(message.liked ? "Убрать лайк" : "Нравится", systemImage: "heart") { state.store.toggleLike(message.id) }
                if !message.text.isEmpty { Button("Копировать", systemImage: "doc.on.doc") { state.copy(message) } }
                if message.mine { Button("Редактировать", systemImage: "pencil") { state.edit(message) } }
            } label: { Image(systemName: "ellipsis").font(.system(size: 12)).frame(width: 25, height: 30) }
                .menuStyle(.borderlessButton).fixedSize().help("Действия с сообщением").accessibilityLabel("Действия с сообщением")
            if !message.mine { Spacer(minLength: 50) }
        }.frame(maxWidth: .infinity)
    }
}

private struct ComposerBar: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if state.cosmos {
                Text("Небо: ESO/S. Brunier · CC BY 4.0").font(.system(size: 8)).foregroundStyle(TaktStyle.secondary.opacity(0.60)).frame(maxWidth: .infinity, alignment: .trailing)
            }
            if let reply = state.selected.reply {
                HStack {
                    Image(systemName: "arrowshape.turn.up.left").foregroundStyle(TaktStyle.violet)
                    Text(reply).font(.system(size: 12)).lineLimit(1)
                    Spacer()
                    ChromeButton(symbol: "xmark", label: "Отменить ответ") { state.store.updateSelected { $0.reply = nil } }
                }.padding(.horizontal, 12)
            }
            if state.selected.editing != nil {
                HStack {
                    Text("Редактирование сообщения").font(.system(size: 12)).foregroundStyle(TaktStyle.violet)
                    Spacer()
                    Button("Отмена") { state.store.updateSelected { $0.editing = nil; $0.draft = "" } }.buttonStyle(.plain).font(.system(size: 12))
                }.padding(.horizontal, 12)
            }
            if let path = state.selected.attachment, let image = TaktImages.load(path) {
                HStack {
                    Image(nsImage: image).resizable().scaledToFit().frame(width: 70, height: 60).clipShape(RoundedRectangle(cornerRadius: 10))
                    Text(URL(fileURLWithPath: path).lastPathComponent).font(.system(size: 11)).lineLimit(1)
                    Spacer()
                    ChromeButton(symbol: "xmark.circle.fill", label: "Убрать вложение") { state.store.updateSelected { $0.attachment = nil } }
                }.padding(.horizontal, 12)
            }
            HStack(spacing: 10) {
                ChromeButton(symbol: "paperclip", label: "Прикрепить локальное изображение") { state.attach() }
                ZStack(alignment: .leading) {
                    if state.selected.draft.isEmpty {
                        Text("Напишите сообщение…").font(.system(size: 14)).foregroundStyle(TaktStyle.secondary.opacity(0.75)).allowsHitTesting(false)
                    }
                    NativeComposer(text: state.draft, send: { state.send() }, focusToken: state.focusToken, conversationID: state.selected.id).frame(height: 40)
                }
                Menu {
                    ForEach(["😊", "💜", "✨", "👍", "🔥", "🥰", "👀"], id: \.self) { emoji in
                        Button(emoji) { state.store.setDraft(state.selected.draft + emoji); state.focusToken += 1 }
                    }
                } label: { Image(systemName: "face.smiling").font(.system(size: 18)).foregroundStyle(TaktStyle.secondary) }
                    .menuStyle(.borderlessButton).fixedSize().help("Эмодзи · демонстрация")
                Button { state.send() } label: {
                    Image(systemName: state.selected.editing == nil ? "arrow.up" : "checkmark").font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(TaktStyle.ink).frame(width: 35, height: 35)
                        .background(RoundedRectangle(cornerRadius: 12).fill(TaktStyle.mint))
                }.buttonStyle(.plain).disabled(state.selected.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && state.selected.attachment == nil)
                    .opacity(state.selected.draft.isEmpty && state.selected.attachment == nil ? 0.5 : 1).help("Отправить локально · Return").accessibilityLabel("Отправить демонстрационное сообщение")
            }.padding(.horizontal, 10).padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 17).fill(TaktStyle.panel))
                .overlay(RoundedRectangle(cornerRadius: 17).strokeBorder(TaktStyle.violet.opacity(0.21)))
        }.padding(.horizontal, 18).padding(.bottom, 16).padding(.top, 8).background(TaktStyle.ink)
    }
}

private struct CallsPlaceholder: View {
    @ObservedObject var state: PrototypeState
    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "phone.bubble").font(.system(size: 44, weight: .light)).foregroundStyle(TaktStyle.violet)
            Text("Ближе, даже на расстоянии").font(.system(size: 23, weight: .semibold, design: .rounded))
            Text("Здесь будет история звонков.\nВ прототипе звонки и микрофон не подключены.").font(.system(size: 13)).lineSpacing(5).multilineTextAlignment(.center).foregroundStyle(TaktStyle.secondary)
            Button("Вернуться к переписке") { state.openSection(.chats) }.buttonStyle(.bordered).tint(TaktStyle.violet)
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(ChatBackground(cosmos: state.cosmos))
    }
}

private struct PrototypeInfo: View {
    @Environment(\.dismiss) var dismiss
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("Такт. По-настоящему Mac.").font(.system(size: 25, weight: .bold, design: .rounded))
            Text("Нативный дизайн-прототип · SwiftUI + AppKit").foregroundStyle(TaktStyle.violet)
            Text("Все диалоги вымышлены. Сообщения, вложения и черновики хранятся только в памяти и исчезают при закрытии. Сервер, аккаунт, ключи и данные установленного Такта не используются.").font(.system(size: 13)).lineSpacing(5)
            Text("Оставьте сообщение в «Вернуться», добавьте личную заметку и перейдите к источнику. Режим разговора скрывает список, но не теряет черновик. Return отправляет, Shift–Return переносит строку. ⌘F — поиск, ⌘L — ввод; разделы и режим разговора — также в меню «Вид».").font(.system(size: 12)).foregroundStyle(TaktStyle.secondary).lineSpacing(5)
            Button("Продолжить") { dismiss() }.keyboardShortcut(.cancelAction).frame(maxWidth: .infinity, alignment: .trailing)
        }.padding(30).frame(width: 450).background(TaktStyle.panel).preferredColorScheme(.dark)
    }
}

private struct ImagePreview: View {
    let path: String
    let dismiss: () -> Void
    @ViewState private var image: NSImage?
    @ViewState private var loading = true
    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text("Просмотр изображения").font(.system(size: 13, weight: .semibold)); Spacer()
                Button("Закрыть", action: dismiss).keyboardShortcut(.cancelAction)
            }
            if let image {
                Image(nsImage: image).resizable().scaledToFit().frame(maxWidth: 800, maxHeight: 490)
            } else {
                VStack(spacing: 12) {
                    Image(systemName: loading ? "photo" : "exclamationmark.triangle").font(.system(size: 30, weight: .light))
                    Text(loading ? "Открываем оригинал…" : "Изображение не удалось безопасно открыть").font(.system(size: 12))
                }.foregroundStyle(TaktStyle.secondary).frame(width: 460, height: 240)
            }
            Text("Локальный оригинал · файл не изменён · для GIF и коллекций показан первый кадр")
                .font(.system(size: 10)).foregroundStyle(TaktStyle.secondary)
            if path == TaktStyle.resource("cosmos-real-sky.jpg") {
                Text("Небо: ESO/S. Brunier · CC BY 4.0").font(.system(size: 10)).foregroundStyle(TaktStyle.secondary)
            }
        }.padding(20).frame(minWidth: 500, minHeight: 360).background(TaktStyle.ink).preferredColorScheme(.dark)
            .onAppear {
                image = TaktImages.original(path); loading = false
            }
    }
}
