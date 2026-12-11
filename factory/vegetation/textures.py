"""Vegetation material sources: procedural foliage / flower / blade atlases and bark sets.

Everything here is numpy + Pillow, deterministic per seed, and parameterised from the species
definition's `material` section, so a new species normally needs new parameters, not new code.

Atlas layout: a grid of `cols x rows` cells, one sprite per cell. Each sprite records its kind
("leaf", "flower", "blade", "frond") and its UV rectangle in glTF/Blender convention (v = 0 at
the bottom of the image), so geometry archetypes can pick sprites by kind.
Sprites are drawn 2x supersampled, then colour is bled into transparent texels so that mipmaps and
alpha-tested edges do not show dark fringes in WebGL.
"""
from __future__ import annotations

import colorsys
import math
from dataclasses import dataclass, field

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from ..textures import TextureSet, cellular, normal_from_height, orm, spectral_noise, tint, to_u8

SS = 2  # supersampling factor for sprite drawing


# ---------------------------------------------------------------- colour helpers

def jitter_rgb(rgb, rng, hue=0.02, sat=0.08, val=0.10):
    h, s, v = colorsys.rgb_to_hsv(*np.clip(rgb, 0, 1))
    h = (h + rng.normal(0, hue)) % 1.0
    s = float(np.clip(s * (1 + rng.normal(0, sat)), 0, 1))
    v = float(np.clip(v * (1 + rng.normal(0, val)), 0, 1))
    return np.array(colorsys.hsv_to_rgb(h, s, v))


def shift_palette(palette, hue_shift=0.0, sat_mul=1.0, val_mul=1.0):
    out = []
    for c in palette:
        h, s, v = colorsys.rgb_to_hsv(*c)
        out.append(tuple(colorsys.hsv_to_rgb((h + hue_shift) % 1, min(1, s * sat_mul), min(1, v * val_mul))))
    return out


def rgba(c, a=255):
    return tuple(int(round(float(np.clip(x, 0, 1)) * 255)) for x in c[:3]) + (a,)


# ---------------------------------------------------------------- primitive shapes

def palmate_outline(base, ang, L, W, lobes=5, depth=0.55, n=96):
    """Palmately lobed blade (maple, plane): pointed lobes fanning from the petiole end.
    Radius in polar form around the blade centre; lobes spread over +-spread around the axis."""
    ca, sa = math.cos(ang), math.sin(ang)
    R = L * 0.5
    cx, cy = base[0] + ca * R * 0.95, base[1] + sa * R * 0.95
    spread = {3: 1.25, 5: 1.95}.get(lobes, 1.8)
    centres = np.linspace(-spread, spread, lobes)
    lens = 1 - 0.28 * (np.abs(centres) / spread) ** 1.6     # middle lobe longest
    hw = spread / max(lobes - 1, 1) * 0.95                    # lobe half-width (radians)
    pts = []
    for th in np.linspace(-math.pi, math.pi, n, endpoint=False):
        r = 1 - depth
        for c, ln in zip(centres, lens):
            d = abs(th - c) / hw
            if d < 1:
                r = max(r, (1 - depth) + (ln - (1 - depth)) * (1 - d) ** 1.25)
        if abs(abs(th) - math.pi) < 0.35:                    # notch at the petiole
            r *= 0.55 + 0.45 * abs(abs(th) - math.pi) / 0.35
        x, y = math.cos(th) * r * R, math.sin(th) * r * R * (W / L) * 2.0
        pts.append((cx + ca * x - sa * y, cy + sa * x + ca * y))
    return pts


def leaf_outline(base, ang, L, W, shape="lanceolate", n=20):
    """Polygon of one leaf. ang in image space radians (0 = +x, -pi/2 = up)."""
    if shape.startswith("palmate"):          # palmate3 / palmate5
        return palmate_outline(base, ang, L, W, lobes=int(shape[7:] or 5))
    if shape in ("oak_lobed", "cordate"):
        n = max(n, 48)
    ca, sa = math.cos(ang), math.sin(ang)
    left, right = [], []
    for t in np.linspace(0, 1, n):
        if shape == "lanceolate":
            w = math.sin(math.pi * t) ** 0.85 * (1 - 0.25 * t)
        elif shape == "ovate":
            w = math.sin(math.pi * t ** 0.75) ** 0.7
        elif shape == "obovate":
            w = math.sin(math.pi * t ** 1.35) ** 0.65
        elif shape == "elliptic":
            w = math.sin(math.pi * t) ** 0.6
        elif shape == "strap":
            w = min(1.0, 4 * t) * (1 - max(0.0, t - 0.75) / 0.25) ** 0.7
        elif shape == "needle":
            w = min(1.0, 6 * t) * (1 - t) ** 0.5
        elif shape == "cordate":    # linden: broad heart-shaped base, short acuminate tip
            w = (math.sin(math.pi * min(1.0, t * 1.15)) ** 0.45) * (1 - 0.15 * t) if t < 0.87 else (1 - t) / 0.13 * 0.35
            w *= min(1.0, 0.55 + t * 4)
        elif shape == "oak_lobed":  # pin oak: deep sinuses, bristle-tipped lobes
            env = math.sin(math.pi * t ** 0.9) ** 0.6
            w = env * (0.22 + 0.78 * abs(math.sin(3.5 * math.pi * t)) ** 2.2)
        elif shape == "fan":        # ginkgo: narrow stalk-like base opening into a broad fan, notched top
            w = (t ** 1.6) * 1.6 if t < 0.8 else 1.28 * (1 - (t - 0.8) / 0.2 * 0.25)
            w = min(w, 1.3)
        elif shape == "petal":
            w = math.sin(math.pi * t ** 0.6) ** 0.5
        else:
            raise ValueError(f"unknown leaf shape {shape}")
        w *= W * 0.5
        px, py = base[0] + ca * L * t, base[1] + sa * L * t
        left.append((px - sa * w, py + ca * w))
        right.append((px + sa * w, py - ca * w))
    return left + right[::-1]


