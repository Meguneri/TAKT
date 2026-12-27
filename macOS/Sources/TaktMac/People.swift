import SwiftUI
import TaktCore

struct StartChat:View {
    @EnvironmentObject var client:MacClient
    let group:Bool
    @State private var title = ""
    @State private var query = ""
    @State private var people:[Value] = []
    @State private var selected:[Value] = []
    @State private var busy = false
    @State private var error = ""
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            if group { TextField("Название группы",text:$title) }
            TextField("Имя или @ник",text:$query)
            if !error.isEmpty { Text(error).font(.callout).foregroundStyle(.orange) }
            if !selected.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(selected,id:\.id) { member in
                            Button { selected.removeAll { $0.id == member.id } } label: {
                                Label(member.title,systemImage:"xmark")
                            }
                        }
                    }
                }.fixedSize(horizontal:false,vertical:true)
            }
            ScrollView {
                LazyVStack {
                    ForEach(people,id:\.id) { member in
                        let included = selected.contains { $0.id == member.id }
                        Button {
                            if !group { submit([member]) }
                            else if included { selected.removeAll { $0.id == member.id } }
                            else if selected.count < 99 { selected.append(member) }
                        } label: {
                            HStack {
                                Portrait(row:member,size:38)
                                VStack(alignment:.leading) {
                                    Text(verbatim:member.title).font(.headline)
                                    Text("@\(member["username"].string)").foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName:included ? "checkmark.circle.fill" : group ? "circle" : "arrow.right")
                                    .foregroundStyle(client.palette.primary)
                            }.padding(7).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
            }
            if group {
                Button("Создать группу") { submit(selected) }
                    .disabled(!(2...80).contains(title.trimmed.unicodeScalars.count) || selected.isEmpty)
                    .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }
        }.disabled(busy)
            .task(id:query) {
                do {
                    if !query.isEmpty { try await Task.sleep(for:.milliseconds(250)) }
                    let data = try await client.api.send("users",query:["q":query.trimmed])
                    guard !Task.isCancelled else { return }
                    people = data["users"].items.filter { $0.id != client.account.id }
                    error = people.isEmpty ? ui("Участник не найден") : ""
                } catch { if !Task.isCancelled { client.handle(error) } }
            }
    }
    private func submit(_ list:[Value]) {
        guard !busy else { return }
        busy = true
        client.perform {
            defer { busy = false }
            let chat = try await client.api.newChat(title:title,usernames:list.map { $0["username"].string },group:group)
            try await client.refresh()
            client.enter(chat.id)
        }
    }
}

