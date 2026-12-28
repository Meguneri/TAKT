#if PRIVATE_REVIEW
import AppKit
import Combine
import SwiftUI
import TaktCore

@MainActor final class MacRooms:PrivateSession,ObservableObject {
    let objectWillChange = ObservableObjectPublisher()
    override func changed() { objectWillChange.send() }
    func go(_ screen:Screen) { run { try await self.navigate(screen) } }
    func root() throws -> URL {
        let support = try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
        return support.appendingPathComponent(Keys.namespace,isDirectory:true)
    }
    func save(_ data:Data,_ name:String) throws {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = URL(fileURLWithPath:name).lastPathComponent
        guard panel.runModal() == .OK, screen != .locked, let target = panel.url else { return }
        do {
            try data.write(to:target,options:.atomic)
            try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:target.path)
        } catch { throw ServiceError(ui("Не удалось сохранить копию на диске")) }
    }
    func pick() -> URL? {
        let dialog = NSOpenPanel()
        dialog.canChooseDirectories = false
        dialog.allowsMultipleSelection = false
        return dialog.runModal() == .OK && screen != .locked ? dialog.url : nil
    }
    func copy(_ text:String) {
        let clipboard = NSPasteboard.general
        let hidden = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
        clipboard.clearContents()
        clipboard.declareTypes([.string,hidden],owner:nil)
        clipboard.setData(Data(),forType:hidden)
        clipboard.setString(text,forType:.string)
        let stamp = clipboard.changeCount
        tell(ui("Скопировано. Через минуту очистим эту запись в буфере обмена."))
        Task {
            try? await Task.sleep(nanoseconds:60_000_000_000)
            if clipboard.changeCount == stamp { clipboard.clearContents() }
        }
    }
    func alert(_ title:String,_ detail:String,_ action:String) -> Bool {
        let box = NSAlert()
        box.messageText = title
        box.informativeText = detail
        box.addButton(withTitle:ui("Отмена"))
        box.addButton(withTitle:action)
        return box.runModal() == .alertSecondButtonReturn && screen != .locked
    }
    func transferFile(_ op:String,_ fields:Value) {
        guard alert(ui("Сохранить файл"),ui("Копия будет доступна за пределами приватного хранилища."),ui("Сохранить")) else { return }
        run { [self] in
            let result = try await request(op,fields)
            try save(PrivateClient.decode(result["data"].string,maximum:4*1024*1024),result["name"].string)
        }
    }
}

@MainActor struct PrivateRoomsPanel:View {
    @StateObject private var rooms = MacRooms()
    @EnvironmentObject var client:MacClient
    private var destination:PrivateSession.Screen {
        switch rooms.screen {
        case .members,.backup:return .chat
        case .invite:return .members
        default:return .index
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                if ![.locked,.index].contains(rooms.screen) {
                    Glyph("chevron.left",ui("Назад")) { rooms.go(destination) }.disabled(rooms.pending)
                }
                Label("Тестовая сборка",systemImage:"testtube.2").font(.caption.bold())
                Spacer()
                if rooms.pending { ProgressView().controlSize(.small) }
                if rooms.screen != .locked {
                    Button("Закрыть хранилище",systemImage:"lock.fill") { rooms.lock() }
                }
            }
            if !rooms.prompt.isEmpty {
                Text(verbatim:rooms.prompt).font(.callout).foregroundStyle(.primary)
                    .padding(9).frame(maxWidth:.infinity,alignment:.leading)
                    .background(.orange.opacity(0.18),in:RoundedRectangle(cornerRadius:10))
            }
            content.id(rooms.generation).environmentObject(rooms).disabled(rooms.pending)
        }.privacySensitive()
            .onDisappear { rooms.lock() }
            .onReceive(NotificationCenter.default.publisher(for:NSApplication.didResignActiveNotification)) { _ in rooms.lock() }
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in rooms.lock() }
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.sessionDidResignActiveNotification)) { _ in rooms.lock() }
            .onChange(of:client.account.id) { _,_ in rooms.lock() }
    }
    @ViewBuilder private var content:some View {
        switch rooms.screen {
        case .locked: RoomsUnlock()
        case .index: RoomsIndex()
        case .create,.connect,.invite: RoomEnrollment().id(rooms.screen)
        case .members: RoomMembers()
        case .chat: PrivateConversation()
        case .history,.copy,.restore,.backup: PrivateArchives().id(rooms.screen)
        }
    }
}