@dataclass
class Canvas:
    """One supersampled sprite cell: colour + height layers."""
    w: int
    h: int
    img: Image.Image = None
    hgt: Image.Image = None

    def __post_init__(self):
        self.img = Image.new("RGBA", (self.w, self.h), (0, 0, 0, 0))
        self.hgt = Image.new("L", (self.w, self.h), 0)
        self.d = ImageDraw.Draw(self.img)
        self.dh = ImageDraw.Draw(self.hgt)

    def leaf(self, base, ang, L, W, shape, col, rng, rib=True, two_tone=None, height=200):
        poly = leaf_outline(base, ang, L, W, shape)
        c = np.asarray(col)
        if two_tone is not None and rng.uniform() < two_tone[1]:
            c = np.asarray(two_tone[0]) * rng.uniform(0.9, 1.05)
        self.d.polygon(poly, fill=rgba(c))
        # base-to-tip gradient: overlay a slightly darker inner half (cheap, reads as curvature)
        inner = leaf_outline(base, ang, L * 0.55, W * 0.55, shape, 12)
        self.d.polygon(inner, fill=rgba(c * 0.9))
        self.dh.polygon(poly, fill=height)
        if rib and L > 10:
            ca, sa = math.cos(ang), math.sin(ang)
            end = (base[0] + ca * L * 0.92, base[1] + sa * L * 0.92)
            self.d.line([base, end], fill=rgba(np.minimum(c * 1.3 + 0.04, 1)), width=max(1, int(L / 60)))
            self.dh.line([base, end], fill=max(0, height - 70), width=max(1, int(L / 40)))

    def stem(self, pts, width, col, height=230):
        self.d.line(pts, fill=rgba(col), width=max(1, int(width)), joint="curve")
        self.dh.line(pts, fill=height, width=max(1, int(width)))

    def disc(self, c, r, col, height=230):
        box = [c[0] - r, c[1] - r, c[0] + r, c[1] + r]
        self.d.ellipse(box, fill=rgba(col))
        self.dh.ellipse(box, fill=height)


def curve(p0, p1, bend, n=24):
    """Quadratic curve from p0 to p1 with a sideways bend (fraction of length)."""
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    d = p1 - p0
    nrm = np.array([-d[1], d[0]])
    mid = (p0 + p1) / 2 + nrm * bend
    t = np.linspace(0, 1, n)[:, None]
    return [tuple(x) for x in ((1 - t) ** 2 * p0 + 2 * (1 - t) * t * mid + t ** 2 * p1)]


# ---------------------------------------------------------------- sprite painters
# Each painter draws into a Canvas (w x h, supersampled), stem/attachment at bottom centre.

def paint_twig(cv: Canvas, rng, p: dict):
    """Leaves alternating along a curved twig (olive, oleander, generic broadleaf)."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    twig = curve((w * 0.5, h * 0.99), (w * rng.uniform(0.38, 0.62), h * 0.06), rng.uniform(-0.12, 0.12))
    cv.stem(twig, w / 110, p.get("stem_color", (0.33, 0.27, 0.2)))
    leaves = []
    n = int(rng.integers(*p.get("leaves_per_sprite", (34, 48))))
    for k in range(n):
        t = rng.uniform(0.06, 1.0)
        bx, by = twig[min(int(t * 23), 23)]
        side = 1 if k % 2 else -1
        ang = -math.pi / 2 + side * rng.uniform(0.45, 1.05) * (1.1 - 0.5 * t) + rng.normal(0, 0.18)
        L = h * p.get("leaf_len", 0.3) * rng.uniform(0.7, 1.0) * (0.75 + 0.25 * (1 - t))
        W = L * p.get("leaf_aspect", 0.2) * rng.uniform(0.85, 1.15)
        leaves.append((by, (bx, by), ang, L, W))
    leaves.sort(key=lambda x: -x[0])
    for _, b, ang, L, W in leaves:
        col = jitter_rgb(pal[rng.integers(len(pal))], rng)
        cv.leaf(b, ang, L, W, p.get("leaf_shape", "lanceolate"), col, rng, two_tone=p.get("underside"))


def paint_rosette(cv: Canvas, rng, p: dict):
    """Whorls of leaves at branch tips (pittosporum, viburnum): 2-3 short twigs per sprite."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    tips = [(w * rng.uniform(0.3, 0.7), h * rng.uniform(0.25, 0.4)) for _ in range(int(rng.integers(2, 4)))]
    whorls = []
    for tx, ty in tips:
        tw = curve((w * 0.5, h * 0.99), (tx, ty), rng.uniform(-0.1, 0.1))
        cv.stem(tw, w / 120, p.get("stem_color", (0.3, 0.26, 0.2)))
        whorls.append((tx, ty, 1.0))
        mid = tw[12]
        whorls.append((mid[0], mid[1], 0.75))
    leaves = []
    for (cx, cy, s) in whorls:
        n = int(rng.integers(*p.get("leaves_per_whorl", (8, 12))))
        for k in range(n):
            ang = 2 * math.pi * k / n + rng.normal(0, 0.2)
            ang = -math.pi / 2 + (ang - math.pi) * 0.85
            L = h * p.get("leaf_len", 0.28) * s * rng.uniform(0.75, 1.05)
            W = L * p.get("leaf_aspect", 0.38) * rng.uniform(0.85, 1.1)
            leaves.append((cy + math.sin(ang) * L * 0.5, (cx, cy), ang, L, W))
    leaves.sort(key=lambda x: -x[0])
    for _, b, ang, L, W in leaves:
        col = jitter_rgb(pal[rng.integers(len(pal))], rng)
        cv.leaf(b, ang, L, W, p.get("leaf_shape", "obovate"), col, rng, two_tone=p.get("underside"))


