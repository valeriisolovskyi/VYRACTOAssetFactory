"""Procedural, tileable PBR texture sets (numpy only, deterministic per seed).

Every generator returns a TextureSet: base colour (sRGB, RGB or RGBA uint8), ORM (R = occlusion,
G = roughness, B = metallic; linear uint8, glTF layout) and a tangent-space normal map (OpenGL
convention, +Y up, as glTF expects). All maps tile seamlessly because every noise field is built
in the frequency domain or on a wrapped grid.

These are the fallback source until scanned CC0 libraries are reachable; each set records its
generator and seed so the catalog can state provenance ("procedural, this repository").
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


@dataclass
class TextureSet:
    name: str
    size_m: float  # real-world size of one tile in metres (0 = UV-atlas, not tiling)
    base: np.ndarray
    orm: np.ndarray
    normal: np.ndarray
    params: dict = field(default_factory=dict)

    def save(self, out_dir: Path) -> dict:
        out_dir.mkdir(parents=True, exist_ok=True)
        paths = {}
        for key, arr in (("base", self.base), ("orm", self.orm), ("normal", self.normal)):
            p = out_dir / f"{self.name}_{key}.png"
            mode = "RGBA" if arr.shape[2] == 4 else "RGB"
            Image.fromarray(arr, mode).save(p, optimize=False, compress_level=6)
            paths[key] = p
        return paths


# ---------------------------------------------------------------- noise primitives

def spectral_noise(n: int, rng: np.random.Generator, beta: float = 2.0, fmin: float = 1.0,
                   fmax: float | None = None, aniso: tuple[float, float] = (1.0, 1.0)) -> np.ndarray:
    """Seamless 1/f^beta noise in [0, 1]. aniso stretches the spectrum (e.g. wood grain)."""
    fy = np.fft.fftfreq(n)[:, None] * n * aniso[1]
    fx = np.fft.fftfreq(n)[None, :] * n * aniso[0]
    f = np.sqrt(fx * fx + fy * fy)
    f[0, 0] = 1.0
    amp = 1.0 / f ** (beta / 2.0)
    amp[f < fmin] = 0.0
    if fmax is not None:
        amp[f > fmax] = 0.0
    phase = rng.uniform(0, 2 * np.pi, (n, n))
    field_ = np.real(np.fft.ifft2(amp * np.exp(1j * phase)))
    field_ -= field_.min()
    field_ /= max(field_.max(), 1e-9)
    return field_


def cellular(n: int, cells: int, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Wrapped Worley noise: (distance to nearest feature in cell units, id of nearest cell)."""
    pts = rng.uniform(0, 1, (cells, cells, 2))
    ys, xs = np.mgrid[0:n, 0:n] / n * cells
    cy, cx = np.floor(ys).astype(int), np.floor(xs).astype(int)
    best = np.full((n, n), 9.0)
    ident = np.zeros((n, n), np.int32)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            gy, gx = (cy + dy) % cells, (cx + dx) % cells
            py = cy + dy + pts[gy, gx, 0]
            px = cx + dx + pts[gy, gx, 1]
            d = np.hypot(ys - py, xs - px)
            m = d < best
            best[m] = d[m]
            ident[m] = (gy * cells + gx)[m]
    return best, ident


def normal_from_height(h: np.ndarray, strength: float) -> np.ndarray:
    """Tangent-space normal (OpenGL, +Y = up in texture space) from a wrapped height field."""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
    nx, ny = -dx * strength, dy * strength  # image rows grow downwards, texture V grows upwards
    nz = np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n = np.stack([nx / ln, ny / ln, nz / ln], -1)
    return ((n * 0.5 + 0.5) * 255).round().astype(np.uint8)


def to_u8(rgb: np.ndarray) -> np.ndarray:
    return (np.clip(rgb, 0, 1) * 255).round().astype(np.uint8)


def orm(rough: np.ndarray, metal: float | np.ndarray = 0.0, ao: np.ndarray | None = None) -> np.ndarray:
    n = rough.shape[0]
    a = np.ones((n, n)) if ao is None else ao
    m = np.broadcast_to(np.asarray(metal, float), (n, n))
    return to_u8(np.stack([a, rough, m], -1))


