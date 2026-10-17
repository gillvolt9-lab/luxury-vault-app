// Draws the 1024px Luxury Vault app icon: black squircle, gold shield + V monogram.
// Usage: swift scripts/icon.swift out.png  (then `npx tauri icon out.png`)
import AppKit

let S: CGFloat = 1024
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let rgb = { (r: CGFloat, g: CGFloat, b: CGFloat) in NSColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: 1) }

// macOS icon grid: 824px body centered, ~185px corner radius
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
let squircle = NSBezierPath(roundedRect: body, xRadius: 185, yRadius: 185)
NSGradient(colors: [rgb(28, 22, 12), rgb(10, 10, 10), rgb(4, 4, 4)])!.draw(in: squircle, angle: -60)
NSGradient(colors: [rgb(236, 201, 118).withAlphaComponent(0.22), .clear])!.draw(in: squircle, relativeCenterPosition: NSPoint(x: 0.45, y: 0.7))
rgb(212, 176, 98).withAlphaComponent(0.35).setStroke(); squircle.lineWidth = 4; squircle.stroke()

let gold = NSGradient(colors: [rgb(241, 213, 144), rgb(212, 176, 98), rgb(160, 120, 50)])!
func strokeGold(_ p: NSBezierPath, _ w: CGFloat) {
  let outline = p.copy() as! NSBezierPath
  let cg = CGPath(rect: .zero, transform: nil)
  _ = cg
  NSGraphicsContext.saveGraphicsState()
  let ctx = NSGraphicsContext.current!.cgContext
  ctx.setLineWidth(w); ctx.setLineCap(.round); ctx.setLineJoin(.round)
  ctx.addPath(outline.cgPath); ctx.replacePathWithStrokedPath(); ctx.clip()
  gold.draw(in: body, angle: -70)
  NSGraphicsContext.restoreGraphicsState()
}
// Shield
let sh = NSBezierPath()
sh.move(to: NSPoint(x: 512, y: 790)); sh.line(to: NSPoint(x: 730, y: 700)); sh.line(to: NSPoint(x: 730, y: 500))
sh.curve(to: NSPoint(x: 512, y: 225), controlPoint1: NSPoint(x: 730, y: 370), controlPoint2: NSPoint(x: 630, y: 270))
sh.curve(to: NSPoint(x: 294, y: 500), controlPoint1: NSPoint(x: 394, y: 270), controlPoint2: NSPoint(x: 294, y: 370))
sh.line(to: NSPoint(x: 294, y: 700)); sh.close()
strokeGold(sh, 22)
// V monogram with serif bar
let v = NSBezierPath()
v.move(to: NSPoint(x: 400, y: 640)); v.line(to: NSPoint(x: 512, y: 345)); v.line(to: NSPoint(x: 624, y: 640))
strokeGold(v, 30)
let bar = NSBezierPath(); bar.move(to: NSPoint(x: 360, y: 640)); bar.line(to: NSPoint(x: 440, y: 640)); bar.move(to: NSPoint(x: 584, y: 640)); bar.line(to: NSPoint(x: 664, y: 640))
strokeGold(bar, 16)
NSGraphicsContext.restoreGraphicsState()
try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
