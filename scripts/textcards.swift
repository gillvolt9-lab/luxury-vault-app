// Renders text overlays as transparent full-frame PNGs (this ffmpeg build has no drawtext/libass).
// Usage: textcards <spec.json>   spec: [{text,out,w,h,size,color,y,stroke,font,maxWidth}]
import AppKit

struct Card: Decodable { let text: String; let out: String; let w: Int; let h: Int; let size: Double; let color: String; let y: Double; let stroke: Double?; let font: String?; let maxWidth: Double?; let shade: Bool? }

func hex(_ s: String) -> NSColor {
  var v: UInt64 = 0; Scanner(string: s.replacingOccurrences(of: "#", with: "")).scanHexInt64(&v)
  return NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
}

let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
for c in try JSONDecoder().decode([Card].self, from: data) {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: c.w, pixelsHigh: c.h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  let font = NSFont(name: c.font ?? "Avenir Next Demi Bold", size: c.size) ?? NSFont.boldSystemFont(ofSize: c.size)
  let para = NSMutableParagraphStyle(); para.alignment = .center; para.lineBreakMode = .byWordWrapping
  let shadow = NSShadow(); shadow.shadowColor = NSColor.black.withAlphaComponent(0.85); shadow.shadowBlurRadius = c.size * 0.18; shadow.shadowOffset = NSSize(width: 0, height: -c.size * 0.04)
  let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: hex(c.color), .paragraphStyle: para, .strokeColor: NSColor.black, .strokeWidth: -(c.stroke ?? 3.0), .shadow: shadow]
  let str = NSAttributedString(string: c.text, attributes: attrs)
  let maxW = CGFloat(c.maxWidth ?? Double(c.w) * 0.86)
  let bounds = str.boundingRect(with: NSSize(width: maxW, height: CGFloat(c.h)), options: [.usesLineFragmentOrigin, .usesFontLeading])
  let cy = CGFloat(c.h) * (1 - CGFloat(c.y))
  let rect = NSRect(x: (CGFloat(c.w) - maxW) / 2, y: cy - bounds.height / 2, width: maxW, height: bounds.height)
  if c.shade == true {
    NSColor.black.withAlphaComponent(0.55).setFill()
    NSBezierPath(roundedRect: rect.insetBy(dx: -24, dy: -16), xRadius: 18, yRadius: 18).fill()
  }
  str.draw(with: rect, options: [.usesLineFragmentOrigin, .usesFontLeading])
  NSGraphicsContext.restoreGraphicsState()
  try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: c.out))
}
