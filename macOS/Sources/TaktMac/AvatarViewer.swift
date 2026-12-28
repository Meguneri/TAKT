import AppKit
import SwiftUI
import TaktCore

struct ProfilePortrait:View {
    @EnvironmentObject var client:MacClient
    let row:Value
    let size:CGFloat
    var online = false
    @LocalState private var selected:AvatarRequest?
    private var request:AvatarRequest? {
        AvatarRequest(row,owner:client.account.id,generation:client.generation)
    }
    var body:some View {
        let portrait = Portrait(row:row,size:size,online:online)
        Group {
            if let request {
                Button { selected = request } label: { portrait.contentShape(Circle()) }
                    .buttonStyle(.plain).help("Открыть фотографию профиля")
                    .accessibilityLabel("Открыть фотографию профиля")
            } else { portrait }
        }.sheet(item:$selected) { source in
            AvatarViewer(source:source,title:row.title,username:row["username"].string)
                .environmentObject(client)
        }.onChange(of:request) { _,_ in selected = nil }
    }
}

private struct AvatarViewer:View {
    @EnvironmentObject var client:MacClient
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduced
    let source:AvatarRequest
    let title:String
    let username:String
    @LocalState private var photo:ProfilePicture?
    @LocalState private var problem = ""
    @LocalState private var retry = 0
    @LocalState private var zoom:CGFloat = 1
    @LocalState private var turns = 0
    private var current:Bool {
        client.currentRecipient && source.owner == client.account.id && source.generation == client.generation
    }
    var body:some View {
        VStack(spacing:12) {
            HStack(spacing:4) {
                Text(verbatim:title.nilIfEmpty ?? ui("Фотография профиля")).font(.headline).lineLimit(1)
                Spacer()
                if let photo, current {
                    Glyph("minus.magnifyingglass",ui("Уменьшить")) { zoom = max(1,zoom - 0.5) }.disabled(zoom <= 1)
                    Glyph("plus.magnifyingglass",ui("Увеличить")) { zoom = min(5,zoom + 0.5) }.disabled(zoom >= 5)
                    Glyph("rotate.right",ui("Повернуть")) { turns = (turns + 1) % 4 }
                    Glyph("doc.on.doc",ui("Копировать фото")) {
                        guard current else { return }
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.writeObjects([photo.image])
                    }
                    Glyph("square.and.arrow.down",ui("Сохранить как…")) {
                        guard current else { return }
                        let name = username.filter { $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }
                        client.exportFile(name:(name.nilIfEmpty ?? "profile") + "-avatar." + photo.suffix,data:photo.original)
                    }
                }
                Glyph("xmark",ui("Закрыть")) { dismiss() }.keyboardShortcut(.cancelAction)
            }
            Group {
                if let photo, current {
                    GeometryReader { bounds in
                        let width = bounds.size.width * zoom, height = bounds.size.height * zoom
                        let sideways = !turns.isMultiple(of:2)
                        ScrollView([.horizontal,.vertical]) {
                            Group {
                                if photo.animated {
                                    AnimatedImage(image:photo.image,motion:client.active && !reduced && !client.settings.reduceMotion)
                                } else {
                                    Image(nsImage:photo.image).resizable().scaledToFit()
                                }
                            }
                            .frame(width:sideways ? height : width,height:sideways ? width : height)
                            .rotationEffect(.degrees(Double(turns * 90))).frame(width:width,height:height)
                            .onTapGesture(count:2) { zoom = zoom == 1 ? 2 : 1 }
                        }.defaultScrollAnchor(.center)
                    }
                } else if !problem.isEmpty {
                    VStack { Text(verbatim:problem); Button("Повторить") { retry += 1 } }
                } else { ProgressView() }
            }.frame(maxWidth:.infinity,maxHeight:.infinity)
        }.padding(16).frame(minWidth:420,idealWidth:560,maxWidth:.infinity,minHeight:340,idealHeight:540,maxHeight:.infinity)
            .onChange(of:current) { _,valid in if !valid { dismiss() } }
            .task(id:retry) {
                guard current else { dismiss(); return }
                problem = ""
                do {
                    let result = try await client.media.fullPortrait(source)
                    guard !Task.isCancelled, current else { return }
                    photo = result
                } catch {
                    if !Task.isCancelled && current { problem = error.localizedDescription }
                }
            }
    }
}
