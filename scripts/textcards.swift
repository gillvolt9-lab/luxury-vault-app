// Renders text overlays as transparent full-frame PNGs (this ffmpeg build has no drawtext/libass).
// Usage: textcards <spec.json>
// spec: [{text,out,w,h,size,color,y,stroke,font,maxWidth,shade,shadeAlpha,highlight,highlightColor}]
// Prints one JSON line with the drawn text box of every card (top-left origin, pixels) for safe-area QC.
import AppKit

struct Card: Decodable {
  let text: String; let out: String; let w: Int; let h: Int; let size: Double; let color: String; let y: Double
  let stroke: Double?; let font: String?; let maxWidth: Double?; let shade: Bool?; let shadeAlpha: Double?
  let highlight: String?; let highlightColor: String?
}
struct Box: Encodable { let out: String; let x: Int; let y: Int; let w: Int; let h: Int; let fontSize: Double }

func hex(_ s: String) -> NSColor {
  var v: UInt64 = 0; Scanner(string: s.replacingOccurrences(of: "#", with: "")).scanHexInt64(&v)
  return NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
}

let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
var boxes: [Box] = []
for c in try JSONDecoder().decode([Card].self, from: data) {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: c.w, pixelsHigh: c.h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  let font = NSFont(name: c.font ?? "Avenir Next Demi Bold", size: c.size) ?? NSFont.boldSystemFont(ofSize: c.size)
  let para = NSMutableParagraphStyle(); para.alignment = .center; para.lineBreakMode = .byWordWrapping
  let shadow = NSShadow(); shadow.shadowColor = NSColor.black.withAlphaComponent(0.85); shadow.shadowBlurRadius = c.size * 0.18; shadow.shadowOffset = NSSize(width: 0, height: -c.size * 0.04)
  let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: hex(c.color), .paragraphStyle: para, .strokeColor: NSColor.black, .strokeWidth: -(c.stroke ?? 3.0), .shadow: shadow]
  let str = NSMutableAttributedString(string: c.text, attributes: attrs)
  // One emphasized word per card (first match, case-insensitive), drawn in the highlight color.
  if let hl = c.highlight, !hl.isEmpty {
    let r = (c.text as NSString).range(of: hl, options: .caseInsensitive)
    if r.location != NSNotFound { str.addAttribute(.foregroundColor, value: hex(c.highlightColor ?? "#E9C46A"), range: r) }
  }
  let maxW = CGFloat(c.maxWidth ?? Double(c.w) * 0.86)
  let bounds = str.boundingRect(with: NSSize(width: maxW, height: CGFloat(c.h)), options: [.usesLineFragmentOrigin, .usesFontLeading])
  let cy = CGFloat(c.h) * (1 - CGFloat(c.y))
  // Shrink the box to the text's real width so the backing panel hugs the words.
  let textW = min(maxW, ceil(bounds.width) + 2)
  let rect = NSRect(x: (CGFloat(c.w) - textW) / 2, y: cy - bounds.height / 2, width: textW, height: bounds.height)
  var drawn = rect
  if c.shade == true {
    let panel = rect.insetBy(dx: -28, dy: -14)
    NSColor.black.withAlphaComponent(CGFloat(c.shadeAlpha ?? 0.55)).setFill()
    NSBezierPath(roundedRect: panel, xRadius: 16, yRadius: 16).fill()
    drawn = panel
  }
  str.draw(with: rect, options: [.usesLineFragmentOrigin, .usesFontLeading])
  NSGraphicsContext.restoreGraphicsState()
  try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: c.out))
  boxes.append(Box(out: c.out, x: Int(drawn.minX), y: Int(CGFloat(c.h) - drawn.maxY), w: Int(drawn.width), h: Int(drawn.height), fontSize: c.size))
}
print(String(data: try JSONEncoder().encode(boxes), encoding: .utf8)!)
