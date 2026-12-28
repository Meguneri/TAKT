import SwiftUI
import TaktCore

private struct Positions:PreferenceKey {
    static var defaultValue:[Int:CGRect] { [:] }
    static func reduce(value:inout [Int:CGRect],nextValue:()->[Int:CGRect]) { value.merge(nextValue()) { _,last in last } }
}

private struct Bounds:View {
    let id:Int
    var body:some View {
        GeometryReader { box in
            Color.clear.preference(key:Positions.self,value:[id:box.frame(in:.named("takt-history"))])
        }
    }
}

struct MessageList:View {
    @EnvironmentObject var client:MacClient
    let window:CGSize
    @LocalState private var highlight = 0
    @LocalState private var visible = Set<Int>()
    @LocalState private var hasLocation = false
    @LocalState private var latestVisible = 0
    @LocalState private var fetching = false
    @LocalState private var delayedRead:Task<Void,Never>?
    @LocalState private var fade:Task<Void,Never>?
    @LocalState private var seek:Task<Void,Never>?
    @LocalState private var autoBefore = 0
    @LocalState private var autoAfter = 0
    private var last:Int { client.chat.messages.last?.id ?? 0 }
    private var pending:[Outgoing] { client.pending.items.filter { $0.owner == client.account.id && $0.visible(in:client.current) } }