def paint_bipinnate(cv: Canvas, rng, p: dict):
    """Fern-like bipinnate compound leaves (jacaranda, albizia): rachis -> pinnae -> leaflets."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    for f in range(int(rng.integers(2, 4))):
        top = (w * rng.uniform(0.3, 0.7), h * rng.uniform(0.04, 0.2))
        rachis = curve((w * 0.5, h * 0.99), top, rng.uniform(-0.1, 0.1), n=30)
        cv.stem(rachis, w / 260, p.get("stem_color", (0.36, 0.42, 0.2)))
        npin = int(rng.integers(9, 14))
        for k in range(npin):
            t = 0.12 + 0.86 * k / npin
            bx, by = rachis[min(int(t * 29), 29)]
            side = 1 if k % 2 else -1
            ang = -math.pi / 2 + side * rng.uniform(0.75, 1.15) + rng.normal(0, 0.08)
            plen = h * p.get("pinna_len", 0.32) * (1 - 0.55 * t) * rng.uniform(0.85, 1.1)
            ca, sa = math.cos(ang), math.sin(ang)
            pin = [(bx + ca * plen * s, by + sa * plen * s) for s in np.linspace(0, 1, 14)]
            cv.stem(pin, w / 420, p.get("stem_color", (0.36, 0.42, 0.2)))
            nl = int(p.get("leaflets_per_pinna", 14))
            base_col = jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.06)
            for j in range(nl):
                s = 0.08 + 0.9 * j / nl
                px, py = pin[min(int(s * 13), 13)]
                for sd in (-1, 1):
                    la = ang + sd * rng.uniform(0.9, 1.3)
                    L = plen * p.get("leaflet_len", 0.13) * (1 - 0.35 * s)
                    cv.leaf((px, py), la, L, L * p.get("leaf_aspect", 0.38), "elliptic",
                            jitter_rgb(base_col, rng, hue=0.01, sat=0.04, val=0.07), rng, rib=False)


def paint_needles(cv: Canvas, rng, p: dict):
    """Fine linear leaves along upright stems (lavender, rosemary, conifers)."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    for s in range(int(rng.integers(3, 6))):
        top = (w * rng.uniform(0.2, 0.8), h * rng.uniform(0.05, 0.3))
        st = curve((w * rng.uniform(0.42, 0.58), h * 0.99), top, rng.uniform(-0.08, 0.08))
        cv.stem(st, w / 200, p.get("stem_color", (0.45, 0.47, 0.38)))
        for k in range(int(rng.integers(30, 44))):
            t = rng.uniform(0.05, 1.0)
            bx, by = st[min(int(t * 23), 23)]
            side = 1 if k % 2 else -1
            ang = -math.pi / 2 + side * rng.uniform(0.25, 0.8)
            L = h * p.get("leaf_len", 0.12) * rng.uniform(0.7, 1.1) * (1.1 - 0.4 * t)
            cv.leaf((bx, by), ang, L, L * p.get("leaf_aspect", 0.1), "needle",
                    jitter_rgb(pal[rng.integers(len(pal))], rng), rng, rib=False)


def paint_panicle(cv: Canvas, rng, p: dict):
    """Branched flower cluster of small trumpet flowers (jacaranda, lilac, buddleja)."""
    w, h = cv.w, cv.h
    pal = p["flower_palette"]
    main = curve((w * 0.5, h * 0.99), (w * rng.uniform(0.42, 0.58), h * 0.08), rng.uniform(-0.06, 0.06), n=30)
    cv.stem(main, w / 200, p.get("pedicel_color", (0.42, 0.36, 0.42)))
    flowers = []
    for k in range(int(rng.integers(10, 15))):
        t = 0.15 + 0.85 * k / 14
        bx, by = main[min(int(t * 29), 29)]
        side = 1 if k % 2 else -1
        span = w * 0.42 * (1 - 0.7 * t) * rng.uniform(0.7, 1.0)
        end = (bx + side * span, by - span * rng.uniform(0.2, 0.6))
        br = curve((bx, by), end, side * 0.15, n=10)
        cv.stem(br, w / 380, p.get("pedicel_color", (0.42, 0.36, 0.42)))
        for j in range(int(rng.integers(3, 7))):
            fx, fy = br[int(rng.integers(3, 10))]
            flowers.append((fy, fx + rng.normal(0, w * 0.015), fy + rng.normal(0, w * 0.015)))
    for j in range(int(rng.integers(6, 10))):
        fx, fy = main[int(rng.integers(20, 30))]
        flowers.append((fy, fx + rng.normal(0, w * 0.03), fy + rng.normal(0, w * 0.02)))
    flowers.sort(key=lambda x: -x[0])
    size = w * p.get("flower_size", 0.07)
    for _, fx, fy in flowers:
        col = jitter_rgb(pal[rng.integers(len(pal))], rng, hue=0.01, sat=0.06, val=0.08)
        ang = -math.pi / 2 + rng.normal(0, 0.9)
        # trumpet: tube + flared five-lobed mouth seen at random angles
        cv.leaf((fx, fy), ang, size, size * 0.55, "obovate", col * 0.85, rng, rib=False, height=215)
        mx, my = fx + math.cos(ang) * size * 0.8, fy + math.sin(ang) * size * 0.8
        for l in range(5):
            la = ang + (l - 2) * 0.55
            cv.leaf((mx, my), la, size * 0.38, size * 0.36, "petal", col * rng.uniform(0.95, 1.12), rng, rib=False, height=240)
        cv.disc((mx, my), size * 0.08, np.asarray(p.get("throat_color", (0.95, 0.92, 0.95))), height=200)


