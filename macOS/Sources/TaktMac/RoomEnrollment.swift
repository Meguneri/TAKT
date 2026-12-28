#if PRIVATE_REVIEW
import SwiftUI
import TaktCore

@MainActor private struct TransferCard:View {
    @EnvironmentObject var rooms:MacRooms
    let info:Value
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Передайте пакет устройству. Сверьте код лично или голосом, отдельно от пакета.")
            Button("Скопировать пакет",systemImage:"doc.on.doc") { rooms.copy(info["packet"].string) }
            Text(verbatim:info["comparison"].string).font(.system(.body,design:.monospaced).bold()).textSelection(.enabled)
        }.padding().background(.primary.opacity(0.08),in:RoundedRectangle(cornerRadius:12))
    }
}

@MainActor struct RoomEnrollment:View {
    @EnvironmentObject var rooms:MacRooms
    @LocalState private var title = ""
    @LocalState private var alias = ""
    @LocalState private var packet = ""
    @LocalState private var code = ""
    @LocalState private var personal = false
    @LocalState private var transfer:Value = .none
    @LocalState private var joining = false
    private var name:Value { .text(alias.trimmingCharacters(in:.whitespacesAndNewlines)) }
    private var trimmed:Value { .text(packet.trimmingCharacters(in:.whitespacesAndNewlines)) }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:14) {
                switch rooms.screen {
                case .create:
                    Text("Новый приватный чат").font(.title2.bold())
                    TextField("Название",text:$title)
                    TextField("Имя этого устройства",text:$alias)
                    kind
                    Button("Создать") {
                        rooms.run {
                            let label = Value.text(title.trimmingCharacters(in:.whitespacesAndNewlines))
                            let id = try await rooms.request("create",["title":label,"alias":name,"personal":.bool(personal)])
                            try await rooms.open(id)
                        }
                    }.buttonStyle(.borderedProminent)
                case .invite:
                    if transfer.present {
                        Text("Ответ устройству").font(.title2.bold())
                        TransferCard(info:transfer)
                        Button("Вернуться в чат") { rooms.go(.chat) }
                    } else {
                        Text("Добавить устройство").font(.title2.bold())
                        Text(rooms.room["personal"].flag ? ui("Подключайте только свои устройства. Им можно будет передавать черновики.") : ui("Попросите у собеседника запрос на подключение. Позвоните ему для сверки кода."))
                        TextField("Имя устройства",text:$alias)
                        incoming
                        Button("Проверить и пригласить") {
                            rooms.run {
                                transfer = try await rooms.request("invite",["room":rooms.room["id"],"alias":name,"code":.text(code),"packet":trimmed])
                                code = ""; packet = ""
                                try await rooms.refresh()
                            }
                        }.buttonStyle(.borderedProminent)
                    }
                case .connect: connection
                default: EmptyView()
                }
            }.textFieldStyle(.roundedBorder).padding(5)
        }
    }
    private var kind:some View {
        VStack(alignment:.leading,spacing:6) {
            Toggle("Только мои устройства",isOn:$personal)
            Text("Личная группа позволяет передавать черновики другим вашим устройствам. У обоих участников должен быть выбран один тип чата.").font(.callout).foregroundStyle(.secondary)
        }
    }
    private var incoming:some View {
        VStack(alignment:.leading,spacing:8) {
            Text("Пакет с другого устройства").font(.headline)
            TextEditor(text:$packet).autocorrectionDisabled().font(.system(.caption,design:.monospaced))
                .frame(height:80).overlay(RoundedRectangle(cornerRadius:5).stroke(.secondary.opacity(0.3)))
            TextField("Код, полученный отдельно",text:$code)
        }
    }
    @ViewBuilder private var connection:some View {
        Text("Подключиться").font(.title2.bold())
        if !transfer.present { kind }
        if joining {
            incoming
            Button("Проверить и подключиться") {
                rooms.run {
                    let room = try await rooms.request("join",["packet":trimmed,"code":.text(code),"personal":.bool(personal)])
                    try await rooms.open(room)
                }
            }.buttonStyle(.borderedProminent)
        } else if transfer.present {
            TransferCard(info:transfer)
            Button("Ввести ответ") { joining = true }.buttonStyle(.borderedProminent)
            Button("Отозвать запрос",role:.destructive) {
                rooms.run { try await rooms.request("cancel_offer",["packet":transfer["packet"]]); transfer = .none }
            }
        } else {
            Text("Владелец добавит это устройство по вашему запросу. В ответ получите второй пакет и код.")
            Button("Подготовить запрос") {
                rooms.run { transfer = try await rooms.request("offer",["personal":.bool(personal)]) }
            }.buttonStyle(.borderedProminent)
            Button("У меня есть ответ") { joining = true }
        }
    }
}