    var body:some View {
        GeometryReader { area in
            let wide = MessageLayout.showsTimeMarks(window:window,conversationWidth:area.size.width)
            let marks = wide ? MessageLayout.timeMarks(client.chat.messages,in:client.current,height:area.size.height) : []
            let gutter:CGFloat = marks.isEmpty ? 0 : 88
            ScrollViewReader { proxy in
                ZStack(alignment:.trailing) {
                    ScrollView {
                        LazyVStack(alignment:.leading,spacing:4) {
                            if let token = client.chat.older { older(token,proxy) }
                            // Lazy rows may render after a refresh or a chat switch.
                            // Indices and neighbours must come from the same snapshot.
                            let timeline = client.chat
                            ForEach(Array(timeline.messages.enumerated()),id:\.element.id) { index,row in
                                entry(row,index,in:timeline,width:area.size.width-gutter).id(row.id).background(Bounds(id:row.id))
                            }
                            if let token = client.chat.newer { more(token,proxy) }
                            if timeline.newer == nil {
                                let queue = pending
                                ForEach(Array(queue.enumerated()),id:\.element.id) { index,item in
                                    WaitingBubble(item:item,first:MessageLayout.pendingPortrait(item,
                                        previous:index > 0 ? queue[index-1] : nil,last:timeline.messages.last))
                                }
                            }
                            Color.clear.frame(height:1).id(-1).background(Bounds(id:-1))
                        }.padding(.leading,17).padding(.trailing,38+gutter).padding(.vertical,14)
                            .frame(maxWidth:.infinity,minHeight:area.size.height,alignment:.bottomLeading)
                    }.coordinateSpace(name:"takt-history").defaultScrollAnchor(.bottom)
                        .onPreferenceChange(Positions.self) { rects in
                            let height = area.size.height
                            let within = rects.filter { $0.key > 0 && $0.value.maxY >= 8 && $0.value.minY < height-8 }
                            let current = Set(within.keys)
                            if current != visible { visible = current }
                            let newest = within.filter { $0.value.maxY <= height+2 }.keys.max() ?? 0
                            if newest != latestVisible { latestVisible = newest; scheduleRead() }
                            if hasLocation && !fetching && client.scrollTarget == nil {
                                let near = rects[-1].map { $0.minY < height+38 } ?? false
                                let tail = near && client.chat.newer == nil
                                if client.atTail != tail { client.atTail = tail }
                                if let top = client.chat.messages.first?.id, current.contains(top),
                                   let before = client.chat.older, !tail, before != autoBefore {
                                    autoBefore = before
                                    load(.before(before),proxy:proxy)
                                } else if let after = client.chat.newer, current.contains(last), after != autoAfter {
                                    autoAfter = after
                                    load(.after(after),proxy:proxy)
                                }
                            }
                        }
                    if client.chat.messages.isEmpty && !client.loading && pending.isEmpty {
                        Text(client.phase == .offline ? ui("Нет сохранённых сообщений") : ui("Здесь начнётся ваша переписка"))
                            .font(.callout).padding(.horizontal,16).padding(.vertical,9)
                            .background(.regularMaterial,in:Capsule()).frame(maxWidth:.infinity).allowsHitTesting(false)
                    }
                    if client.loading || fetching {
                        ProgressView().controlSize(.small).padding(8).background(.regularMaterial,in:Circle())
                            .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.top).padding(10)
                    }
                    if !marks.isEmpty {
                        TimeMarks(points:marks,visible:visible,height:area.size.height).padding(.trailing,9)
                    }
                    if !client.atTail || client.chat.newer != nil {
                        Button {
                            if client.chat.newer != nil { client.enter(client.selected) }
                            else { land(proxy,id:-1) }
                        } label: {
                            Image(systemName:"arrow.down").frame(width:36,height:36).background(.regularMaterial,in:Circle())
                        }.buttonStyle(.plain).help("К последнему сообщению").padding(18)
                            .frame(maxHeight:.infinity,alignment:.bottom)
                    }
                }
                .onAppear { settle(proxy) }
                .onChange(of:client.loading) { _,loading in if !loading { settle(proxy) } }
                .onChange(of:client.scrollTarget) { _,target in if target != nil { settle(proxy) } }
                .onChange(of:last) { _,_ in
                    guard !fetching && !client.loading else { return }
                    if client.scrollTarget != nil || client.atTail { settle(proxy) }
                }
                .onChange(of:pending.map(\.id)) { _,next in if !next.isEmpty && client.chat.newer == nil { land(proxy,id:-1) } }
                .onChange(of:client.active) { _,_ in scheduleRead() }
                .onChange(of:client.panel?.id) { _,_ in scheduleRead() }
                .onDisappear { delayedRead?.cancel(); seek?.cancel(); fade?.cancel() }
            }
        }
    }
    @ViewBuilder private func entry(_ row:Value,_ index:Int,in timeline:Conversation,width:CGFloat) -> some View {
        let layout = MessageLayout(row:row,previous:timeline.previous(at:index))
        VStack(alignment:.leading,spacing:5) {
            if layout.startsDay, let date = layout.date {
                Text(date.formatted(.dateTime.day().month(.wide).year())).font(.caption.weight(.medium))
                    .padding(.horizontal,13).padding(.vertical,5).background(.thinMaterial,in:Capsule())
                    .frame(maxWidth:.infinity).padding(.vertical,9)
            }
            if row.kind == "system" {
                Text(verbatim:row.synopsis).font(.callout).padding(9).background(.thinMaterial,in:Capsule())
                    .frame(maxWidth:.infinity).padding(.vertical,5)
            } else {
                MessageRow(row:row,first:layout.showsPortrait,limit:min(740,max(242,width*0.76-28)),highlighted:highlight == row.id)
                    .padding(.top,layout.showsPortrait ? 6 : 0)
            }
        }
    }
    private func older(_ token:Int,_ proxy:ScrollViewProxy) -> some View {
        Button("Раньше") { load(.before(token),proxy:proxy) }.buttonStyle(.bordered)
            .disabled(fetching).frame(maxWidth:.infinity)
    }
    private func more(_ token:Int,_ proxy:ScrollViewProxy) -> some View {
        Button("Дальше") { load(.after(token),proxy:proxy) }.buttonStyle(.bordered)
            .disabled(fetching).frame(maxWidth:.infinity)
    }
    private func scheduleRead() {
        delayedRead?.cancel()
        let target = latestVisible, channel = client.selected
        guard target > 0, hasLocation && client.active && client.panel == nil else { return }
        delayedRead = Task { @MainActor in
            try? await Task.sleep(for:.milliseconds(350))
            guard !Task.isCancelled, client.selected == channel, client.panel == nil, visible.contains(target) else { return }
            await client.readVisible(through:target)
        }
    }
    private func load(_ position:HistoryPosition,proxy:ScrollViewProxy) {
        guard !fetching, !client.loading else { return }
        fetching = true
        let first = visible.min(), selected = client.selected
        client.perform {
            defer { fetching = false }
            try await client.loadPage(at:position)
            if case .before = position, let first, client.selected == selected {
                await Task.yield()
                proxy.scrollTo(first,anchor:.top)
            }
        }
    }
    private func settle(_ proxy:ScrollViewProxy) {
        guard !client.loading && !fetching else { return }
        let id = client.scrollTarget ?? -1
        if id == -1 && !client.atTail && hasLocation { return }
        if id > 0 && !client.chat.messages.contains(where:{ $0.id == id }) {
            client.scrollTarget = nil
            hasLocation = true
            client.show(ui("Сообщение недоступно"))
            return
        }
        land(proxy,id:id)
    }
    private func land(_ proxy:ScrollViewProxy,id:Int) {
        seek?.cancel()
        seek = Task { @MainActor in
            await Task.yield()
            if Task.isCancelled { return }
            proxy.scrollTo(id,anchor:id == -1 ? .bottom : .center)
            try? await Task.sleep(for:.milliseconds(70))
            if Task.isCancelled { return }
            if id == -1 { proxy.scrollTo(-1,anchor:.bottom) }
            else if !visible.contains(id) { proxy.scrollTo(id,anchor:.center) }
            hasLocation = true
            client.atTail = id == -1 && client.chat.newer == nil
            client.scrollTarget = nil
            scheduleRead()
            if id > 0 {
                highlight = id
                fade?.cancel()
                fade = Task { @MainActor in
                    try? await Task.sleep(for:.seconds(2))
                    if !Task.isCancelled { highlight = 0 }
                }
            }
        }
    }
}