def paint_umbel(cv: Canvas, rng, p: dict):
    """Spherical umbel of trumpet florets on radiating pedicels (agapanthus, allium)."""
    w, h = cv.w, cv.h
    pal = p["flower_palette"]
    c = (w * 0.5, h * 0.5)
    R = w * 0.4
    flowers = []
    for k in range(int(p.get("florets", 60))):
        a = rng.uniform(0, 2 * math.pi)
        r = R * math.sqrt(rng.uniform(0.15, 1.0))
        end = (c[0] + math.cos(a) * r, c[1] + math.sin(a) * r)
        cv.stem([c, end], w / 400, p.get("pedicel_color", (0.38, 0.5, 0.25)))
        flowers.append((rng.uniform(), end, a))
    flowers.sort()
    size = w * p.get("flower_size", 0.12)
    for depth, (fx, fy), a in flowers:
        col = jitter_rgb(pal[rng.integers(len(pal))], rng, hue=0.01, sat=0.05, val=0.07) * (0.85 + 0.25 * depth)
        for l in range(6):
            la = a + (l - 2.5) * 0.4
            cv.leaf((fx, fy), la, size * 0.5, size * 0.22, "lanceolate", col * rng.uniform(0.95, 1.08), rng, rib=True, height=235)
    cv.disc(c, w * 0.03, np.asarray(p.get("pedicel_color", (0.38, 0.5, 0.25))) * 0.8)
    # stalk from the umbel centre to the bottom edge, so the sprite reads on a card
    cv.stem([c, (w * 0.5, h)], w / 90, p.get("pedicel_color", (0.38, 0.5, 0.25)))


def paint_spike(cv: Canvas, rng, p: dict):
    """Dense spikes of tiny florets in whorls (lavender, salvia, veronica)."""
    w, h = cv.w, cv.h
    pal = p["flower_palette"]
    for s in range(int(rng.integers(3, 5))):
        top = (w * rng.uniform(0.25, 0.75), h * rng.uniform(0.04, 0.12))
        st = curve((w * rng.uniform(0.45, 0.55), h * 0.99), top, rng.uniform(-0.05, 0.05))
        cv.stem(st, w / 220, p.get("stem_color", (0.45, 0.5, 0.36)))
        span = p.get("spike_frac", 0.3)
        for k in range(int(rng.integers(9, 14))):
            t = 1 - span * k / 13
            bx, by = st[min(int(t * 23), 23)]
            for j in range(int(rng.integers(4, 7))):
                col = jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.12)
                ang = -math.pi / 2 + rng.normal(0, 1.1)
                sz = w * p.get("flower_size", 0.035) * (1 - 0.3 * (1 - t))
                cv.leaf((bx + rng.normal(0, w * 0.012), by), ang, sz, sz * 0.7, "ovate", col, rng, rib=False, height=230)


def paint_plume(cv: Canvas, rng, p: dict):
    """Bottlebrush grass inflorescence (pennisetum) or airy panicle (stipa, miscanthus)."""
    w, h = cv.w, cv.h
    pal = p["flower_palette"]
    st = curve((w * 0.5, h * 0.99), (w * rng.uniform(0.4, 0.6), h * 0.03), rng.uniform(-0.12, 0.12), n=40)
    cv.stem(st, w / 160, p.get("stem_color", (0.55, 0.52, 0.36)))
    span = p.get("plume_frac", 0.45)
    for k in range(int(p.get("bristles", 380))):
        t = 1 - span * rng.uniform() ** 0.8
        bx, by = st[min(int(t * 39), 39)]
        ang = -math.pi / 2 + rng.normal(0, 1.0)
        L = w * p.get("bristle_len", 0.12) * rng.uniform(0.5, 1.0) * (0.6 + 0.4 * math.sin(math.pi * (1 - t) / span))
        col = jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.1)
        end = (bx + math.cos(ang) * L, by + math.sin(ang) * L)
        cv.d.line([(bx, by), end], fill=rgba(col), width=max(1, int(w / 300)))
        cv.dh.line([(bx, by), end], fill=210, width=max(1, int(w / 300)))