def tint(v: np.ndarray, color: tuple[float, float, float]) -> np.ndarray:
    return v[..., None] * np.asarray(color)[None, None, :]


# ---------------------------------------------------------------- materials

def lime_render(n: int = 1024, seed: int = 11) -> TextureSet:
    """Warm white lime/stucco render: soft trowel clouds, fine sand grain. 4 m tile."""
    rng = np.random.default_rng(seed)
    cloud = spectral_noise(n, rng, beta=3.2, fmin=2)
    grain = spectral_noise(n, rng, beta=0.6, fmin=n / 6)
    trowel = spectral_noise(n, rng, beta=2.4, fmin=8, aniso=(1.0, 2.5))
    h = 0.55 * cloud + 0.3 * trowel + 0.15 * grain
    v = 0.93 + (cloud - 0.5) * 0.06 + (grain - 0.5) * 0.04
    base = tint(v, (0.90, 0.875, 0.835))
    rough = 0.82 + (grain - 0.5) * 0.12 - (trowel - 0.5) * 0.08
    return TextureSet("lime_render", 4.0, to_u8(base), orm(rough, ao=1 - (1 - cloud) * 0.08),
                      normal_from_height(h, 2.2), {"seed": seed})


def travertine(n: int = 1024, seed: int = 21, panel=(1.2, 0.6), tile_m: float = 2.4) -> TextureSet:
    """Cream travertine cladding: horizontal veining, pores, 1.2 x 0.6 m panels with 4 mm joints."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    band = spectral_noise(n, rng, beta=2.6, fmin=1, aniso=(1.0, 0.12))
    vein = np.abs(np.sin((ys * 9 + band * 6) * np.pi))
    vein = 1 - np.clip(vein * 3.5, 0, 1)
    pores_d, _ = cellular(n, 160, rng)
    pores = np.clip(1 - pores_d / 0.18, 0, 1) * (spectral_noise(n, rng, beta=1.0, fmin=4) > 0.55)
    pw, ph = panel
    row = np.floor(ys / ph).astype(int)
    xo = xs + (row % 2) * pw / 2
    col = np.floor(xo / pw).astype(int)
    ju = np.minimum(xo % pw, pw - xo % pw)
    jv = np.minimum(ys % ph, ph - ys % ph)
    joint = np.clip(1 - np.minimum(ju, jv) / 0.004, 0, 1)
    panel_tone = (((row * 7919 + col * 104729) % 97) / 97.0 - 0.5) * 0.06
    v = 0.86 + panel_tone + (band - 0.5) * 0.1 - vein * 0.07 - pores * 0.18
    base = tint(v, (0.95, 0.89, 0.78))
    base = base * (1 - joint[..., None] * 0.35)
    h = band * 0.3 - pores * 0.6 - joint * 1.0
    rough = 0.62 + pores * 0.3 + (band - 0.5) * 0.08 + joint * 0.2
    return TextureSet("travertine", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.5 - pores * 0.2),
                      normal_from_height(h, 5.0), {"seed": seed, "panel_m": panel})


def cedar_boards(n: int = 1024, seed: int = 31, board_w: float = 0.12, tile_m: float = 1.92) -> TextureSet:
    """Oiled cedar/teak vertical boards: long grain, per-board tone, thin shadow gaps."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    grain = spectral_noise(n, rng, beta=2.0, fmin=2, aniso=(0.04, 1.0))
    fine = spectral_noise(n, rng, beta=1.0, fmin=n / 8, aniso=(0.1, 1.0))
    board = np.floor(xs / board_w).astype(int)
    tone = ((board.astype(np.int64) * 2654435761) % 1000) / 1000.0
    rings = 0.5 + 0.5 * np.sin((xs * 140 + grain * 18 + tone * 7) * 1.0)
    gap = np.clip(1 - np.minimum(xs % board_w, board_w - xs % board_w) / 0.003, 0, 1)
    v = 0.75 + (tone - 0.5) * 0.25 + (rings - 0.5) * 0.12 + (fine - 0.5) * 0.1
    base = tint(v, (0.52, 0.34, 0.21)) * (1 - gap[..., None] * 0.6)
    h = rings * 0.15 + fine * 0.2 - gap
    rough = 0.55 + (fine - 0.5) * 0.15 + gap * 0.3
    return TextureSet("cedar", tile_m, to_u8(base), orm(rough, ao=1 - gap * 0.6),
                      normal_from_height(h, 4.0), {"seed": seed, "board_m": board_w})