private struct TimeMarks:View {
    @EnvironmentObject var client:MacClient
    let points:[MessageLayout.TimeMark]
    let visible:Set<Int>
    let height:CGFloat
    @LocalState private var hover = 0
    @FocusState private var focused:Int?
    var body:some View {
        let session = client.generation, source = client.current
        let step:CGFloat = min(26,(height-108)/CGFloat(max(1,points.count)))
        VStack(alignment:.trailing,spacing:0) {
            ForEach(points) { point in
                markButton(point,step:step,session:session,source:source)
            }
        }.accessibilityElement(children:.contain).accessibilityLabel("Переход по времени")
    }

    private func markButton(_ point:MessageLayout.TimeMark,step:CGFloat,session:Int,source:Value) -> some View {
        let label = ui("Перейти к %@",point.date.formatted(date:.abbreviated,time:.shortened))
        return Button {
            guard session == client.generation, source.sameAdmission(as:client.current),
                  client.selected == source.id, client.chat.chatID == source.id,
                  client.chat.messages.contains(where:{ $0.id == point.id && !$0.deleted }) else { return }
            client.jump(point.id)
        } label: {
            markLabel(point,step:step)
        }.buttonStyle(.plain).help(label).accessibilityLabel(label)
            .focused($focused,equals:point.id)
            .onHover { inside in updateHover(point.id,inside:inside) }
    }

    private func markLabel(_ point:MessageLayout.TimeMark,step:CGFloat) -> some View {
        let active = hover == point.id || focused == point.id
        let showTime = active || point.id == points.first?.id || point.id == points.last?.id
        let color:Color = point.mine ? client.palette.primary : client.palette.ink
        let opacity:Double = active || visible.contains(point.id) ? 1 : 0.68
        return HStack(spacing:7) {
            if showTime {
                Text(point.date,style:.time).font(.system(size:11).monospacedDigit())
                    .foregroundStyle(client.palette.ink).lineLimit(1).minimumScaleFactor(0.85)
            }
            Capsule().fill(color).opacity(opacity).frame(width:point.length,height:4)
        }.padding(.horizontal,4).frame(width:108,height:step,alignment:.trailing)
            .background(showTime ? client.palette.panel : Color.clear,in:RoundedRectangle(cornerRadius:7))
            .contentShape(Rectangle())
    }

    private func updateHover(_ id:Int,inside:Bool) {
        if inside { hover = id }
        else if hover == id { hover = 0 }
    }
}

private struct WaitingBubble:View {
    @EnvironmentObject var client:MacClient
    let item:Outgoing
    let first:Bool
    var body:some View {
        HStack(alignment:.top,spacing:9) {
            Group {
                if first { Portrait(row:client.account,size:33) }
                else { Color.clear }
            }.frame(width:33,height:33).accessibilityHidden(true)
            VStack(alignment:.leading,spacing:5) {
                if client.current.isGroup && first {
                    Text(verbatim:client.account.title).font(.system(size:11*client.zoom,weight:.bold)).lineLimit(1)
                }
                if !item.draft.body.isEmpty { Text(verbatim:RichText.preview(item.draft.body)) }
                if !item.uploads.isEmpty { Text(verbatim:item.uploads.map(\.name).joined(separator:", ")).lineLimit(2) }
                if item.forward > 0 { Text("Пересланное сообщение") }
                if item.media.present { Text(verbatim:item.media.title.nilIfEmpty ?? ui("Стикер")) }
                HStack {
                    if client.sending.contains(item.id) {
                        Image(systemName:"clock")
                        if let value = client.transfer[item.id] { Text("\(value)%").monospacedDigit() }
                        else { Text("Отправка") }
                    } else {
                        Text(item.error ?? ui("В очереди")).lineLimit(2)
                        Button("Повторить") { client.retryPending(item.id) }
                        Button("Отменить") {
                            client.confirm(ui("Убрать из очереди?"),detail:ui("Отправленное ранее сообщение может уже быть доставлено."),button:ui("Убрать")) {
                                client.perform { try await client.removePending(id:item.id) }
                            }
                        }
                    }
                }.font(.caption)
            }.font(.system(size:14*client.zoom)).padding(10).background(.regularMaterial,in:RoundedRectangle(cornerRadius:13))
        }
    }
}
