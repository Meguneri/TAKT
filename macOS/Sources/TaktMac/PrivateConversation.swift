#if PRIVATE_REVIEW
import AppKit
import SwiftUI
import TaktCore

@MainActor struct PrivateConversation:View {
    @EnvironmentObject var client:MacClient
    @EnvironmentObject var rooms:MacRooms
    @LocalState private var query = ""
    @LocalState private var atBottom = true
    @LocalState private var focus:Value = .none
    private var room:Value { rooms.room }
    private var rows:[Value] {
        let items = room["messages"].items
        guard !query.isEmpty else { return items }
        return items.filter { !$0["deleted"].flag && ($0["text"].string.localizedCaseInsensitiveContains(query) ||
            $0["file"]["name"].string.localizedCaseInsensitiveContains(query)) }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:8) {
            header
            if !room["ready"].flag {
                HStack {
                    Text(room["removed"].flag ? ui("Доступ отозван. Только чтение") :
                            room["waiting"].flag ? ui("Ожидаем подключение") : ui("Сверьте код с участниками")).font(.callout)
                    Spacer()
                    if room["owner"] == rooms.me && room["members"].items.count < 2 && !room["waiting"].flag {
                        Button("Добавить устройство") { rooms.go(.invite) }
                    }
                }
            }
            let shown = rows
            let lookup = Dictionary(rooms.room["messages"].items.map { ($0.roomKey,$0) },uniquingKeysWith:{ a,_ in a })
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:6) {
                        ForEach(Array(shown.enumerated()),id:\.element.roomKey) { i,message in
                            PrivateLine(row:message,quoted:lookup[message["reply"].string] ?? .none,
                                        first:i == 0 || shown[i-1]["author"] != message["author"]) { id in
                                query = ""
                                focus = id
                            }.id(message.roomKey)
                        }
                        Color.clear.frame(height:2).id("bottom")
                            .onAppear { atBottom = true }.onDisappear { atBottom = false }
                    }.padding(.vertical,6)
                }.defaultScrollAnchor(.bottom)
                    .onChange(of:focus) { _,id in
                        guard id.present else { return }
                        proxy.scrollTo(id.string,anchor:.center)
                        focus = .none
                    }
                    .onChange(of:shown.last?.roomKey) { _,_ in
                        if atBottom && query.isEmpty { proxy.scrollTo("bottom") }
                    }
                    .overlay {
                        if shown.isEmpty { EmptyList(query.isEmpty ? ui("Здесь ещё нет сообщений") : ui("Совпадений нет")) }
                    }
            }
            if !rooms.network.isEmpty { Text(verbatim:rooms.network).font(.caption) }
            if room["ready"].flag { composer }
        }
    }

    private var header:some View {
        VStack(alignment:.leading,spacing:6) {
            HStack {
                Text(verbatim:room.title).lineLimit(1).font(.headline)
                Spacer()
                if room["pending"].int > 0 { Text(ui("В очереди · %@", room["pending"].int)).font(.caption) }
                Button("Устройства") { rooms.go(.members) }
                Glyph("archivebox",ui("Архив")) { rooms.go(.backup) }
                Glyph("arrow.clockwise",ui("Обновить")) { Task { await rooms.sync() } }
                    .disabled(rooms.syncing || room["removed"].flag)
            }
            TextField("Поиск на этом Mac",text:$query).textFieldStyle(.roundedBorder)
        }
    }

    private var composer:some View {
        VStack(alignment:.leading,spacing:5) {
            if rooms.editing.present || rooms.quote.present {
                let target = rooms.editing.present ? rooms.editing : rooms.quote
                HStack {
                    Text(rooms.editing.present ? ui("Изменение") : ui("Ответ")).bold()
                    Text(verbatim:target["text"].string.nilIfEmpty ?? target["file"]["name"].string).lineLimit(1)
                    Spacer()
                    Glyph("xmark",ui("Отменить")) { rooms.run { try await rooms.select(.none) } }
                }.font(.callout)
            }
            if rooms.upload.present {
                HStack {
                    Text(verbatim:rooms.upload["name"].string).lineLimit(1)
                    Glyph("xmark",ui("Убрать файл")) { rooms.attach(.none) }
                }.font(.callout)
            }
            HStack(alignment:.bottom,spacing:6) {
                if !rooms.editing.present { Glyph("paperclip",ui("Прикрепить файл"),action:pickFile) }
                TextField("Сообщение",text:Binding(get:{rooms.text},set:rooms.setText),axis:.vertical)
                    .lineLimit(1...5).textFieldStyle(.plain).padding(9).autocorrectionDisabled()
                    .background(client.palette.panel,in:RoundedRectangle(cornerRadius:9))
                if !room["personal"].flag && !rooms.personal.isEmpty && !rooms.editing.present && !rooms.text.isEmpty {
                    Menu {
                        ForEach(rooms.personal,id:\.roomKey) { row in
                            Button { share(row) } label:{ Text(verbatim:row.title) }
                        }
                    } label:{ Image(systemName:"laptopcomputer.and.iphone") }.fixedSize().help("Передать черновик")
                }
                Glyph(rooms.editing.present ? "checkmark" : "paperplane.fill",ui("Отправить")) {
                    rooms.run { try await rooms.post() }
                }.keyboardShortcut(.return,modifiers:[.command])
            }
        }
    }
    private func share(_ destination:Value) {
        guard rooms.alert(ui("Передать черновик"),ui("Текст получат все устройства из группы «%@».", destination.title),ui("Передать")) else { return }
        rooms.run {
            try await rooms.flush()
            try await rooms.request("share_draft",["source":room["id"],"link":destination["id"],"consent":true])
            let report = try await rooms.request("sync",["room":destination["id"]])
            rooms.tell(report["offline"].flag ? ui("Черновик в очереди") : ui("Черновик передан"))
        }
    }
    private func pickFile() {
        guard let url = rooms.pick() else { return }
        rooms.run {
            let data = try await Visuals.data(url,maximum:4*1024*1024)
            var item:Value = ["name":.text(url.lastPathComponent),"data":.text(PrivateClient.encode(data))]
            if ["jpg","jpeg","png","webp","heic"].contains(url.pathExtension.lowercased()),
               let image = Visuals.image(data,limit:144),
               let cg = image.cgImage(forProposedRect:nil,context:nil,hints:nil),
               let small = NSBitmapImageRep(cgImage:cg).representation(using:.png,properties:[:]),small.count <= 96*1024 {
                item = item.updated(["preview":.text(PrivateClient.encode(small))])
            }
            if rooms.screen == .chat { rooms.attach(item) }
        }
    }
}
#endif

