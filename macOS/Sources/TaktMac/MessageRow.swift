import SwiftUI
import TaktCore

private struct ChatText:View {
    @EnvironmentObject var client:MacClient
    let source:String
    let surface:Pigment
    let inlineStamp:Value?
    @LocalState private var revealed = false
    @LocalState private var runs:[RichText.Run] = []
    private var formatted:Text {
        var result = Text(verbatim:"")
        var masked = false
        for run in runs {
            if run.styles.contains(.hidden) && !revealed {
                guard !masked else { continue }
                masked = true
                var conceal = AttributedString(" ▰▰▰ ")
                conceal.link = URL(string:"takt-reveal://local")
                result = result + Text(conceal)
                continue
            }
            masked = false
            let code = run.styles.contains(.code) || run.styles.contains(.pre)
            if run.styles.contains(.quote) { result = result + Text(verbatim:"│ ") }
            for piece in RichText.inline(run) {
                if piece.isToken, let entry = PackLibrary.packs.lookup[piece.text],
                   let symbol = PackLibrary.picture(entry)?.copy() as? NSImage {
                    symbol.size = NSSize(width:18*client.zoom,height:18*client.zoom)
                    result = result + Text(Image(nsImage:symbol)).baselineOffset(-3*client.zoom)
                    continue
                }
                var part = AttributedString(piece.text)
                var font:Font = .system(size:(code ? 13 : 14)*client.zoom,design:code ? .monospaced : .default)
                if run.styles.contains(.strong) { font = font.bold() }
                if run.styles.contains(.italic) { font = font.italic() }
                part.font = font
                if code { part.backgroundColor = surface.codeSurface.color }
                if run.styles.contains(.strike) { part.strikethroughStyle = .single }
                if run.styles.contains(.underline) { part.underlineStyle = .single }
                if run.styles.contains(.quote) && !code { part.foregroundColor = surface.secondaryText.color }
                if let link = run.link { part.link = link }
                result = result + Text(part)
            }
        }
        return result
    }
    private var paragraph:some View {
        formatted
            .font(.system(size:14*client.zoom)).lineSpacing(2.5).textSelection(.enabled)
            .lineLimit(nil).fixedSize(horizontal:false,vertical:true)
            .tint(surface.linkText.color)
            .environment(\.openURL,OpenURLAction { url in
                if url.scheme == "takt-reveal" { revealed = true }
                else { client.follow(url) }
                return .handled
            })
    }
    var body:some View {
        Group {
            if let inlineStamp {
                let text = paragraph
                let stamp = Stamp(row:inlineStamp).foregroundStyle(surface.secondaryText.color)
                ViewThatFits(in:.horizontal) {
                    HStack(alignment:.lastTextBaseline,spacing:9) { text; stamp }.fixedSize()
                    VStack(alignment:.leading,spacing:4) { text; stamp }
                }
            } else { paragraph }
        }.onChange(of:source,initial:true) { _,next in
            revealed = false
            runs = RichText.runs(next)
        }
    }
}

private struct ExcerptThumbnail:View {
    @EnvironmentObject var client:MacClient
    let file:Value
    @LocalState private var image:NSImage?
    var body:some View {
        ZStack {
            if let image {
                Image(nsImage:image).resizable().scaledToFill().frame(width:36,height:36).clipped()
                if file.videoFile {
                    Image(systemName:"play.fill").font(.caption2).foregroundStyle(.white)
                        .frame(width:19,height:19).background(.black.opacity(0.6),in:Circle())
                }
            } else {
                Image(systemName:file.videoFile ? "film" : file.imageFile ? "photo" : file.audioFile ? "waveform" : "doc")
            }
        }.frame(width:36,height:36).clipShape(RoundedRectangle(cornerRadius:7))
            .task(id:"\(client.generation)-\(client.account.id)-\(file.id)") {
                image = nil
                let owner = client.account.id, room = client.current, generation = client.generation
                guard owner > 0, file.id > 0, !file["spoiler"].flag, file.imageFile || file.videoFile else { return }
                let thumb = try? await client.media.picture(file)
                guard !Task.isCancelled, generation == client.generation,
                      client.account.id == owner, room.sameAdmission(as:client.current) else { return }
                image = thumb
            }
    }
}

