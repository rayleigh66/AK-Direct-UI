#!/usr/bin/env python3
"""
Test Kit v2 synthetic product photography generator (AOKING Direct V1.0).

Renders deterministic, studio-style product mockups with Pillow + numpy for
the 10 synthetic Test Kit products. Every image is clearly marked as synthetic
test data (corner watermark + woven "AOKING TESTKIT" label) and is bound to a
product colour / SKU by the installer.

Usage (bundled Python with Pillow):
  <python-with-pillow> test-kit/v2/tools/generate-product-images.py \
      [--out test-kit/v2/assets/products] [--only TK2-URBAN-01] [--preview]

Outputs per product:
  front.jpg, angle-45.jpg, side.jpg, back.jpg, detail-material.jpg,
  detail-function.jpg (primary colour) + front-<colour>.jpg per extra colour,
  plus assets/products/manifest.json (sha256 / dimensions / angle / colour).

Rendering: 2400x2400 internal canvas, LANCZOS downsample to 1200x1200 JPEG.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import pathlib
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

CW = 2400  # internal canvas
OUT = 1200  # delivered image size
FONT_DIR = pathlib.Path("/System/Library/Fonts/Supplemental")
FONT_CANDIDATES = {
    "bold": ["Arial Bold.ttf", "DIN Alternate Bold.ttf", "Arial.ttf"],
    "black": ["Arial Black.ttf", "DIN Condensed Bold.ttf", "Arial Bold.ttf"],
    "cond": ["DIN Condensed Bold.ttf", "Arial Narrow Bold.ttf", "Arial Bold.ttf"],
    "regular": ["Arial.ttf", "Arial Unicode.ttf"],
}

# ---------------------------------------------------------------------------
# Catalogue (mirrors data/catalog.mjs; kept in sync by tests/verify-assets)
# ---------------------------------------------------------------------------
PRODUCTS = [
    {
        "code": "TK2-URBAN-01", "type": "backpack", "label": "Urban Commuter 22L",
        "colors": [("obsidian", "#1d1e20"), ("slate", "#5a626c"), ("navy", "#1f2d4a")],
        "accent": "#d9642a", "trim": "#151618", "lining": "#d9c7a8",
        "material": "canvas", "feature": "laptop", "material_label": "Recycled 600D polyester",
        "feature_label": 'Padded 15.6" laptop sleeve',
    },
    {
        "code": "TK2-TREK-02", "type": "hiking", "label": "Trail Ridge 35L",
        "colors": [("moss", "#3f5a3a"), ("sand", "#c7b08a")],
        "accent": "#e8a33d", "trim": "#1b1d1a", "lining": "#c9d3c0",
        "material": "ripstop", "feature": "laptop", "material_label": "420D ripstop nylon",
        "feature_label": "Ventilated back panel + hip belt",
    },
    {
        "code": "TK2-VOYAGE-03", "type": "luggage", "label": "Voyage Carry-On 20\"",
        "colors": [("silver", "#c8ccd0"), ("champagne", "#c9a98a")],
        "accent": "#2b6cb0", "trim": "#2a2c2f", "lining": "#b9bdc2",
        "material": "polycarbonate", "feature": "wheels", "material_label": "Polycarbonate hard shell",
        "feature_label": "Silent spinner wheels + TSA lock",
    },
    {
        "code": "TK2-EXPAND-04", "type": "luggage", "label": "Voyage Check-In 28\"",
        "colors": [("graphite", "#3a3f45"), ("ivory", "#e6dfd1")],
        "accent": "#d9642a", "trim": "#1d1f22", "lining": "#b9bdc2",
        "material": "polycarbonate", "feature": "wheels", "material_label": "Polycarbonate + TPU expander",
        "feature_label": "Expandable zip layer + corner guards",
    },
    {
        "code": "TK2-MEET-05", "type": "briefcase", "label": "Executive Briefcase 15.6\"",
        "colors": [("espresso", "#4a3428"), ("charcoal", "#2b2d31")],
        "accent": "#c8a36a", "trim": "#241a14", "lining": "#d9c7a8",
        "material": "leather", "feature": "briefcase", "material_label": "Vegan full-grain leather",
        "feature_label": "Magnetic quick-access pocket",
    },
    {
        "code": "TK2-DUFFEL-06", "type": "duffel", "label": "Weekender Duffel 45L",
        "colors": [("olive", "#555a3d"), ("black", "#1f2022")],
        "accent": "#d7b26a", "trim": "#1c1b18", "lining": "#d9c7a8",
        "material": "waxed", "feature": "duffel", "material_label": "Waxed water-resistant canvas",
        "feature_label": "Separate shoe compartment",
    },
    {
        "code": "TK2-SLING-07", "type": "sling", "label": "Crossbody Sling 8L",
        "colors": [("signal", "#d9642a"), ("jet", "#1a1a1c")],
        "accent": "#f2b23e", "trim": "#19191b", "lining": "#e4d6bd",
        "material": "ripstop", "feature": "sling", "material_label": "Recycled ripstop nylon",
        "feature_label": 'Magnetic buckle + 11" tablet pocket',
    },
    {
        "code": "TK2-ORGANIZER-08", "type": "organizer", "label": "Tech Travel Organizer",
        "colors": [("slateblue", "#4b5f73"), ("graphite", "#2a2c2e")],
        "accent": "#e8a33d", "trim": "#1c1e21", "lining": "#e4d6bd",
        "material": "ballistic", "feature": "organizer", "material_label": "Ballistic nylon + elastic mesh",
        "feature_label": "7 elastic pockets + cable straps",
    },
    {
        "code": "TK2-COOLER-09", "type": "cooler", "label": "Trail Cooler Tote 18L",
        "colors": [("forest", "#2f4a3a"), ("cream", "#e5dcc8")],
        "accent": "#e8a33d", "trim": "#1b1d1a", "lining": "#e8e4da",
        "material": "tpu", "feature": "cooler", "material_label": "TPU-coated ripstop",
        "feature_label": "Closed-cell insulation + foil lining",
    },
    {
        "code": "TK2-KIDS-10", "type": "schoolbag", "label": "Junior School Backpack 16L",
        "colors": [("sky", "#4f86b8"), ("coral", "#d97a86")],
        "accent": "#f2b23e", "trim": "#1d2530", "lining": "#e4d6bd",
        "material": "canvas", "feature": "bottle", "material_label": "Recycled polyester",
        "feature_label": "Bottle pocket + reflective piping",
    },
]

ANGLES = ["front", "angle45", "side", "back", "detail-material", "detail-function"]


# ---------------------------------------------------------------------------
# Colour + math helpers
# ---------------------------------------------------------------------------
def rgb(hex_color: str) -> np.ndarray:
    h = hex_color.lstrip("#")
    return np.array([int(h[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


def mix(a, b, t):
    return a * (1.0 - t) + b * t


def lighten(c, t):
    return mix(c, np.array([1.0, 1.0, 1.0], dtype=np.float32), t)


def darken(c, t):
    return mix(c, np.array([0.02, 0.02, 0.02], dtype=np.float32), t)


def saturate(c, t):
    g = c.mean()
    return np.clip(mix(np.array([g, g, g], dtype=np.float32), c, t), 0.0, 1.0)


def ease(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def font(kind: str, size: int):
    for name in FONT_CANDIDATES[kind]:
        path = FONT_DIR / name
        if path.exists():
            try:
                return ImageFont.truetype(str(path), size)
            except Exception:
                pass
    try:
        return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", size)
    except Exception:
        return ImageFont.load_default()


_YY, _XX = np.mgrid[0:CW, 0:CW].astype(np.float32)
_NX = _XX / (CW - 1)
_NY = _YY / (CW - 1)


def gradient(c1, c2, angle_deg=90, c3=None, span=0.65):
    """Full-canvas linear gradient with optional midpoint colour."""
    a = math.radians(angle_deg)
    proj = _NX * math.cos(a) + _NY * math.sin(a)
    lo, hi = proj.min(), proj.max()
    t = (proj - lo) / max(1e-6, hi - lo)
    if c3 is not None:
        t2 = np.clip((t - 0.5) / 0.5, 0, 1)
        t1 = np.clip(t / 0.5, 0, 1)
        g = np.where((t < 0.5)[..., None], mix(c1, c3, t1[..., None]), mix(c3, c2, t2[..., None]))
    else:
        g = mix(c1, c2, t[..., None])
    return g.astype(np.float32)


def radial(c_in, c_out, cx=0.5, cy=0.42, radius=0.78):
    r = np.sqrt(((_NX - cx) / radius) ** 2 + ((_NY - cy) / radius) ** 2)
    t = ease(np.clip(r, 0.0, 1.0))[..., None]
    return mix(c_in, c_out, t).astype(np.float32)


# ---------------------------------------------------------------------------
# Raster layers
# ---------------------------------------------------------------------------
class Mask:
    """Wrapper around a PIL 'L' mask with blur helpers."""

    def __init__(self, arr: np.ndarray):
        self.a = np.clip(arr, 0.0, 1.0).astype(np.float32)

    @staticmethod
    def draw(fn):
        im = Image.new("L", (CW, CW), 0)
        fn(ImageDraw.Draw(im))
        return Mask(np.asarray(im, dtype=np.float32) / 255.0)

    @staticmethod
    def combine(masks, mode="add"):
        out = np.zeros((CW, CW), dtype=np.float32)
        for m in masks:
            if mode == "add":
                out = np.maximum(out, m.a)
            elif mode == "sub":
                out = np.clip(out - m.a, 0, 1)
            elif mode == "mul":
                out = out * m.a if out.any() else m.a
        return Mask(out)

    def __mul__(self, other):
        if isinstance(other, Mask):
            return Mask(self.a * other.a)
        if isinstance(other, np.ndarray):
            return Mask(self.a * other)
        return Mask(self.a * float(other))

    def __rmul__(self, other):
        return self.__mul__(other)

    def blur(self, radius: float):
        im = Image.fromarray((self.a * 255).astype(np.uint8))
        im = im.filter(ImageFilter.GaussianBlur(radius))
        return Mask(np.asarray(im, dtype=np.float32) / 255.0)

    def grow(self, px: int):
        # Downscale, dilate, upscale: much faster than a full-resolution max filter.
        small = Image.fromarray((self.a * 255).astype(np.uint8)).resize((CW // 4, CW // 4), Image.BILINEAR)
        small = small.filter(ImageFilter.MaxFilter(max(3, (px // 2) * 2 + 1)))
        small = small.resize((CW, CW), Image.BILINEAR)
        return Mask(np.asarray(small, dtype=np.float32) / 255.0)

    def shrink(self, px: int):
        small = Image.fromarray((self.a * 255).astype(np.uint8)).resize((CW // 4, CW // 4), Image.BILINEAR)
        small = small.filter(ImageFilter.MinFilter(max(3, (px // 2) * 2 + 1)))
        small = small.resize((CW, CW), Image.BILINEAR)
        return Mask(np.asarray(small, dtype=np.float32) / 255.0)

    def shifted(self, dx: int, dy: int):
        arr = np.zeros((CW, CW), dtype=np.float32)
        x0, x1 = max(0, dx), min(CW, CW + dx)
        y0, y1 = max(0, dy), min(CW, CW + dy)
        arr[y0:y1, x0:x1] = self.a[y0 - dy : y1 - dy, x0 - dx : x1 - dx]
        return Mask(arr)


class Layer:
    """RGBA premultiplied layer; `over` compositing and gradient fills."""

    def __init__(self):
        self.rgb = np.zeros((CW, CW, 3), dtype=np.float32)
        self.alpha = np.zeros((CW, CW), dtype=np.float32)

    def fill(self, mask: Mask, c1, c2=None, angle=90, op=1.0, c3=None):
        a = np.clip(mask.a * op, 0.0, 1.0)
        if c2 is None and c3 is None:
            g = c1 if isinstance(c1, np.ndarray) else rgb(c1)
            if not isinstance(c1, np.ndarray):
                g = c1
            g = np.broadcast_to(g.astype(np.float32), (CW, CW, 3)).copy()
        else:
            g = gradient(c1, c2, angle, c3)
        self.rgb = g * a[..., None] + self.rgb * (1.0 - a[..., None])
        self.alpha = a + self.alpha * (1.0 - a)

    def tint(self, mask: Mask, color, op: float = 1.0):
        """Blend colour onto existing pixels only where alpha already exists."""
        a = np.clip(mask.a * op, 0.0, 1.0) * self.alpha
        c = rgb(color) if isinstance(color, str) else color
        self.rgb = c * a[..., None] + self.rgb * (1.0 - a[..., None])

    def smooth(self, mask: Mask, mode="dark", factor=0.75, radius=24):
        m = mask.blur(radius).a if radius else mask.a
        if mode == "dark":
            self.rgb *= (1.0 - m * (1.0 - factor))[..., None]
        elif mode == "light":
            self.rgb += (1.0 - self.rgb) * (m * (1.0 - factor))[..., None]
        elif mode == "tint":
            self.rgb = self.rgb * (1 - m[..., None]) + m[..., None] * factor

    def composite_over(self, base: np.ndarray) -> np.ndarray:
        a = np.clip(self.alpha, 0.0, 1.0)[..., None]
        return np.clip(base * (1.0 - a) + self.rgb, 0.0, 1.0)

    def to_pil(self) -> Image.Image:
        a = np.clip(self.alpha, 1e-6, 1.0)
        straight = np.clip(self.rgb / a[..., None], 0.0, 1.0)
        rgba = np.concatenate([straight, np.clip(self.alpha, 0, 1)[..., None]], axis=-1)
        return Image.fromarray((rgba * 255).astype(np.uint8), "RGBA")

    def affine(self, coeffs, resample=Image.BICUBIC):
        """Warp the layer through an affine matrix (a,b,c,d,e,f): x'=ax+by+c, y'=dx+ey+f."""
        pil = self.to_pil()
        warped = pil.transform((CW, CW), Image.AFFINE, coeffs, resample=resample)
        arr = np.asarray(warped, dtype=np.float32) / 255.0
        out = Layer()
        out.alpha = arr[..., 3]
        out.rgb = arr[..., :3] * out.alpha[..., None]
        return out


# ---------------------------------------------------------------------------
# Drawing primitives (masks)
# ---------------------------------------------------------------------------
def m_rrect(box, radius, **kw):
    x0, y0, x1, y1 = box
    return Mask.draw(lambda d: d.rounded_rectangle(box, radius=radius, fill=255, **kw))


def m_ellipse(box):
    return Mask.draw(lambda d: d.ellipse(box, fill=255))


def m_poly(points):
    return Mask.draw(lambda d: d.polygon(points, fill=255))


def m_multi(*fns):
    def draw(d):
        for fn in fns:
            fn(d)
    return Mask.draw(draw)


def m_stroke(points, width, cap=True):
    def draw(d):
        pts = [(float(x), float(y)) for x, y in points]
        d.line(pts, fill=255, width=int(width), joint="curve")
        if cap:
            r = width / 2.0
            for x, y in (pts[0], pts[-1]):
                d.ellipse((x - r, y - r, x + r, y + r), fill=255)
    return Mask.draw(draw)


def m_rrect_stroke(box, radius, width):
    def draw(d):
        d.rounded_rectangle(box, radius=radius, outline=255, width=int(width))
    return Mask.draw(draw)


def bez(p0, p1, p2, p3, n=36):
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def arc_pts(cx, cy, rx, ry, a0, a1, n=40):
    pts = []
    for i in range(n + 1):
        a = math.radians(a0 + (a1 - a0) * i / n)
        pts.append((cx + rx * math.cos(a), cy + ry * math.sin(a)))
    return pts


def stitch(d, pts, dash=18, gap=12, width=5, fill=(255, 255, 255)):
    """Draw a dashed stitch line along a polyline."""
    if len(pts) < 2:
        return
    # resample
    total = 0.0
    segs = []
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        length = math.hypot(x1 - x0, y1 - y0)
        segs.append((x0, y0, x1, y1, length))
        total += length
    pos = 0.0
    while pos < total:
        end = min(total, pos + dash)
        # find points
        def point_at(s):
            acc = 0.0
            for x0, y0, x1, y1, length in segs:
                if s <= acc + length or length == 0:
                    t = 0.0 if length == 0 else (s - acc) / length
                    return (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
                acc += length
            return (segs[-1][2], segs[-1][3])
        p0 = point_at(pos)
        p1 = point_at(end)
        d.line([p0, p1], fill=fill, width=width)
        pos += dash + gap


# ---------------------------------------------------------------------------
# Studio background
# ---------------------------------------------------------------------------
def studio_background(seed: int, warm: bool = True) -> np.ndarray:
    rng = np.random.default_rng(seed)
    bg = radial(
        rgb("#f6f5f2") if warm else rgb("#f4f5f6"),
        rgb("#cfccc5") if warm else rgb("#c9ccd0"),
        cx=0.50,
        cy=0.40,
        radius=0.82,
    )
    # Floor sweep: subtle horizon and brighter pool near the product.
    floor = np.clip((_NY - 0.66) / 0.34, 0, 1)
    floor_col = rgb("#dad6ce") if warm else rgb("#d4d6d8")
    bg = bg * (1 - floor[..., None] * 0.42) + floor_col * (floor[..., None] * 0.42)
    pool = np.exp(-((( _NX - 0.5) / 0.38) ** 2 + ((_NY - 0.82) / 0.14) ** 2))
    bg = bg + (rgb("#ffffff") - bg) * (pool[..., None] * 0.28)
    # Soft vignette.
    r = np.sqrt(((_NX - 0.5) / 0.62) ** 2 + ((_NY - 0.48) / 0.62) ** 2)
    vig = ease(np.clip((r - 0.55) / 0.6, 0, 1))
    bg = bg * (1 - vig[..., None] * 0.20)
    # Film grain.
    grain = rng.normal(0.0, 1.0, (CW, CW, 1)).astype(np.float32)
    bg = bg + grain * 0.006
    return np.clip(bg, 0, 1).astype(np.float32)


def add_contact_shadow(bg: np.ndarray, cx: float, cy: float, rx: float, ry: float, strength=0.5, blur=60, skew=0.0):
    mask = Mask.draw(lambda d: d.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=255)).blur(blur)
    if skew:
        mask = mask.shifted(int(skew), 0)
    a = mask.a[..., None] * strength
    return bg * (1.0 - a)


def add_cast_shadow(bg: np.ndarray, mask: Mask, dx=130, dy=60, blur=70, strength=0.28):
    shifted = mask.shifted(dx, dy).blur(blur)
    a = shifted.a[..., None] * strength
    return bg * (1.0 - a)


def add_vignette(img: np.ndarray, amount=0.14):
    r = np.sqrt(((_NX - 0.5) / 0.62) ** 2 + ((_NY - 0.5) / 0.62) ** 2)
    vig = ease(np.clip((r - 0.58) / 0.62, 0, 1))
    return img * (1 - vig[..., None] * amount)


# ---------------------------------------------------------------------------
# Shared product details
# ---------------------------------------------------------------------------
def palette_for(color_hex: str, accent: str, trim: str, lining: str):
    body = saturate(rgb(color_hex), 1.05)
    return {
        "body": body,
        "body_hi": lighten(body, 0.28),
        "body_lo": darken(body, 0.42),
        "body_deep": darken(body, 0.62),
        "panel": lighten(body, 0.10) if body.mean() < 0.6 else darken(body, 0.12),
        "panel_lo": darken(body, 0.28),
        "trim": rgb(trim),
        "trim_hi": lighten(rgb(trim), 0.26),
        "metal": rgb("#c9ccd1"),
        "metal_hi": rgb("#f1f3f5"),
        "metal_lo": rgb("#7b8087"),
        "accent": rgb(accent),
        "lining": rgb(lining),
        "lining_lo": darken(rgb(lining), 0.34),
        "thread": lighten(body, 0.55) if body.mean() < 0.55 else darken(body, 0.5),
        "white": np.array([0.97, 0.97, 0.96], dtype=np.float32),
        "black": np.array([0.05, 0.05, 0.055], dtype=np.float32),
    }


def add_logo_patch(layer: Layer, cx: float, cy: float, w: float, h: float, pal, dark_bg=True, angle=0.0):
    """Woven brand label: AOKING / TESTKIT / SYNTHETIC."""
    box = (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
    r = h * 0.22
    shadow = m_rrect((box[0] + 10, box[1] + 14, box[2] + 10, box[3] + 14), r)
    layer.fill(shadow.blur(10), pal["body_deep"], op=0.55)
    base = m_rrect(box, r)
    base_col = rgb("#2b2b2d") if dark_bg else rgb("#efe9dc")
    layer.fill(base, lighten(base_col, 0.10), darken(base_col, 0.25), 100)
    # woven rib texture clipped to the patch
    rib = (0.5 + 0.5 * np.sin(_XX * 0.8)) * 0.10
    layer.rgb = np.clip(layer.rgb + (rib * base.a)[..., None] - 0.05 * base.a[..., None], 0, 1)
    edge = m_rrect_stroke(box, r, max(4, int(h * 0.055)))
    layer.fill(edge, lighten(base_col, 0.42), op=0.8)
    # draw text on a temporary RGBA overlay
    overlay = Image.new("RGBA", (CW, CW), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    light_text = (245, 241, 232, 255) if dark_bg else (38, 34, 30, 255)
    sub_text = (230, 170, 80, 255) if dark_bg else (150, 92, 34, 255)
    f1 = font("black", int(h * 0.40))
    f2 = font("bold", int(h * 0.20))
    # rotate text if needed
    tile = Image.new("RGBA", (int(w * 1.4), int(h * 1.2)), (0, 0, 0, 0))
    td = ImageDraw.Draw(tile)
    tw = int(w * 1.4)
    th = int(h * 1.2)
    a = td.textbbox((0, 0), "AOKING", font=f1)
    td.text(((tw - (a[2] - a[0])) / 2 - a[0], th * 0.10 - a[1]), "AOKING", font=f1, fill=light_text)
    b = td.textbbox((0, 0), "TESTKIT · SYNTHETIC", font=f2)
    td.text(((tw - (b[2] - b[0])) / 2 - b[0], th * 0.62 - b[1]), "TESTKIT · SYNTHETIC", font=f2, fill=sub_text)
    if angle:
        tile = tile.rotate(angle, resample=Image.BICUBIC, expand=False)
    overlay.alpha_composite(tile, (int(cx - tw / 2), int(cy - th / 2)))
    arr = np.asarray(overlay, dtype=np.float32) / 255.0
    # clip the overlay to the patch mask
    clip = base.a
    oa = arr[..., 3] * clip
    layer.rgb = arr[..., :3] * oa[..., None] + layer.rgb * (1 - oa[..., None])
    layer.alpha = oa + layer.alpha * (1 - oa)


def add_zipper(layer: Layer, pts, tape_w: float, pal, teeth=True, pull_at_end=True, tape_col=None, metal=True):
    """Zipper tape + teeth + pull tab along a polyline."""
    tape_col = pal["trim"] if tape_col is None else tape_col
    tape = m_stroke(pts, tape_w)
    layer.fill(tape, darken(tape_col, 0.1), lighten(tape_col, 0.10), 90)
    # groove highlight
    inner = m_stroke(pts, max(4, tape_w * 0.16))
    layer.fill(inner, lighten(tape_col, 0.32), op=0.55)
    if teeth:
        pts_list = list(pts)
        cum = [0.0]
        for i in range(1, len(pts_list)):
            cum.append(cum[-1] + math.hypot(pts_list[i][0] - pts_list[i - 1][0], pts_list[i][1] - pts_list[i - 1][1]))
        total = cum[-1]
        step = max(11.0, tape_w * 0.30)
        n = max(2, int(total / step))
        teeth_mask = Mask.draw(lambda d: None)
        tm = Image.new("L", (CW, CW), 0)
        td = ImageDraw.Draw(tm)
        for i in range(n + 1):
            s = total * i / n
            for j in range(len(pts_list) - 1):
                if s <= cum[j + 1] or j == len(pts_list) - 2:
                    seg = max(1e-6, cum[j + 1] - cum[j])
                    t = (s - cum[j]) / seg
                    x = pts_list[j][0] + (pts_list[j + 1][0] - pts_list[j][0]) * t
                    y = pts_list[j][1] + (pts_list[j + 1][1] - pts_list[j][1]) * t
                    dx = (pts_list[j + 1][0] - pts_list[j][0]) / seg
                    dy = (pts_list[j + 1][1] - pts_list[j][1]) / seg
                    nx, ny = -dy, dx
                    hw = tape_w * 0.235
                    hh = max(3.0, tape_w * 0.085)
                    p1 = (x + nx * hw, y + ny * hw)
                    p2 = (x - nx * hw, y - ny * hw)
                    td.line([p1, p2], fill=255, width=int(hh * 2))
                    break
        teeth_arr = Mask(np.asarray(tm, dtype=np.float32) / 255.0)
        layer.fill(teeth_arr, mix(pal["metal_hi"], pal["metal_lo"], 0.42) if metal else pal["trim_hi"], pal["metal_lo"] if metal else pal["trim"], 90, op=0.88)
    if pull_at_end and len(pts) >= 2:
        ex, ey = pts[-1]
        px, py = pts[-2]
        dx = ex - px
        dy = ey - py
        ln = math.hypot(dx, dy) or 1.0
        ux, uy = dx / ln, dy / ln
        # slider
        sx, sy = ex + ux * tape_w * 0.25, ey + uy * tape_w * 0.25
        slider = m_rrect((sx - tape_w * 0.46, sy - tape_w * 0.34, sx + tape_w * 0.46, sy + tape_w * 0.34), tape_w * 0.20)
        layer.fill(slider, pal["metal_hi"], pal["metal_lo"], 120)
        layer.fill(m_rrect_stroke((sx - tape_w * 0.46, sy - tape_w * 0.34, sx + tape_w * 0.46, sy + tape_w * 0.34), tape_w * 0.20, 5), pal["black"], op=0.5)
        # pull tab (slim woven/plastic puller with a cord loop)
        tx, ty = sx + ux * tape_w * 0.88, sy + uy * tape_w * 0.88
        px0, py0 = tx - tape_w * 0.17, ty - tape_w * 0.55
        px1, py1 = tx + tape_w * 0.17, ty + tape_w * 0.62
        pull = m_rrect((px0, py0, px1, py1), tape_w * 0.16)
        layer.fill(pull.shifted(4, 8).blur(6), pal["black"], op=0.35)
        layer.fill(pull, pal["trim_hi"] if metal else pal["accent"], pal["trim"] if metal else darken(pal["accent"], 0.3), 90)
        layer.fill(m_rrect_stroke((px0, py0, px1, py1), tape_w * 0.16, 4), pal["black"], op=0.5)
        hole = m_ellipse((tx - tape_w * 0.075, ty + tape_w * 0.30, tx + tape_w * 0.075, ty + tape_w * 0.48))
        layer.fill(hole, pal["black"], op=0.85)


def add_strap(layer: Layer, pts, width, pal, color=None, stitch_color=None, pad=False):
    """Webbing / padded strap along a polyline with edge stitching."""
    color = pal["trim"] if color is None else color
    base = m_stroke(pts, width)
    layer.fill(base, lighten(color, 0.14), darken(color, 0.22), 90)
    # subtle side shading
    edge = m_stroke(pts, width)
    layer.rgb *= (1 - edge.a[..., None] * 0.0)
    # weave ribs
    if stitch_color is not None:
        stitch_mask = Mask.draw(lambda d: None)
        im = Image.new("L", (CW, CW), 0)
        dd = ImageDraw.Draw(im)
        stitch(dd, pts, dash=max(10, width * 0.20), gap=max(8, width * 0.16), width=max(3, int(width * 0.06)), fill=255)
        sm = Mask(np.asarray(im, dtype=np.float32) / 255.0)
        layer.fill(sm, stitch_color, op=0.75)
    # centre highlight
    hi = m_stroke(pts, max(3.0, width * 0.12))
    layer.fill(hi, lighten(color, 0.42), op=0.35)


def add_handle(layer: Layer, p_top_l, p_top_r, arch_h, width, pal, color=None):
    color = pal["trim"] if color is None else color
    cx = (p_top_l[0] + p_top_r[0]) / 2
    half = abs(p_top_r[0] - p_top_l[0]) / 2
    p0 = p_top_l
    p1 = (p_top_l[0] + half * 0.25, p_top_l[1] - arch_h)
    p2 = (p_top_r[0] - half * 0.25, p_top_r[1] - arch_h)
    p3 = p_top_r
    pts = bez(p0, p1, p2, p3, 40)
    # shadow under handle
    layer.fill(m_stroke(pts, width * 1.25).shifted(8, 16).blur(10), pal["body_deep"], op=0.34)
    layer.fill(m_stroke(pts, width), lighten(color, 0.22), darken(color, 0.28), 90)
    hi = m_stroke(pts, max(4.0, width * 0.16))
    layer.fill(hi, lighten(color, 0.55), op=0.45)
    st = Image.new("L", (CW, CW), 0)
    dd = ImageDraw.Draw(st)
    stitch(dd, pts, dash=width * 0.22, gap=width * 0.16, width=max(3, int(width * 0.07)), fill=255)
    layer.fill(Mask(np.asarray(st, dtype=np.float32) / 255.0), lighten(color, 0.5), op=0.55)


def add_buckle(layer: Layer, cx, cy, w, h, pal, horizontal=True):
    r = min(w, h) * 0.28
    outer = m_rrect((cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), r)
    layer.fill(outer.shifted(6, 10).blur(8), pal["body_deep"], op=0.45)
    layer.fill(outer, pal["trim_hi"] if horizontal else pal["trim"], pal["trim"], 90)
    inner = m_rrect((cx - w * 0.34, cy - h * 0.24, cx + w * 0.34, cy + h * 0.24), r * 0.5)
    layer.fill(inner, pal["black"], op=0.88)
    shine = m_rrect((cx - w * 0.30, cy - h * 0.34, cx + w * 0.30, cy - h * 0.14), r * 0.4)
    layer.fill(shine, pal["white"], op=0.30)


def add_mesh(layer: Layer, box, radius, pal, base_col=None, alpha=0.85, cell=26):
    base_col = darken(pal["body"], 0.42) if base_col is None else base_col
    m = m_rrect(box, radius)
    layer.fill(m, darken(base_col, 0.18), lighten(base_col, 0.10), 90, op=alpha)
    # mesh grid clipped to the mask
    grid = np.zeros((CW, CW), dtype=np.float32)
    x0, y0, x1, y1 = [int(v) for v in box]
    ys = np.arange(max(0, y0), min(CW, y1))
    xs = np.arange(max(0, x0), min(CW, x1))
    if len(ys) and len(xs):
        gx = np.abs(((np.arange(CW) % cell) / cell) - 0.5) * 2
        gy = np.abs(((np.arange(CW) % cell) / cell) - 0.5) * 2
        grid[np.ix_(ys, xs)] = np.clip(1.0 - np.minimum(gx[None, xs], gy[ys, None]) * 1.05, 0, 1)
    gm = Mask(grid * m.a)
    layer.fill(gm, lighten(base_col, 0.34), lighten(base_col, 0.10), 90, op=0.55)
    layer.fill(m_rrect_stroke(box, radius, 8), pal["trim"], op=0.7)


def add_reflective_strip(layer: Layer, pts, width, pal):
    layer.fill(m_stroke(pts, width), rgb("#f3f4f2"), rgb("#b9bdc2"), 90)
    hi = m_stroke(pts, max(3, width * 0.28))
    layer.fill(hi, rgb("#ffffff"), op=0.5)


def add_seam(x_draw, box, radius, inset, pal, low=False):
    """Return points along a rounded-rect seam for stitching."""
    x0, y0, x1, y1 = box
    return None


def stitch_roundrect(d, box, r, inset=22, dash=18, gap=13, width=5, fill=(255, 255, 255)):
    x0, y0, x1, y1 = box
    x0 += inset
    y0 += inset
    x1 -= inset
    y1 -= inset
    r = max(4, r - inset)
    pts = []
    # top edge
    pts += [(x0 + r, y0), (x1 - r, y0)]
    # top-right arc
    pts += arc_pts(x1 - r, y0 + r, r, r, -90, 0)
    pts += [(x1, y0 + r), (x1, y1 - r)]
    pts += arc_pts(x1 - r, y1 - r, r, r, 0, 90)
    pts += [(x1 - r, y1), (x0 + r, y1)]
    pts += arc_pts(x0 + r, y1 - r, r, r, 90, 180)
    pts += [(x0, y1 - r), (x0, y0 + r)]
    pts += arc_pts(x0 + r, y0 + r, r, r, 180, 270)
    stitch(d, pts, dash=dash, gap=gap, width=width, fill=fill)


def add_stitching(layer: Layer, box, radius, inset, color, dash=18, gap=13, width=5, op=0.85):
    im = Image.new("L", (CW, CW), 0)
    d = ImageDraw.Draw(im)
    stitch_roundrect(d, box, radius, inset=inset, dash=dash, gap=gap, width=width, fill=255)
    layer.fill(Mask(np.asarray(im, dtype=np.float32) / 255.0), color, op=op)


def material_texture(kind: str, layer: Layer, mask: Mask, base_hex: str, strength=0.5):
    """Overlay a material micro-texture clipped to a mask."""
    body = rgb(base_hex) if isinstance(base_hex, str) else base_hex
    if kind == "canvas":
        wx = 0.5 + 0.5 * np.sin(_XX * 1.35 + np.sin(_YY * 0.05) * 0.9)
        wy = 0.5 + 0.5 * np.sin(_YY * 1.35 + np.sin(_XX * 0.05) * 0.9)
        tex = (wx * wy - 0.25) * strength * 0.55
    elif kind == "ripstop":
        grid = np.minimum(np.abs((_XX % 30) - 15) / 15, np.abs((_YY % 30) - 15) / 15)
        tex = (grid - 0.55) * strength * 0.55
    elif kind == "ballistic":
        grid = np.minimum(np.abs((_XX % 26) - 13) / 13, np.abs((_YY % 26) - 13) / 13)
        tex = (grid - 0.55) * strength * 0.55
    elif kind == "leather":
        rng = np.random.default_rng(11)
        n = rng.normal(0, 1, (CW // 4, CW // 4)).astype(np.float32)
        n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8)).resize((CW, CW), Image.BICUBIC), dtype=np.float32) / 255.0
        tex = (n - 0.5) * strength * 0.55
        grain = np.sin(_XX * 0.9 + np.sin(_YY * 0.07) * 1.5) * 0.5 + 0.5
        tex += (grain - 0.5) * strength * 0.22
    elif kind == "polycarbonate":
        band = np.sin(_XX * 0.011 + np.sin(_YY * 0.0022) * 1.6) * 0.5 + 0.5
        tex = (band - 0.5) * strength * 0.22
    elif kind == "tpu":
        tex = (0.5 + 0.5 * np.sin((_XX + _YY) * 0.12)) * 0.14 * strength
    elif kind == "waxed":
        wx = 0.5 + 0.5 * np.sin(_XX * 1.1 + np.sin(_YY * 0.04) * 1.1)
        wy = 0.5 + 0.5 * np.sin(_YY * 1.1 + np.sin(_XX * 0.04) * 1.1)
        rng = np.random.default_rng(7)
        n = rng.normal(0, 1, (CW, CW)).astype(np.float32)
        tex = (wx * wy - 0.25 + n * 0.10) * strength * 0.55
    else:
        tex = np.zeros((CW, CW), dtype=np.float32)
    m = mask.a * tex
    layer.rgb = np.clip(layer.rgb + m[..., None] * 0.34, 0, 1)
    # soft-light style contrast modulation
    layer.rgb = np.clip(layer.rgb + (m[..., None] * (body - 0.5)) * 0.30, 0, 1)


# ---------------------------------------------------------------------------
# Generic bag parts
# ---------------------------------------------------------------------------
def soft_lighting(layer: Layer, body_mask: Mask, cx=1180, cy=1050, rx=620, ry=760, key=0.55, rim=0.4, rim_side="right"):
    """Studio key light from upper-left + rim light on the opposite edge."""
    # key highlight (soft elliptical glow from upper-left)
    hi = np.exp(-(((_NX - 0.42) / 0.26) ** 2 + ((_NY - 0.36) / 0.34) ** 2))
    hi *= body_mask.a
    layer.rgb = layer.rgb + (1.0 - layer.rgb) * (hi[..., None] * key * 0.55)
    # rim highlight on right/left edge
    edge = body_mask.a - body_mask.shrink(26).a
    if rim_side == "right":
        side_weight = np.clip((_NX - 0.56) / 0.22, 0, 1)
    else:
        side_weight = np.clip((0.44 - _NX) / 0.22, 0, 1)
    rim_m = edge * side_weight * rim
    layer.rgb = layer.rgb + (1.0 - layer.rgb) * rim_m[..., None]
    # lower falloff
    low = np.clip((_NY - 0.62) / 0.28, 0, 1) * body_mask.a
    layer.rgb = layer.rgb * (1.0 - low[..., None] * 0.16)


def draw_brand_patch_small(layer: Layer, cx, cy, w, h, pal):
    add_logo_patch(layer, cx, cy, w, h, pal, dark_bg=True)


# ---------------------------------------------------------------------------
# Product renderers
# ---------------------------------------------------------------------------
def draw_backpack(layer: Layer, prod, pal, variant="backpack", view="front"):
    """Front (or back) view for backpack / hiking / schoolbag."""
    body_col = pal["body"]
    # ---- back view ---------------------------------------------------------
    if view == "back":
        body = (800, 580, 1600, 1780)
        r = 190
        silhouette = m_rrect(body, r)
        # shoulder straps behind body (padded S-curves)
        for sx, sgn in ((980, -1), (1420, 1)):
            pts = bez((sx, 640), (sx + sgn * 240, 820), (sx + sgn * 300, 1250), (sx + sgn * 120, 1620), 40)
            add_strap(layer, pts, 130, pal, color=darken(pal["body"], 0.25), stitch_color=pal["thread"], pad=True)
            pts2 = bez((sx, 660), (sx + sgn * 200, 860), (sx + sgn * 250, 1240), (sx + sgn * 100, 1580), 40)
            layer.fill(m_stroke(pts2, 70).blur(6), darken(pal["body"], 0.45), op=0.35)
        # body
        layer.fill(silhouette.shifted(14, 22).blur(26), pal["body_deep"], op=0.45)
        layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 120, c3=pal["body"])
        material_texture(prod["material"], layer, silhouette, pal["body"], 0.55 if prod["material"] != "polycarbonate" else 0.15)
        # back panel padding: two channels
        panel = m_rrect((900, 700, 1500, 1680), 110)
        layer.fill(panel, lighten(pal["body"], 0.16), darken(pal["body"], 0.30), 100, op=0.92)
        material_texture("ripstop", layer, panel, pal["body"], 0.35)
        for x0, x1 in ((960, 1170), (1230, 1440)):
            pad = m_rrect((x0, 760, x1, 1620), 78)
            layer.fill(pad, lighten(pal["body"], 0.26), darken(pal["body"], 0.16), 90, op=0.9)
            layer.fill(pad.blur(18).shifted(10, 14), pal["body_deep"], op=0.28)
            # mesh channels
            im = Image.new("L", (CW, CW), 0)
            dd = ImageDraw.Draw(im)
            for yy in range(800, 1600, 34):
                dd.line([(x0 + 26, yy), (x1 - 26, yy)], fill=255, width=9)
            layer.fill(Mask(np.asarray(im, dtype=np.float32) / 255.0) * pad.a, darken(pal["body"], 0.38), op=0.45)
        # centre spine
        layer.fill(m_rrect((1180, 740, 1220, 1640), 18), darken(pal["body"], 0.35), op=0.65)
        # top haul handle
        add_handle(layer, (1070, 620), (1330, 620), 90, 44, pal)
        # luggage pass-through strap
        add_strap(layer, [(930, 1080), (1470, 1080)], 54, pal, color=pal["trim"])
        add_buckle(layer, 1200, 1080, 70, 76, pal)
        # logo patch bottom
        draw_brand_patch_small(layer, 1200, 1560, 250, 96, pal)
        add_stitching(layer, (830, 610, 1570, 1750), 180, 26, pal["thread"], op=0.6)
        soft_lighting(layer, silhouette, key=0.32, rim=0.36)
        return silhouette

    # ---- front view --------------------------------------------------------
    # side mesh pockets peeking behind the lower body
    for box in ((716, 1360, 846, 1670), (1554, 1360, 1684, 1670)):
        add_mesh(layer, box, 58, pal, base_col=darken(pal["body"], 0.52), alpha=0.92)
    # shoulder strap tops peeking just behind the top corners
    for sx, sgn in ((880, -1), (1520, 1)):
        pts = bez((sx, 720), (sx + sgn * 70, 590), (sx + sgn * 120, 630), (sx + sgn * 108, 780), 20)
        add_strap(layer, pts, 58, pal, color=darken(pal["body"], 0.34), stitch_color=pal["thread"])
    body = (760, 560, 1640, 1790)
    r = 200
    silhouette = m_rrect(body, r)
    tip = m_ellipse((760, 540, 1640, 760))  # softer top
    silhouette = Mask.combine([silhouette, tip])
    # shadow + body
    layer.fill(silhouette.shifted(16, 26).blur(30), pal["body_deep"], op=0.42)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 125, c3=pal["body"])
    material_texture(prod["material"], layer, silhouette, pal["body"], 0.5 if prod["material"] != "polycarbonate" else 0.15)
    # bottom base panel
    base = m_rrect((790, 1610, 1610, 1795), 120)
    layer.fill(m_rrect((790, 1620, 1610, 1800), 130), darken(pal["body"], 0.42), darken(pal["body"], 0.62), 90, op=0.55)
    # top lid panel
    lid = m_rrect((790, 575, 1610, 905), 165)
    layer.fill(lid, lighten(pal["body"], 0.13), pal["body"], 100, op=0.92)
    material_texture(prod["material"], layer, lid, pal["body"], 0.4)
    # lid seam
    layer.fill(m_stroke(bez((800, 905), (980, 960), (1420, 960), (1600, 905), 30), 12).blur(3), pal["body_deep"], op=0.55)
    # lid zipper
    add_zipper(layer, bez((850, 880), (1030, 925), (1370, 925), (1550, 880), 30), 44, pal, pull_at_end=True)
    # front pocket
    pocket = m_rrect((880, 1130, 1520, 1680), 120)
    layer.fill(pocket.shifted(14, 20).blur(22), pal["body_deep"], op=0.34)
    layer.fill(pocket, lighten(pal["body"], 0.12), darken(pal["body"], 0.26), 105, c3=pal["body"])
    material_texture(prod["material"], layer, pocket, pal["body"], 0.42)
    add_stitching(layer, (880, 1130, 1520, 1680), 120, 26, pal["thread"], op=0.72)
    add_zipper(layer, bez((930, 1190), (1080, 1235), (1320, 1235), (1470, 1190), 24), 40, pal, pull_at_end=True)
    # vertical centre seam on pocket
    layer.fill(m_stroke([(1200, 1260), (1200, 1650)], 9), pal["body_deep"], op=0.4)
    # brand patch
    draw_brand_patch_small(layer, 1200, 1470, 270, 104, pal)
    # variant details
    if variant == "hiking":
        # compression straps + buckles
        for yy in (1010, 1390):
            add_strap(layer, [(770, yy), (1630, yy)], 46, pal, color=pal["trim"], stitch_color=pal["thread"])
            add_buckle(layer, 990, yy, 86, 74, pal)
        # daisy chain loops
        for x in range(900, 1520, 110):
            loop = m_rrect((x - 26, 1020, x + 26, 1080), 22)
            layer.fill(loop, pal["trim_hi"], pal["trim"], 90)
        # trekking pole loops + rope accent
        add_strap(layer, [(1630, 980), (1700, 1120), (1690, 1320)], 30, pal, color=pal["accent"])
        add_buckle(layer, 1700, 1130, 54, 62, pal)
        layer.fill(m_ellipse((820, 760, 900, 840)), pal["accent"])
        layer.fill(m_ellipse((840, 780, 880, 820)), lighten(pal["accent"], 0.5))
    elif variant == "schoolbag":
        # reflective piping + playful front pocket trim + bottle pocket
        add_reflective_strip(layer, bez((840, 1085), (1010, 1115), (1390, 1115), (1560, 1085), 30), 18, pal)
        layer.fill(m_rrect((900, 1280, 1500, 1320), 16), pal["accent"], op=0.9)
        add_reflective_strip(layer, [(900, 1710), (1500, 1710)], 16, pal)
        # star patch
        cxp, cyp = 1010, 1530
        pts = []
        for i in range(10):
            ang = math.radians(-90 + i * 36)
            rr = 58 if i % 2 == 0 else 26
            pts.append((cxp + rr * math.cos(ang), cyp + rr * math.sin(ang)))
        star = m_poly(pts).blur(2)
        layer.fill(star, pal["accent"], op=0.95)
        layer.fill(star.shrink(5), lighten(pal["accent"], 0.35), op=0.6)
        # bottle pocket outline highlight on right
        layer.fill(m_rrect_stroke((1580, 1280, 1700, 1630), 62, 10), pal["accent"], op=0.8)
    else:
        # urban: small reflective tab + accent zip pulls
        layer.fill(m_rrect((1330, 1420, 1430, 1462), 18), pal["accent"], op=0.9)
        add_reflective_strip(layer, [(1338, 1432), (1422, 1432)], 8, pal)
    # top handle
    add_handle(layer, (1075, 590), (1325, 590), 96, 46, pal)
    # seams / stitching
    add_stitching(layer, body, r, 28, pal["thread"], op=0.55)
    layer.fill(m_stroke(bez((790, 930), (980, 985), (1420, 985), (1610, 930), 30), 10).blur(2), pal["body_deep"], op=0.4)
    # side zipper on right gusset
    add_zipper(layer, bez((1590, 1000), (1640, 1150), (1640, 1350), (1600, 1500), 20), 30, pal, pull_at_end=True)
    soft_lighting(layer, silhouette, key=0.62, rim=0.48, rim_side="left")
    # bottom ambient occlusion
    ao = np.clip((_NY - 0.715) / 0.07, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.30)
    return silhouette


def draw_luggage(layer: Layer, prod, pal, variant=None, view="front"):
    """Hard-shell spinner suitcase, front/back view."""
    body = (840, 700, 1580, 1740)
    r = 150
    silhouette = m_rrect(body, r)
    # telescopic handle behind
    if view == "front":
        for hx in (1040, 1380):
            layer.fill(m_rrect((hx - 26, 420, hx + 26, 760), 20), pal["metal"], pal["metal_lo"], 90)
            layer.fill(m_rrect((hx - 10, 430, hx + 6, 750), 8), pal["metal_hi"], op=0.6)
        grip = m_rrect((960, 360, 1460, 455), 46)
        layer.fill(grip, pal["trim_hi"], pal["trim"], 90)
        layer.fill(m_rrect((985, 375, 1435, 402), 14), pal["white"], op=0.22)
    # wheels behind body
    for wx in (960, 1460):
        wheel = m_ellipse((wx - 78, 1730, wx + 78, 1886))
        layer.fill(wheel, pal["trim"], pal["black"], 100)
        hub = m_ellipse((wx - 34, 1774, wx + 34, 1842))
        layer.fill(hub, pal["metal_hi"], pal["metal_lo"], 120)
    # body shadow + fill
    layer.fill(silhouette.shifted(18, 26).blur(30), pal["body_deep"], op=0.42)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
    # hard-shell vertical ribs (smooth moulded channels)
    ribs = np.zeros((CW, CW), dtype=np.float32)
    for x in range(900, 1550, 92):
        d = np.abs(_XX - x)
        ribs = np.maximum(ribs, np.exp(-(d / 26) ** 2))
    rib_mask = Mask(ribs * silhouette.a)
    layer.rgb = layer.rgb * (1 - rib_mask.a[..., None] * 0.16) + lighten(pal["body"], 0.32) * (rib_mask.a[..., None] * 0.12)
    # horizontal body shading: bright band top-left, dark right/bottom
    band = np.exp(-((_NY - 0.42) / 0.16) ** 2) * np.clip((_NX - 0.28) / 0.45, 0, 1)
    layer.rgb = layer.rgb + (1 - layer.rgb) * (band * silhouette.a)[..., None] * 0.20
    # corner guards
    for cx0, cy0, sx, sy in ((840, 700, 1, 1), (1580, 700, -1, 1), (840, 1740, 1, -1), (1580, 1740, -1, -1)):
        pts = [(cx0, cy0), (cx0 + sx * 150, cy0), (cx0 + sx * 150, cy0 + sy * 46), (cx0 + sx * 46, cy0 + sy * 46), (cx0 + sx * 46, cy0 + sy * 150), (cx0, cy0 + sy * 150)]
        guard = m_poly(pts).blur(2)
        layer.fill(guard, darken(pal["body"], 0.38), darken(pal["body"], 0.58), 90, op=0.9)
        layer.fill(guard.shrink(10).blur(4), lighten(pal["body"], 0.22), op=0.3)
    # recessed front panel / zip seam
    panel = m_rrect((920, 800, 1500, 1620), 80)
    layer.fill(m_rrect_stroke((920, 800, 1500, 1620), 80, 12), darken(pal["body"], 0.45), op=0.5)
    layer.fill(m_rrect_stroke((936, 816, 1484, 1604), 72, 5), lighten(pal["body"], 0.4), op=0.35)
    # expander zip for expandable variant
    if prod["code"] == "TK2-EXPAND-04":
        add_zipper(layer, [(905, 820), (900, 1200), (905, 1600)], 40, pal, teeth=True, pull_at_end=True)
        layer.fill(m_rrect((960, 1560, 1460, 1600), 16), pal["accent"], op=0.92)
        layer.fill(m_rrect((990, 1570, 1430, 1584), 6), lighten(pal["accent"], 0.5), op=0.6)
        # carry handle on top
        add_handle(layer, (1080, 725), (1340, 725), 62, 42, pal)
    else:
        add_handle(layer, (1085, 720), (1335, 720), 48, 38, pal)
        # side carry handle
        add_handle(layer, (1030, 920), (1030, 1180), 1, 0, pal) if False else None
    # TSA lock
    lock_x, lock_y = 1200, 760
    if prod["code"] == "TK2-EXPAND-04":
        lock_y = 860
    lock = m_rrect((lock_x - 58, lock_y - 46, lock_x + 58, lock_y + 56), 22)
    layer.fill(lock.shifted(6, 8).blur(8), pal["body_deep"], op=0.5)
    layer.fill(lock, pal["metal_hi"], pal["metal_lo"], 110)
    layer.fill(m_rrect((lock_x - 34, lock_y - 26, lock_x + 34, lock_y + 8), 10), pal["metal_lo"], pal["metal"], 90)
    layer.fill(m_ellipse((lock_x - 14, lock_y + 12, lock_x + 14, lock_y + 40)), pal["black"], op=0.9)
    layer.fill(m_ellipse((lock_x - 26, lock_y - 34, lock_x + 10, lock_y - 10)), pal["white"], op=0.5)
    # brand plate
    plate = m_rrect((1050, 1420, 1350, 1496), 22)
    layer.fill(plate.shifted(6, 10).blur(8), pal["body_deep"], op=0.4)
    layer.fill(plate, pal["metal_hi"], pal["metal"], 100)
    layer.fill(m_rrect_stroke((1050, 1420, 1350, 1496), 22, 5), pal["metal_lo"], op=0.8)
    add_logo_patch(layer, 1200, 1458, 250, 62, pal, dark_bg=True)
    # horizontal moulded groove
    layer.fill(m_stroke([(870, 1320), (1550, 1320)], 8).blur(2), pal["body_deep"], op=0.35)
    soft_lighting(layer, silhouette, key=0.58, rim=0.52, rim_side="left")
    ao = np.clip((_NY - 0.70) / 0.07, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.26)
    return silhouette


def draw_briefcase(layer: Layer, prod, pal, variant=None, view="front"):
    body = (640, 900, 1760, 1660)
    r = 110
    silhouette = m_rrect(body, r)
    # top handle
    add_handle(layer, (1000, 925), (1400, 925), 120, 54, pal)
    # shoulder strap arcs behind
    pts = bez((700, 1040), (420, 1320), (480, 1760), (900, 1780), 36)
    add_strap(layer, pts, 54, pal, color=darken(pal["body"], 0.38), stitch_color=pal["thread"])
    layer.fill(silhouette.shifted(18, 26).blur(30), pal["body_deep"], op=0.45)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 115, c3=pal["body"])
    material_texture(prod["material"], layer, silhouette, pal["body"], 0.45)
    # flap
    flap = m_rrect((640, 900, 1760, 1200), 105)
    layer.fill(flap, lighten(pal["body"], 0.16), pal["body"], 100)
    material_texture(prod["material"], layer, flap, pal["body"], 0.42)
    layer.fill(m_stroke([(660, 1200), (1740, 1200)], 12).blur(3), pal["body_deep"], op=0.6)
    add_stitching(layer, (640, 900, 1760, 1200), 105, 26, pal["thread"], op=0.7)
    # front panel with magnetic pocket
    panel = m_rrect((720, 1260, 1680, 1600), 72)
    layer.fill(panel, lighten(pal["body"], 0.08), darken(pal["body"], 0.22), 100)
    layer.fill(m_rrect_stroke((720, 1260, 1680, 1600), 72, 8), darken(pal["body"], 0.42), op=0.55)
    # magnetic quick-access pocket zip
    add_zipper(layer, bez((860, 1330), (1060, 1372), (1340, 1372), (1540, 1330), 26), 42, pal, pull_at_end=True)
    # magnetic clasp
    clasp = m_rrect((1110, 1150, 1290, 1240), 30)
    layer.fill(clasp.shifted(6, 10).blur(8), pal["body_deep"], op=0.45)
    layer.fill(clasp, pal["metal_hi"], pal["metal_lo"], 110)
    layer.fill(m_rrect((1130, 1168, 1270, 1196), 10), pal["metal_lo"], op=0.8)
    layer.fill(m_rrect((1150, 1172, 1250, 1180), 4), pal["white"], op=0.45)
    # brass buckles/feet
    for bx in (860, 1540):
        add_buckle(layer, bx, 1600, 96, 80, pal)
    # corner stitching
    add_stitching(layer, body, r, 26, pal["thread"], op=0.6)
    draw_brand_patch_small(layer, 1200, 1500, 240, 86, pal)
    soft_lighting(layer, silhouette, key=0.55, rim=0.45, rim_side="left")
    ao = np.clip((_NY - 0.655) / 0.06, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.28)
    return silhouette


def draw_duffel(layer: Layer, prod, pal, variant=None, view="front"):
    body = (620, 980, 1780, 1620)
    r = 200
    silhouette = m_rrect(body, r)
    # shoulder strap behind
    pts = bez((720, 1040), (520, 1280), (680, 1720), (1000, 1760), 36)
    add_strap(layer, pts, 60, pal, color=darken(pal["body"], 0.35), stitch_color=pal["thread"])
    pts2 = bez((1680, 1040), (1880, 1280), (1720, 1720), (1400, 1760), 36)
    add_strap(layer, pts2, 60, pal, color=darken(pal["body"], 0.35), stitch_color=pal["thread"])
    # end caps
    for ex in (640, 1760):
        cap = m_ellipse((ex - 90, 1060, ex + 90, 1540))
        layer.fill(cap, darken(pal["body"], 0.24), darken(pal["body"], 0.48), 90)
        layer.fill(m_rrect_stroke((ex - 54, 1140, ex + 54, 1460), 44, 10), darken(pal["body"], 0.52), op=0.7)
    # main body
    layer.fill(silhouette.shifted(18, 28).blur(30), pal["body_deep"], op=0.45)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
    material_texture(prod["material"], layer, silhouette, pal["body"], 0.55)
    # top zip
    add_zipper(layer, bez((800, 1040), (1050, 1000), (1350, 1000), (1600, 1040), 30), 52, pal, pull_at_end=True)
    # front shoe compartment zip
    add_zipper(layer, bez((860, 1370), (1060, 1415), (1340, 1415), (1540, 1370), 26), 44, pal, pull_at_end=True)
    layer.fill(m_stroke(bez((700, 1290), (980, 1330), (1420, 1330), (1700, 1290), 30), 9).blur(2), pal["body_deep"], op=0.42)
    # leather handles + wrap
    add_handle(layer, (960, 1010), (1440, 1010), 150, 64, pal, color=darken(pal["body"], 0.42))
    wrap = m_rrect((1150, 900, 1250, 980), 24)
    layer.fill(wrap, pal["trim_hi"], pal["trim"], 90)
    # metal D-rings
    for rx in (760, 1640):
        ring = m_ellipse((rx - 40, 1100, rx + 40, 1180))
        layer.fill(ring, pal["metal_hi"], pal["metal_lo"], 110)
        layer.fill(m_ellipse((rx - 22, 1118, rx + 22, 1162)), pal["body_deep"], op=0.9)
    # stitching
    add_stitching(layer, body, r, 28, pal["thread"], op=0.65)
    draw_brand_patch_small(layer, 1200, 1540, 260, 96, pal)
    # luggage tag
    tag = m_rrect((1500, 1500, 1600, 1650), 22)
    layer.fill(tag.shifted(6, 10).blur(8), pal["body_deep"], op=0.4)
    layer.fill(tag, pal["accent"], darken(pal["accent"], 0.25), 100)
    layer.fill(m_ellipse((1530, 1522, 1570, 1562)), pal["body_deep"], op=0.8)
    soft_lighting(layer, silhouette, key=0.6, rim=0.46, rim_side="left")
    ao = np.clip((_NY - 0.645) / 0.06, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.30)
    return silhouette


def draw_sling(layer: Layer, prod, pal, variant=None, view="front"):
    # strap behind
    pts = bez((800, 980), (420, 760), (260, 1300), (700, 1660), 40)
    add_strap(layer, pts, 72, pal, color=darken(pal["body"], 0.30), stitch_color=pal["thread"])
    pts2 = bez((1560, 1000), (1840, 840), (1960, 1300), (1660, 1660), 40)
    add_strap(layer, pts2, 72, pal, color=darken(pal["body"], 0.30), stitch_color=pal["thread"])
    # teardrop body
    body_pts = [(900, 760), (1420, 820), (1640, 1080), (1760, 1420), (1660, 1660), (1200, 1760), (820, 1680), (680, 1400), (720, 1020)]
    silhouette = m_poly(body_pts)
    silhouette = silhouette.blur(8)
    layer.fill(silhouette.shifted(16, 26).blur(28), pal["body_deep"], op=0.45)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
    material_texture(prod["material"], layer, silhouette, pal["body"], 0.55)
    # main zip curve
    add_zipper(layer, bez((820, 980), (1060, 1020), (1400, 1080), (1620, 1240), 34), 54, pal, pull_at_end=True)
    layer.fill(m_stroke(bez((800, 1040), (1050, 1090), (1380, 1150), (1600, 1310), 34), 9).blur(2), pal["body_deep"], op=0.42)
    # front quick-access pocket
    pocket = m_rrect((900, 1280, 1500, 1620), 110)
    layer.fill(pocket.shifted(10, 16).blur(18), pal["body_deep"], op=0.32)
    layer.fill(pocket, lighten(pal["body"], 0.12), darken(pal["body"], 0.22), 100)
    material_texture(prod["material"], layer, pocket, pal["body"], 0.45)
    add_zipper(layer, bez((960, 1340), (1110, 1378), (1290, 1378), (1440, 1340), 22), 38, pal, pull_at_end=True)
    add_stitching(layer, (900, 1280, 1500, 1620), 110, 24, pal["thread"], op=0.7)
    # magnetic buckle at strap junction
    add_buckle(layer, 720, 1130, 136, 116, pal)
    layer.fill(m_rrect((700, 1090, 740, 1150), 12), pal["accent"], op=0.95)
    # accent pull + logo
    layer.fill(m_rrect((1340, 1500, 1440, 1548), 20), pal["accent"], op=0.95)
    add_reflective_strip(layer, [(1348, 1514), (1432, 1514)], 8, pal)
    draw_brand_patch_small(layer, 1130, 1480, 230, 90, pal)
    soft_lighting(layer, silhouette, key=0.6, rim=0.5, rim_side="left")
    ao = np.clip((_NY - 0.705) / 0.06, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.30)
    return silhouette


def draw_organizer(layer: Layer, prod, pal, variant=None, view="front"):
    # flat travel organizer, open clamshell look in front view
    body = (620, 900, 1780, 1640)
    r = 90
    silhouette = m_rrect(body, r)
    # wrist strap
    add_strap(layer, bez((1620, 1180), (1820, 1320), (1760, 1620), (1560, 1660), 24), 46, pal, color=pal["trim"], stitch_color=pal["thread"])
    layer.fill(silhouette.shifted(16, 26).blur(28), pal["body_deep"], op=0.42)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
    material_texture(prod["material"], layer, silhouette, pal["body"], 0.55)
    # zipper around three sides
    add_zipper(layer, [(700, 920), (1700, 920), (1740, 1000), (1740, 1560), (1700, 1620), (700, 1620), (660, 1560), (660, 1000)], 48, pal, pull_at_end=True, teeth=True)
    # inner panel (open)
    inner = m_rrect((720, 1010, 1680, 1550), 54)
    layer.fill(inner, lighten(pal["lining"], 0.16), darken(pal["lining"], 0.18), 100)
    material_texture("ripstop", layer, inner, pal["lining"], 0.35)
    layer.fill(m_rrect_stroke((720, 1010, 1680, 1550), 54, 8), darken(pal["lining"], 0.45), op=0.6)
    # elastic pocket rows
    for row, yy in enumerate((1080, 1230, 1380)):
        band = m_rrect((780, yy, 1340, yy + 110), 26)
        layer.fill(band, darken(pal["body"], 0.35), darken(pal["body"], 0.55), 90, op=0.92)
        layer.fill(m_rrect((780, yy + 12, 1340, yy + 28), 8), lighten(pal["body"], 0.25), op=0.5)
        # elastic loops
        for x in range(820, 1320, 96):
            layer.fill(m_rrect((x - 22, yy + 26, x + 22, yy + 86), 14), pal["accent"], darken(pal["accent"], 0.3), 90, op=0.95)
    # right side: cable straps + mesh pocket
    mesh = m_rrect((1380, 1060, 1640, 1500), 34)
    add_mesh(layer, (1380, 1060, 1640, 1500), 34, pal, base_col=darken(pal["body"], 0.45), alpha=0.9)
    for yy in (1120, 1230, 1340, 1450):
        layer.fill(m_rrect((1390, yy, 1630, yy + 26), 12), pal["accent"], darken(pal["accent"], 0.25), 90, op=0.95)
    # zipper pull cord accent
    layer.fill(m_stroke(bez((1700, 1620), (1760, 1700), (1840, 1730), (1900, 1700), 16), 14), pal["accent"])
    # patch
    draw_brand_patch_small(layer, 980, 1500, 230, 86, pal)
    add_stitching(layer, body, r, 26, pal["thread"], op=0.55)
    soft_lighting(layer, silhouette, key=0.56, rim=0.44, rim_side="left")
    ao = np.clip((_NY - 0.65) / 0.06, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.28)
    return silhouette


def draw_cooler(layer: Layer, prod, pal, variant=None, view="front"):
    # boxy soft tote
    body = (720, 800, 1680, 1720)
    r = 130
    silhouette = m_rrect(body, r)
    # shoulder strap behind
    add_strap(layer, bez((800, 860), (500, 1100), (620, 1700), (980, 1740), 32), 56, pal, color=darken(pal["body"], 0.35), stitch_color=pal["thread"])
    layer.fill(silhouette.shifted(16, 26).blur(30), pal["body_deep"], op=0.44)
    layer.fill(silhouette, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
    material_texture(prod["material"], layer, silhouette, pal["body"], 0.55)
    # top lid with zip
    lid = m_rrect((740, 800, 1660, 1080), 120)
    layer.fill(lid, lighten(pal["body"], 0.18), pal["body"], 100)
    material_texture(prod["material"], layer, lid, pal["body"], 0.42)
    add_zipper(layer, bez((820, 1030), (1000, 1075), (1400, 1075), (1580, 1030), 28), 48, pal, pull_at_end=True)
    layer.fill(m_stroke([(740, 1085), (1660, 1085)], 10).blur(3), pal["body_deep"], op=0.5)
    # front insulated pocket with foil trim
    pocket = m_rrect((840, 1220, 1560, 1640), 96)
    layer.fill(pocket.shifted(10, 16).blur(18), pal["body_deep"], op=0.32)
    layer.fill(pocket, lighten(pal["body"], 0.10), darken(pal["body"], 0.24), 100)
    material_texture(prod["material"], layer, pocket, pal["body"], 0.45)
    layer.fill(m_rrect((900, 1270, 1500, 1330), 26), pal["metal_hi"], pal["metal_lo"], 90, op=0.9)
    layer.fill(m_rrect((930, 1284, 1470, 1310), 10), lighten(pal["metal_hi"], 0.5), op=0.65)
    add_zipper(layer, [(900, 1400), (1500, 1400)], 40, pal, pull_at_end=True)
    add_stitching(layer, (840, 1220, 1560, 1640), 96, 24, pal["thread"], op=0.7)
    # webbing carry handles
    add_handle(layer, (940, 830), (1220, 830), 110, 58, pal, color=pal["trim"])
    add_handle(layer, (1460, 830), (1180, 830), 110, 58, pal, color=pal["trim"])
    # side mesh bottle pocket
    add_mesh(layer, (1620, 1250, 1740, 1600), 52, pal, base_col=darken(pal["body"], 0.48), alpha=0.9)
    # side release buckles
    for bx in (860, 1540):
        add_buckle(layer, bx, 1180, 84, 74, pal)
    layer.fill(m_rrect((1120, 1490, 1280, 1540), 20), pal["accent"], darken(pal["accent"], 0.2), 90, op=0.95)
    add_logo_patch(layer, 1200, 1450, 240, 84, pal, dark_bg=True)
    soft_lighting(layer, silhouette, key=0.58, rim=0.46, rim_side="left")
    ao = np.clip((_NY - 0.685) / 0.06, 0, 1) * silhouette.a
    layer.rgb = layer.rgb * (1 - ao[..., None] * 0.30)
    return silhouette


DRAWERS = {
    "backpack": draw_backpack,
    "hiking": draw_backpack,
    "schoolbag": draw_backpack,
    "luggage": draw_luggage,
    "briefcase": draw_briefcase,
    "duffel": draw_duffel,
    "sling": draw_sling,
    "organizer": draw_organizer,
    "cooler": draw_cooler,
}


def render_product_layer(prod, color_hex, pal):
    """Render the product in primary colour on a transparent layer."""
    layer = Layer()
    fn = DRAWERS[prod["type"]]
    fn(layer, prod, pal, variant=prod["type"], view="front")
    return layer


# ---------------------------------------------------------------------------
# Side / back / 45 / detail compositions
# ---------------------------------------------------------------------------
def draw_side_view(bg, prod, color_hex, pal, seed):
    """Profile composition; uses the product layer narrowed + side detailing."""
    layer = Layer()
    fn = DRAWERS[prod["type"]]
    silhouette = None
    if prod["type"] != "luggage":
        silhouette = fn(layer, prod, pal, variant=prod["type"], view="front")
    # Narrow the hero layer to suggest a profile and add depth shading / side details.
    warped = layer.affine((0.56, 0.04, 400, -0.015, 0.97, 40))
    # silhouette after warp (alpha channel of the warped hero layer)
    smask = Mask(warped.alpha)
    # add a back-gusset strip behind for depth
    back = Layer()
    gusset = m_ellipse((1100, 740, 1720, 1760))
    back.fill(gusset, darken(pal["body"], 0.42), darken(pal["body"], 0.62), 100, op=0.95)
    # side details
    if prod["type"] in ("backpack", "hiking", "schoolbag"):
        # side mesh pocket + compression strap + zipper
        add_mesh(back, (1180, 1180, 1560, 1640), 100, pal, base_col=darken(pal["body"], 0.5), alpha=0.95)
        add_strap(back, [(980, 1040), (1640, 1060)], 46, pal, color=pal["trim"], stitch_color=pal["thread"])
        add_buckle(back, 1300, 1050, 92, 82, pal)
        add_zipper(back, bez((1240, 900), (1400, 940), (1540, 1080), (1600, 1300), 24), 36, pal, pull_at_end=True)
    elif prod["type"] == "duffel":
        # oval end cap
        cap = m_ellipse((1100, 980, 1720, 1680))
        back.fill(cap, pal["body_hi"], pal["body_lo"], 110)
        material_texture(prod["material"], back, cap, pal["body"], 0.5)
        pocket = m_rrect((1220, 1140, 1600, 1500), 70)
        back.fill(pocket, lighten(pal["body"], 0.12), darken(pal["body"], 0.22), 100)
        add_zipper(back, bez((1280, 1200), (1410, 1230), (1500, 1310), (1540, 1400), 20), 34, pal, pull_at_end=True)
        add_handle(back, (1220, 1020), (1600, 1020), 90, 48, pal, color=pal["trim"])
    elif prod["type"] == "luggage":
        # side profile: narrow body + wheels + top handle + side carry handle
        side = m_rrect((960, 720, 1520, 1720), 120)
        back.fill(side.shifted(16, 24).blur(26), pal["body_deep"], op=0.42)
        back.fill(side, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        for x in range(1020, 1500, 88):
            d = np.abs(_XX - x)
            ribs = np.exp(-(d / 26) ** 2)
            back.rgb = back.rgb * (1 - (ribs * side.a)[..., None] * 0.16) + lighten(pal["body"], 0.32) * ((ribs * side.a)[..., None] * 0.12)
        for wx in (1040, 1440):
            wheel = m_ellipse((wx - 72, 1700, wx + 72, 1850))
            back.fill(wheel, pal["trim"], pal["black"], 100)
            back.fill(m_ellipse((wx - 30, 1744, wx + 30, 1808)), pal["metal_hi"], pal["metal_lo"], 110)
        side_handle = bez((1050, 1120), (900, 1160), (900, 1380), (1050, 1420), 20)
        add_strap(back, side_handle, 44, pal, color=pal["trim"], stitch_color=pal["thread"])
        lock = m_rrect((1190, 820, 1300, 930), 22)
        back.fill(lock, pal["metal_hi"], pal["metal_lo"], 110)
        back.fill(m_ellipse((1222, 860, 1268, 900)), pal["black"], op=0.9)
        # telescopic handle
        for hx in (1120, 1380):
            back.fill(m_rrect((hx - 22, 450, hx + 22, 760), 18), pal["metal"], pal["metal_lo"], 90)
        back.fill(m_rrect((1040, 400, 1460, 490), 42), pal["trim_hi"], pal["trim"], 90)
        soft_lighting(back, side, key=0.55, rim=0.5, rim_side="left")
        base = add_contact_shadow(bg.copy(), 1220, 1850, 470, 86, strength=0.5, blur=58)
        base = back.composite_over(base)
        return base
    elif prod["type"] == "sling":
        strap = bez((900, 900), (560, 1100), (640, 1620), (1100, 1700), 30)
        add_strap(back, strap, 66, pal, color=darken(pal["body"], 0.3), stitch_color=pal["thread"])
    elif prod["type"] == "organizer":
        add_strap(back, bez((1560, 1200), (1840, 1300), (1820, 1640), (1600, 1700), 24), 48, pal, color=pal["trim"], stitch_color=pal["thread"])
    elif prod["type"] == "briefcase":
        add_strap(back, bez((900, 1000), (500, 1200), (520, 1680), (900, 1740), 30), 54, pal, color=darken(pal["body"], 0.36), stitch_color=pal["thread"])
    elif prod["type"] == "cooler":
        add_mesh(back, (1420, 1180, 1640, 1600), 70, pal, base_col=darken(pal["body"], 0.5), alpha=0.9)
    base = bg.copy()
    base = add_contact_shadow(base, 1260, 1840, 560, 90, strength=0.48, blur=58)
    base = add_cast_shadow(base, smask, dx=140, dy=40, blur=70, strength=0.24)
    base = back.composite_over(base)
    # rim shadow between gusset and front
    base = base * (1 - np.clip((_NX - 0.52) / 0.3, 0, 1)[..., None] * 0.0)
    base = warped.composite_over(base)
    return base


def draw_back_view(bg, prod, color_hex, pal, seed):
    layer = Layer()
    silhouette = DRAWERS[prod["type"]](layer, prod, pal, variant=prod["type"], view="back")
    base = add_contact_shadow(bg.copy(), 1200, 1830, 500, 86, strength=0.46, blur=56)
    base = add_cast_shadow(base, silhouette, dx=130, dy=44, blur=70, strength=0.24)
    return layer.composite_over(base)


def draw_45_view(bg, prod, color_hex, pal, seed):
    """3/4 studio angle: side extrusion + affine-warped front hero."""
    side_layer = Layer()
    # side gusset / extrusion behind the front face
    pts = [(1450, 780), (1680, 860), (1740, 1010), (1740, 1600), (1650, 1720), (1440, 1760)]
    gusset = m_poly(pts).blur(10)
    side_layer.fill(gusset, darken(pal["body"], 0.30), darken(pal["body"], 0.58), 110)
    material_texture(prod["material"], side_layer, gusset, pal["body"], 0.45)
    # side details on the extrusion
    if prod["type"] in ("backpack", "hiking", "schoolbag"):
        add_mesh(side_layer, (1560, 1200, 1750, 1640), 70, pal, base_col=darken(pal["body"], 0.52), alpha=0.92)
        add_strap(side_layer, [(1480, 1050), (1730, 1090)], 40, pal, color=pal["trim"], stitch_color=pal["thread"])
    elif prod["type"] == "luggage":
        for wx in (1530, 1700):
            side_layer.fill(m_ellipse((wx - 60, 1700, wx + 60, 1820)), pal["trim"], pal["black"], 100)
            side_layer.fill(m_ellipse((wx - 26, 1738, wx + 26, 1790)), pal["metal_hi"], pal["metal_lo"], 110)
        add_zipper(side_layer, [(1540, 980), (1700, 1000), (1710, 1400), (1560, 1440)], 34, pal, pull_at_end=True)
    elif prod["type"] == "duffel":
        add_mesh(side_layer, (1560, 1220, 1740, 1620), 60, pal, base_col=darken(pal["body"], 0.5), alpha=0.9)
    elif prod["type"] in ("sling", "organizer", "cooler", "briefcase"):
        add_zipper(side_layer, [(1540, 1000), (1690, 1050), (1700, 1500), (1560, 1560)], 32, pal, pull_at_end=True)

    hero = Layer()
    fn = DRAWERS[prod["type"]]
    fn(hero, prod, pal, variant=prod["type"], view="front")
    warped = hero.affine((0.84, 0.065, 50, -0.05, 0.965, 86))
    # soft shadow of warp
    wm = warped.alpha
    base = add_contact_shadow(bg.copy(), 1220, 1840, 600, 92, strength=0.48, blur=60)
    base = add_cast_shadow(base, Mask(wm), dx=170, dy=44, blur=76, strength=0.28)
    base = side_layer.composite_over(base)
    # dark seam shadow where side meets front
    seam = np.clip(1.0 - np.abs(_NX - 0.70) / 0.05, 0, 1) * np.clip((_NY - 0.28) / 0.08, 0, 1) * np.clip((0.80 - _NY) / 0.08, 0, 1)
    base = base * (1 - seam[..., None] * 0.22)
    base = warped.composite_over(base)
    return base


# ---------------------------------------------------------------------------
# Detail macros (material / function)
# ---------------------------------------------------------------------------
def material_patch(bg, prod, pal, seed):
    """Macro of fabric/material, seam, zipper and woven label."""
    img = bg.copy()
    # backdrop: soft blurred warm studio
    rng = np.random.default_rng(seed)
    # material swatch occupying most of the frame with rounded edge (like a swatch board)
    sw = m_rrect((220, 240, 2180, 2020), 140)
    if prod["material"] == "polycarbonate":
        mat = Layer()
        mat.fill(sw, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        # glossy ridges
        ribs = np.zeros((CW, CW), dtype=np.float32)
        for x in range(360, 2100, 150):
            ribs = np.maximum(ribs, np.exp(-((_XX - x) / 40) ** 2))
        mat.rgb = mat.rgb * (1 - (ribs * sw.a)[..., None] * 0.20) + lighten(pal["body"], 0.5) * ((ribs * sw.a)[..., None] * 0.22)
        band = np.exp(-((_NX - 0.42) / 0.20) ** 2)
        mat.rgb = mat.rgb + (1 - mat.rgb) * (band * sw.a)[..., None] * 0.20
        material_texture("polycarbonate", mat, sw, pal["body"], 0.2)
        add_zipper(mat, [(380, 780), (2020, 780)], 86, pal, pull_at_end=True)
        add_logo_patch(mat, 1680, 1560, 720, 260, pal, dark_bg=True)
        add_stitching(mat, (220, 240, 2180, 2020), 140, 40, pal["thread"], op=0.0)
        base = add_contact_shadow(bg.copy(), 1200, 1960, 860, 80, strength=0.35, blur=60)
        base = mat.composite_over(base)
        return base
    mat = Layer()
    mat.fill(sw, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
    material_texture(prod["material"], mat, sw, pal["body"], 1.15)
    # big diagonal seam with stitching
    seam_pts = bez((220, 1280), (700, 1180), (1500, 1420), (2180, 1280), 40)
    mat.fill(m_stroke(seam_pts, 26).blur(6), pal["body_deep"], op=0.55)
    st = Image.new("L", (CW, CW), 0)
    dd = ImageDraw.Draw(st)
    stitch(dd, seam_pts, dash=34, gap=22, width=11, fill=255)
    # double stitch row
    stitch(dd, [(x, y - 42) for x, y in seam_pts], dash=34, gap=22, width=9, fill=255)
    mat.fill(Mask(np.asarray(st, dtype=np.float32) / 255.0), pal["thread"], op=0.9)
    # zipper across upper area
    add_zipper(mat, [(300, 700), (2100, 700)], 96, pal, pull_at_end=True)
    # D-ring hardware top-right
    for rr, col in ((120, pal["metal_lo"]), (104, pal["metal"]), (70, pal["body_deep"])):
        mat.fill(m_ellipse((1820 - rr, 350 - rr, 1820 + rr, 350 + rr)), col, op=1.0 if rr < 120 else 1.0)
    mat.fill(m_ellipse((1820 - 70, 350 - 70, 1820 + 70, 350 + 70)), pal["body_deep"], op=0.95)
    mat.fill(m_stroke(bez((1820, 420), (1800, 500), (1720, 540), (1640, 520), 20), 34), pal["metal"], pal["metal_lo"], 90)
    # woven label
    add_logo_patch(mat, 760, 1660, 760, 280, pal, dark_bg=True, angle=-4)
    # edge seam
    add_stitching(mat, (220, 240, 2180, 2020), 140, 44, pal["thread"], op=0.75)
    base = add_contact_shadow(bg.copy(), 1200, 1980, 880, 82, strength=0.38, blur=64)
    base = mat.composite_over(base)
    return base


def function_patch(bg, prod, pal, seed):
    """Macro of a signature functional detail."""
    feature = prod["feature"]
    mat = Layer()
    img = bg.copy()
    if feature == "laptop":
        # open main compartment with padded laptop sleeve
        body = m_rrect((260, 300, 2140, 1980), 120)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 0.8)
        # zipper open along the top
        add_zipper(mat, [(360, 430), (2040, 430)], 96, pal, pull_at_end=True)
        inner = m_rrect((420, 540, 1980, 1840), 80)
        mat.fill(inner, darken(pal["lining"], 0.24), darken(pal["lining"], 0.48), 110)
        # padded sleeve
        sleeve = m_rrect((540, 660, 1740, 1720), 70)
        mat.fill(sleeve.shifted(14, 18).blur(22), pal["black"], op=0.38)
        mat.fill(sleeve, lighten(pal["body"], 0.26), darken(pal["body"], 0.18), 100)
        material_texture("ripstop", mat, sleeve, pal["body"], 0.6)
        add_stitching(mat, (540, 660, 1740, 1720), 70, 28, pal["thread"], op=0.85)
        # laptop peeking out
        laptop = m_rrect((700, 740, 1620, 1620), 42)
        mat.fill(laptop, rgb("#c9ccd1"), rgb("#8a8f96"), 110)
        mat.fill(m_rrect((760, 800, 1560, 1540), 26), rgb("#e7e9ec"), rgb("#c2c6cb"), 100)
        mat.fill(m_rrect((940, 900, 1440, 960), 20), rgb("#8f949b"), op=0.7)
        # velcro strap across
        add_strap(mat, [(600, 1360), (1700, 1360)], 76, pal, color=pal["trim"], stitch_color=pal["thread"])
        mat.fill(m_rrect((1000, 1310, 1220, 1410), 22), darken(pal["accent"], 0.1), pal["accent"], 90)
        # mesh pocket
        add_mesh(mat, (1720, 700, 1960, 1500), 40, pal, base_col=darken(pal["body"], 0.45), alpha=0.92)
        # label
        add_logo_patch(mat, 760, 1780, 520, 170, pal, dark_bg=True)
    elif feature == "wheels":
        # macro: spinner wheel + ribbed shell corner + TSA lock
        shell = m_rrect((220, 220, 2180, 1500), 150)
        mat.fill(shell, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        for x in range(320, 2100, 160):
            ribs = np.exp(-((_XX - x) / 44) ** 2)
            mat.rgb = mat.rgb * (1 - (ribs * shell.a)[..., None] * 0.22) + lighten(pal["body"], 0.5) * ((ribs * shell.a)[..., None] * 0.20)
        band = np.exp(-((_NY - 0.30) / 0.14) ** 2)
        mat.rgb = mat.rgb + (1 - mat.rgb) * (band * shell.a)[..., None] * 0.22
        # corner guard
        guard_pts = [(220, 220), (700, 220), (700, 420), (470, 420), (470, 700), (220, 700)]
        guard = m_poly(guard_pts).blur(6)
        mat.fill(guard, darken(pal["body"], 0.36), darken(pal["body"], 0.58), 90)
        mat.fill(guard.blur(10), lighten(pal["body"], 0.2), op=0.16)
        # floor
        floor = np.clip((_NY - 0.60) / 0.06, 0, 1)
        mat.rgb = mat.rgb * (1 - floor[..., None] * 0.55) + rgb("#d8d5cf") * (floor[..., None] * 0.55)
        # big spinner wheel
        wx, wy = 1380, 1660
        mat.fill(m_ellipse((wx - 330, wy - 300, wx + 330, wy + 360)).blur(30), pal["black"], op=0.55)
        mat.fill(m_ellipse((wx - 300, wy - 300, wx + 300, wy + 300)), pal["trim"], pal["black"], 110)
        mat.fill(m_ellipse((wx - 230, wy - 230, wx + 230, wy + 230)), rgb("#3a3c40"), rgb("#16171a"), 110)
        mat.fill(m_ellipse((wx - 150, wy - 150, wx + 150, wy + 150)), pal["metal_hi"], pal["metal_lo"], 120)
        mat.fill(m_ellipse((wx - 60, wy - 60, wx + 60, wy + 60)), rgb("#4a4d52"), rgb("#1c1d20"), 110)
        mat.fill(m_ellipse((wx - 190, wy - 210, wx - 60, wy - 90)), pal["white"], op=0.35)
        # wheel housing
        mat.fill(m_rrect((wx - 380, wy - 420, wx + 380, wy - 200), 80), darken(pal["body"], 0.42), darken(pal["body"], 0.62), 100)
        # TSA lock
        lock = m_rrect((520, 1120, 920, 1500), 70)
        mat.fill(lock.shifted(16, 20).blur(24), pal["black"], op=0.45)
        mat.fill(lock, pal["metal_hi"], pal["metal_lo"], 115)
        mat.fill(m_rrect((600, 1180, 840, 1300), 30), pal["metal_lo"], pal["metal"], 90)
        mat.fill(m_ellipse((640, 1330, 800, 1460)), pal["black"], op=0.92)
        add_logo_patch(mat, 1700, 1220, 520, 180, pal, dark_bg=True)
    elif feature == "briefcase":
        # magnetic quick-access pocket + buckle macro
        body = m_rrect((220, 260, 2180, 1980), 130)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 1.0)
        panel = m_rrect((420, 760, 1980, 1700), 90)
        mat.fill(panel.shifted(14, 18).blur(20), pal["body_deep"], op=0.4)
        mat.fill(panel, lighten(pal["body"], 0.10), darken(pal["body"], 0.24), 100)
        material_texture(prod["material"], mat, panel, pal["body"], 0.8)
        add_zipper(mat, bez((560, 900), (900, 980), (1500, 980), (1840, 900), 30), 90, pal, pull_at_end=True)
        # magnetic clasp (large)
        clasp = m_rrect((900, 1120, 1500, 1420), 70)
        mat.fill(clasp.shifted(14, 22).blur(22), pal["body_deep"], op=0.5)
        mat.fill(clasp, pal["metal_hi"], pal["metal_lo"], 115)
        mat.fill(m_rrect((980, 1180, 1420, 1290), 36), pal["metal_lo"], pal["metal"], 90)
        mat.fill(m_rrect((960, 1140, 1440, 1180), 18), pal["white"], op=0.55)
        add_buckle(mat, 1200, 880, 170, 150, pal)
        add_stitching(mat, (420, 760, 1980, 1700), 90, 36, pal["thread"], op=0.85)
        add_logo_patch(mat, 1660, 1580, 560, 190, pal, dark_bg=True)
    elif feature == "duffel":
        # shoe compartment zipper + vent grommet macro (waxed canvas)
        body = m_rrect((220, 260, 2180, 1980), 130)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 1.25)
        add_zipper(mat, [(320, 960), (2080, 960)], 110, pal, pull_at_end=True)
        # second zipper
        add_zipper(mat, [(320, 1500), (2080, 1500)], 90, pal, pull_at_end=True)
        # vent grommet
        gx, gy = 1500, 1230
        mat.fill(m_ellipse((gx - 140, gy - 140, gx + 140, gy + 140)), pal["metal_lo"], pal["metal"], 110)
        mat.fill(m_ellipse((gx - 100, gy - 100, gx + 100, gy + 100)), rgb("#242628"), op=1.0)
        for ang in range(0, 180, 45):
            a = math.radians(ang)
            mat.fill(m_stroke([(gx - 90 * math.cos(a), gy - 90 * math.sin(a)), (gx + 90 * math.cos(a), gy + 90 * math.sin(a))], 12), pal["metal"], op=0.85)
        add_stitching(mat, (220, 260, 2180, 1980), 130, 42, pal["thread"], op=0.65)
        add_logo_patch(mat, 780, 1720, 720, 240, pal, dark_bg=True)
    elif feature == "sling":
        # magnetic buckle + quick access zip macro
        body = m_rrect((220, 260, 2180, 1980), 130)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 1.1)
        add_zipper(mat, bez((360, 800), (760, 880), (1500, 880), (1980, 760), 30), 96, pal, pull_at_end=True)
        # big magnetic buckle
        mat.fill(m_rrect((820, 1080, 1580, 1700), 110).blur(26), pal["body_deep"], op=0.45)
        mat.fill(m_rrect((820, 1060, 1580, 1660), 100), pal["trim_hi"], pal["trim"], 110)
        mat.fill(m_rrect((920, 1160, 1480, 1560), 70), pal["accent"], darken(pal["accent"], 0.25), 100)
        mat.fill(m_rrect((1020, 1240, 1380, 1320), 30), lighten(pal["accent"], 0.5), op=0.7)
        mat.fill(m_rrect((1020, 1440, 1380, 1500), 24), darken(pal["accent"], 0.4), op=0.8)
        mat.fill(m_ellipse((1130, 1340, 1270, 1410)), pal["body_deep"], op=0.75)
        add_logo_patch(mat, 1600, 1760, 520, 180, pal, dark_bg=True)
    elif feature == "organizer":
        # open organizer with elastic loops and gear
        body = m_rrect((220, 300, 2180, 1980), 120)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 0.9)
        add_zipper(mat, [(300, 380), (2100, 380)], 96, pal, pull_at_end=True)
        inner = m_rrect((360, 480, 2040, 1880), 70)
        mat.fill(inner, lighten(pal["lining"], 0.14), darken(pal["lining"], 0.20), 105)
        material_texture("ripstop", mat, inner, pal["lining"], 0.45)
        # rows of elastic loops with gear silhouettes
        for row, yy in enumerate((620, 980, 1340)):
            mat.fill(m_rrect((420, yy, 1600, yy + 240), 50), darken(pal["body"], 0.3), darken(pal["body"], 0.5), 90)
            mat.fill(m_rrect((420, yy + 18, 1600, yy + 54), 18), lighten(pal["body"], 0.28), op=0.6)
        # cables
        for i, col in enumerate([pal["accent"], rgb("#d8d9dc"), pal["metal_lo"]]):
            pts = bez((460, 700 + i * 20), (700, 620 + i * 30), (1000, 820 + i * 20), (1300, 700 + i * 30), 24)
            mat.fill(m_stroke(pts, 28), pal["black"], op=0.28)
            mat.fill(m_stroke(pts, 20), col, lighten(col, 0.3), 90)
        # charger block
        ch = m_rrect((1280, 640, 1520, 880), 36)
        mat.fill(ch.shifted(8, 12).blur(10), pal["black"], op=0.32)
        mat.fill(ch, rgb("#eceef0"), rgb("#b9bdc2"), 100)
        mat.fill(m_rrect((1310, 680, 1490, 740), 12), rgb("#8f949b"), op=0.8)
        # mesh pocket right
        add_mesh(mat, (1640, 560, 1980, 1800), 40, pal, base_col=darken(pal["body"], 0.45), alpha=0.92)
        for yy in range(700, 1760, 160):
            mat.fill(m_rrect((1660, yy, 1960, yy + 34), 14), pal["accent"], darken(pal["accent"], 0.25), 90)
        add_logo_patch(mat, 720, 1700, 560, 190, pal, dark_bg=True)
    elif feature == "cooler":
        # insulated foil lining + zipper macro
        body = m_rrect((220, 260, 2180, 1980), 130)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 1.0)
        add_zipper(mat, [(320, 560), (2080, 560)], 110, pal, pull_at_end=True)
        # open top: foil lining
        lining = m_rrect((360, 700, 2040, 1800), 90)
        mat.fill(lining, rgb("#e9ecef"), rgb("#9aa0a8"), 115)
        # crinkled foil texture
        rng = np.random.default_rng(seed)
        n = rng.normal(0, 1, (60, 60)).astype(np.float32)
        n = np.asarray(Image.fromarray(((n * 0.5 + 0.5) * 255).clip(0, 255).astype(np.uint8)).resize((CW, CW), Image.BICUBIC), dtype=np.float32) / 255.0
        mat.rgb = np.clip(mat.rgb + ((n - 0.5) * lining.a)[..., None] * 0.22, 0, 1)
        # foam wall thickness
        mat.fill(m_rrect_stroke((360, 700, 2040, 1800), 90, 60), lighten(pal["body"], 0.28), darken(pal["body"], 0.18), 90, op=0.95)
        # ice / cans suggestion
        for i, (cx, cy) in enumerate(((760, 1080), (1120, 1040), (1460, 1100), (900, 1420), (1300, 1460), (1680, 1380))):
            mat.fill(m_ellipse((cx - 120, cy - 120, cx + 120, cy + 120)), rgb("#dfe6ea"), rgb("#9aa6ae"), 110, op=0.9)
            mat.fill(m_ellipse((cx - 70, cy - 82, cx + 30, cy - 10)), pal["white"], op=0.55)
        # blue ice pack
        pack = m_rrect((900, 1580, 1500, 1780), 50)
        mat.fill(pack, rgb("#63a7d8"), rgb("#2f6fa3"), 100)
        mat.fill(m_rrect((960, 1620, 1300, 1660), 16), pal["white"], op=0.45)
        add_logo_patch(mat, 1640, 1760, 480, 170, pal, dark_bg=True)
    elif feature == "bottle":
        # bottle pocket + reflective piping macro
        body = m_rrect((220, 260, 2180, 1980), 130)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        material_texture(prod["material"], mat, body, pal["body"], 1.1)
        mesh = m_rrect((320, 600, 1300, 1860), 110)
        add_mesh(mat, (320, 600, 1300, 1860), 110, pal, base_col=darken(pal["body"], 0.48), alpha=0.95)
        # bottle
        bottle = m_rrect((560, 760, 1060, 1760), 160)
        mat.fill(bottle, rgb("#e9eef2"), rgb("#9fb2c2"), 110)
        mat.fill(m_rrect((620, 860, 1000, 980), 40), rgb("#5b8fb8"), rgb("#2f5f87"), 100)
        mat.fill(m_rrect((680, 520, 940, 780), 70), rgb("#3c6f9a"), rgb("#1f4668"), 100)
        mat.fill(m_rrect((720, 450, 900, 560), 40), rgb("#202326"), rgb("#3a3f45"), 100)
        mat.fill(m_rrect((600, 1100, 660, 1600), 24), pal["white"], op=0.4)
        add_reflective_strip(mat, bez((1320, 520), (1600, 900), (1620, 1500), (1340, 1820), 30), 34, pal)
        add_reflective_strip(mat, bez((1420, 560), (1700, 940), (1720, 1560), (1440, 1840), 30), 16, pal)
        add_stitching(mat, (220, 260, 2180, 1980), 130, 42, pal["thread"], op=0.65)
        add_logo_patch(mat, 1740, 1740, 480, 170, pal, dark_bg=True)
    else:
        body = m_rrect((220, 260, 2180, 1980), 130)
        mat.fill(body, pal["body_hi"], pal["body_lo"], 118, c3=pal["body"])
        add_logo_patch(mat, 1200, 1120, 720, 240, pal, dark_bg=True)
    base = add_contact_shadow(bg.copy(), 1200, 1980, 900, 84, strength=0.36, blur=64)
    base = mat.composite_over(base)
    return base


# ---------------------------------------------------------------------------
# Post processing + watermark
# ---------------------------------------------------------------------------
def add_watermark(img: np.ndarray, code: str, color_hex: str):
    """Corner test-data watermark + colour chip."""
    overlay = Image.new("RGBA", (CW, CW), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    f = font("bold", 34)
    fs = font("cond", 30)
    # bottom-left pill
    label = "TEST DATA · AOKING TestKit · SYNTHETIC PRODUCT"
    tw = d.textlength(label, font=f)
    x0, y0, x1, y1 = 84, CW - 128, 84 + tw + 84, CW - 56
    d.rounded_rectangle((x0, y0, x1, y1), radius=34, fill=(28, 29, 31, 168))
    d.text((x0 + 42, y0 + 20), label, font=f, fill=(246, 243, 236, 240))
    # bottom-right colour chip + code
    chip = rgb(color_hex)
    cx, cy = CW - 96, CW - 92
    d.ellipse((cx - 30, cy - 30, cx + 30, cy + 30), fill=(int(chip[0] * 255), int(chip[1] * 255), int(chip[2] * 255), 255), outline=(255, 255, 255, 220), width=4)
    d.text((cx - 80, cy - 96), code, font=fs, fill=(40, 40, 42, 210))
    arr = np.asarray(overlay, dtype=np.float32) / 255.0
    a = arr[..., 3:4]
    return img * (1 - a) + arr[..., :3] * a


def finish(img: np.ndarray, out_path: pathlib.Path):
    img = add_vignette(img, 0.16)
    img = np.clip(img, 0, 1)
    pil = Image.fromarray((img * 255).astype(np.uint8), "RGB")
    pil = pil.resize((OUT, OUT), Image.LANCZOS)
    # gentle output sharpening
    pil = pil.filter(ImageFilter.UnsharpMask(radius=2.2, percent=55, threshold=2))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pil.save(out_path, "JPEG", quality=90, optimize=True, progressive=True)
    data = out_path.read_bytes()
    return {
        "file": out_path.name,
        "width": pil.width,
        "height": pil.height,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


# ---------------------------------------------------------------------------
# Main render
# ---------------------------------------------------------------------------
def render(prod, angle: str, color_key: str, color_hex: str, seed: int):
    pal = palette_for(color_hex, prod["accent"], prod["trim"], prod["lining"])
    rng_seed = (seed + int(hashlib.sha256(f"{prod['code']}:{angle}:{color_key}".encode()).hexdigest()[:8], 16)) % (2**32)
    bg = studio_background(rng_seed, warm=(prod["type"] not in ("luggage", "sling")))
    if angle == "detail-material":
        img = material_patch(bg, prod, pal, rng_seed)
    elif angle == "detail-function":
        img = function_patch(bg, prod, pal, rng_seed)
    elif angle == "back":
        img = draw_back_view(bg, prod, color_hex, pal, rng_seed)
    elif angle == "side":
        img = draw_side_view(bg, prod, color_hex, pal, rng_seed)
    elif angle == "angle45":
        img = draw_45_view(bg, prod, color_hex, pal, rng_seed)
    else:
        layer = Layer()
        silhouette = DRAWERS[prod["type"]](layer, prod, pal, variant=prod["type"], view="front")
        base = add_contact_shadow(bg.copy(), 1200, 1840, 560, 92, strength=0.5, blur=60)
        base = add_cast_shadow(base, silhouette, dx=150, dy=46, blur=76, strength=0.26)
        img = layer.composite_over(base)
    img = add_watermark(img, prod["code"], color_hex)
    return img


def _render_task(task):
    """Module-level worker so the image set can be rendered in parallel."""
    prod, angle, ck, ch, filename, out_dir_str, seed = task
    out_dir = pathlib.Path(out_dir_str)
    img = render(prod, angle, ck, ch, seed)
    meta = finish(img, out_dir / prod["code"] / filename)
    meta.update({
        "angle": angle,
        "colorKey": ck,
        "colorHex": ch,
        "primary": angle == "front" and ck == prod["colors"][0][0],
    })
    return prod["code"], filename, meta


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(pathlib.Path(__file__).resolve().parents[1] / "assets" / "products"))
    parser.add_argument("--only", default="")
    parser.add_argument("--preview", action="store_true", help="render 1 product / 2 views to /tmp for review")
    parser.add_argument("--seed", type=int, default=20261216)
    parser.add_argument("--workers", type=int, default=6)
    args = parser.parse_args()

    out_dir = pathlib.Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    products = [p for p in PRODUCTS if not args.only or p["code"] == args.only]
    if not products:
        raise SystemExit(f"No product matches {args.only}")
    manifest = {"kit": "AOKING TestKit v2", "generator": "generate-product-images.py", "products": []}
    tasks = []
    plan = []
    for prod in products:
        entry = {"code": prod["code"], "label": prod["label"], "type": prod["type"], "images": []}
        primary = prod["colors"][0]
        jobs = [(angle, primary[0], primary[1], f"{angle}.jpg") for angle in ANGLES]
        for ck, ch in prod["colors"][1:]:
            jobs.append(("front", ck, ch, f"front-{ck}.jpg"))
        if args.preview:
            jobs = [j for j in jobs if j[0] in ("front", "angle45", "detail-material")][:3]
        for angle, ck, ch, filename in jobs:
            tasks.append((prod, angle, ck, ch, filename, str(out_dir), args.seed))
        plan.append(entry)
    total = len(tasks)
    results = {}
    if args.preview or args.workers <= 1 or total <= 2:
        for task in tasks:
            code, filename, meta = _render_task(task)
            results[(code, filename)] = meta
            print(f"  rendered {code}/{filename} ({meta['bytes'] // 1024} KB, {meta['sha256'][:10]})", flush=True)
    else:
        import multiprocessing
        from concurrent.futures import ProcessPoolExecutor, as_completed
        workers = min(args.workers, total)
        print(f"rendering {total} images with {workers} workers...", flush=True)
        with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context("fork")) as pool:
            futures = {pool.submit(_render_task, task): task for task in tasks}
            done = 0
            for future in as_completed(futures):
                code, filename, meta = future.result()
                results[(code, filename)] = meta
                done += 1
                print(f"  [{done}/{total}] {code}/{filename} ({meta['bytes'] // 1024} KB)", flush=True)
    for entry in plan:
        for task in tasks:
            if task[0]["code"] != entry["code"]:
                continue
            key = (task[0]["code"], task[4])
            if key in results:
                entry["images"].append(results[key])
        # keep product order stable even under parallel completion
        order = [t[4] for t in tasks if t[0]["code"] == entry["code"]]
        entry["images"].sort(key=lambda m: order.index(m["file"]))
        manifest["products"].append(entry)
    if args.preview:
        print(f"preview rendered {total} images into {out_dir}")
        return
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"done: {len(products)} products, {total} images -> {out_dir}")


if __name__ == "__main__":
    main()