@MainActor private struct RoomsUnlock:View {
    @EnvironmentObject var rooms:MacRooms
    @EnvironmentObject var client:MacClient
    @LocalState private var first = false
    @LocalState private var passphrase = ""
    @LocalState private var confirm = ""
    private func submit() {
        guard !first || passphrase == confirm else { rooms.tell(ui("Фразы не совпадают")); return }
        let pass = passphrase, owner = client.account.id, mode = first
        passphrase = ""; confirm = ""
        rooms.run {
            try await rooms.unlock(pass,create:mode,owner:owner,directory:rooms.root())
        }
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:15) {
                Image(systemName:"lock.shield").font(.system(size:30))
                Text(first ? ui("Создать хранилище") : ui("Войти в приватные чаты")).font(.title2.bold())
                Text("Отдельная переписка со сквозным шифрованием. Независимая проверка ещё не завершена. Используйте только тестовые данные.")
                Text("Хранилище закроется при уходе из Такта или через 5 минут бездействия. Забытые фразы доступа восстановить нельзя.")
                    .foregroundStyle(.secondary)
                SecureField("Отдельная фраза от 12 символов",text:$passphrase).onSubmit { if !first { submit() } }
                if first {
                    SecureField("Повторите фразу",text:$confirm).onSubmit(submit)
                    Text("Не используйте пароль от Такта.").font(.footnote)
                }
                HStack {
                    Button(first ? ui("Создать") : ui("Открыть"),action:submit).buttonStyle(.borderedProminent)
                    Button(first ? ui("У меня уже есть хранилище") : ui("Первый запуск")) {
                        first.toggle(); passphrase = ""; confirm = ""; rooms.tell("")
                    }.buttonStyle(.plain)
                }
            }.frame(maxWidth:460,alignment:.leading).padding()
        }.frame(maxWidth:.infinity)
    }
}

@MainActor private struct RoomsIndex:View {
    @EnvironmentObject var rooms:MacRooms
    func info(_ row:Value) -> String {
        if row["removed"].flag { return ui("Доступ отозван") }
        if row["waiting"].flag { return ui("Идёт подключение") }
        if !row["verified"].flag { return ui("Сверьте код") }
        if row["pending"].int > 0 { return ui("В очереди · %@", row["pending"].int) }
        return ui("Сообщений · %@", row["count"].int)
    }
    var body:some View {
        HStack {
            Button("Новый чат",systemImage:"plus") { rooms.go(.create) }.buttonStyle(.borderedProminent)
            Button("Подключиться") { rooms.go(.connect) }
            Menu("Архив") {
                Button("Скопировать из чата") { rooms.go(.copy) }
                Button("Открыть копию") { rooms.go(.restore) }
            }.fixedSize()
        }
        List {
            if rooms.index["rooms"].items.isEmpty {
                Text("Создайте чат или запросите приглашение. Обычные диалоги останутся без изменений.").foregroundStyle(.secondary)
            }
            ForEach(rooms.index["rooms"].items,id:\.roomKey) { row in
                Button { rooms.run { try await rooms.open(row["id"]) } } label:{
                    HStack {
                        Image(systemName:row["personal"].flag ? "laptopcomputer.and.iphone" : "lock.bubble")
                        Text(verbatim:row.title)
                        Spacer()
                        Text(verbatim:info(row)).font(.caption).foregroundStyle(.secondary)
                    }.contentShape(Rectangle()).padding(.vertical,6)
                }.buttonStyle(.plain)
            }
            if !rooms.index["archives"].items.isEmpty {
                Section("Только на этом Mac") {
                    ForEach(rooms.index["archives"].items,id:\.roomKey) { row in
                        Button { rooms.run { try await rooms.readArchive(row["id"]) } } label:{
                            Label { Text(verbatim:row.title+" · "+row["count"].string) } icon:{ Image(systemName:"archivebox") }
                        }.buttonStyle(.plain)
                    }
                }
            }
        }.scrollContentBackground(.hidden)
    }
}

extension Value {
    var roomKey:String { self["id"].string }
    var memberKey:String { self["key"].string }
    var archiveIndex:Int { self["index"].int }
}
#endif