#if PRIVATE_REVIEW
@MainActor private struct PrivateLine:View {
    @EnvironmentObject var client:MacClient
    @EnvironmentObject var rooms:MacRooms
    let row:Value
    let quoted:Value
    let first:Bool
    let jump:(Value)->Void
    @LocalState private var preview:NSImage?
    @LocalState private var over = false
    private var own:Bool { row["author"] == rooms.me }
    private var surface:Pigment { client.palette.swatch(own) }
    private var file:Value { row["file"] }
    private func label(_ author:Value) -> String {
        rooms.room["members"].items.first { $0["key"] == author }?["label"].string ?? ui("Участник")
    }
    private var state:String {
        if !own { return "" }
        if row["queued"].flag { return ui("В очереди") }
        let receipts = row["receipts"].fields.values
        return receipts.contains(where:\.flag) ? ui("Прочитано") : receipts.isEmpty ? ui("Отправлено") : ui("Доставлено")
    }
    var body:some View {
        HStack(alignment:.top,spacing:8) {
            Text(verbatim:first ? label(row["author"]).initial : "")
                .font(.caption.bold()).frame(width:29,height:29)
                .foregroundStyle(surface.ink).background(surface.color.opacity(first ? 1 : 0),in:Circle())
                .accessibilityLabel(first ? label(row["author"]) : "")
            VStack(alignment:.leading,spacing:5) {
                if first && rooms.room["members"].items.count > 2 {
                    Text(verbatim:label(row["author"])).font(.caption.bold())
                }
                if row["reply"].present {
                    Button { jump(quoted["id"]) } label:{
                        Quote(sender:quoted.present ? label(quoted["author"]) : ui("Ответ"),
                              excerpt:quoted.present && !quoted.deleted ? quoted["text"].string.nilIfEmpty ?? quoted["file"]["name"].string : ui("Сообщение недоступно"),
                              swatch:client.palette.quote(own))
                    }.buttonStyle(.plain)
                }
                if row.deleted { Text("Сообщение удалено").italic() }
                else {
                    if !row["text"].string.isEmpty { Text(verbatim:row["text"].string).textSelection(.enabled) }
                    if file.present { attachment }
                }
                HStack(spacing:5) {
                    if !row["reactions"].fields.isEmpty {
                        Text(verbatim:row["reactions"].fields.values.map(\.string).sorted().joined(separator:" "))
                    }
                    if row["edited"].flag { Text("изм.") }
                    Text(Date(timeIntervalSince1970:Double(row["time"].int)),style:.time)
                    Text(verbatim:state)
                }.font(.caption2).opacity(0.8)
            }.padding(.horizontal,11).padding(.vertical,8)
                .foregroundStyle(surface.ink)
                .background(client.palette.bubble(own),in:RoundedRectangle(cornerRadius:15))
                .contextMenu { actions }
            Menu { actions } label:{ Image(systemName:"ellipsis") }
                .menuIndicator(.hidden).menuStyle(.borderlessButton).fixedSize()
                .accessibilityLabel("Действия").opacity(over ? 1 : 0.5)
            Spacer(minLength:16)
        }.padding(.top,first ? 4 : 0).onHover { over = $0 }
    }
    @ViewBuilder private var attachment:some View {
        if let preview {
            Image(nsImage:preview).resizable().scaledToFit().frame(maxWidth:155,maxHeight:130)
        } else if file["preview"].flag {
            Button("Показать миниатюру") {
                rooms.run {
                    let result = try await rooms.request("file",["room":rooms.room["id"],"id":row["id"],"preview":true])
                    preview = Visuals.image(try PrivateClient.decode(result["data"].string,maximum:96*1024),limit:170)
                }
            }.buttonStyle(.plain)
        }
        if file["ready"].flag {
            Button { rooms.transferFile("file",["room":rooms.room["id"],"id":row["id"],"preview":false]) } label:{
                Label { Text(verbatim:file["name"].string) } icon:{ Image(systemName:"arrow.down.circle") }
            }.buttonStyle(.plain)
        } else {
            Text(verbatim:file["name"].string+" · "+String(file["received"].int*100/max(1,file["total"].int))+"%")
        }
    }
    @ViewBuilder private var actions:some View {
        if !row.deleted && !row["text"].string.isEmpty {
            Button("Копировать",systemImage:"doc.on.doc") { rooms.copy(row["text"].string) }
        }
        if rooms.room["ready"].flag && !row.deleted {
            Menu("Реакция") {
                ForEach(["❤️","👍","😂","🔥","😮","👏","🙏","👎"],id:\.self) { emoji in
                    Button(emoji) {
                        let selected = row["reactions"][rooms.me.string].string == emoji
                        rooms.run { try await rooms.act(["type":"react","emoji":selected ? .none : .text(emoji),"target":row["id"]]) }
                    }
                }
            }
            Button("Ответить",systemImage:"arrowshape.turn.up.left") { rooms.run { try await rooms.select(row) } }
            if own {
                Button("Изменить",systemImage:"pencil") { rooms.run { try await rooms.select(row,edit:true) } }
                Button("Удалить",role:.destructive) {
                    if rooms.alert(ui("Удалить сообщение"),ui("Отправить удаление всем участникам?"),ui("Удалить")) {
                        rooms.run { try await rooms.act(["type":"delete","target":row["id"]]) }
                    }
                }
            } else if !row["receipts"][rooms.me.string].flag {
                Button("Отметить прочитанным") { rooms.run { try await rooms.act(["type":"read","target":row["id"]]) } }
            }
        }
    }
}
#endif