struct Quote:View {
    @EnvironmentObject var client:MacClient
    let sender:String
    let excerpt:String
    let swatch:Pigment
    var preview:MessageExcerpt? = nil
    var expanded = false
    var forwarding = false
    var compact = false
    var body:some View {
        HStack(spacing:9) {
            Image(systemName:forwarding ? "arrowshape.turn.up.right" : "arrowshape.turn.up.left")
                .font(.caption2).accessibilityHidden(true)
            VStack(alignment:.leading,spacing:3) {
                if !compact {
                    Text(verbatim:sender).font(.system(size:11*client.zoom,weight:.bold)).lineLimit(1)
                }
                if let host = preview?.host {
                    Label { Text(verbatim:host) } icon: { Image(systemName:"link") }
                        .font(.system(size:11*client.zoom,weight:.medium)).lineLimit(1)
                }
                Text(verbatim:excerpt).font(.system(size:13*client.zoom,weight:compact ? .medium : .regular))
                    .lineLimit(expanded ? nil : 2)
                    .multilineTextAlignment(.leading).fixedSize(horizontal:false,vertical:true)
                    .accessibilityLabel(Text(verbatim:compact ? "\(sender). \(excerpt)" : excerpt))
            }
            if preview?.concealed == true {
                Image(systemName:"eye.slash").accessibilityHidden(true)
            } else if let file = preview?.attachment {
                ExcerptThumbnail(file:file).id(file.id).accessibilityHidden(true)
            } else if let media = preview?.media {
                SymbolTile(item:PackLibrary.packs.entry(media),edge:36)
                    .id(media.mediaKey + media["preview_url"].string).accessibilityHidden(true)
            }
        }.padding(.vertical,7).padding(.leading,11).padding(.trailing,15)
            .foregroundStyle(swatch.ink)
            .background(swatch.color,in:RoundedRectangle(cornerRadius:9))
            .overlay(alignment:.leading) {
                Capsule().fill(swatch.quoteRule.color)
                    .frame(width:3).padding(.vertical,3)
            }.clipShape(RoundedRectangle(cornerRadius:9)).accessibilityElement(children:.combine)
    }
}