def paint_blade(cv: Canvas, rng, p: dict):
    """A single grass / strap leaf blade filling the cell (UV-mapped onto ribbon geometry).
    Colour gradient base -> tip, longitudinal veins, optional dry tip."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    col = jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.06)
    tip_col = np.asarray(p.get("tip_color", col * 1.1))
    W = w * 0.92
    ys = np.linspace(h, 0, 64)
    for i in range(len(ys) - 1):
        t = 1 - ys[i] / h
        hw = W * 0.5 * (1 - max(0, t - p.get("taper_start", 0.7)) / (1 - p.get("taper_start", 0.7))) ** 0.8
        c = col * (0.72 + 0.35 * t) * (1 - t ** 4) + tip_col * t ** 4
        cv.d.rectangle([w / 2 - hw, ys[i + 1], w / 2 + hw, ys[i]], fill=rgba(c))
        cv.dh.rectangle([w / 2 - hw, ys[i + 1], w / 2 + hw, ys[i]], fill=200)
    for k in range(int(p.get("veins", 5))):
        x = w / 2 + (k - (p.get("veins", 5) - 1) / 2) * W / (p.get("veins", 5) + 1)
        cv.d.line([(x, h), (w / 2 + (x - w / 2) * 0.2, h * 0.06)], fill=rgba(col * 0.82, 140), width=max(1, int(w / 90)))
        cv.dh.line([(x, h), (w / 2 + (x - w / 2) * 0.2, h * 0.06)], fill=150, width=max(1, int(w / 90)))


def paint_palm_pinnae(cv: Canvas, rng, p: dict):
    """A full pinnate palm frond seen from above: rachis along the cell, leaflets both sides.
    Mapped onto a curved strip that follows the rachis (V = along the frond)."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    cx = w / 2
    cv.stem([(cx, h), (cx, h * 0.01)], w / 40, p.get("rachis_color", (0.62, 0.6, 0.38)))
    n = int(p.get("leaflets", 70))
    items = []
    for k in range(n):
        t = 0.06 + 0.93 * k / n
        y = h * (1 - t)
        for sd in (-1, 1):
            L = w * 0.5 * (0.55 + 0.45 * math.sin(math.pi * min(1, t * 1.15))) * rng.uniform(0.9, 1.04) * (1 - 0.6 * t ** 3)
            ang = -math.pi / 2 + sd * (math.pi / 2 - p.get("leaflet_angle", 0.62)) + rng.normal(0, 0.04)
            items.append(((cx, y), ang, L))
    for b, ang, L in items:
        col = jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.07)
        cv.leaf(b, ang, L, L * p.get("leaflet_aspect", 0.075), "lanceolate", col, rng, rib=True)


def paint_conifer_spray(cv: Canvas, rng, p: dict):
    """Spruce / fir / hemlock branchlet: an axis with alternate side shoots, every shoot combed with
    short needles on both sides (dense bottlebrush seen from above)."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    stem_col = p.get("stem_color", (0.36, 0.28, 0.2))
    nl = p.get("leaf_len", 0.045)
    axis = curve((w * 0.5, h * 0.99), (w * rng.uniform(0.44, 0.56), h * 0.04), rng.uniform(-0.06, 0.06), n=40)
    shoots = [axis]
    for k in range(int(p.get("laterals", 9))):
        t = 0.12 + 0.8 * k / p.get("laterals", 9)
        bx, by = axis[min(int(t * 39), 39)]
        side = 1 if k % 2 else -1
        L = h * 0.42 * (1 - 0.6 * t) * rng.uniform(0.8, 1.1)
        ang = -math.pi / 2 + side * rng.uniform(0.7, 1.0)
        end = (bx + math.cos(ang) * L, by + math.sin(ang) * L)
        shoots.append(curve((bx, by), end, side * p.get("droop", 0.06), n=24))
    for s in shoots:
        cv.stem(s, w / 260, stem_col)
    for s in shoots:
        n = len(s)
        for j in range(int(n * p.get("needles_per_point", 2.2))):
            u = rng.uniform(0.02, 1.0)
            bx, by = s[min(int(u * (n - 1)), n - 1)]
            d = np.subtract(s[min(int(u * (n - 1)) + 1, n - 1)], s[max(int(u * (n - 1)) - 1, 0)])
            base = math.atan2(d[1], d[0])
            side = 1 if j % 2 else -1
            ang = base + side * rng.uniform(0.6, 1.2)
            L = h * nl * rng.uniform(0.75, 1.1) * (0.7 + 0.3 * (1 - u))
            cv.leaf((bx, by), ang, L, L * p.get("leaf_aspect", 0.13), "needle", jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.08), rng, rib=False)


def paint_pine_tufts(cv: Canvas, rng, p: dict):
    """Pine shoots: bare twigs ending in brushes of long needles radiating forward (stone pine,
    Canary pine, white pine)."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    for s in range(int(rng.integers(*p.get("tufts", (2, 4))))):
        top = (w * rng.uniform(0.28, 0.72), h * rng.uniform(0.3, 0.5))
        st = curve((w * rng.uniform(0.46, 0.54), h * 0.99), top, rng.uniform(-0.1, 0.1))
        cv.stem(st, w / 110, p.get("stem_color", (0.4, 0.3, 0.2)))
        d = np.subtract(st[-1], st[-4])
        fwd = math.atan2(d[1], d[0])
        needles = []
        for k in range(int(p.get("needles", 140))):
            u = rng.uniform(0.55, 1.0)
            bx, by = st[min(int(u * 23), 23)]
            ang = fwd + rng.normal(0, p.get("spread", 0.75)) * (1.2 - 0.4 * u)
            L = h * p.get("leaf_len", 0.4) * rng.uniform(0.7, 1.05)
            needles.append((rng.uniform(), (bx, by), ang, L))
        needles.sort(key=lambda x: x[0])
        for _, b, ang, L in needles:
            cv.leaf(b, ang, L, L * p.get("leaf_aspect", 0.022), "needle", jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.1), rng, rib=False)