struct ProfilePanel:View {
    @EnvironmentObject var client:MacClient
    let profile:Value
    private var contact:Value {
        client.chats.first { $0.kind == "direct" && $0["peer_user_id"].int == profile.id } ?? profile
    }
    private var selfProfile:Bool { profile.id == client.account.id }
    var body:some View {
        VStack(spacing:16) {
            Portrait(row:profile,size:85,online:true)
            Text(verbatim:profile.first("display_name","sender","title")).font(.title2.bold()).textSelection(.enabled)
            if !profile["username"].string.isEmpty {
                Button("@"+profile["username"].string) { client.copy("@"+profile["username"].string) }
                    .buttonStyle(.link).help("Копировать ник")
            }
            if !profile["bio"].string.isEmpty { Text(verbatim:profile["bio"].string).textSelection(.enabled) }
            Text(verbatim:profile.detailLine).foregroundStyle(.secondary)
            HStack {
                if selfProfile {
                    Button("Мой профиль") { client.panel = .settings(.account) }
                } else if !contact["peer_deleted"].flag {
                    let blocked = contact["blocked_by_me"].flag
                    if !blocked {
                        Button("Написать",systemImage:"text.bubble") { open(call:false) }.buttonStyle(.borderedProminent)
                        if !contact["test_companion"].flag { Button("Позвонить",systemImage:"phone") { open(call:true) } }
                    }
                    Button(blocked ? ui("Разблокировать") : ui("Заблокировать")) {
                        client.confirm(blocked ? ui("Снять блокировку?") : ui("Заблокировать пользователя?"),
                                       detail:profile.title,button:blocked ? ui("Разблокировать") : ui("Заблокировать")) {
                            client.update("users/\(profile.id)/block",method:blocked ? .delete : .put)
                            client.panel = nil
                        }
                    }
                }
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    private func open(call:Bool) {
        client.perform {
            let chat:Value
            if let existing = client.chats.first(where:{ $0["peer_user_id"].int == profile.id }) { chat = existing }
            else {
                chat = try await client.api.newChat(usernames:[profile["username"].string],group:false)
                try await client.refresh()
            }
            client.enter(chat.id)
            if call { client.call.start(chat,video:false) }
        }
    }
}

struct FeedsPanel:View {
    @EnvironmentObject var client:MacClient
    @State private var rows:[Value] = []
    @State private var ready = false
    var body:some View {
        VStack {
            if ready && rows.isEmpty { EmptyList(ui("Сервер пока не предлагает лент")) }
            ForEach(rows,id:\.feedKey) { item in
                ListPanel {
                    HStack {
                        Text(verbatim:item["avatar"].string).font(.title)
                        VStack(alignment:.leading) {
                            Text(verbatim:item.title).font(.headline)
                            if let link = LinkPolicy.external(item["source_url"].string) {
                                Link(item["source_name"].string,destination:link).font(.caption)
                            }
                        }
                        Spacer()
                        if item["subscribed"].flag {
                            Button("Открыть") { client.enter(item["chat_id"].int) }
                            Button("Отписаться",role:.destructive) {
                                client.confirm(ui("Отписаться от ленты?"),detail:item.title,button:ui("Отписаться")) {
                                    client.perform {
                                        try await client.api.send("chats/\(item["chat_id"].int)/trash",.post,[:])
                                        try await client.refresh()
                                        await load()
                                    }
                                }
                            }
                        } else {
                            Button("Подписаться") {
                                client.perform {
                                    let chat = try await client.api.send("feeds/\(item.feedKey)/subscribe",.post,[:])["chat"]
                                    try await client.refresh()
                                    client.enter(chat.id)
                                }
                            }.buttonStyle(.borderedProminent)
                        }
                    }
                }
            }
        }.task { await load() }
    }
    @MainActor private func load() async {
        do { rows = try await client.api.send("feeds")["feeds"].items }
        catch { client.handle(error) }
        ready = true
    }
}

private extension Value {
    var feedKey:String { self["key"].string }
    var role:String { self["role"].string }
    var token:String { self["token"].string }
}

struct GroupPanel:View {
    @EnvironmentObject var client:MacClient
    let id:Int
    @State private var data:Value = .none
    @State private var moderation:Value = .none
    @State private var tab = 0
    @State private var username = ""
    @State private var busy = false
    @State private var loaded:UUID?
    @State private var failed:UUID?
    private var policy:Value { data["group_policy"] }
    private var owner:Bool { canManage && policy["owner_id"].int == client.account.id && client.account.id > 0 }
    private var canManage:Bool { data["current_role"].string == "admin" }
    private var title:String { data["chat"].title }
    private var base:String { "chats/\(id)" }
    var body:some View {
        let revision = client.groupRevision
        Group {
            if loaded == revision { content }
            else if failed == revision { Button("Повторить") { client.groupChanged(id,revoked:false) } }
            else { ProgressView() }
        }.task(id:revision) { await refresh(revision) }
    }
    private var content:some View {
        VStack(alignment:.leading,spacing:13) {
            HStack {
                Text(verbatim:title).font(.headline)
                Spacer()
                Button("Покинуть группу",role:.destructive) {
                    guard let revision = loaded else { return }
                    client.confirm(ui("Покинуть группу?"),detail:title,button:ui("Выйти")) {
                        client.perform {
                            guard client.showingMembers(id,revision:revision) else { return }
                            try await client.api.send("\(base)/members/\(client.account.id)",.delete)
                            if client.showingMembers(id,revision:revision) { client.panel = nil }
                            try await client.refresh()
                        }
                    }
                }
            }
            if canManage {
                Picker("Раздел",selection:$tab) {
                    Text("Участники").tag(0)
                    Text("Приглашения").tag(1)
                    Text(ui("Жалобы · %@", moderation["reports"].items.count)).tag(2)
                    if policy.present { Text(ui("Заявки · %@", moderation["requests"].items.count)).tag(3) }
                    if owner { Text("Доступ").tag(4) }
                }.pickerStyle(.segmented).labelsHidden()
            }
            switch tab {
            case 1: if canManage { invitations }
            case 2: if canManage {
                ReportList(rows:moderation["reports"].items,canResolve:true) { client.groupChanged(id,revoked:false) }
            }
            case 3: if canManage && policy.present { requests }
            case 4: if owner { rules }
            default: members
            }
        }.disabled(busy)
    }
    @ViewBuilder private var members:some View {
        if canManage {
            HStack {
                TextField("Ник участника",text:$username)
                Button("Добавить") {
                    let handle = String(username.trimmed.drop(while:{ $0 == "@" }))
                    if data["members"].items.contains(where:{ $0["username"].string.lowercased() == handle.lowercased() }) {
                        client.show(ui("Участник уже в группе"))
                    } else { change("/members",.post,["username":.text(handle)]) }
                }.disabled(username.trimmed.isEmpty)
            }
        }
        ScrollView {
            LazyVStack(spacing:10) {
                ForEach(data["members"].items,id:\.id) { member in
                    HStack(spacing:10) {
                        Button { client.panel = .profile(member) } label: { Portrait(row:member,size:36) }.buttonStyle(.plain)
                        VStack(alignment:.leading,spacing:3) {
                            Text(verbatim:member.title).font(.headline)
                            Text("@\(member["username"].string)").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if member.id == policy["owner_id"].int { Text("Владелец").font(.caption) }
                        else if member.role == "admin" { Text("Администратор").font(.caption) }
                        else if member.role == "restricted" { Text("Только чтение").font(.caption) }
                        if canManage && member.id != client.account.id && member.id != policy["owner_id"].int {
                            Menu {
                                Button(member.role == "admin" ? ui("Снять права") : ui("Назначить администратором")) {
                                    let admin = member.role != "admin"
                                    client.confirm(admin ? ui("Назначить администратором?") : ui("Снять права администратора?"),
                                                   detail:member.title,button:ui("Применить")) {
                                        change("/members/\(member.id)",.patch,["role":.text(admin ? "admin" : "member")])
                                    }
                                }
                                if policy.present && member.role != "admin" {
                                    let allowed = member.role == "restricted"
                                    Button(allowed ? ui("Разрешить писать") : ui("Оставить только чтение")) {
                                        change("/members/\(member.id)",.patch,["role":.text(allowed ? "member" : "restricted")])
                                    }
                                }
                                if owner && member.role != "restricted" {
                                    Button("Передать владение…") {
                                        client.confirm(ui("Передать владение?"),detail:ui("%@ получит права владельца. Вы останетесь администратором.", member.title),button:ui("Передать")) {
                                            change("/transfer",.post,["user_id":.integer(member.id)])
                                        }
                                    }
                                }
                                Button("Исключить",role:.destructive) {
                                    client.confirm(ui("Исключить участника?"),detail:member.title,button:ui("Исключить")) {
                                        change("/members/\(member.id)",.delete,[:])
                                    }
                                }
                            } label: { Image(systemName:"ellipsis") }.fixedSize()
                        }
                    }.padding(.horizontal,3)
                }
            }
        }
    }
    @ViewBuilder private var rules:some View {
        ListPanel {
            Toggle("Одобрять заявки по приглашению",isOn:Binding(get:{ policy["approval_required"].flag },set:{
                change("/group-policy",.patch,["approval_required":.bool($0),"history":policy["history"]])
            }))
            Picker("История для новых участников",selection:Binding(get:{ policy["history"].string },set:{
                change("/group-policy",.patch,["history":.text($0),"approval_required":policy["approval_required"]])
            })) {
                Text("Вся история").tag("full")
                Text("С момента вступления").tag("from_join")
            }
        }
    }
    @ViewBuilder private var requests:some View {
        if moderation["requests"].items.isEmpty { EmptyList(ui("Новых заявок нет")) }
        ScrollView {
            ForEach(moderation["requests"].items,id:\.id) { request in
                HStack {
                    Portrait(row:request.updated(["id":request["user_id"]]),size:36)
                    Text(verbatim:request.title)
                    Spacer()
                    Button("Отклонить") { change("/requests/\(request.id)",.patch,["action":"decline"]) }
                    Button("Принять") { change("/requests/\(request.id)",.patch,["action":"approve"]) }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
    }
    @ViewBuilder private var invitations:some View {
        Button("Создать ссылку на 7 дней") { change("/invites",.post,[:]) }.buttonStyle(.borderedProminent)
        ScrollView {
            LazyVStack {
                ForEach(moderation["invites"].items,id:\.token) { invite in
                    let active = !invite["revoked_at"].present && (invite["expires_at"].string.taktDate ?? .distantPast) > Date.now
                    ListPanel {
                        HStack {
                            Text(active ? ui("Действует до ") + String(invite["expires_at"].string.prefix(10)) : ui("Недействительна")).font(.headline)
                            Spacer()
                            Text(ui("Переходов · %@", invite["use_count"].int)).font(.caption)
                        }
                        if active {
                            HStack {
                                let link = TaktAPI.origin.absoluteString+"/#invite="+invite.token
                                Text(verbatim:link).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                                Spacer()
                                Button("Копировать") { client.copy(link) }
                                Button("Отозвать",role:.destructive) { change("/invites/\(invite.token)",.delete,[:]) }
                            }
                        }
                    }
                }
            }
        }
    }
    private func change(_ suffix:String,_ method:Method,_ fields:Value) {
        guard !busy, let revision = loaded, client.showingMembers(id,revision:revision), canManage else { return }
        busy = true
        client.perform {
            defer { busy = false }
            guard client.showingMembers(id,revision:revision) else { return }
            do {
                try await client.api.send(base+suffix,method,fields)
            } catch {
                if client.showingMembers(id,revision:revision) { client.groupChanged(id,revoked:false) }
                throw error
            }
            if client.showingMembers(id,revision:revision) {
                username = ""
                client.groupChanged(id,revoked:false)
            }
            try await client.refresh()
        }
    }
    @MainActor private func refresh(_ revision:UUID) async {
        guard loaded != revision, failed != revision,
              client.showingMembers(id,revision:revision), !Task.isCancelled else { return }
        data = .none
        moderation = .none
        do {
            let members = try await client.api.send(base+"/members")
            guard client.showingMembers(id,revision:revision), !Task.isCancelled else { return }
            var details:Value = .none
            if members["current_role"].string == "admin" {
                details = try await client.api.send(base+"/moderation")
            }
            guard client.showingMembers(id,revision:revision), !Task.isCancelled else { return }
            data = members
            moderation = details
            if !canManage { username = ""; tab = 0 }
            else if loaded == nil && policy.present && !details["requests"].items.isEmpty { tab = 3 }
            else if (tab == 4 && !owner) || (tab == 3 && !policy.present) { tab = 0 }
            loaded = revision
        } catch {
            guard client.showingMembers(id,revision:revision), !Task.isCancelled else { return }
            failed = revision
            if let issue = error as? ServiceError, [403,404].contains(issue.status) {
                client.groupChanged(id,revoked:true)
                client.perform { try await client.refresh() }
            }
            client.handle(error)
        }
    }
}

struct JoinPanel:View {
    @EnvironmentObject var client:MacClient
    let token:String
    @State private var busy = false
    var body:some View {
        VStack(spacing:16) {
            Image(systemName:"person.badge.plus").font(.system(size:44)).foregroundStyle(client.palette.primary)
            Text("Вступить в группу по приглашению?").font(.headline)
            Text("Участникам будут видны ваш профиль и имя.").foregroundStyle(.secondary)
            Button("Вступить") {
                busy = true
                client.perform {
                    defer { busy = false }
                    let row = try await client.api.join(token)
                    if row["pending"].flag {
                        client.panel = nil
                        client.show(ui("Заявка отправлена. Группа появится после одобрения."))
                        return
                    }
                    try await client.refresh()
                    client.enter(row.id)
                }
            }.buttonStyle(.borderedProminent).disabled(busy)
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }
}

struct ReportsPanel:View {
    @EnvironmentObject var client:MacClient
    let team:Bool
    @State private var status = "open"
    @State private var rows = [Value]()
    @State private var cursor = 0
    @State private var token = UUID()
    var body:some View {
        if team {
            Picker("Статус",selection:$status) {
                Text("Открытые").tag("open"); Text("Отклонённые").tag("dismissed"); Text("Принятые").tag("actioned")
            }.pickerStyle(.segmented).labelsHidden()
        }
        ReportList(rows:rows,canResolve:team && status == "open") { await load(next:false) }
            .task(id:status) { await load(next:false) }
        if cursor > 0 { Button("Загрузить ещё") { Task { await load(next:true) } } }
    }
    @MainActor private func load(next:Bool) async {
        let id = UUID()
        token = id
        if !next { cursor = 0; rows = [] }
        do {
            var params = team ? ["status":status] : [:]
            if cursor > 0 { params[team ? "after" : "before"] = String(cursor) }
            let result = try await client.api.send(team ? "moderation/reports" : "reports",query:params)
            guard !Task.isCancelled, token == id else { return }
            cursor = result[team ? "next_after":"next_before"].int
            rows.append(contentsOf:result["reports"].items)
        } catch { client.handle(error) }
    }
}

private struct ReportList:View {
    @EnvironmentObject var client:MacClient
    let rows:[Value]
    let canResolve:Bool
    let reload:@MainActor () async -> Void
    var body:some View {
        if rows.isEmpty { EmptyList(ui("Обращений пока нет")) }
        ScrollView {
            LazyVStack {
                ForEach(rows,id:\.id) { row in
                    ListPanel {
                        Text("№\(row.id) · \(row["reason"].string) · \(row["status"].string)").font(.headline)
                        if row["subject_name"].present {
                            Text("\(row["reporter_name"].string) → \(row["subject_name"].string)").foregroundStyle(.secondary)
                        }
                        if !row["message_excerpt"].string.isEmpty { Text(verbatim:RichText.preview(row["message_excerpt"].string)).textSelection(.enabled) }
                        Text(verbatim:row["details"].string).textSelection(.enabled)
                        if canResolve {
                            HStack {
                                Button("Отклонить") { resolve(row,action:"dismiss") }
                                if !row["message_deleted_at"].present && row["message_id"].int > 0 {
                                    Button("Удалить сообщение",role:.destructive) { resolve(row,action:"remove_message") }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    private func resolve(_ item:Value,action:String) {
        client.confirm(action == "dismiss" ? ui("Отклонить жалобу?") : ui("Удалить сообщение для всех?"),detail:"№\(item.id)",button:ui("Подтвердить")) {
            client.perform {
                try await client.api.send("reports/\(item.id)",.patch,["action":.text(action)])
                await reload()
                try await client.refresh()
            }
        }
    }
}