struct MessageRow:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    let first:Bool
    let limit:CGFloat
    let highlighted:Bool
    @LocalState private var hover = false
    @LocalState private var actions = false
    var body:some View {
        let selected = client.selectedMessages.contains(row.id), p = client.palette
        HStack(alignment:.top,spacing:9) {
            if !client.selectedMessages.isEmpty && !row.deleted {
                Button { client.toggle(row) } label: {
                    Image(systemName:selected ? "checkmark.circle.fill" : "circle").font(.title3)
                }.buttonStyle(.plain).frame(height:33)
            }
            Group {
                if first {
                    Button { client.panel = .profile(row.person) } label: {
                        Portrait(row:row,size:33)
                    }.buttonStyle(.plain).help(row["sender"].string).accessibilityLabel(row["sender"].string)
                } else { Color.clear }
            }.frame(width:33,height:33)
            VStack(alignment:.leading,spacing:3) {
                bubble(p.swatch(row.mine))
                if !row["reactions"].items.isEmpty && !row.deleted { ReactionChips(row:row) }
            }.frame(maxWidth:limit,alignment:.leading)
            if !row.deleted {
                Button { actions.toggle() } label: {
                    Image(systemName:"ellipsis").frame(width:26,height:28).background(.thinMaterial,in:Circle())
                }.buttonStyle(.plain).help("Действия").accessibilityLabel("Действия")
                    .opacity(hover || actions ? 1 : 0)
                    .popover(isPresented:$actions,arrowEdge:.trailing) { BubbleActions(row:row,popup:true,close:{ actions = false }) }
            }
            Spacer(minLength:0)
        }.frame(maxWidth:.infinity,alignment:.leading)
            .background((highlighted || selected) ? p.primary.opacity(0.19) : Color.clear,in:RoundedRectangle(cornerRadius:14))
            .onHover { hover = $0 }
    }
    private func bubble(_ surface:Pigment) -> some View {
        let reply = row["reply"], forwarded = row["forward"]
        let inline = MessageLayout.inlineStamp(row,in:client.current)
        return VStack(alignment:.leading,spacing:6) {
            if client.current.isGroup && first {
                let name = Text(verbatim:row["sender"].string).font(.system(size:11*client.zoom,weight:.bold)).lineLimit(1)
                if row.mine { name }
                else { Button { client.panel = .profile(row.person) } label: { name }.buttonStyle(.plain) }
            }
            if row.deleted {
                Text("Сообщение удалено").font(.callout.italic()).foregroundStyle(surface.secondaryText.color)
            } else {
                if forwarded.present {
                    Button {
                        if forwarded["chat_id"].int > 0 { client.enter(forwarded["chat_id"].int,message:forwarded.id) }
                    } label: {
                        Label(ui("От %@", forwarded["sender"].string),systemImage:"arrowshape.turn.up.right")
                            .font(.system(size:11*client.zoom,weight:.medium)).lineLimit(1)
                    }.buttonStyle(.plain).disabled(forwarded["chat_id"].int == 0)
                }
                if row["reply_to_id"].int > 0 {
                    let detail = MessageExcerpt(reply,fallback:ui("Сообщение удалено"))
                    let sender = reply["sender"].string.nilIfEmpty ?? ui("Ответ")
                    Button { client.jump(reply.id) } label: {
                        Quote(sender:sender,excerpt:detail.text,swatch:client.palette.quote(row.mine),
                              preview:detail,compact:MessageLayout.compactQuote(detail,in:client.current))
                    }.buttonStyle(.plain).disabled(!reply.present)
                        .help(Text(verbatim:sender))
                        .accessibilityHint(ui("Перейти к сообщению"))
                }
                if !row.attachments.isEmpty { MediaStrip(row:row,limit:min(420,limit-26)) }
                if row["media"].present { StickerMessage(media:row["media"]) }
                if !row["body"].string.isEmpty && !row["media"].present {
                    ChatText(source:row["body"].string,surface:surface,inlineStamp:inline ? row : nil)
                    if row["body"].string.contains("https://") { LinkCards(source:row["body"].string) }
                }
                if !row["transcript"].string.isEmpty {
                    Button("Расшифровка",systemImage:"text.alignleft") { client.panel = .transcript(row) }.buttonStyle(.plain).font(.caption)
                }
            }
            if !inline { Stamp(row:row).foregroundStyle(surface.secondaryText.color) }
        }.padding(.horizontal,12).padding(.vertical,8)
            .foregroundStyle(surface.ink)
            .background(surface.color,in:UnevenRoundedRectangle(topLeadingRadius:first ? 4 : 13,bottomLeadingRadius:13,bottomTrailingRadius:15,topTrailingRadius:15))
            .overlay(RoundedRectangle(cornerRadius:13).stroke(surface.ink.opacity(0.08)))
            .contentShape(Rectangle())
            .contextMenu { if !row.deleted { BubbleActions(row:row,popup:false,close:{}) } }
            .onTapGesture(count:2) { if !row.deleted && client.current.writable { client.reply(row) } }
            .accessibilityElement(children:.contain)
            .accessibilityLabel(row["sender"].string)
    }
}

private struct Stamp:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var body:some View {
        HStack(spacing:4) {
            if row["edited_at"].present { Text("изм.") }
            Text(row["created_at"].string.taktDate?.formatted(date:.omitted,time:.shortened) ?? "")
            if row.mine {
                let read = row["read_at"].present, delivered = row["delivered_at"].present
                Image(systemName:read ? "envelope.open" : delivered ? "envelope.fill" : "envelope")
                    .accessibilityLabel(read ? ui("Прочитано") : delivered ? ui("Доставлено") : ui("Отправлено"))
            }
        }.font(.system(size:max(10,10*client.zoom),weight:.medium).monospacedDigit())
    }
}

