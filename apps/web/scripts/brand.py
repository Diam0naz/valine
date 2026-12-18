"""
Valine brand assets, generated from one definition of the logo.

The mark is a vector redraw of the faceted "V" in the original artwork
(public/brand/source/valine-logo-original.png): twelve flat facets with a light
metallic gradient each. The wordmark is drawn as strokes (no font needed): V A L I N E,
with the A as an open chevron (no crossbar), like the artwork.

Run from apps/web:  python3 scripts/brand.py
Needs Pillow and google-chrome (PNGs are rendered from the SVGs, so every format matches). Writes SVGs and PNGs to public/brand/ and the Next.js icon files to app/.
"""
from __future__ import annotations

import os
import shutil

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.dirname(HERE)
PUBLIC = os.path.join(WEB, "public", "brand")
APP = os.path.join(WEB, "app")
SOURCE = os.path.join(os.path.dirname(WEB), "Valine Geometric Monochrome Logo.png")

INK = "#0b0b0b"      # background, matches the app
GRAPHITE = "#1a1a1a"
STEEL = "#8a8a8a"
SILVER = "#c8c8c8"
WHITE = "#f4f4f4"
ACCENT = "#ffaf41"   # the app's action / AI colour, not part of the logo

# ------------------------------------------------------------------ the mark
# Coordinates in the original artwork's pixel space (the V spans x 458..1072, y 260..635).
P = {
    "A": (458, 260), "B": (645, 260), "K": (645, 355), "C": (766, 412),
    "D": (886, 260), "E": (1072, 260), "F": (932, 352), "G": (948, 412),
    "L": (800, 448), "H": (691, 545), "I": (839, 545), "J": (765, 635),
}
# (vertices, light shade, dark shade) for the dark-background version. The gradient runs from the
# facet's top to its bottom, as light falls on the artwork from above.
FACETS = [
    ("A B K", "#f7f7f7", "#cfcfcf"),
    ("B C K", "#ececec", "#a2a2a2"),
    ("A K H J", "#b9b9b9", "#3e3e3e"),
    ("K C H", "#1d1d1d", "#383838"),
    ("C L H", "#ffffff", "#d6d6d6"),
    ("D F C", "#fbfbfb", "#cdcdcd"),
    ("D E F", "#a3a3a3", "#5d5d5d"),
    ("E G F", "#7d7d7d", "#3a3a3a"),
    ("F G L C", "#d6d6d6", "#8e8e8e"),
    ("L G I", "#131313", "#2e2e2e"),
    ("L I H", "#3a3a3a", "#5a5a5a"),
    ("H I J", "#c6c6c6", "#6b6b6b"),
]
MARK_BOX = (458, 260, 1072, 635)  # x0, y0, x1, y1


def hex_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def rgb_hex(c: tuple[int, int, int]) -> str:
    return "#%02x%02x%02x" % c


def for_light_bg(h: str) -> str:
    """The same facet on a light background: shades pulled into the dark half so white facets stay visible."""
    r, g, b = hex_rgb(h)
    v = round(16 + (r / 255) * 150)
    return rgb_hex((v, v, v))


def facets(light_bg: bool):
    for names, a, b in FACETS:
        pts = [P[n] for n in names.split()]
        yield pts, (for_light_bg(a) if light_bg else a), (for_light_bg(b) if light_bg else b)


# --------------------------------------------------------------- the wordmark
# Strokes in a cap-height-100 box per letter; x offsets added by the layout.
CAP = 100
STROKE = 12
LETTERS = {
    "V": (120, [[(0, 0), (60, 100), (120, 0)]]),
    "A": (120, [[(0, 100), (60, 0), (120, 100)]]),  # open chevron, no crossbar
    "L": (80, [[(0, 0), (0, 100), (80, 100)]]),
    "I": (0, [[(0, 0), (0, 100)]]),
    "N": (100, [[(0, 100), (0, 0), (100, 100), (100, 0)]]),
    "E": (85, [[(85, 0), (0, 0), (0, 100), (85, 100)], [(0, 50), (72, 50)]]),
}
GAP = 100
WORD = "VALINE"


