import SwiftUI
import TaktClient

struct DirectorySheet: View {
    @ObservedObject var model: ClientModel
    let mode: String
    let close: () -> Void
    @ViewState private var query = ""
    @ViewState private var users: [User] = []
    @ViewState private var chats: [Chat] = []
    @ViewState private var busy = false
    @ViewState private var error: String?
    @ViewState private var kind = "direct"
    @ViewState private var title = ""
    @ViewState private var selected: Set<String> = []
    @ViewState private var invite = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { Text(mode == "trash" ? "Корзина диалогов" : "Новый разговор").font(.system(size: 21, weight: .semibold)); Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { close() } }
            if mode != "trash" {
                Picker("Тип", selection: $kind) { Text("Личный").tag("direct"); Text("Группа").tag("group"); Text("Приглашение").tag("invite") }.pickerStyle(.segmented)
                if kind == "group" { TextField("Название группы", text: $title).textFieldStyle(.roundedBorder) }
                if kind == "invite" { TextField("Ссылка приглашения", text: $invite).textFieldStyle(.roundedBorder) }
                else { TextField("Имя или @username", text: $query).textFieldStyle(.roundedBorder) }
            }
            if let error { Text(error).font(.system(size: 12)).foregroundColor(.red) }
            if model.preview { Text("В образце оформления нет подключения к аккаунту.").foregroundColor(Atelier.muted) }
            ScrollView {
                VStack(spacing: 12) {
                    if mode == "trash" {
                        ForEach(chats) { chat in
                            HStack { RemoteAvatar(api: model.api, name: chat.title, reference: chat.avatar); Text(chat.title); Spacer(); Button("Вернуть") { Task { await restore(chat.id) } }.disabled(busy) }
                        }
                        if chats.isEmpty, !busy { Text("Корзина пуста").foregroundColor(Atelier.muted).padding(25) }
                    } else if kind != "invite" {
                        ForEach(users) { user in
                            Button { if kind == "group" { if selected.contains(user.username) { selected.remove(user.username) } else { selected.insert(user.username) } } else { Task { await create(user) } } } label: {
                                HStack { RemoteAvatar(api: model.api, name: user.displayName, reference: user.avatar); VStack(alignment: .leading, spacing: 4) { Text(user.displayName); Text("@\(user.username)").font(.system(size: 11)).foregroundColor(Atelier.muted) }; Spacer(); Image(systemName: kind == "group" ? (selected.contains(user.username) ? "checkmark.circle.fill" : "circle") : "arrow.up.right") }.padding(6).contentShape(Rectangle())
                            }.buttonStyle(.plain).disabled(busy)
                        }
                        if users.isEmpty, !query.isEmpty, !busy { Text("Никого не найдено").foregroundColor(Atelier.muted).padding(25) }
                    }
                }
            }.frame(minHeight: 180)
            if busy { ProgressView().controlSize(.small) }
            if mode != "trash", kind != "direct" {
                if kind == "group" { Text("Выбрано: \(selected.count)").font(.system(size: 12)).foregroundColor(Atelier.muted) }
                Button(kind == "group" ? "Создать группу" : "Вступить") {
                    busy = true; error = nil
                    Task { defer { busy = false }; do { if kind == "group" { try await model.createGroup(title: title, usernames: Array(selected)) } else { try await model.joinInvite(invite) }; close() } catch { self.error = error.localizedDescription } }
                }.buttonStyle(.borderedProminent).disabled(busy || model.preview || (kind == "group" ? selected.isEmpty || title.count < 2 : invite.isEmpty))
            }
        }.padding(26).frame(width: 430, height: 460).background(Atelier.paper).foregroundColor(Atelier.ink)
            .task { if mode == "trash", !model.preview { busy = true; defer { busy = false }; do { chats = try await model.trash() } catch { self.error = error.localizedDescription } } }
            .task(id: query) {
                guard mode != "trash", !model.preview else { return }
                users = []; try? await Task.sleep(nanoseconds: 300_000_000)
                guard !Task.isCancelled, !query.isEmpty else { return }
                let text = query
                do { let result = try await model.users(text); guard !Task.isCancelled, query == text else { return }; users = result }
                catch { if !Task.isCancelled { self.error = error.localizedDescription } }
            }
    }
    private func create(_ user: User) async {
        busy = true; error = nil; defer { busy = false }
        do { try await model.createChat(user); close() } catch { self.error = error.localizedDescription }
    }
    private func restore(_ id: Int) async {
        busy = true; error = nil; defer { busy = false }
        do { try await model.restore(id); chats.removeAll { $0.id == id } } catch { self.error = error.localizedDescription }
    }
}
