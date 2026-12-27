#!/usr/bin/env python3
"""Wall Star admin favicon + apple-touch-icon (✪ on #09060E / #E82A8C).

Mirrors wall-star-ios/scripts/generate_app_icon.py vector art so the tab
matches the phone home screen — no font required for U+272A.
~Nas (probably): same star on the API, project the mark from the canvas.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = REPO_ROOT / "src" / "admin" / "static"

BG = (0x09, 0x06, 0x0E, 255)
FG = (0xE8, 0x2A, 0x8C, 255)


def _star_polygon(
    cx: float, cy: float, outer_r: float, inner_r: float, points: int = 5
) -> list[tuple[float, float]]:
    verts: list[tuple[float, float]] = []
    start = -math.pi / 2
    for i in range(points * 2):
        r = outer_r if i % 2 == 0 else inner_r
        angle = start + i * math.pi / points
        verts.append((cx + r * math.cos(angle), cy + r * math.sin(angle)))
    return verts


def draw_star_cut_from_circle(
    draw: ImageDraw.ImageDraw,
    px: int,
    fg: tuple[int, int, int, int],
    bg: tuple[int, int, int, int],
) -> None:
    cx = cy = px / 2.0
    diameter = px * 0.70
    circle_r = diameter / 2.0
    ring = [cx - circle_r, cy - circle_r, cx + circle_r, cy + circle_r]
    draw.ellipse(ring, fill=fg)
    band = max(1.5, px * 0.042)
    cut_outer = circle_r - band * 0.25
    cut_inner = cut_outer * 0.42
    star = _star_polygon(cx, cy, cut_outer, cut_inner)
    draw.polygon(star, fill=bg)


def render_icon(px: int) -> Image.Image:
    img = Image.new("RGBA", (px, px), BG)
    draw = ImageDraw.Draw(img)
    draw_star_cut_from_circle(draw, px, FG, BG)
    return img.convert("RGB")


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    sizes = [16, 32, 48]
    ico_images = [render_icon(px) for px in sizes]
    ico_path = OUT_DIR / "favicon.ico"
    ico_images[0].save(
        ico_path,
        format="ICO",
        sizes=[(s, s) for s in sizes],
        append_images=ico_images[1:],
    )
    print(f"wrote {ico_path}")

    touch = render_icon(180)
    touch_path = OUT_DIR / "apple-touch-icon.png"
    touch.save(touch_path, format="PNG", optimize=True)
    print(f"wrote {touch_path}")

    return 0


if __name__ == "__main__":
    sys.exit(main())