def word_strokes(x0: float, y0: float, scale: float):
    """Polylines for the wordmark with its top-left corner at (x0, y0), cap height CAP*scale."""
    out, x = [], x0
    for ch in WORD:
        w, lines = LETTERS[ch]
        for line in lines:
            out.append([(x + px * scale, y0 + py * scale) for px, py in line])
        x += (w + GAP) * scale
    return out


def word_width(scale: float) -> float:
    return (sum(LETTERS[c][0] for c in WORD) + GAP * (len(WORD) - 1)) * scale + STROKE * scale


# ------------------------------------------------------------------------ SVG
def svg_mark_defs_and_shapes(light_bg: bool, dx: float, dy: float, s: float, idp: str) -> tuple[str, str]:
    defs, shapes = [], []
    for i, (pts, a, b) in enumerate(facets(light_bg)):
        ys = [p[1] for p in pts]
        top = min(pts, key=lambda p: p[1])
        bot = max(pts, key=lambda p: p[1])
        gid = f"{idp}{i}"
        defs.append(
            f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{(top[0]+dx)*s:.1f}" y1="{(min(ys)+dy)*s:.1f}" '
            f'x2="{(bot[0]+dx)*s:.1f}" y2="{(max(ys)+dy)*s:.1f}"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
        )
        d = " ".join(f"{(x+dx)*s:.1f},{(y+dy)*s:.1f}" for x, y in pts)
        shapes.append(f'<polygon points="{d}" fill="url(#{gid})"/>')
    return "".join(defs), "".join(shapes)


def _extend(line, scale):
    """Push each endpoint along its stroke: far past the cap band when it sits on the top or bottom
    line (the clip then cuts it flat, as in the artwork), by half a stroke otherwise (a square cap)."""
    half = STROKE * scale / 2
    out = list(line)
    for idx, nxt in ((0, 1), (-1, -2)):
        (x, y), (nx, ny) = line[idx], line[nxt]
        dx, dy = x - nx, y - ny
        n = (dx * dx + dy * dy) ** 0.5 or 1
        on_edge = abs(dy) > 1e-9
        k = half * 4 if on_edge else half
        out[idx] = (x + dx / n * k, y + dy / n * k)
    return out


def svg_word(x0: float, y0: float, scale: float, color: str, cid: str = "w") -> str:
    half = STROKE * scale / 2
    paths = []
    for line in word_strokes(x0, y0, scale):
        d = "M" + " L".join(f"{x:.2f},{y:.2f}" for x, y in _extend(line, scale))
        paths.append(f'<path d="{d}"/>')
    band = f'<clipPath id="{cid}"><rect x="-10000" y="{y0 - half:.2f}" width="20000" height="{CAP * scale + 2 * half:.2f}"/></clipPath>'
    return (
        f'<defs>{band}</defs><g clip-path="url(#{cid})" fill="none" stroke="{color}" stroke-width="{STROKE*scale:.2f}" '
        f'stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="8">' + "".join(paths) + "</g>"
    )


def svg_doc(w: float, h: float, body: str, title: str, bg: str | None = None, radius: float = 0) -> str:
    rect = f'<rect width="{w:.0f}" height="{h:.0f}" rx="{radius:.0f}" fill="{bg}"/>' if bg else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.0f} {h:.0f}" width="{w:.0f}" height="{h:.0f}" role="img" aria-label="{title}">'
        f"<title>{title}</title>{rect}{body}</svg>\n"
    )


def mark_svg(light_bg=False, pad=0.0, bg=None, size=None, radius=0, idp="m") -> str:
    x0, y0, x1, y1 = MARK_BOX
    mw, mh = x1 - x0, y1 - y0
    side = max(mw, mh) * (1 + 2 * pad)
    s = (size / side) if size else 1
    dx = -x0 + (side - mw) / 2
    dy = -y0 + (side - mh) / 2
    defs, shapes = svg_mark_defs_and_shapes(light_bg, dx, dy, s, idp)
    return svg_doc(side * s, side * s, f"<defs>{defs}</defs>{shapes}", "Valine", bg, radius)


