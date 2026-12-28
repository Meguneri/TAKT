import SwiftUI
import TaktCore
import ImageIO
import UniformTypeIdentifiers

private struct ProfilePhoto:Identifiable {
    let id = UUID()
    let image: CGImage
    let animation: Data?

    init(_ url: URL) throws {
        let scope = url.startAccessingSecurityScopedResource()
        defer { if scope { url.stopAccessingSecurityScopedResource() } }
        guard (try url.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0) <= 4*1024*1024 else {
            throw ServiceError(ui("Файл больше 4 МБ"))
        }
        let bytes = try Data(contentsOf:url,options:.mappedIfSafe)
        guard bytes.count <= 4*1024*1024,
              let source = CGImageSourceCreateWithData(bytes as CFData,nil),
              let kind = CGImageSourceGetType(source) as String?,
              [UTType.png,.jpeg,.gif,.webP].contains(where:{ $0.identifier == kind }),
              let p = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let w = p[kCGImagePropertyPixelWidth] as? Int, let h = p[kCGImagePropertyPixelHeight] as? Int,
              (1...12288).contains(w), (1...12288).contains(h), w*h <= 32_000_000 else {
            throw ServiceError(ui("Выберите JPG, PNG, WebP или GIF до 4 МБ"))
        }
        let gif = kind == UTType.gif.identifier
        let options:[CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
            kCGImageSourceCreateThumbnailWithTransform:true,kCGImageSourceThumbnailMaxPixelSize:2048]
        let decoded = gif ? CGImageSourceCreateImageAtIndex(source,0,nil)
            : CGImageSourceCreateThumbnailAtIndex(source,0,options as CFDictionary)
        guard let decoded else { throw ServiceError(ui("Не удалось прочитать фотографию")) }
        image = decoded
        animation = gif ? bytes : nil
    }

    func crop(x:Double,y:Double,zoom:Double) -> CGRect {
        let side = max(1,(Double(min(image.width,image.height))/zoom).rounded(.down))
        return CGRect(x:((Double(image.width)-side)*x).rounded(),
                      y:((Double(image.height)-side)*y).rounded(),width:side,height:side)
    }
    func multipart(_ rect:CGRect) throws -> (Value,Upload) {
        if let animation {
            return (["crop_x":.integer(Int(rect.minX)), "crop_y":.integer(Int(rect.minY)), "crop_size":.integer(Int(rect.width))],
                    Upload(name:"avatar.gif",mime:"image/gif",data:animation))
        }
        let side = min(768,Int(rect.width))
        guard let crop = image.cropping(to:rect),
              let surface = CGContext(data:nil,width:side,height:side,bitsPerComponent:8,bytesPerRow:0,
                space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw ServiceError(ui("Не удалось кадрировать фотографию"))
        }
        surface.interpolationQuality = .high
        surface.draw(crop,in:CGRect(x:0,y:0,width:side,height:side))
        guard let output = surface.makeImage(),
              let data = NSBitmapImageRep(cgImage:output).representation(using:.png,properties:[:]) else {
            throw ServiceError(ui("Не удалось подготовить фотографию"))
        }
        return ([:], Upload(name:"avatar.png",mime:"image/png",data:data))
    }
}

