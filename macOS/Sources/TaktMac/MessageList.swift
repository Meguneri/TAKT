import SwiftUI
import TaktCore

private struct Positions:PreferenceKey {
    static var defaultValue:MessageViewport { MessageViewport() }
    static func reduce(value:inout MessageViewport,nextValue:()->MessageViewport) { value.merge(nextValue()) }
}

private struct Bounds:View {
    let id:Int
    let height:CGFloat
    var prependingTo:Int? = nil
    var body:some View {
        GeometryReader { box in
            let rect = box.frame(in:.named("takt-history"))
            Color.clear.preference(key:Positions.self,value:MessageViewport(id:id,top:rect.minY,bottom:rect.maxY,
                height:height,prependingTo:prependingTo))
        }
    }
}

// Only sample while fetching an older page. Scrolling in the meantime should
// update the reference without invalidating the entire list for each pixel.
private final class PageMemory {
    var head:Int?
    var marker:MessageViewport.PageMarker?
}

struct MessageList:View {
    @EnvironmentObject var client:MacClient
    let window:CGSize
    @LocalState private var highlight = 0
    @LocalState private var visible = Set<Int>()
    @LocalState private var hasLocation = false
    @LocalState private var mounted = false
    @LocalState private var latestVisible = 0
    @LocalState private var fetching = false
    @LocalState private var pageMemory = PageMemory()
    @LocalState private var showProgress = false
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
            let gutter:CGFloat = marks.isEmpty ? 0 : 52
            ScrollViewReader { proxy in
                ZStack(alignment:.trailing) {
                    ScrollView {
                        LazyVStack(alignment:.leading,spacing:4) {
                            if let token = client.chat.older { older(token,proxy) }
                            // Lazy rows may render after a refresh or a chat switch.
                            // Indices and neighbours must come from the same snapshot.
                            let timeline = client.chat
                            let head = fetching && pageMemory.head == timeline.messages.first?.id ? pageMemory.head : nil
                            ForEach(TimelineRows(timeline.messages),id:\.element.id) { index,row in
                                entry(row,index,in:timeline,width:area.size.width-gutter)
                                    .background(Bounds(id:row.id,height:area.size.height,prependingTo:head))
                            }
                            if let token = client.chat.newer { more(token,proxy) }
                            if timeline.newer == nil {
                                let queue = pending
                                ForEach(Array(queue.enumerated()),id:\.element.id) { index,item in
                                    WaitingBubble(item:item,first:MessageLayout.pendingPortrait(item,
                                        previous:index > 0 ? queue[index-1] : nil,last:timeline.messages.last))
                                }
                            }
                            Color.clear.frame(height:1).id(-1).background(Bounds(id:-1,height:area.size.height))
                        }.padding(.leading,area.size.width > 800 ? 31 : 18).padding(.trailing,30+gutter).padding(.vertical,14)
                            .frame(maxWidth:.infinity,minHeight:area.size.height,alignment:.bottomLeading)
                    }.coordinateSpace(name:"takt-history").defaultScrollAnchor(.bottom)
                        .onPreferenceChange(Positions.self) { viewport in
                            if fetching, let head = pageMemory.head, head == client.chat.messages.first?.id {
                                pageMemory.marker = viewport.marker
                            }
                            let current = viewport.visible
                            if current != visible { visible = current }
                            let newest = viewport.through
                            if newest != latestVisible { latestVisible = newest; scheduleRead() }
                            if hasLocation && !fetching && client.scrollTarget == nil {
                                let tail = viewport.nearTail && client.chat.newer == nil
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
                    if client.currentRecipient, pending.isEmpty, let summary = client.openingPreview {
                        Text(verbatim:summary).font(.takt(size:15)).lineLimit(2)
                            .foregroundStyle(client.palette.ink).padding(.horizontal,13).padding(.vertical,8)
                            .background(client.palette.panel,in:RoundedRectangle(cornerRadius:15))
                            .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.bottomLeading)
                            .padding(18).allowsHitTesting(false)
                    }
                    if client.chat.messages.isEmpty && !client.loading && pending.isEmpty {
                        Text(client.phase == .offline ? ui("Нет сохранённых сообщений") : ui("Здесь начнётся ваша переписка"))
                            .font(.callout).padding(.horizontal,16).padding(.vertical,9)
                            .background(.regularMaterial,in:Capsule()).frame(maxWidth:.infinity).allowsHitTesting(false)
                    }
                    if showProgress && (client.loading || fetching) {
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
                .onAppear { mounted = true; settle(proxy) }
                .task(id:client.loading || fetching) {
                    showProgress = false
                    if client.loading || fetching {
                        do { try await Task.sleep(for:.milliseconds(220)) } catch { return }
                        if !Task.isCancelled && (client.loading || fetching) { showProgress = true }
                    }
                }
                .onChange(of:client.loading) { _,loading in if !loading { settle(proxy) } }
                .onChange(of:client.scrollTarget) { _,target in if target != nil { settle(proxy) } }
                .onChange(of:last) { _,_ in
                    guard !fetching && !client.loading else { return }
                    if client.scrollTarget != nil || client.atTail { settle(proxy) }
                }
                .onChange(of:pending.map(\.id)) { previous,next in
                    if MessageViewport.followQueue(from:previous,to:next,busy:client.loading || fetching,
                                                   target:client.scrollTarget,newer:client.chat.newer) {
                        land(proxy,id:-1)
                    }
                }
                .onChange(of:client.active) { _,_ in scheduleRead() }
                .onChange(of:client.panel?.id) { _,_ in scheduleRead() }
                .onDisappear { mounted = false; delayedRead?.cancel(); seek?.cancel(); fade?.cancel() }
            }
        }
    }
    @ViewBuilder private func entry(_ row:Value,_ index:Int,in timeline:Conversation,width:CGFloat) -> some View {
        let layout = MessageLayout(row:row,previous:timeline.previous(at:index))
        VStack(alignment:.leading,spacing:5) {
            if layout.startsDay, let date = layout.date {
                let calendar = Calendar.current
                let label = calendar.isDateInToday(date) ? ui("Сегодня") : (calendar.isDateInYesterday(date)
                    ? ui("Вчера") : date.formatted(.dateTime.day().month(.wide).year()))
                Text(verbatim:label).font(.takt(size:11.5,weight:.semibold))
                    .padding(.horizontal,13).padding(.vertical,4).background(client.palette.panel.opacity(0.68),in:Capsule())
                    .overlay(Capsule().stroke(client.palette.outline))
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
        guard mounted, !fetching, !client.loading, client.scrollTarget == nil else { return }
        if case .before = position { pageMemory.head = client.chat.messages.first?.id }
        fetching = true
        let first = visible.min(), room = client.current, session = client.generation
        client.perform {
            @MainActor func currentPage() -> Bool {
                mounted && !Task.isCancelled && !client.loading && client.generation == session &&
                    client.selected == room.id && room.sameAdmission(as:client.current)
            }
            var anchor:Int?
            defer {
                let marker = pageMemory.marker
                pageMemory.head = nil
                pageMemory.marker = nil
                fetching = false
                // A new target can arrive even if the page request failed.
                if currentPage() {
                    switch MessageViewport.PageLanding(previousTop:anchor,visible:visible,target:client.scrollTarget) {
                    case .requested: settle(proxy)
                    case .anchor:
                        // If only clipped rows were visible, leave SwiftUI's
                        // own scroll preservation in place.
                        if let marker, visible.contains(marker.row) {
                            proxy.scrollTo(marker.row,anchor:UnitPoint(x:0.5,y:marker.y))
                        }
                    case .keep: break
                    }
                }
            }
            guard currentPage(), client.scrollTarget == nil else { return }
            try await client.loadPage(at:position)
            if let head = pageMemory.head, head != client.chat.messages.first?.id { anchor = first }
            await Task.yield()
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
        let selected = client.selected, session = client.generation, target = client.scrollTarget
        seek = Task { @MainActor in
            @MainActor func currentSeek() -> Bool {
                mounted && !Task.isCancelled && client.generation == session && client.selected == selected &&
                    client.scrollTarget == target && !client.loading
            }
            await Task.yield()
            guard currentSeek() else { return }
            proxy.scrollTo(id,anchor:id == -1 ? .bottom : .center)
            try? await Task.sleep(for:.milliseconds(70))
            guard currentSeek() else { return }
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
                Text(point.date,style:.time).font(.takt(size:11).monospacedDigit())
                    .foregroundStyle(client.palette.ink).lineLimit(1).minimumScaleFactor(0.85)
            }
            Capsule().fill(color).opacity(opacity).frame(width:point.length*0.8,height:4)
        }.padding(.horizontal,4).frame(width:86,height:step,alignment:.trailing)
            .background(active ? client.palette.panel : Color.clear,in:RoundedRectangle(cornerRadius:7))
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
                if first { Portrait(row:client.account,size:33,message:true) }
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