def logo_svg(light_bg=False) -> str:
    """Mark above the wordmark, as in the artwork. Transparent background."""
    x0, y0, x1, y1 = MARK_BOX
    mw, mh = x1 - x0, y1 - y0
    wscale = 0.75
    ww = word_width(wscale)
    w = max(mw, ww) + 80
    gap = 50
    h = mh + gap + CAP * wscale + 80
    dx = -x0 + (w - mw) / 2
    dy = -y0 + 40
    defs, shapes = svg_mark_defs_and_shapes(light_bg, dx, dy, 1, "l")
    word = svg_word((w - ww) / 2 + STROKE * wscale / 2, 40 + mh + gap, wscale, INK if light_bg else WHITE, "wl")
    return svg_doc(w, h, f"<defs>{defs}</defs>{shapes}{word}", "Valine")


def lockup_svg(light_bg=False) -> str:
    """Mark beside the wordmark, for headers."""
    x0, y0, x1, y1 = MARK_BOX
    mw, mh = x1 - x0, y1 - y0
    ms = 100 / mh  # mark 100 tall
    wscale = 0.5
    w = mw * ms + 40 + word_width(wscale) + 10
    h = 100
    defs, shapes = svg_mark_defs_and_shapes(light_bg, -x0, -y0, ms, "h")
    word = svg_word(mw * ms + 40 + STROKE * wscale / 2, (h - CAP * wscale) / 2, wscale, INK if light_bg else WHITE, "wh")
    return svg_doc(w, h, f"<defs>{defs}</defs>{shapes}{word}", "Valine")


def wordmark_svg(color: str = "currentColor") -> str:
    ww = word_width(1)
    body = svg_word(STROKE / 2, STROKE / 2, 1, color, "ww")
    return svg_doc(ww, CAP + STROKE, body, "Valine")


# ------------------------------------------------------------------------ PNG
def og_svg() -> str:
    """1200x630 share image: the logo on ink, with the artwork's faint diagonal light bands."""
    W, H = 1200, 630
    x0, y0, x1, y1 = MARK_BOX
    mw, mh = x1 - x0, y1 - y0
    ms = 250 / mh
    dx = (W / ms - mw) / 2 - x0
    dy = 110 / ms - y0
    defs, shapes = svg_mark_defs_and_shapes(False, dx, dy, ms, "o")
    ws = 0.62
    ww = word_width(ws)
    word = svg_word((W - ww) / 2 + STROKE * ws / 2, 405, ws, WHITE, "wo")
    bands = "".join(
        f'<polygon points="{o},{H} {o + 260},{H} {o + 780},0 {o + 520},0" fill="#ffffff" fill-opacity="{a}"/>' for o, a in ((-380, 0.1), (900, 0.07))
    )
    return svg_doc(W, H, f"{bands}<defs>{defs}</defs>{shapes}{word}", "Valine", INK)


def scaled(svg: str, w: int, h: int) -> str:
    """The same SVG drawn at w x h pixels (its viewBox is kept)."""
    import re

    return re.sub(r'width="[\d.]+" height="[\d.]+"', f'width="{w}" height="{h}"', svg, count=1)


def render(svg: str, out: str, w: int, h: int) -> None:
    """Rasterize with headless Chrome, transparent where the SVG is."""
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "in.svg")
        with open(src, "w") as f:
            f.write(scaled(svg, w, h).replace("<svg ", '<svg style="display:block" ', 1))
        html = os.path.join(tmp, "in.html")
        with open(html, "w") as f:
            f.write(f'<html><body style="margin:0;background:transparent"><img src="in.svg" width="{w}" height="{h}" style="display:block"></body></html>')
        subprocess.run(
            [
                "google-chrome", "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
                "--default-background-color=00000000", f"--window-size={w},{h}", f"--user-data-dir={tmp}/profile",
                f"--screenshot={out}", f"file://{html}",
            ],
            check=True, capture_output=True, timeout=60,
        )


