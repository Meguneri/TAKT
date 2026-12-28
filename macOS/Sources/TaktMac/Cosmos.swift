import AppKit
import QuartzCore
import SwiftUI
import TaktCore

struct Cosmos:View {
    let animate:Bool
    let dim:Double
    @Environment(\.displayScale) private var scale
    @LocalState private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    @LocalState private var panorama:CGImage?
    @LocalState private var stars:[SkyPanorama.Star] = []

    var body:some View {
        GeometryReader { area in
            let source = SkyPanorama(size:area.size,scale:scale)
            Color(red:2/255,green:1/255,blue:5/255).overlay {
                if let panorama {
                    SkySurface(photo:panorama,stars:stars,animate:animate && !lowPower,dim:dim)
                }
            }.task(id:source) {
                // A live resize may cross several image sizes. Keep the current
                // photo visible until a single replacement has finished decoding.
                if panorama != nil {
                    do { try await Task.sleep(for:.milliseconds(160)) } catch { return }
                }
                guard let next = await BackgroundImages.shared.sky(source), !Task.isCancelled else { return }
                panorama = next
            }
        }.task {
            let data = await BackgroundImages.shared.catalogue()
            if !Task.isCancelled { stars = data }
        }.onReceive(NotificationCenter.default.publisher(for:.NSProcessInfoPowerStateDidChange)) { _ in
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }.clipped().allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct SkySurface:NSViewRepresentable {
    let photo:CGImage
    let stars:[SkyPanorama.Star]
    let animate:Bool
    let dim:Double
    func makeNSView(context:Context) -> SkyView { SkyView(frame:.zero) }
    func updateNSView(_ view:SkyView,context:Context) {
        view.configure(photo:photo,stars:stars,animate:animate,dim:dim)
    }
    static func dismantleNSView(_ view:SkyView,coordinator:()) { view.stop() }
}

/// Core Animation moves the prepared image and the Gaia catalogue independently.
/// No frame timer, per-star SwiftUI views or updates to the chat's observable state.
private final class SkyView:NSView {
    private let photoLayer = CALayer()
    private let shade = CAGradientLayer()
    private let starField = CALayer()
    private let bright = CALayer()
    private var tracking:NSTrackingArea?
    private var picture:CGImage?
    private var stars:[SkyPanorama.Star] = []
    private var measured = CGSize.zero
    private var running = false
    private var animate = false
    private var opacity:Double?
    override var isFlipped:Bool { true }
    override func hitTest(_ point:NSPoint) -> NSView? { nil }

    override init(frame:NSRect) {
        super.init(frame:frame)
        wantsLayer = true
        layer?.masksToBounds = true
        layer?.addSublayer(photoLayer)
        layer?.addSublayer(shade)
        layer?.addSublayer(starField)
        starField.opacity = 0.42
        starField.addSublayer(bright)
    }
    required init?(coder:NSCoder) { nil }
    func configure(photo:CGImage,stars:[SkyPanorama.Star],animate:Bool,dim:Double) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if picture !== photo {
            picture = photo
            photoLayer.contents = photo
            needsLayout = true
        }
        if self.stars.count != stars.count {
            self.stars = stars
            measured = .zero
            needsLayout = true
        }
        if opacity != dim {
            opacity = dim
            let amount = max(0,min(0.85,dim))/0.45
            photoLayer.opacity = Float(1-0.12*amount)
            shade.colors = [CGColor(red:5/255,green:2/255,blue:13/255,alpha:0.16*amount),
                            CGColor(red:6/255,green:2/255,blue:16/255,alpha:0.30*amount)]
        }
        CATransaction.commit()
        self.animate = animate
        syncMotion()
    }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        syncMotion()
    }
    override func layout() {
        super.layout()
        guard bounds.width > 0, bounds.height > 0 else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let width = max(bounds.width,2*bounds.height)*1.2528
        photoLayer.bounds = CGRect(x:0,y:0,width:width,height:width/2)
        let overhang = width/2 - bounds.height*1.2528
        photoLayer.position = CGPoint(x:bounds.midX,y:bounds.midY-0.01*overhang)
        shade.frame = bounds
        starField.bounds = CGRect(origin:.zero,size:bounds.size)
        starField.position = CGPoint(x:bounds.midX,y:bounds.midY)
        bright.frame = starField.bounds
        if measured != bounds.size {
            measured = bounds.size
            drawStars()
        }
        CATransaction.commit()
    }
    private func drawStars() {
        // Group by colour and brightness, so resizing changes a few paths
        // instead of creating a separate layer for each item in the catalogue.
        starField.sublayers?.filter { $0 !== bright }.forEach { $0.removeFromSuperlayer() }
        bright.sublayers?.forEach { $0.removeFromSuperlayer() }
        var paths:[Int:CGMutablePath] = [:]
        for star in stars {
            let band = Int((star.alpha*4).rounded(.down))
            let key = star.rgb | (band << 24)
            let point = CGPoint(x:star.x*bounds.width,y:star.y*bounds.height)
            let r = star.radius
            let rect = CGRect(x:point.x-r,y:point.y-r,width:2*r,height:2*r)
            if paths[key] == nil { paths[key] = CGMutablePath() }
            paths[key]?.addEllipse(in:rect)
        }
        for (key,path) in paths {
            let dots = CAShapeLayer()
            let band = key >> 24
            dots.path = path
            dots.frame = starField.bounds
            dots.fillColor = CGColor(red:CGFloat((key>>16)&255)/255,green:CGFloat((key>>8)&255)/255,
                                     blue:CGFloat(key&255)/255,alpha:(CGFloat(band)+0.5)/4)
            (band >= 3 ? bright : starField).addSublayer(dots)
        }
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect:.zero,options:[.inVisibleRect,.activeInKeyWindow,.mouseMoved,.mouseEnteredAndExited],
                                  owner:self,userInfo:nil)
        addTrackingArea(area)
        tracking = area
    }
    override func mouseMoved(with event:NSEvent) {
        guard running, bounds.width > 0, bounds.height > 0 else { return }
        let here = convert(event.locationInWindow,from:nil)
        movePointer(CGPoint(x:max(-1,min(1,2*here.x/bounds.width-1)),y:max(-1,min(1,2*here.y/bounds.height-1))))
    }
    override func mouseExited(with event:NSEvent) { if running { movePointer(.zero) } }
    private func movePointer(_ point:CGPoint) {
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.16)
        photoLayer.setAffineTransform(CGAffineTransform(translationX:-7*point.x,y:-5*point.y))
        starField.setAffineTransform(CGAffineTransform(translationX:-14*point.x,y:-10*point.y))
        CATransaction.commit()
    }
    private func syncMotion() {
        guard animate, window != nil else { stop(); return }
        guard !running else { return }
        running = true
        let motion = (0...240).map { SkyPanorama.motion(Double($0),pointer:.zero) }
        func drift(_ surface:CALayer,_ points:[CGPoint]) {
            let path = CAKeyframeAnimation(keyPath:"position")
            path.values = points.map { NSValue(point:$0) }
            path.isAdditive = true
            path.duration = 240
            path.autoreverses = true
            path.repeatCount = .infinity
            surface.add(path,forKey:"drift")
        }
        drift(photoLayer,motion.map { $0.photo })
        drift(starField,motion.map { $0.stars })
        let pulse = CABasicAnimation(keyPath:"opacity")
        pulse.fromValue = 1
        pulse.toValue = 0.79
        pulse.duration = 4.6
        pulse.autoreverses = true
        pulse.repeatCount = .infinity
        bright.add(pulse,forKey:"pulse")
    }
    func stop() {
        guard running else { return }
        running = false
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for item in [photoLayer,starField,bright] {
            item.removeAllAnimations()
            item.setAffineTransform(.identity)
        }
        CATransaction.commit()
    }
}