def paint_scale_spray(cv: Canvas, rng, p: dict):
    """Flattened sprays of scale foliage (arborvitae, cypress, juniper): a branching fractal of
    short, thick, rounded green segments."""
    w, h = cv.w, cv.h
    pal = p["palette"]
    width = w * p.get("segment_width", 0.022)

    def branch(x, y, ang, L, depth):
        if depth == 0 or L < h * 0.015:
            return
        ex, ey = x + math.cos(ang) * L, y + math.sin(ang) * L
        col = jitter_rgb(pal[rng.integers(len(pal))], rng, val=0.08)
        pts = curve((x, y), (ex, ey), rng.normal(0, 0.05), n=8)
        cv.stem(pts, width * (0.55 + 0.15 * depth), col * 0.85, height=200)
        cv.stem(pts, width * (0.35 + 0.1 * depth), np.minimum(col * 1.12, 1), height=235)
        nb = int(rng.integers(3, 6))
        for k in range(nb):
            u = 0.25 + 0.7 * k / nb
            bx, by = pts[min(int(u * 7), 7)]
            side = 1 if k % 2 else -1
            branch(bx, by, ang + side * rng.uniform(0.5, 0.9), L * rng.uniform(0.42, 0.58), depth - 1)
        branch(ex, ey, ang + rng.normal(0, 0.15), L * 0.5, depth - 1)

    for s in range(int(rng.integers(2, 4))):
        branch(w * rng.uniform(0.42, 0.58), h * 0.99, -math.pi / 2 + rng.normal(0, 0.3), h * 0.5, p.get("depth", 4))


def paint_blossom(cv: Canvas, rng, p: dict):
    """Flowering twig: clusters of five-petalled blossoms (cherry, Callery pear, crab apple)."""
    w, h = cv.w, cv.h
    pal = p["flower_palette"]
    size = w * p.get("flower_size", 0.06)
    flowers = []
    for s in range(int(rng.integers(2, 4))):
        top = (w * rng.uniform(0.22, 0.78), h * rng.uniform(0.05, 0.25))
        st = curve((w * 0.5, h * 0.99), top, rng.uniform(-0.12, 0.12))
        cv.stem(st, w / 160, p.get("stem_color", (0.3, 0.22, 0.18)))
        for c in range(int(rng.integers(4, 7))):
            cx, cy = st[int(rng.integers(6, 24))]
            for f in range(int(rng.integers(*p.get("per_cluster", (3, 6))))):
                a = rng.uniform(0, 2 * math.pi)
                r = size * rng.uniform(0.3, 1.2)
                flowers.append((rng.uniform(), cx + math.cos(a) * r, cy + math.sin(a) * r))
    flowers.sort()
    for _, fx, fy in flowers:
        col = jitter_rgb(pal[rng.integers(len(pal))], rng, hue=0.01, sat=0.05, val=0.06)
        rot = rng.uniform(0, 2 * math.pi)
        for l in range(5):
            la = rot + l * 2 * math.pi / 5
            cv.leaf((fx, fy), la, size * 0.55, size * 0.5, "petal", col * rng.uniform(0.94, 1.06), rng, rib=False, height=235)
        cv.disc((fx, fy), size * 0.1, np.asarray(p.get("eye_color", (0.85, 0.75, 0.35))), height=240)


PAINTERS = {
    "twig": paint_twig, "rosette": paint_rosette, "bipinnate": paint_bipinnate, "needles": paint_needles,
    "panicle": paint_panicle, "umbel": paint_umbel, "spike": paint_spike, "plume": paint_plume,
    "blade": paint_blade, "palm_pinnae": paint_palm_pinnae, "conifer_spray": paint_conifer_spray,
    "pine_tufts": paint_pine_tufts, "scale_spray": paint_scale_spray, "blossom": paint_blossom,
}


# ---------------------------------------------------------------- atlas assembly

def bleed(col: np.ndarray, a: np.ndarray, iters=16) -> np.ndarray:
    known = a > 0.5
    col = col.copy()
    for _ in range(iters):
        acc = np.zeros_like(col)
        cnt = np.zeros(a.shape)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            k = np.roll(known, (dy, dx), (0, 1))
            acc += np.roll(col, (dy, dx), (0, 1)) * k[..., None]
            cnt += k
        grow = (~known) & (cnt > 0)
        col[grow] = acc[grow] / cnt[grow][:, None]
        known |= grow
    col[~known] = col[known].mean(0) if known.any() else 0.3
    return col


@dataclass
class Atlas:
    tex: TextureSet
    sprites: list = field(default_factory=list)  # [{"kind", "painter", "uv": (u0, v0, u1, v1), "aspect"}]

    def of_kind(self, kind):
        return [s for s in self.sprites if s["kind"] == kind]


def build_atlas(name: str, cells: list[dict], cols: int, rows: int, width: int, height: int, seed: int,
                rough=(0.5, 0.45), normal_strength=2.0, translucency_lift=0.0) -> Atlas:
    """cells: [{"painter": str, "kind": str, **painter params}] filled row-major from the top-left.
    translucency_lift brightens and warms foliage slightly: WebGL has no foliage transmission in
    MeshStandardMaterial, so part of the back-lit look is pre-baked into base colour."""
    rng = np.random.default_rng(seed)
    cw, ch = width // cols, height // rows
    col = np.zeros((height, width, 3), np.float32)
    alpha = np.zeros((height, width), np.float32)
    hmap = np.zeros((height, width), np.float32)
    rmap = np.full((height, width), 0.8, np.float32)
    sprites = []
    for i, cell in enumerate(cells):
        r, c = divmod(i, cols)
        cv = Canvas(cw * SS, ch * SS)
        PAINTERS[cell["painter"]](cv, np.random.default_rng(rng.integers(1 << 31)), cell)
        img = np.asarray(cv.img.resize((cw, ch), Image.LANCZOS), np.float32) / 255
        hg = np.asarray(cv.hgt.filter(ImageFilter.GaussianBlur(SS * 1.5)).resize((cw, ch), Image.LANCZOS), np.float32) / 255
        oy, ox = r * ch, c * cw
        col[oy:oy + ch, ox:ox + cw] = img[..., :3]
        alpha[oy:oy + ch, ox:ox + cw] = img[..., 3]
        hmap[oy:oy + ch, ox:ox + cw] = hg
        rr = cell.get("roughness", rough[0] if cell["kind"] in ("leaf", "blade", "frond") else rough[1])
        rmap[oy:oy + ch, ox:ox + cw] = rr
        sprites.append({"kind": cell["kind"], "painter": cell["painter"], "aspect": cw / ch,
                        "uv": (c / cols, 1 - (r + 1) / rows, (c + 1) / cols, 1 - r / rows)})
    if translucency_lift:
        col = col * (1 + translucency_lift) + np.array([0.02, 0.025, 0.0]) * translucency_lift
    col = bleed(col, alpha)
    base = np.concatenate([np.clip(col, 0, 1), alpha[..., None]], -1)
    ao = 0.75 + 0.25 * np.clip(hmap / max(hmap.max(), 1e-6), 0, 1)
    rough_noise = spectral_noise(max(width, height), rng, beta=1.0, fmin=8)[:height, :width]
    tex = TextureSet(name, 0.0, to_u8(base), orm(np.clip(rmap + (rough_noise - 0.5) * 0.1, 0, 1), ao=ao) if width == height
                     else _orm_rect(np.clip(rmap + (rough_noise - 0.5) * 0.1, 0, 1), ao),
                     normal_from_height(hmap * 4, normal_strength),
                     {"seed": seed, "grid": [cols, rows], "cells": [{k: v for k, v in c.items() if not isinstance(v, (list, tuple)) or k == "palette"} for c in cells]})
    return Atlas(tex, sprites)