private struct CropPhoto:View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject var client:MacClient
    let photo:ProfilePhoto
    @LocalState private var x = 0.5
    @LocalState private var y = 0.5
    @LocalState private var zoom = 1.0
    @LocalState private var working = false
    @LocalState private var problem = ""
    var body:some View {
        let rect = photo.crop(x:x,y:y,zoom:zoom)
        VStack(spacing:14) {
            Text("Фотография профиля").font(.title2)
            if let preview = photo.image.cropping(to:rect) {
                Image(decorative:preview,scale:1).resizable().frame(width:204,height:204).clipShape(Circle())
            }
            if photo.animation != nil { Text("Анимация GIF сохранится").font(.caption) }
            Grid(alignment:.leading) {
                GridRow { Text("Масштаб"); Slider(value:$zoom,in:1...4) }
                GridRow { Text("По горизонтали"); Slider(value:$x).disabled(Int(rect.width)==photo.image.width) }
                GridRow { Text("По вертикали"); Slider(value:$y).disabled(Int(rect.height)==photo.image.height) }
            }
            if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            HStack {
                Button("Отмена") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Сохранить") {
                    working = true
                    Task {
                        defer { working = false }
                        do {
                            let (fields,file) = try photo.multipart(rect)
                            try await client.api.send("profile/avatar",.put,fields,files:[file])
                            try await client.refresh()
                            dismiss()
                        } catch { problem = error.localizedDescription }
                    }
                }.keyboardShortcut(.defaultAction)
            }.disabled(working)
        }.padding(24).frame(width:400).interactiveDismissDisabled(working)
    }
}

struct ProfileSettings:View {
    @EnvironmentObject var app:AppState
    @EnvironmentObject var client:MacClient
    @LocalState private var name = ""
    @LocalState private var bio = ""
    @LocalState private var photo:ProfilePhoto?
    @LocalState private var busy = false
    var body:some View {
        HStack(spacing:16) {
            ProfilePortrait(row:client.account,size:78)
            VStack(alignment:.leading,spacing:8) {
                Text("@"+client.account["username"].string).font(.headline).textSelection(.enabled)
                HStack {
                    Button("Выбрать фото") {
                        let picker = NSOpenPanel()
                        picker.allowedContentTypes = [.jpeg,.png,.gif,.webP]
                        if picker.runModal() == .OK, let url = picker.url {
                            do { photo = try ProfilePhoto(url) } catch { client.handle(error) }
                        }
                    }
                    if client.account["avatar"].string.hasPrefix("/api/users/") {
                        Button("Убрать",role:.destructive) {
                            client.confirm(ui("Убрать фото?"),detail:ui("Вместо него будет отображаться буква имени."),button:ui("Убрать")) {
                                client.perform {
                                    try await client.api.send("profile/avatar",.delete)
                                    try await client.refresh()
                                }
                            }
                        }
                    }
                }
            }
        }
        Grid(alignment:.leading,verticalSpacing:10) {
            GridRow { Text("Имя"); TextField("От 2 до 60 символов",text:$name) }
            GridRow { Text("О себе"); TextField("Коротко о себе",text:$bio,axis:.vertical).lineLimit(2...5) }
        }.textFieldStyle(.roundedBorder)
        HStack {
            Text("\(bio.unicodeScalars.count) / 160").font(.caption).foregroundStyle(.secondary)
            Spacer()
            Button("Сохранить изменения") {
                busy = true
                client.perform {
                    defer { busy = false }
                    try await client.api.send("profile",.patch,["display_name":.text(name.trimmed),"bio":.text(bio.trimmed)])
                    try await client.refresh()
                    client.show(ui("Профиль обновлён"))
                }
            }.disabled(busy || !(2...60).contains(name.trimmed.unicodeScalars.count) || bio.unicodeScalars.count > 160)
        }.onAppear { name = client.account.title; bio = client.account["bio"].string }
        Divider()
        if client.deliveryWriteFailed { DeliveryRecovery() }
        SettingAction(ui("Сменить аккаунт"),"person.2") { Task { await app.requestSwitch() } }.disabled(client.call.busy)
        SettingAction(ui("Выйти"),"rectangle.portrait.and.arrow.right") { app.signOut() }.disabled(client.call.busy)
            .sheet(item:$photo) { CropPhoto(photo:$0).environmentObject(client) }
    }
}