def limestone_paving(n: int = 1024, seed: int = 41, slab=(0.6, 0.6), tile_m: float = 2.4) -> TextureSet:
    """Light limestone pavers with 6 mm joints, weathering and fine fossil speckle."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    sw, sh = slab
    row = np.floor(ys / sh).astype(int)
    xo = xs + (row % 2) * sw / 2
    col = np.floor(xo / sw).astype(int)
    ju = np.minimum(xo % sw, sw - xo % sw)
    jv = np.minimum(ys % sh, sh - ys % sh)
    joint = np.clip(1 - np.minimum(ju, jv) / 0.006, 0, 1)
    tone = (((row * 31337 + col * 7331) % 101) / 101.0 - 0.5) * 0.1
    dirt = spectral_noise(n, rng, beta=2.8, fmin=1)
    speck = spectral_noise(n, rng, beta=0.3, fmin=n / 4)
    v = 0.78 + tone + (dirt - 0.5) * 0.12 + (speck - 0.5) * 0.06
    base = tint(v, (0.90, 0.86, 0.79)) * (1 - joint[..., None] * 0.45)
    h = (speck * 0.2 + dirt * 0.2) - joint * 1.2
    rough = 0.78 + (speck - 0.5) * 0.15 + joint * 0.15
    return TextureSet("limestone_paving", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.55),
                      normal_from_height(h, 5.0), {"seed": seed, "slab_m": slab})


def asphalt(n: int = 1024, seed: int = 51) -> TextureSet:
    rng = np.random.default_rng(seed)
    agg_d, agg_id = cellular(n, 220, rng)
    stones = np.clip(1 - agg_d / 0.45, 0, 1)
    shade = ((agg_id.astype(np.int64) * 2654435761) % 1000) / 1000.0
    wear = spectral_noise(n, rng, beta=2.6, fmin=1)
    v = 0.17 + stones * shade * 0.12 + (wear - 0.5) * 0.06
    base = tint(v, (1.0, 1.0, 1.02))
    rough = 0.9 - stones * 0.15
    return TextureSet("asphalt", 3.0, to_u8(base), orm(rough), normal_from_height(stones * 0.6, 3.0), {"seed": seed})


def bark(n: int = 1024, seed: int = 61) -> TextureSet:
    """Fissured grey-brown bark; U wraps around the stem, V runs along it."""
    rng = np.random.default_rng(seed)
    ridges = spectral_noise(n, rng, beta=2.2, fmin=3, aniso=(0.18, 1.0))
    plates_d, plates_id = cellular(n, 14, rng)
    fis = np.clip((ridges - 0.35) * 3, 0, 1)
    plate = np.clip(plates_d / 0.7, 0, 1)
    lich = spectral_noise(n, rng, beta=2.0, fmin=4) > 0.78
    h = fis * 0.7 + (1 - plate) * 0.3
    v = 0.28 + h * 0.22 + (((plates_id * 97) % 13) / 13.0 - 0.5) * 0.05
    base = tint(v, (0.70, 0.58, 0.46))
    base[lich] = base[lich] * 0.6 + np.array([0.45, 0.47, 0.36]) * 0.4
    rough = 0.92 - fis * 0.1
    return TextureSet("bark", 0.0, to_u8(base), orm(rough, ao=0.6 + 0.4 * h), normal_from_height(h, 9.0), {"seed": seed})


def leaf_atlas(n: int = 1024, seed: int = 71, leaf=(0.5, 0.12), palette=None) -> TextureSet:
    """2 x 2 atlas of leafy twig clusters with alpha (Mediterranean broadleaf: narrow, glossy,
    silvery underside tones). Each quadrant is one cluster sprite; the stem enters at the bottom."""
    rng = np.random.default_rng(seed)
    palette = palette or [(0.30, 0.38, 0.12), (0.38, 0.45, 0.16), (0.24, 0.33, 0.10), (0.46, 0.49, 0.24)]
    q = n // 2
    ss = 2  # supersample for clean edges
    big = q * ss
    rgba = np.zeros((n, n, 4), np.float32)
    hmap = np.zeros((n, n), np.float32)
    for qi in range(4):
        img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        hgt = Image.new("L", (big, big), 0)
        d, dh = ImageDraw.Draw(img), ImageDraw.Draw(hgt)
        # twig: from bottom centre, slight curve upward
        cx, cy = big * 0.5, big * 0.98
        tip = (big * rng.uniform(0.4, 0.6), big * 0.12)
        twig = [(cx + (tip[0] - cx) * t + np.sin(t * 3) * big * 0.03, cy + (tip[1] - cy) * t) for t in np.linspace(0, 1, 24)]
        d.line(twig, fill=(70, 55, 40, 255), width=max(2, big // 120))
        leaves = []
        for k in range(int(rng.integers(40, 54))):
            t = rng.uniform(0.08, 1.0)
            bx, by = twig[min(int(t * 23), 23)]
            ang = (-np.pi / 2) + rng.normal(0, 0.9) + (np.pi / 3 if k % 2 else -np.pi / 3) * (1 - t)
            L = big * leaf[0] * 0.5 * rng.uniform(0.6, 1.0) * (0.75 + 0.25 * (1 - t))
            W = L * leaf[1] / leaf[0] * rng.uniform(0.85, 1.15) * 2
            leaves.append((by, bx, ang, L, W, rng.integers(0, len(palette)), rng.uniform(0.8, 1.15)))
        leaves.sort(key=lambda x: -x[0])  # back to front
        for by, bx, ang, L, W, pi, br in leaves:
            ts = np.linspace(0, 1, 18)
            ca, sa = np.cos(ang), np.sin(ang)
            pts_l, pts_r = [], []
            for t in ts:
                w = W * 0.5 * np.sin(np.pi * t) ** 0.8
                px, py = bx + ca * L * t, by + sa * L * t
                pts_l.append((px - sa * w, py + ca * w))
                pts_r.append((px + sa * w, py - ca * w))
            poly = pts_l + pts_r[::-1]
            col = np.array(palette[pi]) * br
            d.polygon(poly, fill=tuple(int(c * 255) for c in np.clip(col, 0, 1)) + (255,))
            # midrib lighter
            d.line([(bx, by), (bx + ca * L * 0.95, by + sa * L * 0.95)], fill=tuple(int(min(1, c * 1.35) * 255) for c in col) + (255,), width=max(1, big // 400))
            dh.polygon(poly, fill=int(150 + 100 * br / 1.15))
        img = img.resize((q, q), Image.LANCZOS)
        hgt = hgt.filter(ImageFilter.GaussianBlur(ss * 2)).resize((q, q), Image.LANCZOS)
        oy, ox = (qi // 2) * q, (qi % 2) * q
        rgba[oy:oy + q, ox:ox + q] = np.asarray(img, np.float32) / 255
        hmap[oy:oy + q, ox:ox + q] = np.asarray(hgt, np.float32) / 255
    # premultiply-free edge padding: bleed colour into transparent texels to avoid dark fringes
    a = rgba[..., 3]
    col = rgba[..., :3].copy()
    known = a > 0.5
    for _ in range(12):
        acc = np.zeros_like(col)
        cnt = np.zeros(a.shape)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            k = np.roll(known, (dy, dx), (0, 1))
            acc += np.roll(col, (dy, dx), (0, 1)) * k[..., None]
            cnt += k
        grow = (~known) & (cnt > 0)
        col[grow] = acc[grow] / cnt[grow][:, None]
        known |= grow
    base = np.concatenate([col, a[..., None]], -1)
    rough = np.where(a > 0.5, 0.5, 0.8)
    return TextureSet("leaf_atlas", 0.0, to_u8(base), orm(rough), normal_from_height(hmap * 6, 2.0),
                      {"seed": seed, "layout": "2x2 clusters, stem at bottom centre"})


LIBRARY = {
    "lime_render": lime_render,
    "travertine": travertine,
    "cedar": cedar_boards,
    "limestone_paving": limestone_paving,
    "asphalt": asphalt,
    "bark": bark,
    "leaf_atlas": leaf_atlas,
}
