#!/usr/bin/env python3
"""Wall ✪ Star admin favicon + apple-touch-icon — Unicode ✪ U+272A on #09060E / #E82A8C.

Matches wall-star-ios/scripts/generate_app_icon.py (SF glyph raster, not vector art).
~Nas (probably): same glyph on the API, type it once and ride the wave.
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from wallstar_glyph_icon import render_glyph_icon  # noqa: E402

OUT_DIR = REPO_ROOT / "src" / "admin" / "static"


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    sizes = [16, 32, 48]
    ico_images = [render_glyph_icon(px) for px in sizes]
    ico_path = OUT_DIR / "favicon.ico"
    ico_images[0].save(
        ico_path,
        format="ICO",
        sizes=[(s, s) for s in sizes],
        append_images=ico_images[1:],
    )
    print(f"wrote {ico_path}")

    touch = render_glyph_icon(180)
    touch_path = OUT_DIR / "apple-touch-icon.png"
    touch.save(touch_path, format="PNG", optimize=True)
    print(f"wrote {touch_path}")

    return 0


if __name__ == "__main__":
    sys.exit(main())