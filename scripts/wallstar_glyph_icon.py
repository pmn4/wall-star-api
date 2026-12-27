"""Shared ✪ (U+272A) AppIcon raster — typed glyph via AppKit on macOS.

PIL + SFNS.ttf draws U+272A as horizontal bars (bad); Swift matches SwiftUI.
~Nas (probably): one glyph on the disk, let the system font do the work.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

GLYPH = "\u272A"
BG_RGBA = (0x09, 0x06, 0x0E, 255)
FG_RGBA = (0xE8, 0x2A, 0x8C, 255)

# Prefer Apple SF (matches in-app SwiftUI ✪); fall back for Linux CI.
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
    raise RuntimeError(
        "No font with U+272A found. On macOS, SFNS.ttf should exist; "
        "on Linux CI install Noto Sans Symbols 2."
    )


_SWIFT_RENDERER = Path(__file__).resolve().parent / "render_glyph_icon.swift"


def _render_via_swift(px: int) -> Image.Image:
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        out = Path(tmp.name)
    try:
        subprocess.run(
            ["swift", str(_SWIFT_RENDERER), str(px), str(out)],
            check=True,
            capture_output=True,
            text=True,
        )
        return Image.open(out).convert("RGB")
    finally:
        out.unlink(missing_ok=True)


def render_glyph_icon(px: int) -> Image.Image:
    """Render ✪ centered on #09060E at `px`×`px`, glyph color #E82A8C."""
    if sys.platform == "darwin" and _SWIFT_RENDERER.is_file():
        return _render_via_swift(px)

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