def size_of(svg: str) -> tuple[float, float]:
    import re

    m = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg)
    return float(m.group(1)), float(m.group(2))


def render_width(svg: str, out: str, width: int) -> None:
    w, h = size_of(svg)
    render(svg, out, width, round(width * h / w))


# ---------------------------------------------------------------------- main
def write(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)


def main() -> None:
    os.makedirs(os.path.join(PUBLIC, "source"), exist_ok=True)
    if os.path.exists(SOURCE):
        shutil.copyfile(SOURCE, os.path.join(PUBLIC, "source", "valine-logo-original.png"))

    write(os.path.join(PUBLIC, "valine-mark.svg"), mark_svg())
    write(os.path.join(PUBLIC, "valine-mark-light.svg"), mark_svg(light_bg=True, idp="n"))
    write(os.path.join(PUBLIC, "valine-logo.svg"), logo_svg())
    write(os.path.join(PUBLIC, "valine-logo-light.svg"), logo_svg(light_bg=True))
    write(os.path.join(PUBLIC, "valine-lockup.svg"), lockup_svg())
    write(os.path.join(PUBLIC, "valine-lockup-light.svg"), lockup_svg(light_bg=True))
    write(os.path.join(PUBLIC, "valine-wordmark.svg"), wordmark_svg())  # inline use: takes the text colour
    write(os.path.join(PUBLIC, "valine-wordmark-white.svg"), wordmark_svg(WHITE))
    write(os.path.join(PUBLIC, "valine-wordmark-ink.svg"), wordmark_svg(INK))

    render_width(logo_svg(), os.path.join(PUBLIC, "valine-logo.png"), 1600)
    render_width(logo_svg(light_bg=True), os.path.join(PUBLIC, "valine-logo-light.png"), 1600)
    render_width(mark_svg(pad=0.04), os.path.join(PUBLIC, "valine-mark.png"), 1024)

    # App icons: the mark on ink, rounded. Maskable keeps the mark inside the safe zone and fills the square.
    icon = lambda pad, r, idp: mark_svg(pad=pad, bg=INK, size=100, radius=r, idp=idp)
    render(icon(0.16, 22, "a"), os.path.join(PUBLIC, "icon-192.png"), 192, 192)
    render(icon(0.16, 22, "b"), os.path.join(PUBLIC, "icon-512.png"), 512, 512)
    render(icon(0.24, 0, "c"), os.path.join(PUBLIC, "icon-maskable-512.png"), 512, 512)

    # Next.js metadata files (app/): favicon.ico, icon.svg, apple-icon.png, opengraph-image.png
    write(os.path.join(APP, "icon.svg"), icon(0.14, 20, "f"))
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        sizes = (16, 32, 48)
        for n in sizes:
            render(icon(0.05, 18, f"i{n}"), os.path.join(tmp, f"{n}.png"), n, n)
        imgs = [Image.open(os.path.join(tmp, f"{n}.png")).convert("RGBA") for n in sizes]
        imgs[-1].save(os.path.join(APP, "favicon.ico"), sizes=[(n, n) for n in sizes], append_images=imgs[:-1])
        render(icon(0.18, 0, "p"), os.path.join(tmp, "apple.png"), 180, 180)
        Image.open(os.path.join(tmp, "apple.png")).convert("RGB").save(os.path.join(APP, "apple-icon.png"))
        render(og_svg(), os.path.join(tmp, "og.png"), 1200, 630)
        Image.open(os.path.join(tmp, "og.png")).convert("RGB").save(os.path.join(APP, "opengraph-image.png"))
    write(os.path.join(PUBLIC, "valine-og.svg"), og_svg())
    write(os.path.join(APP, "opengraph-image.alt.txt"), "Valine: a faceted silver V above the word VALINE, on black.")
    print("brand assets written")


if __name__ == "__main__":
    main()
