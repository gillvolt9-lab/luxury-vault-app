"""Linux/cloud text-card renderer — same contract as scripts/textcards.swift (macOS).

Usage: python3 textcards.py spec.json
spec: [{text,out,w,h,size,color,y,stroke,font,maxWidth,shade,shadeAlpha,highlight,highlightColor}]
Writes one transparent full-frame PNG per card and prints a JSON array of drawn boxes
[{out,x,y,w,h,fontSize}] (pixels, top-left origin) for caption safe-area QC.
Fonts: macOS names are mapped to OFL fonts shipped with the container (LV_FONT_DIR).
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_DIR = os.environ.get("LV_FONT_DIR", "/usr/share/fonts/luxury-vault")
FONT_MAP = {  # macOS family → bundled open-licence (OFL) variable font + weight instance
    "Didot Bold": ("PlayfairDisplay.ttf", "Bold"),
    "Avenir Next Demi Bold": ("Montserrat.ttf", "SemiBold"),
}
DEFAULT_FONT = ("Montserrat.ttf", "SemiBold")


def font(name, size):
    file, weight = FONT_MAP.get(name or "", DEFAULT_FONT)
    f = ImageFont.truetype(os.path.join(FONT_DIR, file), int(round(size)))
    try:
        f.set_variation_by_name(weight)
    except (OSError, ValueError):
        pass  # static font file: already the right weight
    return f


def hex_rgb(s, alpha=255):
    s = (s or "#F5F5F5").lstrip("#")
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), alpha)


def wrap(draw, text, f, max_w, stroke):
    lines = []
    for para in str(text).split("\n"):
        cur = ""
        for word in para.split():
            trial = f"{cur} {word}".strip()
            if draw.textlength(trial, font=f) + 2 * stroke <= max_w or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = word
        lines.append(cur)
    return lines


def render(c):
    w, h = int(c["w"]), int(c["h"])
    size = float(c["size"])
    f = font(c.get("font"), size)
    stroke = max(1, int(round(c.get("stroke", 3.0) * size / 64)))
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    max_w = float(c.get("maxWidth") or w * 0.86)
    lines = wrap(draw, c["text"], f, max_w, stroke)
    asc, desc = f.getmetrics()
    line_h = int((asc + desc) * 1.12)
    block_h = line_h * len(lines)
    widths = [draw.textlength(l, font=f) + 2 * stroke for l in lines]
    text_w = min(max_w, max(widths) + 2)
    cy = h * float(c["y"])  # card centre, measured from the top (matches the Swift renderer)
    top = cy - block_h / 2
    left = (w - text_w) / 2
    box = [left, top, left + text_w, top + block_h]
    if c.get("shade"):
        box = [left - 28, top - 14, left + text_w + 28, top + block_h + 14]
        draw.rounded_rectangle(box, radius=16, fill=(0, 0, 0, int(255 * float(c.get("shadeAlpha", 0.55)))))
    # Soft drop shadow under the text (blurred copy), then stroked text, then the highlight word.
    shadow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    color = hex_rgb(c.get("color"))
    hl = (c.get("highlight") or "").strip()
    hl_color = hex_rgb(c.get("highlightColor") or "#E9C46A")
    hl_done = False
    for i, line in enumerate(lines):
        lw = draw.textlength(line, font=f)
        x = (w - lw) / 2
        y = top + i * line_h
        sd.text((x, y + size * 0.04), line, font=f, fill=(0, 0, 0, 215), stroke_width=stroke, stroke_fill=(0, 0, 0, 215))
    shadow = shadow.filter(ImageFilter.GaussianBlur(max(1, size * 0.09)))
    img = Image.alpha_composite(img, shadow)
    draw = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        lw = draw.textlength(line, font=f)
        x = (w - lw) / 2
        y = top + i * line_h
        draw.text((x, y), line, font=f, fill=color, stroke_width=stroke, stroke_fill=(0, 0, 0, 255))
        if hl and not hl_done:
            idx = line.lower().find(hl.lower())
            if idx >= 0:  # one emphasised word per card, first match, case-insensitive
                pre = draw.textlength(line[:idx], font=f)
                draw.text((x + pre, y), line[idx:idx + len(hl)], font=f, fill=hl_color, stroke_width=stroke, stroke_fill=(0, 0, 0, 255))
                hl_done = True
    img.save(c["out"], "PNG")
    return {"out": c["out"], "x": int(box[0]), "y": int(box[1]), "w": int(box[2] - box[0]), "h": int(box[3] - box[1]), "fontSize": size}


def main(spec_path):
    cards = json.load(open(spec_path))
    print(json.dumps([render(c) for c in cards]))


if __name__ == "__main__":
    main(sys.argv[1])