private struct ReactionChips:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    var body:some View {
        LazyVGrid(columns:[GridItem(.adaptive(minimum:51,maximum:70),spacing:4)],alignment:.leading,spacing:4) {
            ForEach(row["reactions"].items,id:\.emoji) { reaction in
                Button {
                    if client.current.canReact { client.react(row,emoji:reaction.emoji) }
                    else { client.panel = .reactions(row) }
                } label: {
                    HStack(spacing:4) {
                        Text(verbatim:reaction.emoji)
                        Text("\(reaction["count"].int)").font(.caption.weight(.medium))
                    }.padding(.horizontal,7).padding(.vertical,4)
                        .background(reaction["mine"].flag ? client.palette.primary.opacity(0.28) : client.palette.panel,in:Capsule())
                }.buttonStyle(.plain).help(reaction["users"].items.map(\.title).joined(separator:", "))
                    .accessibilityAddTraits(reaction["mine"].flag ? .isSelected : [])
                    .contextMenu { Button("Кто отреагировал") { client.panel = .reactions(row) } }
            }
        }.frame(width:CGFloat(min(5,row["reactions"].items.count))*60)
    }
}

extension Value {
    var emoji:String { self["emoji"].string }
}
@MainActor extension MacClient {
    func toggle(_ row:Value) {
        if !selectedMessages.insert(row.id).inserted { selectedMessages.remove(row.id) }
    }
    func deleteMessages(_ items:[Value]) {
        let token = selected, source = current, owner = account.id, epoch = generation
        guard source.canDeleteMessages(items) else { return }
        confirm(ui("Удалить сообщения?"),detail:ui("Для всех участников · %@", items.count),button:ui("Удалить")) { [weak self] in
            guard let self else { return }
            self.perform { [self] in
                for item in items {
                    guard owner == self.account.id, epoch == self.generation, self.current.sameAdmission(as:source),
                          self.current.canDeleteMessages([item]) else { return }
                    try await self.api.send("messages/\(item.id)",.delete,query:TaktAPI.scope(source.admission))
                    self.selectedMessages.remove(item.id)
                }
                if token == self.selected, let first = items.first { try await self.reloadVisible(first) }
                try await self.refresh()
            }
        }
    }
}