def _orm_rect(rough, ao):
    return to_u8(np.stack([ao, rough, np.zeros_like(rough)], -1))


# ---------------------------------------------------------------- bark

def bark(style: str = "fissured", n: int = 1024, seed: int = 61, color=(0.42, 0.36, 0.3), contrast=1.0,
         lichen=0.0, tile_m=(0.5, 1.0)) -> TextureSet:
    """Bark sets in several botanical styles. U wraps around the stem, V runs along it.
    tile_m records the real-world circumference x length one texture tile represents."""
    rng = np.random.default_rng(seed)
    color = np.asarray(color)
    if style == "fissured":       # oak, ash, old jacaranda: vertical ridges and plates
        ridges = spectral_noise(n, rng, beta=2.2, fmin=3, aniso=(0.18, 1.0))
        pd, pid = cellular(n, 14, rng)
        fis = np.clip((ridges - 0.35) * 3, 0, 1)
        h = fis * 0.7 + (1 - np.clip(pd / 0.7, 0, 1)) * 0.3
        tone = 0.75 + h * 0.4 + (((pid * 97) % 13) / 13.0 - 0.5) * 0.08
        rough = 0.92 - fis * 0.1
    elif style == "scaly":        # jacaranda, plane: fine scaly flakes, smoother
        pd, pid = cellular(n, 26, rng)
        flakes = np.clip(pd / 0.6, 0, 1)
        streak = spectral_noise(n, rng, beta=2.0, fmin=4, aniso=(0.25, 1.0))
        h = 0.6 * (1 - flakes) + 0.4 * streak
        tone = 0.8 + (((pid * 131) % 17) / 17.0 - 0.5) * 0.18 + (streak - 0.5) * 0.2
        rough = 0.85 - (1 - flakes) * 0.08
    elif style == "gnarled":      # olive: grey, deep twisting furrows, knots
        ys, xs = np.mgrid[0:n, 0:n] / n
        warp = spectral_noise(n, rng, beta=3.0, fmin=1)
        fur = np.abs(np.sin((xs * 7 + warp * 2.2 + ys * 0.8) * 2 * np.pi))
        fur = np.clip(1 - fur * 1.6, 0, 1) ** 1.5
        knots, _ = cellular(n, 5, rng)
        kn = np.clip(1 - knots / 0.18, 0, 1)
        fine = spectral_noise(n, rng, beta=1.4, fmin=16)
        h = 1 - fur * 0.8 + kn * 0.3 + (fine - 0.5) * 0.25
        tone = 0.72 + h * 0.35 + (fine - 0.5) * 0.15
        rough = 0.9 - (1 - fur) * 0.05
    elif style == "palm_leafbase":  # phoenix: diamond-shaped leaf-base scars in a helix
        ys, xs = np.mgrid[0:n, 0:n] / n
        a = (xs * 6 + ys * 3) % 1.0
        b = (xs * 6 - ys * 3) % 1.0
        dia = np.minimum(np.minimum(a, 1 - a), np.minimum(b, 1 - b)) * 2
        fib = spectral_noise(n, rng, beta=1.2, fmin=n / 16, aniso=(0.2, 1.0))
        h = np.clip(dia * 1.6, 0, 1) * 0.8 + fib * 0.2
        tone = 0.65 + h * 0.4 + (fib - 0.5) * 0.25
        rough = 0.93 - h * 0.05
    elif style == "palm_ringed":  # washingtonia / queen palm: smooth with horizontal leaf rings
        ys, xs = np.mgrid[0:n, 0:n] / n
        warp = spectral_noise(n, rng, beta=2.5, fmin=2)
        ring = np.abs(np.sin((ys * 10 + warp * 0.3) * np.pi)) ** 0.3
        fine = spectral_noise(n, rng, beta=1.0, fmin=n / 10, aniso=(1.0, 0.3))
        h = ring * 0.7 + fine * 0.3
        tone = 0.75 + h * 0.3
        rough = 0.88
    elif style == "exfoliating":  # london plane: bark sheds in plates -> cream/olive/grey camouflage
        pd, pid = cellular(n, 9, rng)
        warp = spectral_noise(n, rng, beta=2.6, fmin=2)
        pd2, pid2 = cellular(n, 22, rng)
        patch = ((pid * 37 + (warp > 0.5) * 3 + (pid2 % 3 == 0)) % 4).astype(float)
        cols = np.array([[1.0, 1.0, 1.0], [1.38, 1.36, 1.24], [0.8, 0.82, 0.74], [1.16, 1.17, 1.07]])
        edge = np.clip(np.minimum(pd, pd2 * 1.6) / 0.08, 0, 1)
        fine = spectral_noise(n, rng, beta=1.3, fmin=n / 24)
        h = 0.6 + 0.25 * (patch == 0) - 0.35 * (1 - edge) + (fine - 0.5) * 0.15
        tone = 1.0 + (fine - 0.5) * 0.12 - (1 - edge) * 0.12
        rough = 0.82 - (patch == 1) * 0.06
        base = tint(tone, tuple(color)) * cols[patch.astype(int)]
        base = np.clip(base, 0, 1)
        ao = np.clip(0.6 + 0.4 * edge, 0, 1)
        rough = np.broadcast_to(np.asarray(rough, float), (n, n))
        return TextureSet(f"bark_{style}", 0.0, to_u8(base), orm(np.clip(rough, 0, 1), ao=ao), normal_from_height(h, 4.0),
                          {"seed": seed, "style": style, "color": list(map(float, color)), "tile_m": list(tile_m)})
    elif style == "birch":        # paper birch / cherry: smooth bark with dark horizontal lenticel dashes
        warp = spectral_noise(n, rng, beta=2.4, fmin=2)
        lent = spectral_noise(n, rng, beta=1.4, fmin=5, aniso=(1.0, 0.05))
        band = spectral_noise(n, rng, beta=2.0, fmin=3, aniso=(1.0, 0.15))
        lines = np.clip((lent - 0.56) * 6, 0, 1) * np.clip((warp - 0.25) * 3, 0, 1)
        blot = np.clip((band - 0.74) * 6, 0, 1)
        mark = np.maximum(lines * 0.85, blot * 0.9)
        h = 0.8 - mark * 0.5 + (warp - 0.5) * 0.1
        tone = 1.0 + (warp - 0.5) * 0.12
        base = tint(tone, tuple(color))
        dark = np.array([0.08, 0.07, 0.07])
        base = base * (1 - mark[..., None]) + dark * mark[..., None]
        rough = 0.7 + lines * 0.2
        ao = np.clip(0.7 + 0.3 * h, 0, 1)
        rough = np.broadcast_to(np.asarray(rough, float), (n, n))
        return TextureSet(f"bark_{style}", 0.0, to_u8(np.clip(base, 0, 1)), orm(np.clip(rough, 0, 1), ao=ao), normal_from_height(h, 4.0),
                          {"seed": seed, "style": style, "color": list(map(float, color)), "tile_m": list(tile_m)})
    elif style == "pine_plates":  # pines: large flat orange-brown plates split by deep dark fissures
        pd, pid = cellular(n, 6, rng)
        _, pid2 = cellular(n, 14, rng)

        def edges(ids, width):
            e = (ids != np.roll(ids, 1, 0)) | (ids != np.roll(ids, 1, 1))
            out = e.astype(float)
            for k in range(1, width):
                out = np.maximum(out, np.maximum(np.roll(e, k, 0), np.roll(e, k, 1)) * (1 - k / width))
            return out
        fis = np.clip(edges(pid, max(3, n // 64)) + edges(pid2, max(2, n // 160)) * 0.5, 0, 1)
        flake = spectral_noise(n, rng, beta=1.5, fmin=12)
        h = 1 - fis * 0.9 + (flake - 0.5) * 0.15 + (1 - np.clip(pd / 0.7, 0, 1)) * 0.1
        tone = 0.95 + (((pid * 53) % 11) / 11.0 - 0.5) * 0.25 + (flake - 0.5) * 0.15 - fis * 0.6
        rough = 0.9
    elif style == "fibrous":      # cypress, arborvitae, juniper: reddish-brown, long stringy strips
        st = spectral_noise(n, rng, beta=1.8, fmin=6, aniso=(0.06, 1.0))
        st2 = spectral_noise(n, rng, beta=1.2, fmin=20, aniso=(0.1, 1.0))
        h = st * 0.7 + st2 * 0.3
        tone = 0.55 + h * 0.9
        rough = 0.9
    elif style == "smooth_stem":  # shrub stems, young branches
        streak = spectral_noise(n, rng, beta=2.0, fmin=3, aniso=(0.12, 1.0))
        lent, _ = cellular(n, 30, rng)
        dots = np.clip(1 - lent / 0.12, 0, 1)
        h = streak * 0.6 + dots * 0.4
        tone = 0.85 + (streak - 0.5) * 0.2 + dots * 0.1
        rough = 0.8
    else:
        raise ValueError(f"unknown bark style {style}")
    rough = np.broadcast_to(np.asarray(rough, float), (n, n))
    tone = 1 + (tone - tone.mean()) * contrast
    base = tint(tone, tuple(color))
    if lichen:
        lm = spectral_noise(n, rng, beta=2.0, fmin=4) > 1 - lichen
        base[lm] = base[lm] * 0.55 + np.array([0.52, 0.55, 0.42]) * 0.45
    ao = np.clip(0.55 + 0.45 * h / max(h.max(), 1e-6), 0, 1)
    return TextureSet(f"bark_{style}", 0.0, to_u8(base), orm(np.clip(rough, 0, 1), ao=ao), normal_from_height(h, 8.0),
                      {"seed": seed, "style": style, "color": list(map(float, color)), "tile_m": list(tile_m)})
