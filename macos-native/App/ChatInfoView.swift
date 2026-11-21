import AppKit
import SwiftUI
import TaktClient

struct GroupMember: Decodable, Identifiable {
    var id: Int; var username: String; var displayName: String; var avatar: String?; var role: String
}
struct GroupMembersResponse: Decodable { var members: [GroupMember]; var currentRole: String }
struct GroupInvite: Decodable, Identifiable {
    var token: String; var url: String; var expiresAt: String; var revokedAt: String?
    var id: String { token }
}
struct ModerationReport: Decodable, Identifiable {
    var id: Int; var messageId: Int?; var messageExcerpt: String?; var reason: String; var details: String?; var status: String; var subjectName: String?
}
struct ModerationResponse: Decodable { var reports: [ModerationReport]; var invites: [GroupInvite] }

struct ChatInfoView: View {
    @ObservedObject var model: ClientModel
    let chatId: Int
    @Environment(\.dismiss) private var dismiss
    @ViewState private var members: [GroupMember] = []
    @ViewState private var role = "member"
    @ViewState private var addUsername = ""
    @ViewState private var invites: [GroupInvite] = []
    @ViewState private var reports: [ModerationReport] = []
    @ViewState private var notificationMode = "all"
    @ViewState private var quiet: QuietSettings?
    @ViewState private var error: String?
    @ViewState private var busy = false
    @ViewState private var confirmLeave = false
    @ViewState private var removeMember: GroupMember?
    @ViewState private var removeReport: ModerationReport?
    private var chat: Chat? { model.chats.first { $0.id == chatId } }
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { Text("О диалоге").font(.system(size: 22, weight: .semibold)); Spacer(); IconButton(symbol: "xmark", label: "Закрыть") { dismiss() } }
            if let chat {
                HStack(spacing: 16) {
                    RemoteAvatar(api: model.api, name: chat.title, reference: chat.avatar, saved: chat.saved == true, size: 64)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(chat.title).font(.headline)
                        if let username = chat.peerUsername { Text("@\(username)").foregroundColor(Atelier.muted) }
                        if let bio = chat.peerBio, !bio.isEmpty { Text(bio).font(.system(size: 12)) }
                    }
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        Picker("Уведомления", selection: $notificationMode) { Text("Все").tag("all"); Text("Упоминания").tag("mentions"); Text("Без звука").tag("muted") }
                        Button("Сохранить уведомления") { run {
                            guard let quiet else { return }
                            let _: NotificationSettingsResponse = try await model.api.request("/api/notifications/settings", method: "PATCH", body: ["chat_id": chatId, "chat_mode": notificationMode, "quiet_enabled": quiet.quietEnabled, "quiet_start": quiet.quietStart, "quiet_end": quiet.quietEnd, "timezone": quiet.timezone])
                            await model.refreshChats()
                        } }.disabled(busy || quiet == nil)
                        if let peer = chat.peerUserId {
                            Button(chat.blockedByMe == true ? "Разблокировать пользователя" : "Заблокировать пользователя") { run {
                                let _: OKResponse = try await model.api.request("/api/users/\(peer)/block", method: chat.blockedByMe == true ? "DELETE" : "PUT")
                                await model.refreshChats()
                            } }.disabled(busy)
                        }
                        if chat.kind == "group" {
                            Divider(); Text("Участники · \(members.count)").font(.headline)
                            ForEach(members) { member in
                                HStack {
                                    RemoteAvatar(api: model.api, name: member.displayName, reference: member.avatar, size: 32)
                                    VStack(alignment: .leading) { Text(member.displayName); Text(member.role == "admin" ? "Администратор" : "@\(member.username)").font(.system(size: 11)).foregroundColor(Atelier.muted) }
                                    Spacer()
                                    if role == "admin" {
                                        Menu {
                                            Button(member.role == "admin" ? "Сделать участником" : "Назначить администратором") { run {
                                                let response: GroupMembersResponse = try await model.api.request("/api/chats/\(chatId)/members/\(member.id)", method: "PATCH", body: ["role": member.role == "admin" ? "member" : "admin"])
                                                members = response.members; role = response.currentRole
                                            } }
                                            Button("Удалить из группы…", role: .destructive) { removeMember = member }
                                        } label: { Image(systemName: "ellipsis") }.menuStyle(.borderlessButton).fixedSize()
                                    }
                                }
                            }
                            if role == "admin" {
                                HStack { TextField("Username участника", text: $addUsername).textFieldStyle(.roundedBorder)
                                    Button("Добавить") { run {
                                        let response: GroupMembersResponse = try await model.api.request("/api/chats/\(chatId)/members", method: "POST", body: ["username": addUsername])
                                        members = response.members; addUsername = ""; await model.refreshChats()
                                    } }.disabled(busy || addUsername.isEmpty)
                                }
                                Divider()
                                Button("Создать приглашение на 7 дней") { run {
                                    let invitation: GroupInvite = try await model.api.request("/api/chats/\(chatId)/invites", method: "POST", body: [:])
                                    NSPasteboard.general.clearContents(); NSPasteboard.general.setString(model.api.origin.absoluteString + invitation.url, forType: .string)
                                    await load()
                                } }.disabled(busy)
                                ForEach(invites.filter { $0.revokedAt == nil }) { invite in
                                    HStack { Text(invite.expiresAt.prefix(10)).font(.system(size: 12)); Spacer()
                                        Button("Копировать") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(model.api.origin.absoluteString + invite.url, forType: .string) }
                                        Button("Отозвать") { run { let _: OKResponse = try await model.api.request("/api/chats/\(chatId)/invites/\(invite.token)", method: "DELETE"); await load() } }.disabled(busy)
                                    }
                                }
                                if !reports.isEmpty {
                                    Divider(); Text("Жалобы").font(.headline)
                                    ForEach(reports) { report in
                                        VStack(alignment: .leading, spacing: 7) {
                                            Text(report.subjectName ?? "Сообщение").fontWeight(.medium)
                                            Text(report.messageExcerpt ?? "").lineLimit(4)
                                            Text("\(report.reason): \(report.details ?? "")").font(.system(size: 12)).foregroundColor(Atelier.muted)
                                            HStack {
                                                Button("Отклонить жалобу") { review(report, action: "dismiss") }
                                                Button("Удалить сообщение…", role: .destructive) { removeReport = report }
                                            }.disabled(busy)
                                        }.padding(12).background(Atelier.surface, in: RoundedRectangle(cornerRadius: 10))
                                    }
                                }
                            }
                            Divider(); Button("Выйти из группы…", role: .destructive) { confirmLeave = true }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if busy { ProgressView().controlSize(.small) }
            if let error { Text(error).foregroundColor(.red).font(.system(size: 12)) }
        }.padding(25).frame(width: 500, height: 510).background(Atelier.paper).foregroundColor(Atelier.ink).task { await load() }
            .confirmationDialog("Выйти из группы?", isPresented: $confirmLeave) { Button("Выйти", role: .destructive) { if let id = model.user?.id { remove(id, leave: true) } } }
            .confirmationDialog("Удалить участника?", isPresented: Binding(get: { removeMember != nil }, set: { if !$0 { removeMember = nil } })) {
                if let member = removeMember { Button("Удалить \(member.displayName)", role: .destructive) { remove(member.id) } }
            }
            .confirmationDialog("Удалить сообщение у всех?", isPresented: Binding(get: { removeReport != nil }, set: { if !$0 { removeReport = nil } })) {
                if let report = removeReport { Button("Удалить сообщение", role: .destructive) { review(report, action: "remove_message") } }
            }
    }
    private func review(_ report: ModerationReport, action: String) {
        run { let _: OKResponse = try await model.api.request("/api/reports/\(report.id)", method: "PATCH", body: ["action": action]); await load(); await model.loadHistory(chatId) }
    }
    private func remove(_ id: Int, leave: Bool = false) {
        run { let _: OKResponse = try await model.api.request("/api/chats/\(chatId)/members/\(id)", method: "DELETE"); await model.refreshChats(); if leave { dismiss() } else { await load() } }
    }
    private func load() async {
        guard !model.preview else { return }
        do {
            let notification: NotificationSettingsResponse = try await model.api.request("/api/notifications/settings", query: ["chat_id": String(chatId)])
            quiet = notification.settings; notificationMode = notification.chat?.mode ?? "all"
            if chat?.kind == "group" {
                let group: GroupMembersResponse = try await model.api.request("/api/chats/\(chatId)/members"); members = group.members; role = group.currentRole
                if role == "admin" { let moderation: ModerationResponse = try await model.api.request("/api/chats/\(chatId)/moderation"); invites = moderation.invites; reports = moderation.reports }
            }
        } catch { self.error = error.localizedDescription }
    }
    private func run(_ operation: @escaping () async throws -> Void) {
        guard !busy, !model.preview else { return }; busy = true; error = nil
        Task { defer { busy = false }; do { try await operation() } catch { self.error = error.localizedDescription } }
    }
}