private struct BubbleActions:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    let popup:Bool
    let close:()->Void
    static let reactions = ["❤️","👍","😂","🔥","👎","🌚","🥰","👏","😮","😢","🙏","🎯","🙌","🤝","🗑️"]
    private var pinned:Bool { client.chat.pins.contains { $0.id == row.id } }
    @LocalState private var savedStatus:SavedMessageAction?
    var body:some View {
        if popup {
            VStack(alignment:.leading,spacing:5) {
                if client.current.canReact {
                    HStack(spacing:11) {
                        ForEach(Self.reactions.prefix(4),id:\.self) { emoji in
                            Button(emoji) { close(); client.react(row,emoji:emoji) }
                                .font(.system(size:19)).frame(width:41,height:37).background(.primary.opacity(0.08),in:RoundedRectangle(cornerRadius:9))
                        }
                    }.frame(maxWidth:.infinity)
                }
                controls
            }.padding(11).buttonStyle(.plain).frame(width:246)
        } else {
            if client.current.canReact {
                ControlGroup {
                    ForEach(Self.reactions.prefix(4),id:\.self) { emoji in Button(emoji) { client.react(row,emoji:emoji) } }
                }.controlGroupStyle(.compactMenu)
            }
            controls
        }
    }
    @ViewBuilder private var controls:some View {
        if client.current.canReact {
            Menu {
                ForEach(Self.reactions,id:\.self) { emoji in Button(emoji) { close(); client.react(row,emoji:emoji) } }
            } label: { Label("Добавить реакцию",systemImage:"face.smiling") }.menuStyle(.borderlessButton)
        }
        if !row["reactions"].items.isEmpty {
            action(ui("Кто отреагировал"),"person.2") { client.panel = .reactions(row) }
        }
        Divider()
        if client.current.writable {
            action(ui("Ответить"),"arrowshape.turn.up.left") { client.reply(row) }
            if !row["body"].string.isEmpty && !row.attachments.contains(where:{ $0["spoiler"].flag }) {
                action(ui("Выбрать цитату"),"text.quote") { client.panel = .quote(row) }
            }
        }
        action(ui("Копировать"),"doc.on.doc") { client.copy(Value.copiedMessageText([row])) }
        action(ui("Переслать"),"arrowshape.turn.up.right") { client.panel = .forward([row]) }
        if !client.current.isSaved && row.kind != "system" && client.savedID > 0 {
            let owner = client.account.id
            let choice = savedStatus?.matches(owner:owner,source:row.id) == true ? savedStatus : nil
            let removing = choice?.removes == true
            let label = choice == nil ? ui("Избранное") : removing ? ui("Убрать из избранного") : ui("В избранное")
            let pending = client.pending.items.contains { $0.chat == client.savedID && $0.forward == row.id }
            action(label,removing ? "star.fill" : "star") { client.saved(row,displayed:choice) }
                .disabled(pending || client.saving.contains(row.id))
                .task(id:row.id) {
                    savedStatus = nil
                    guard !pending, client.selected == row["chat_id"].int else { return }
                    let fresh = try? await client.api.savedAction(row.id,owner:owner)
                    guard !Task.isCancelled, client.account.id == owner else { return }
                    savedStatus = fresh
                }
        }
        if client.current.writable && row.mine && !row["media"].present { action(ui("Изменить"),"pencil") { client.panel = .edit(row) } }
        Divider()
        if client.current.writable {
            action(pinned ? ui("Открепить") : ui("Закрепить"),pinned ? "pin.slash" : "pin") {
                let next = !pinned, admission = client.current.admission
                client.perform {
                    _ = try await client.api.setPinned(row.id,on:next,admission:admission)
                    try await client.reloadVisible(row)
                }
            }
        }
        action(ui("Напомнить позже"),"clock") { client.panel = .later(row) }
        action(ui("Выбрать"),"checkmark.circle") { client.toggle(row) }
        if !row["body"].string.isEmpty { action(ui("Разобрать с ИИ"),"sparkles") { client.panel = .analysis([row]) } }
        if client.current.canDeleteMessages([row]) {
            action(ui("Удалить"),"trash",danger:true) { client.deleteMessages([row]) }
        } else if client.offersReport(for:row) {
            action(ui("Пожаловаться"),"flag",danger:true) { client.panel = .report(row) }
        }
    }
    private func action(_ label:String,_ icon:String,danger:Bool = false,operation:@escaping ()->Void) -> some View {
        Button(role:danger ? .destructive : nil) {
            close()
            operation()
        } label: {
            Label(label,systemImage:icon).frame(maxWidth:.infinity,alignment:.leading)
                .padding(.horizontal,popup ? 5 : 0).frame(minHeight:popup ? 25 : 0).contentShape(Rectangle())
        }
    }
}

struct SelectionBar:View {
    @EnvironmentObject var client:MacClient
    var body:some View {
        let items = client.chat.messages.filter { client.selectedMessages.contains($0.id) && !$0.deleted }
        HStack {
            Text(ui("Выбрано · %@", items.count)).bold()
            Spacer()
            Group {
                Glyph("doc.on.doc",ui("Копировать")) { client.copy(Value.copiedMessageText(items)) }
                Glyph("arrowshape.turn.up.right",ui("Переслать")) { client.panel = .forward(items) }
                Glyph("sparkles",ui("Разобрать с ИИ")) { client.panel = .analysis(items) }
                if client.current.canDeleteMessages(items) { Glyph("trash",ui("Удалить")) { client.deleteMessages(items) } }
            }.disabled(items.isEmpty)
            Glyph("xmark",ui("Снять выделение")) { client.selectedMessages = [] }
        }.padding(12).background(client.palette.panel)
    }
}