struct SessionSettings: View {
    @EnvironmentObject var client:MacClient
    @LocalState private var sessions:[Value] = []
    @LocalState private var canRevoke = false
    @LocalState private var loaded = false
    @LocalState private var working = false
    var body:some View {
        HStack {
            Text("Активные сеансы").font(.headline)
            Spacer()
            Button("Обновить") { Task { await load() } }
        }
        if !loaded { ProgressView().controlSize(.small) }
        ForEach(sessions.indices,id:\.self) { pos in
            let row = sessions[pos]
            let current = row["current"].flag
            let sid = row["id"].string
            HStack {
                Image(systemName:current ? "desktopcomputer" : "person.crop.circle").frame(width:26)
                VStack(alignment:.leading) {
                    Text(verbatim:row["label"].string)
                    if current { Text("Этот Mac").font(.caption.bold()).foregroundStyle(client.palette.primary) }
                    if let date = row["last_seen"].string.taktDate {
                        Text(date.formatted(date:.abbreviated,time:.shortened)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if !current && canRevoke && !sid.isEmpty && sid != "others" {
                    Button("Завершить",role:.destructive) {
                        client.confirm(ui("Завершить сеанс?"),detail:row["label"].string,button:ui("Завершить")) { revoke(sid) }
                    }.disabled(working)
                }
            }
            Divider()
        }
        if canRevoke && sessions.contains(where:{ !$0["current"].flag }) {
            Button("Завершить остальные сеансы",role:.destructive) {
                client.confirm(ui("Выйти на других устройствах?"),detail:ui("Текущий сеанс останется открытым."),button:ui("Выйти")) {
                    revoke("others")
                }
            }.disabled(working)
        } else if !canRevoke && loaded {
            Text("Для управления другими сеансами подтвердите вход на этом устройстве.").foregroundStyle(.secondary)
        }
        Color.clear.frame(height:1).task { await load() }
    }
    private func load() async {
        do {
            let reply = try await client.api.send("sessions")
            sessions = reply["sessions"].items.filter { !$0["revoked_at"].present }
            canRevoke = reply["can_end_others"].flag
        } catch { client.handle(error) }
        loaded = true
    }
    private func revoke(_ id:String) {
        guard !working, canRevoke, !id.isEmpty,
              id.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0==45 || $0==95 }) else { return }
        working = true
        client.perform {
            defer { working = false }
            try await client.api.send("sessions/"+id,.delete)
            await load()
        }
    }
}

struct TrashPanel: View {
    @EnvironmentObject var client:MacClient
    @LocalState private var items:[Value] = []
    @LocalState private var ready = false
    @LocalState private var pending = Set<Int>()
    var body:some View {
        HStack {
            Text("Удалённые чаты").font(.headline)
            Spacer()
            Button("Обновить") { Task { await refresh() } }
        }.task { await refresh() }
        if ready && items.isEmpty { EmptyList(ui("Корзина пуста")) }
        ForEach(items,id:\.id) { row in
            HStack {
                Portrait(row:row,size:34)
                VStack(alignment:.leading) {
                    Text(verbatim:row.title).font(.body.bold()).lineLimit(1)
                    if let date = row["trashed_at"].string.taktDate {
                        Text(date.formatted(date:.abbreviated,time:.shortened)).font(.caption)
                    }
                }
                Spacer()
                Button("Вернуть") { change(row,restore:true) }
                Button("Удалить",role:.destructive) {
                    client.confirm(ui("Удалить чат из корзины?"),detail:ui("%@\nЭто действие нельзя отменить.", row.title),button:ui("Удалить")) {
                        change(row,restore:false)
                    }
                }
            }.disabled(pending.contains(row.id))
            Divider()
        }
    }
    private func refresh() async {
        do { items = try await client.api.send("chats/trash")["chats"].items; ready = true }
        catch { client.handle(error) }
    }
    private func change(_ row:Value,restore:Bool) {
        guard row.id > 0, pending.insert(row.id).inserted else { return }
        client.perform {
            defer { pending.remove(row.id) }
            try await client.api.send("chats/\(row.id)" + (restore ? "/restore" : ""),restore ? .post : .delete)
            await refresh()
            try await client.refresh()
        }
    }
}
