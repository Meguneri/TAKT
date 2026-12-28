#if PRIVATE_REVIEW
import Foundation
import SwiftUI
import TaktCore

@MainActor struct PrivateArchives:View {
    @EnvironmentObject var client:MacClient
    @EnvironmentObject var rooms:MacRooms
    @LocalState private var pass = ""
    @LocalState private var repeated = ""
    @LocalState private var withFiles = false
    @LocalState private var title = ""
    @LocalState private var selected = Set<Int>()
    @LocalState private var consent = false
    @LocalState private var query = ""
    private var restoring:Bool { rooms.screen == .restore }
    @LocalState private var source:[Value] = []
    @LocalState private var chatID = 0
    private var available:[Value] {
        Array(client.chat.messages.filter {
            $0.id > 0 && !$0.deleted && !$0["body"].string.isEmpty && !$0["media"].present
              && !$0["body"].string.hasPrefix("__TAKT_")
        }.suffix(300))
    }
    private var history:Value { rooms.history["summary"] }
    var body:some View {
        switch rooms.screen {
        case .history: archive
        case .copy: copy
        case .restore,.backup: protect
        default: EmptyView()
        }
    }
    private func save() {
        guard restoring || pass == repeated else { rooms.tell(ui("Фразы не совпадают")); return }
        let key = Value.text(pass)
        pass = ""; repeated = ""
        if restoring {
            guard let url = rooms.pick() else { return }
            rooms.run {
                let data = try await Visuals.data(url)
                let id = try await rooms.request("restore",["data":.text(PrivateClient.encode(data)),"passphrase":key])
                try await rooms.readArchive(id)
            }
        } else {
            rooms.run {
                let value = try await rooms.request("backup",["room":rooms.room["id"],"passphrase":key,"include_files":.bool(withFiles)])
                let data = try PrivateClient.decode(value.string,maximum:64*1024*1024)
                try rooms.save(data,"Takt.taktbackup")
                try await rooms.navigate(.chat)
            }
        }
    }
    private var protect:some View {
        VStack(alignment:.leading,spacing:15) {
            Text(restoring ? ui("Открыть архив") : ui("Зашифрованная копия")).font(.title2.bold())
            Text("В архиве только история. Ключи и права доступа останутся на устройствах. Открытая копия появится отдельно, только для чтения.")
            SecureField("Фраза архива от 12 символов",text:$pass)
            if !restoring {
                SecureField("Повторите фразу",text:$repeated)
                Toggle("Включить вложения",isOn:$withFiles)
                Text("Запишите фразу отдельно. Её нельзя восстановить.").foregroundStyle(.secondary)
            }
            Button(restoring ? ui("Выбрать архив") : ui("Создать копию"),action:save)
                .buttonStyle(.borderedProminent).disabled(pass.count < 12)
            Spacer()
        }.textFieldStyle(.roundedBorder)
    }
    private var copy:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Скопировать на этот Mac").font(.headline)
            Text("Здесь до 300 загруженных текстов текущего чата. Исходные сообщения останутся на сервере, а их копии будут доступны только в локальном архиве.").font(.callout)
            TextField("Название архива",text:$title)
                .onAppear { title = String(client.current.title.prefix(60)); source = available; chatID = client.selected }
            if source.isEmpty { EmptyList(ui("Откройте диалог с текстовыми сообщениями и вернитесь сюда.")) }
            else {
                List(source,id:\.id) { item in
                    Toggle(isOn:Binding(get:{ selected.contains(item.id) },set:{ active in
                        if active { selected.insert(item.id) } else { selected.remove(item.id) }
                    })) { Text(verbatim:item["sender"].string+" · "+item["body"].string).lineLimit(2) }
                }.scrollContentBackground(.hidden)
            }
            Toggle("Сохранить выбранное в приватном архиве",isOn:$consent)
            Button(ui("Скопировать (%@)", selected.count)) {
                let snapshot = source.filter { selected.contains($0.id) }
                guard client.selected == chatID, snapshot == available.filter({ selected.contains($0.id) }) else {
                    selected.removeAll()
                    consent = false
                    source = available
                    chatID = client.selected
                    rooms.tell(ui("Диалог изменился. Проверьте содержание и выберите сообщения заново."))
                    return
                }
                let rows:[Value] = snapshot.map { item in
                    let name = item["sender"].string.nilIfEmpty ?? ui("Участник")
                    let date = item["created_at"].string.taktDate ?? .now
                    return ["name":.text(String(name.prefix(60))),"text":item["body"],"time":.integer(Int(date.timeIntervalSince1970))]
                }
                guard consent && rows.count == selected.count else { rooms.tell(ui("Состав диалога изменился. Проверьте выбор.")); return }
                rooms.run {
                    let id = try await rooms.request("import",["title":.text(title),"rows":.list(rows),"consent":true])
                    try await rooms.readArchive(id)
                }
            }.buttonStyle(.borderedProminent).disabled(!consent || selected.isEmpty || title.isEmpty)
        }
    }
    private var archive:some View {
        VStack(alignment:.leading) {
            HStack {
                Text(verbatim:history.title).font(.title2.bold())
                Spacer()
                Text("Только чтение").font(.caption)
            }
            HStack {
                TextField("Поиск в архиве",text:$query)
                    .onSubmit { rooms.run { try await rooms.readArchive(history["id"],query:query) } }
                Button("Найти") { rooms.run { try await rooms.readArchive(history["id"],query:query) } }
            }.textFieldStyle(.roundedBorder)
            List(rooms.history["rows"].items,id:\.archiveIndex) { row in
                VStack(alignment:.leading,spacing:4) {
                    HStack {
                        Text(verbatim:row["name"].string).bold()
                        Text(Date(timeIntervalSince1970:Double(row["time"].int)),style:.date).foregroundStyle(.secondary)
                    }.font(.caption)
                    Text(verbatim:row["text"].string).textSelection(.enabled)
                    if row["file"].present {
                        Button(ui("Сохранить %@", row["file"].string)) {
                            rooms.transferFile("archive_file",["id":history["id"],"index":row["index"]])
                        }
                    }
                }.padding(.vertical,4)
            }.scrollContentBackground(.hidden)
            Button("Удалить локальную копию",role:.destructive) {
                guard rooms.alert(ui("Удалить архив на этом Mac"),ui("Сообщения в исходных чатах и другие копии сохранятся."),ui("Удалить")) else { return }
                rooms.run {
                    try await rooms.request("delete_archive",["id":history["id"]])
                    try await rooms.navigate(.index)
                }
            }
        }
    }
}
#endif