@MainActor struct RoomMembers:View {
    @EnvironmentObject var rooms:MacRooms
    @LocalState private var code = ""
    private var room:Value { rooms.room }
    private var owner:Bool { room["owner"] == rooms.me && !room["removed"].flag }
    private func change(_ op:String,_ extra:Value = [:]) {
        rooms.run {
            try await rooms.request(op,extra.updated(["room":room["id"]]))
            try await rooms.refresh()
            try await rooms.navigate(.chat)
        }
    }
    private func remove(_ id:Value) {
        if rooms.alert(ui("Отозвать доступ"),ui("Старая переписка останется на устройстве. Новые сообщения ему не придут."),ui("Отозвать")) {
            change("revoke",["device":id])
        }
    }
    private let events = [
        "boundary":ui("Начало приватного чата"),"added":ui("Добавлено устройство"),"removed":ui("Доступ отозван"),
        "revoked":ui("Это устройство отключено"),"check_epoch":ui("Ключи изменены"),"rotated":ui("Ключи обновлены"),
        "membership_retry":ui("Состав отправлен повторно"),
        "invited":ui("Создано приглашение"),"verified":ui("Код сверен"),"roster":ui("Состав подтверждён")
    ]
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:14) {
                Text("Устройства").font(.title2.bold())
                ForEach(room["members"].items,id:\.memberKey) { member in
                    HStack {
                        VStack(alignment:.leading) {
                            Text(verbatim:member["label"].string).bold()
                            Text(verbatim:String(member.memberKey.prefix(16))).font(.system(.caption,design:.monospaced))
                        }
                        if member["key"] == rooms.me { Text("Этот Mac").font(.caption) }
                        if member["key"] == room["owner"] { Text("Владелец").font(.caption) }
                        Spacer()
                        VStack(alignment:.trailing) {
                            if member["retry"].flag {
                                Button("Повторить доставку состава") {
                                    if rooms.alert(ui("Повторить доставку состава"),
                                        ui("Устройству «%@» повторно отправятся только недавние служебные пакеты. Сообщения и файлы не пересылаются. После смены ключей сверьте код чата.",member["label"].string),
                                        ui("Повторить")) {
                                        change("redeliver_membership",["device":member["key"]])
                                    }
                                }
                            }
                            if owner && member["key"] != rooms.me {
                                Button("Отозвать",role:.destructive) { remove(member["key"]) }
                            }
                        }
                    }
                }
                Divider()
                if !room["comparison"].string.isEmpty {
                    Text(ui("Код чата · %@", room["epoch"].int)).font(.headline)
                    Text(verbatim:room["comparison"].string).font(.system(.callout,design:.monospaced)).textSelection(.enabled)
                }
                if !room["verified"].flag && !room["waiting"].flag && !room["removed"].flag {
                    Text("Сверьте состав чата и код с собеседником по другому каналу.")
                    TextField("Код с другого устройства",text:$code).textFieldStyle(.roundedBorder)
                    Button("Сверить код") { change("verify",["code":.text(code)]) }.buttonStyle(.borderedProminent)
                }
                if owner {
                    if room["invitation"].present {
                        TransferCard(info:room["invitation"])
                        Button("Отменить приглашение") { remove(room["invited"]) }
                    } else if !room["waiting"].flag {
                        HStack {
                            Button("Добавить устройство") { rooms.go(.invite) }
                            if room["ready"].flag {
                                Button("Обновить ключи") {
                                    if rooms.alert(ui("Обновить ключи"),ui("Все участники должны будут заново сверить код чата."),ui("Обновить")) { change("rotate") }
                                }
                            }
                        }
                    }
                }
                Divider()
                Text("Последние события").bold()
                ForEach(Array(room["notices"].items.suffix(12).reversed().enumerated()),id:\.offset) { _,row in
                    HStack {
                        Text(verbatim:events[row["code"].string] ?? ui("Состав изменён"))
                        Spacer()
                        Text(Date(timeIntervalSince1970:Double(row["time"].int)),style:.date)
                    }.font(.caption)
                }
            }.padding(5)
        }
    }
}
#endif
