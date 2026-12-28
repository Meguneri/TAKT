import SwiftUI
import MetalKit
import QuartzCore
import ImageIO
import TaktCore

/// The same sky, forest, star field and three light curtains as Takt's
/// desktop theme. Use the original still frame until Metal is ready.
struct Aurora:View {
    let animate:Bool
    let active:Bool
    @LocalState private var renderer:AuroraRenderer?
    @LocalState private var still:NSImage?
    @LocalState private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    private var enabled:Bool { animate && !lowPower }

    var body:some View {
        GeometryReader { box in
            let w = box.size.width, h = box.size.height
            let ratio = w / max(1,h)
            let span = min(2120,max(810,1024*ratio))
            let offset = 120 * min(1,max(0,1-ratio))
            ZStack {
                if let still {
                    Image(nsImage:still).resizable()
                        .frame(width:w*2120/span,height:h).offset(x:-w*offset/span)
                }
                if let renderer, enabled {
                    AuroraSurface(renderer:renderer,active:active)
                        .frame(width:w,height:h)
                }
            }.frame(width:w,height:h).clipped()
        }
        .task { if still == nil { still = Visuals.bundled("aurora-desktop.webp") } }
        .onReceive(NotificationCenter.default.publisher(for:.NSProcessInfoPowerStateDidChange)) { _ in
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
        .task(id:enabled && active) {
            guard enabled else { renderer = nil; return }
            guard active && renderer == nil else { return }
            // Creating a pipeline and unpacking the textures must never
            // stall the first paint or the editor's main thread.
            let result = await Task.detached(priority:.utility) { AuroraRenderer.prepare() }.value
            if !Task.isCancelled { renderer = result }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct AuroraSurface:NSViewRepresentable {
    let renderer:AuroraRenderer
    let active:Bool
    func makeNSView(context:Context) -> MTKView {
        let view = AuroraView(frame:.zero,device:renderer.device)
        // Keep the still visible until Metal presents its first complete frame.
        view.layer?.isOpaque = false
        view.clearColor = MTLClearColorMake(0,0,0,0)
        view.colorPixelFormat = .bgra8Unorm
        view.framebufferOnly = true
        view.autoResizeDrawable = false
        view.enableSetNeedsDisplay = false
        view.preferredFramesPerSecond = 12
        view.delegate = renderer
        view.isPaused = !active
        return view
    }
    func updateNSView(_ view:MTKView,context:Context) {
        if (view as? AuroraView)?.failed != true && view.isPaused == active { view.isPaused = !active }
    }
    static func dismantleNSView(_ view:MTKView,coordinator:()) {
        view.isPaused = true
        view.delegate = nil
    }
}

private final class AuroraView: MTKView {
    private(set) var failed = false
    override var isOpaque:Bool { false }

    private func updateSize() {
        let pixels = convertToBacking(bounds).size
        guard pixels.width > 0, pixels.height > 0 else { return }
        let factor = min(1,3840 / max(pixels.width,pixels.height),
                         sqrt(3840 * 2160 / (pixels.width * pixels.height)))
        let size = CGSize(width:max(1,(factor * pixels.width).rounded(.down)),
                          height:max(1,(factor * pixels.height).rounded(.down)))
        if drawableSize != size { drawableSize = size }
    }
    override func layout() {
        super.layout()
        updateSize()
    }
    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        updateSize()
    }
    func showStill() {
        failed = true
        isPaused = true
        isHidden = true
    }
}

/// CPU owns the immutable setup. Reusable private buffers belong to a single
/// serial Metal queue. Drop a frame instead of waiting behind a busy GPU.
private final class AuroraRenderer:NSObject,@unchecked Sendable {
    private struct Frame {
        var view:SIMD4<Float>
        var motion:SIMD4<Float>
    }
    private let queue:MTLCommandQueue
    private let curtain:MTLComputePipelineState
    private let skyPass,starPass:MTLRenderPipelineState
    private let base,forest,atlas:MTLTexture
    private let stars,noise,profile,columns:MTLBuffer
    private let inFlight = DispatchSemaphore(value:2)
    private var previous:Double = 0
    private var time:Float = 0
    private var pointer = SIMD2<Float>.zero

    var device:MTLDevice { queue.device }

    private enum Failure:Error { case unavailable }
    static func prepare() -> AuroraRenderer? {
        do { return try AuroraRenderer(device:MTLCreateSystemDefaultDevice()) }
        catch {
            // The bundled static frame is also used by reduced motion and
            // low power mode. A missing driver must not block opening a chat.
            NSLog("Takt Aurora: %@",String(describing:error))
            return nil
        }
    }

    private init(device optional:MTLDevice?) throws {
        guard let device = optional, let commands = device.makeCommandQueue() else { throw Failure.unavailable }
        queue = commands
        func asset(_ name:String) throws -> URL {
            guard let url = Bundle.main.url(forResource:name,withExtension:nil) else { throw Failure.unavailable }
            return url
        }
        let source = try String(contentsOf:asset("Aurora.metal"),encoding:.utf8)
        let library = try device.makeLibrary(source:source,options:nil)
        guard let kernel = library.makeFunction(name:"buildColumns") else { throw Failure.unavailable }
        curtain = try device.makeComputePipelineState(function:kernel)
        func pipeline(_ vertex:String,_ fragment:String,blend:Bool) throws -> MTLRenderPipelineState {
            let settings = MTLRenderPipelineDescriptor()
            settings.vertexFunction = library.makeFunction(name:vertex)
            settings.fragmentFunction = library.makeFunction(name:fragment)
            let target = settings.colorAttachments[0]!
            target.pixelFormat = .bgra8Unorm
            if blend {
                target.isBlendingEnabled = true
                target.sourceRGBBlendFactor = .one
                target.sourceAlphaBlendFactor = .one
                target.destinationRGBBlendFactor = .oneMinusSourceAlpha
                target.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            }
            return try device.makeRenderPipelineState(descriptor:settings)
        }
        skyPass = try pipeline("fullScreen","skyColor",blend:false)
        starPass = try pipeline("twinkle","starColor",blend:true)
        func texture(_ name:String) throws -> MTLTexture {
            let url = try asset(name)
            guard let source = CGImageSourceCreateWithURL(url as CFURL,nil),
                  let image = CGImageSourceCreateImageAtIndex(source,0,nil),
                  let space = CGColorSpace(name:CGColorSpace.sRGB) else { throw Failure.unavailable }
            // The forest compositing equation and the star pipeline both use
            // premultiplied RGB. Normalize before filtering, including pixels
            // with zero alpha. ImageIO input may have straight alpha.
            let w = image.width, h = image.height
            let flags = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
            guard let context = CGContext(data:nil,width:w,height:h,bitsPerComponent:8,
                bytesPerRow:w*4,space:space,bitmapInfo:flags) else { throw Failure.unavailable }
            context.setBlendMode(.copy)
            context.draw(image,in:CGRect(x:0,y:0,width:w,height:h))
            let desc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat:.rgba8Unorm,width:w,height:h,mipmapped:false)
            desc.storageMode = .shared
            desc.usage = .shaderRead
            guard let result = device.makeTexture(descriptor:desc), let bytes = context.data else { throw Failure.unavailable }
            result.replace(region:MTLRegionMake2D(0,0,w,h),mipmapLevel:0,withBytes:bytes,bytesPerRow:context.bytesPerRow)
            return result
        }
        base = try texture("aurora-sky.webp")
        forest = try texture("aurora-forest.webp")
        atlas = try texture("aurora-atlas.png")
        let points = try Data(contentsOf:asset("aurora-stars.bin"))
        guard points.count > 0, points.count % 32 == 0, points.count <= 4096*32 else { throw Failure.unavailable }
        func buffer(_ bytes:UnsafeRawBufferPointer) throws -> MTLBuffer {
            guard let start = bytes.baseAddress, let result = device.makeBuffer(bytes:start,length:bytes.count,options:.storageModeShared) else {
                throw Failure.unavailable
            }
            return result
        }
        stars = try points.withUnsafeBytes { try buffer($0) }
        var seed:UInt32 = 557
        var random = [Float]()
        random.reserveCapacity(4096)
        for _ in 0..<4096 {
            seed = seed &* 1664525 &+ 1013904223
            random.append(Float(Double(seed)/2147483648-1))
        }
        noise = try random.withUnsafeBytes { try buffer($0) }
        var shape = [SIMD4<Float>]()
        for i in 0..<1024 {
            let u = Double(i-192) / 660
            let fade = min(1,Double(i)/108) * min(1,Double(1023-i)/200)
            let halo = (exp(-abs(u)*8)*0.48 + exp(-abs(u)*3.8)*0.13)*fade
            let ray = (u > 0 ? exp(-u*3.15) : exp(-u*u*361))*fade
            shape.append(SIMD4<Float>(Float(halo),Float(ray),Float(exp(-u*u*841)),0))
        }
        profile = try shape.withUnsafeBytes { try buffer($0) }
        guard let rays = device.makeBuffer(length:4096*3*32,options:.storageModePrivate) else { throw Failure.unavailable }
        columns = rays
        super.init()
    }
}

extension AuroraRenderer:MTKViewDelegate {
    @MainActor func mtkView(_ view:MTKView,drawableSizeWillChange size:CGSize) {}
    @MainActor func draw(in view:MTKView) {
        guard let window = view.window, window.occlusionState.contains(.visible),
              !view.inLiveResize, !view.isHiddenOrHasHiddenAncestor,
              view.bounds.width > 0, view.bounds.height > 0 else { return }
        let now = CACurrentMediaTime()
        if let event = NSApp.currentEvent, event.type == .scrollWheel || event.type == .keyDown,
           now - event.timestamp < 0.24 { return }
        guard inFlight.wait(timeout:.now()) == .success else { return }
        var submitted = false
        defer { if !submitted { inFlight.signal() } }
        let size = view.drawableSize
        guard size.height > 0, size.width > 0, let pass = view.currentRenderPassDescriptor,
              let drawable = view.currentDrawable, let command = queue.makeCommandBuffer() else { return }
        let aspect = size.width/size.height
        let span = min(2120,max(810,1024*aspect))
        let left = 740-span/2+120*min(1,max(0,1-aspect))
        let count = min(4096,max(1,Int((size.width*(1+148/span)).rounded())))
        let delta = previous == 0 ? 0 : min(0.15,max(0,now-previous))
        previous = now
        time += Float(delta)
        let mouse = view.convert(window.mouseLocationOutsideOfEventStream,from:nil)
        let target = view.bounds.contains(mouse)
            ? SIMD2<Float>(Float(2*mouse.x/view.bounds.width-1),Float(1-2*mouse.y/view.bounds.height)) : .zero
        pointer += (target-pointer)*Float(1-exp(-delta*6.7))
        var frame = Frame(view:SIMD4(Float(span),Float(left),Float(size.width),Float(size.height)),
                          motion:SIMD4(time,pointer.x,pointer.y,Float(count)))
        let bytes = MemoryLayout<Frame>.stride
        guard let compute = command.makeComputeCommandEncoder() else { return }
        compute.setComputePipelineState(curtain)
        compute.setBytes(&frame,length:bytes,index:0)
        compute.setBuffer(columns,offset:0,index:1)
        compute.setBuffer(noise,offset:0,index:2)
        let group = min(128,curtain.maxTotalThreadsPerThreadgroup)
        compute.dispatchThreadgroups(MTLSize(width:(count+group-1)/group,height:1,depth:1),
                                    threadsPerThreadgroup:MTLSize(width:group,height:1,depth:1))
        compute.endEncoding()
        guard let draw = command.makeRenderCommandEncoder(descriptor:pass) else { return }
        draw.setRenderPipelineState(skyPass)
        draw.setFragmentBytes(&frame,length:bytes,index:0)
        draw.setFragmentBuffer(columns,offset:0,index:1)
        draw.setFragmentBuffer(profile,offset:0,index:2)
        draw.setFragmentTexture(base,index:0)
        draw.setFragmentTexture(forest,index:1)
        draw.drawPrimitives(type:.triangle,vertexStart:0,vertexCount:3)
        draw.setRenderPipelineState(starPass)
        draw.setVertexBytes(&frame,length:bytes,index:0)
        draw.setVertexBuffer(stars,offset:0,index:1)
        draw.setFragmentTexture(atlas,index:0)
        draw.drawPrimitives(type:.triangleStrip,vertexStart:0,vertexCount:4,instanceCount:stars.length/32)
        draw.endEncoding()
        command.present(drawable)
        command.addCompletedHandler { [inFlight, weak view] buffer in
            inFlight.signal()
            if buffer.status == .error {
                Task { @MainActor [weak view] in (view as? AuroraView)?.showStill() }
            }
        }
        submitted = true
        command.commit()
    }
}
