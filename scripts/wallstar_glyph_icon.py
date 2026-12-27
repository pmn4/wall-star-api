"""✪ (U+272A) raster — keep in sync with wall-star-ios/scripts/wallstar_glyph_icon.py."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

GLYPH = "\u272A"
BG_RGBA = (0x09, 0x06, 0x0E, 255)
FG_RGBA = (0xE8, 0x2A, 0x8C, 255)

_FONT_CANDIDATES: list[str | tuple[str, int]] = [
    "/System/Library/Fonts/SFNS.ttf",
    "/System/Library/Fonts/SFNSRounded.ttf",
    ("/System/Library/Fonts/Helvetica.ttc", 0),
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansSymbols2-Regular.ttf",
]


def _load_font(point_size: int) -> ImageFont.FreeTypeFont:
    for entry in _FONT_CANDIDATES:
        path: str
        index = 0
        if isinstance(entry, tuple):
            path, index = entry
        else:
            path = entry
        if not Path(path).exists():
            continue
        try:
            return ImageFont.truetype(path, point_size, index=index)
        except OSError:
            continue
    raise RuntimeError("No font with U+272A found for admin icon generation.")


def render_glyph_icon(px: int) -> Image.Image:
    img = Image.new("RGBA", (px, px), BG_RGBA)
    draw = ImageDraw.Draw(img)
    font_size = max(8, int(px * 0.72))
    font = _load_font(font_size)
    bbox = draw.textbbox((0, 0), GLYPH, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    x = (px - tw) / 2.0 - bbox[0]
    y = (px - th) / 2.0 - bbox[1]
    draw.text((x, y), GLYPH, font=font, fill=FG_RGBA)
    return img.convert("RGB")