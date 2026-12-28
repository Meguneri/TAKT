import SwiftUI
import TaktCore

struct TaktBackdrop:View {
    @EnvironmentObject var client:MacClient
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @LocalState private var image:NSImage?
    @LocalState private var loadedKey = ""
    private var artKey:String {
        let s = client.settings
        return s.ownWallpaper ? "local-\(s.imageRevision)" : "\(s.theme)-\(s.wallpaper)-\(s.artSlot)"
    }
    var body:some View {
        let s = client.settings
        GeometryReader { geo in
            ZStack {
                s.palette.canvas
                if !s.ownWallpaper && s.theme == "aurora" {
                    Aurora().equatable().allowsHitTesting(false).accessibilityHidden(true)
                } else if let image, loadedKey == artKey || (s.theme == "aestryon" && loadedKey.hasPrefix("aestryon-")) {
                    Image(nsImage:image).resizable().scaledToFill()
                        .frame(width:geo.size.width,height:geo.size.height).clipped()
                    s.palette.canvas.opacity(s.dim)
                }
            }.frame(width:geo.size.width,height:geo.size.height)
        }
        .task(id:artKey) { await load() }
        .task(id:"\(s.theme)-\(s.rotation)-\(s.ownWallpaper)-\(s.reduceMotion)-\(reduceMotion)-\(client.active)") {
            guard !s.ownWallpaper, !s.reduceMotion, !reduceMotion, s.rotation, client.active, ["aestryon","kda-firestar"].contains(s.theme) else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(300)) } catch { break }
                if s.theme == "aestryon" { await load() }
                else { s.wallpaper = (s.wallpaper+1)%Preferences.wallpapers.count }
            }
        }
    }
    @MainActor private func load() async {
        let s = client.settings, mark = artKey
        var next:NSImage?
        if s.ownWallpaper {
            if let data = try? await client.vault.read("wallpaper") { next = Visuals.image(data,limit:4096) }
        } else if s.theme == "cosmos" {
            next = Visuals.bundled("cosmos-real-sky-fast.jpg")
        } else if s.theme == "kda-firestar" {
            next = Visuals.bundled(Preferences.wallpapers[s.wallpaper])
        } else if s.theme == "aestryon" {
            do {
                let (info,result) = try await client.media.wallpaper(s.artSlot)
                guard mark == artKey, !Task.isCancelled else { return }
                client.artInfo = info
                next = result
            } catch {
                if let data = try? await client.vault.read("media-wallpaper") { next = Visuals.image(data,limit:4096) }
                if !Task.isCancelled && mark == artKey {
                    client.artInfo = .none
                    if next == nil { client.show(ui("Иллюстрации Aestryon временно недоступны")) }
                }
            }
        }
        if !Task.isCancelled && mark == artKey { image = next; loadedKey = mark }
    }
}

private struct Aurora:View,Equatable {
    var body:some View {
        Canvas(opaque:true,rendersAsynchronously:true) { ctx,s in
            let w = s.width, h = s.height
            let sky = Path(CGRect(origin:.zero,size:s))
            ctx.fill(sky,with:.linearGradient(Gradient(colors:[Pigment(0x070e26).color,Pigment(0x202650).color,Pigment(0x562d63).color]),startPoint:.zero,endPoint:.init(x:w*0.24,y:h)))
            for i in 0..<360 {
                let x = CGFloat((i*619+17*i*i)%953)/953, y = CGFloat((i*1033+i*i+113)%907)/1100
                let r:CGFloat = i%17 == 0 ? 2 : 1
                ctx.fill(Path(ellipseIn:.init(x:w*x,y:h*y,width:r,height:r)),with:.color(.white.opacity(0.19+Double(i%6)/13)))
            }
            for band in 0..<2 {
                let offset = CGFloat(band) * 0.18
                let gradient = Gradient(colors:[Color.purple.opacity(0.30),Pigment(0xf4a3ff).color.opacity(0.48),.cyan.opacity(0.62),.mint.opacity(0.35)])
                ctx.drawLayer { light in
                    light.addFilter(.blur(radius:band == 0 ? 12 : 18))
                    for j in 0..<36 {
                        var path = Path()
                        let y = h * (0.53 + offset - CGFloat(j)*0.009)
                        path.move(to:.init(x:-30,y:y + h*0.20))
                        path.addCurve(to:.init(x:w*0.62,y:y-h*0.11),control1:.init(x:w*0.26,y:y-h*0.18),control2:.init(x:w*0.42,y:y+h*0.27))
                        path.addCurve(to:.init(x:w+40,y:y-h*0.29),control1:.init(x:w*0.79,y:y-h*0.46),control2:.init(x:w*0.8,y:y+h*0.2))
                        light.opacity = 0.84/(1+Double(j)*0.33)
                        light.stroke(path,with:.linearGradient(gradient,startPoint:.zero,endPoint:.init(x:w,y:0)),lineWidth:7)
                    }
                }
            }
            for i in 0..<3 {
                var path = Path()
                path.move(to:.init(x:0,y:h))
                for j in 0...220 {
                    let f = CGFloat(j)/220
                    let wave = sin(f*8+CGFloat(i)) * 0.04 + sin(f*25+CGFloat(i)) * 0.018 + CGFloat((j*17)%11)*0.001
                    path.addLine(to:.init(x:f*w,y:h*(0.81+0.055*CGFloat(i)+wave)))
                }
                path.addLine(to:.init(x:w,y:h))
                path.closeSubpath()
                ctx.fill(path,with:.color(Pigment([0x332348,0x211936,0x100e22][i]).color))
            }
        }.drawingGroup(opaque:true)
    }
}
