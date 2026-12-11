"""Procedural, tileable PBR texture sets (numpy only, deterministic per seed).

Every generator returns a TextureSet: base colour (sRGB, RGB or RGBA uint8), ORM (R = occlusion,
G = roughness, B = metallic; linear uint8, glTF layout) and a tangent-space normal map (OpenGL
convention, +Y up, as glTF expects). All maps tile seamlessly because every noise field is built
in the frequency domain or on a wrapped grid.

These are the fallback source until scanned CC0 libraries are reachable; each set records its
generator and seed so the catalog can state provenance ("procedural, this repository").
"""
from __future__ import annotations

import math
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


def weather(base: np.ndarray, rough: np.ndarray, rng: np.random.Generator, amount: float = 1.0,
            streaks: float = 0.0, joint: np.ndarray | None = None, stains: float = 0.0,
            dirt_color=(0.42, 0.38, 0.32), moss: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """Urban weathering on a base colour / roughness pair: large-scale soot and dust patches,
    vertical rain streaks, grime packed into joints, random stains (gum, drips) and moss tint.
    Returns new (base, rough). Everything stays tileable."""
    n = base.shape[0]
    dirt_c = np.asarray(dirt_color)
    patch = spectral_noise(n, rng, beta=2.8, fmin=1, fmax=10)
    patch = np.clip((patch - 0.45) * 2.2, 0, 1) * 0.22 * amount
    mask = patch
    if streaks:
        st = spectral_noise(n, rng, beta=1.6, fmin=4, aniso=(1.0, 0.06))
        st = np.clip((st - 0.55) * 3.0, 0, 1) * 0.25 * streaks
        mask = mask + st
    if joint is not None:
        grime = joint * (0.55 + 0.45 * spectral_noise(n, rng, beta=2.0, fmin=6)) * 0.85 * amount
        mask = mask + grime
        if moss:
            mz = joint * np.clip((spectral_noise(n, rng, beta=2.2, fmin=3) - 0.55) * 3, 0, 1) * moss
            base = base * (1 - mz[..., None]) + np.array([0.24, 0.27, 0.14]) * mz[..., None]
    if stains:
        d, ident = cellular(n, 40, rng)
        keep = ((ident.astype(np.int64) * 2654435761) % 1000) / 1000.0 < 0.18 * stains
        size = 0.1 + ((ident.astype(np.int64) * 40503) % 100) / 100.0 * 0.22
        spot = np.clip(1 - d / size, 0, 1) ** 0.6 * keep
        mask = mask + spot * 0.35
        rough = rough - spot * 0.18
    mask = np.clip(mask, 0, 0.9)[..., None]
    out = base * (1 - mask) + base * dirt_c * mask * 1.1
    return out, np.clip(rough + mask[..., 0] * 0.05, 0.05, 1.0)


# ---------------------------------------------------------------- materials

def lime_render(n: int = 1024, seed: int = 11) -> TextureSet:
    """Warm white lime/stucco render: soft trowel clouds, fine sand grain. 4 m tile."""
    rng = np.random.default_rng(seed)
    cloud = spectral_noise(n, rng, beta=3.2, fmin=2)
    grain = spectral_noise(n, rng, beta=0.6, fmin=n / 6)
    trowel = spectral_noise(n, rng, beta=2.4, fmin=8, aniso=(1.0, 2.5))
    h = 0.55 * cloud + 0.3 * trowel + 0.15 * grain
    v = 0.93 + (cloud - 0.5) * 0.06 + (grain - 0.5) * 0.04
    base = tint(v, (0.80, 0.775, 0.735))
    rough = 0.82 + (grain - 0.5) * 0.12 - (trowel - 0.5) * 0.08
    base, rough = weather(base, rough, rng, amount=0.5, streaks=0.9, dirt_color=(0.62, 0.58, 0.52))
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
    base = tint(v, (0.86, 0.80, 0.69))
    base = base * (1 - joint[..., None] * 0.35)
    rough0 = 0.62 + pores * 0.3 + (band - 0.5) * 0.08 + joint * 0.2
    base, rough0 = weather(base, rough0, rng, amount=0.6, streaks=0.5, joint=joint, dirt_color=(0.55, 0.5, 0.42))
    h = band * 0.3 - pores * 0.6 - joint * 1.0
    rough = rough0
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


def _slab_grid(xs, ys, sw, sh, joint_w, stagger=True):
    row = np.floor(ys / sh).astype(np.int64)
    xo = xs + ((row % 2) * sw / 2 if stagger else 0)
    col = np.floor(xo / sw).astype(np.int64)
    ju = np.minimum(xo % sw, sw - xo % sw)
    jv = np.minimum(ys % sh, sh - ys % sh)
    edge = np.minimum(ju, jv)
    joint = np.clip(1 - (edge - joint_w / 2) / 0.003, 0, 1)
    return row, col, edge, joint


def limestone_paving(n: int = 1024, seed: int = 41, slab=(0.6, 0.6), tile_m: float = 2.4) -> TextureSet:
    """Light limestone pavers with grimy 6 mm joints, chipped arrises, stains and dust."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    row, col, edge, joint = _slab_grid(xs, ys, slab[0], slab[1], 0.006)
    tone = (((row * 31337 + col * 7331) % 101) / 101.0 - 0.5) * 0.12
    dirt = spectral_noise(n, rng, beta=2.8, fmin=1)
    speck = spectral_noise(n, rng, beta=0.3, fmin=n / 4)
    chip_n = spectral_noise(n, rng, beta=1.5, fmin=20)
    chip = (edge < 0.012) & (chip_n > 0.68)
    joint = np.maximum(joint, chip * 0.8)
    v = 0.8 + tone + (dirt - 0.5) * 0.1 + (speck - 0.5) * 0.07
    base = tint(v, (0.90, 0.86, 0.79)) * (1 - joint[..., None] * 0.35)
    rough = 0.78 + (speck - 0.5) * 0.15 + joint * 0.15
    base, rough = weather(base, rough, rng, amount=1.0, joint=joint, stains=1.0, moss=0.5)
    h = (speck * 0.2 + dirt * 0.15) - joint * 1.2 + (tone * 2)
    return TextureSet("limestone_paving", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.55),
                      normal_from_height(h, 5.0), {"seed": seed, "slab_m": slab})


def concrete_sidewalk(n: int = 1024, seed: int = 43, panel=1.5, tile_m: float = 3.0) -> TextureSet:
    """Broom-finished concrete sidewalk: 1.5 m saw-cut panels, light trowel border, stains, wear."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    row, col, edge, joint = _slab_grid(xs, ys, panel, panel, 0.007, stagger=False)
    border = np.clip(1 - (edge - 0.06) / 0.01, 0, 1) * (1 - joint)  # smooth trowelled margin
    broom = spectral_noise(n, rng, beta=0.8, fmin=n / 5, aniso=(0.08, 1.0))
    agg = spectral_noise(n, rng, beta=0.2, fmin=n / 3)
    tone = (((row * 7919 + col * 104729) % 97) / 97.0 - 0.5) * 0.08
    cloud = spectral_noise(n, rng, beta=3.0, fmin=1)
    v = 0.72 + tone + (cloud - 0.5) * 0.12 + (agg - 0.5) * 0.06 + border * 0.03
    base = tint(v, (0.86, 0.84, 0.80)) * (1 - joint[..., None] * 0.4)
    rough = 0.88 - border * 0.12 + (broom - 0.5) * 0.08
    base, rough = weather(base, rough, rng, amount=1.2, joint=joint, stains=1.6, dirt_color=(0.38, 0.35, 0.31))
    h = broom * 0.35 * (1 - border) + agg * 0.15 - joint * 1.4
    return TextureSet("concrete_sidewalk", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.6),
                      normal_from_height(h, 4.5), {"seed": seed, "panel_m": panel})


def cobble_fan(n: int = 1024, seed: int = 45, arc_m: float = 1.6, sett_m: float = 0.1) -> TextureSet:
    """Granite setts laid in segmental arcs (fan / fish-scale paving), sand joints, mixed granite."""
    rng = np.random.default_rng(seed)
    tile_m = arc_m * 2
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    R = arc_m * 0.75
    best_cy = np.full((n, n), -1e9)
    lx = np.zeros((n, n)); ly = np.zeros((n, n)); cid = np.zeros((n, n), np.int64)
    # arc centres on a staggered lattice; a scale covers points above its centre within radius R
    for j in range(-1, 6):
        cy = j * arc_m / 2
        for i in range(-1, 4):
            cx = i * arc_m + (j % 2) * arc_m / 2
            for wx in (-tile_m, 0, tile_m):
                for wy in (-tile_m, 0, tile_m):
                    dx, dy = xs - (cx + wx), ys - (cy + wy)
                    inside = (dy >= 0) & (np.hypot(dx, dy) < R) & ((cy + wy) > best_cy)
                    best_cy[inside] = cy + wy
                    lx[inside], ly[inside] = dx[inside], dy[inside]
                    cid[inside] = (i * 31 + j * 17 + 1000) 
    r = np.hypot(lx, ly)
    th = np.arctan2(ly, lx)
    ring = np.floor(r / sett_m)
    rr = (ring + 0.5) * sett_m
    arc_len = th * rr
    k = np.floor(arc_len / sett_m + (ring % 2) * 0.5)
    fr = (r / sett_m) % 1.0
    fa = (arc_len / sett_m + (ring % 2) * 0.5) % 1.0
    e = np.minimum(np.minimum(fr, 1 - fr), np.minimum(fa, 1 - fa))
    jitter = spectral_noise(n, rng, beta=1.2, fmin=30)
    joint = np.clip(1 - (e - 0.06 - jitter * 0.05) / 0.05, 0, 1)
    sid = (ring.astype(np.int64) * 7919 + k.astype(np.int64) * 104729 + cid * 13) % 1009
    hue = sid / 1009.0
    grey = 0.48 + ((sid * 37) % 101) / 101.0 * 0.28
    warm = np.where(hue < 0.35, 1.0, 0.0)
    col = np.stack([grey * (1 + warm * 0.12), grey * (1 + warm * 0.05), grey * (1 - warm * 0.04)], -1)
    grain = spectral_noise(n, rng, beta=0.2, fmin=n / 3)
    col = col * (0.9 + grain[..., None] * 0.2)
    sand = np.array([0.46, 0.42, 0.36])
    base = col * (1 - joint[..., None]) + sand * joint[..., None]
    dome = np.clip(e / 0.5, 0, 1) ** 0.5
    rough = 0.7 - dome * 0.18 + joint * 0.25
    base, rough = weather(base, rough, rng, amount=0.8, joint=joint * 0.6, stains=0.8)
    h = dome * 0.8 - joint * 0.6 + grain * 0.1
    return TextureSet("cobble_fan", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.5),
                      normal_from_height(h, 7.0), {"seed": seed, "arc_m": arc_m, "sett_m": sett_m})


def granite_curb(n: int = 512, seed: int = 47, tile_m: float = 2.0) -> TextureSet:
    """Flamed grey granite kerb stone: speckled, 1 m units, scuffed and grimy."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    _, _, edge, joint = _slab_grid(xs, ys, 1.0, 10.0, 0.005, stagger=False)
    sp = spectral_noise(n, rng, beta=0.1, fmin=n / 3)
    sp2 = spectral_noise(n, rng, beta=0.1, fmin=n / 4)
    v = 0.55 + (sp - 0.5) * 0.35 - (sp2 > 0.8) * 0.25
    base = tint(v, (0.95, 0.94, 0.92))
    rough = 0.72 + (sp - 0.5) * 0.2
    base, rough = weather(base, rough, rng, amount=1.4, joint=joint, stains=1.0, dirt_color=(0.35, 0.32, 0.28))
    return TextureSet("granite_curb", tile_m, to_u8(base), orm(rough), normal_from_height(sp * 0.4 - joint, 3.0), {"seed": seed})


def asphalt(n: int = 1024, seed: int = 51, tile_m: float = 4.0) -> TextureSet:
    """Worn asphalt: exposed aggregate, sealed cracks, patch repairs, oil and tyre wear."""
    rng = np.random.default_rng(seed)
    agg_d, agg_id = cellular(n, 260, rng)
    stones = np.clip(1 - agg_d / 0.45, 0, 1)
    shade = ((agg_id.astype(np.int64) * 2654435761) % 1000) / 1000.0
    wear = spectral_noise(n, rng, beta=2.6, fmin=1)
    crack_n = spectral_noise(n, rng, beta=2.0, fmin=2, fmax=24)
    crack = np.clip(1 - np.abs(crack_n - 0.5) / 0.006, 0, 1) * (spectral_noise(n, rng, beta=2.5, fmin=1) > 0.55)
    seal = np.clip(1 - np.abs(crack_n - 0.5) / 0.02, 0, 1) * (crack > -1) * (spectral_noise(n, rng, beta=2.5, fmin=1) > 0.6)
    patch_n = spectral_noise(n, rng, beta=3.0, fmin=1, fmax=6)
    patch = (patch_n > 0.72).astype(float)
    v = 0.2 + stones * shade * 0.14 + (wear - 0.5) * 0.08 - patch * 0.025
    v = v * (1 - seal * 0.45) * (1 - crack * 0.5)
    base = tint(v, (1.0, 0.99, 0.98))
    rough = 0.88 - stones * 0.12 + patch * 0.04 - seal * 0.15
    base, rough = weather(base, rough, rng, amount=0.6, stains=2.0, dirt_color=(0.5, 0.48, 0.45))
    h = stones * 0.6 - crack * 1.5 + seal * 0.2 + patch * 0.1
    return TextureSet("asphalt", tile_m, to_u8(base), orm(rough), normal_from_height(h, 3.5), {"seed": seed})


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


def leaf_atlas(n: int = 1024, seed: int = 71, leaf=(0.5, 0.12), palette=None, count=(40, 54), clump: bool = False) -> TextureSet:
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
        if not clump:
            d.line(twig, fill=(70, 55, 40, 255), width=max(2, big // 120))
        leaves = []
        for k in range(int(rng.integers(count[0], count[1]))):
            t = rng.uniform(0.08, 1.0)
            bx, by = twig[min(int(t * 23), 23)]
            ang = (-np.pi / 2) + rng.normal(0, 0.9) + (np.pi / 3 if k % 2 else -np.pi / 3) * (1 - t)
            if clump:  # clipped-shrub clump: leaves fill a soft disc at random angles (no visible twig)
                rr, aa = big * 0.4 * np.sqrt(rng.uniform(0, 1)), rng.uniform(0, 2 * np.pi)
                bx, by = big * 0.5 + rr * np.cos(aa), big * 0.5 + rr * np.sin(aa)
                ang = rng.uniform(0, 2 * np.pi)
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


def shop_interior(n: int = 512, seed: int = 81) -> TextureSet:
    """Interior card seen through shop glass: warm back wall, shelving with goods, pendant lights,
    a counter. Not tiling: mapped once per shop bay (U across the bay, V up)."""
    rng = np.random.default_rng(seed)
    w, h = n, n // 2
    img = Image.new("RGB", (w, h), (0, 0, 0))
    d = ImageDraw.Draw(img)
    wall = tuple(int(c) for c in rng.uniform([150, 120, 90], [190, 160, 120]))
    d.rectangle([0, 0, w, h], fill=wall)
    for y in range(0, h, 2):  # vertical light falloff from ceiling
        f = 0.75 + 0.35 * (1 - y / h) ** 2
        d.line([(0, y), (w, y)], fill=tuple(int(min(255, c * f)) for c in wall))
    d.rectangle([0, int(h * 0.9), w, h], fill=(70, 58, 48))           # floor
    x = 6
    while x < w - 30:  # shelving bays with goods
        bw = int(rng.integers(60, 110))
        d.rectangle([x, int(h * 0.18), x + bw, int(h * 0.86)], fill=(95, 72, 52))
        for sy in np.linspace(h * 0.25, h * 0.8, 4):
            d.rectangle([x + 3, int(sy), x + bw - 3, int(sy) + 3], fill=(225, 210, 185))
            gx = x + 5
            while gx < x + bw - 10:
                gw, gh = int(rng.integers(5, 14)), int(rng.integers(8, 20))
                col = tuple(int(c) for c in rng.choice([[200, 190, 170], [120, 140, 150], [180, 120, 90], [60, 70, 80], [230, 225, 215]]) * rng.uniform(0.8, 1.05))
                d.rectangle([gx, int(sy) - gh, gx + gw, int(sy)], fill=col)
                gx += gw + int(rng.integers(1, 4))
        x += bw + int(rng.integers(20, 60))
    cx = int(w * rng.uniform(0.3, 0.6))
    d.rectangle([cx, int(h * 0.62), cx + int(w * 0.25), int(h * 0.9)], fill=(205, 195, 180))  # counter
    for lx in np.linspace(w * 0.1, w * 0.9, 5):  # pendants
        d.line([(lx, 0), (lx, h * 0.12)], fill=(40, 35, 30), width=1)
        d.ellipse([lx - 6, h * 0.12 - 3, lx + 6, h * 0.12 + 5], fill=(255, 236, 200))
    img = img.filter(ImageFilter.GaussianBlur(1.2))
    base = np.asarray(img, np.uint8)
    full = np.zeros((n, n, 3), np.uint8)
    full[: h] = base
    full[h:] = base  # two rows -> two variants via V offset
    flat = np.full((n, n), 0.7)
    nrm = np.zeros((n, n, 3), np.uint8)
    nrm[...] = (128, 128, 255)
    return TextureSet("shop_interior", 0.0, full, orm(flat), nrm, {"seed": seed})


def canvas(n: int = 512, seed: int = 91, color=(0.86, 0.80, 0.68), stripe=None) -> TextureSet:
    """Awning canvas: woven acrylic with optional stripes along V. 1 m tile."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n
    weave = (np.sin(xs * n * np.pi * 0.5) * np.sin(ys * n * np.pi * 0.5)) * 0.5 + 0.5
    v = 0.92 + (weave - 0.5) * 0.06 + (spectral_noise(n, rng, beta=2.5, fmin=1) - 0.5) * 0.08
    base = tint(v, color)
    if stripe is not None:
        band = (np.floor(xs * 8) % 2 == 0)[..., None]
        base = np.where(band, tint(v, stripe), base)
    rough = 0.85 + (weave - 0.5) * 0.06
    base, rough = weather(base, rough, rng, amount=0.5, streaks=0.4, dirt_color=(0.6, 0.56, 0.5))
    return TextureSet("canvas", 1.0, to_u8(base), orm(rough), normal_from_height(weave * 0.3, 1.0), {"seed": seed})


LIBRARY = {
    "lime_render": lime_render,
    "travertine": travertine,
    "cedar": cedar_boards,
    "limestone_paving": limestone_paving,
    "asphalt": asphalt,
    "concrete_sidewalk": concrete_sidewalk,
    "cobble_fan": cobble_fan,
    "granite_curb": granite_curb,
    "bark": bark,
    "leaf_atlas": leaf_atlas,
    "shop_interior": shop_interior,
    "canvas": canvas,
}


# ---------------------------------------------------------------- premium urban set (art pass v0.2)

def brick(n: int = 1024, seed: int = 101, tile_m: float = 2.4, color=(0.46, 0.27, 0.19), mortar=(0.58, 0.55, 0.50),
          brick_m=(0.215, 0.065), joint_m: float = 0.010) -> TextureSet:
    """Hand-made facing brick in running bond: per-brick tone and firing variation, sand-struck
    face, chipped arrises, slightly recessed mortar (struck joint), soot and efflorescence."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    bw, bh = brick_m[0] + joint_m, brick_m[1] + joint_m
    row = np.floor(ys / bh).astype(np.int64)
    xo = xs + (row % 2) * bw / 2
    col = np.floor(xo / bw).astype(np.int64)
    ju = np.minimum(xo % bw, bw - xo % bw)
    jv = np.minimum(ys % bh, bh - ys % bh)
    edge = np.minimum(ju, jv)
    chip_n = spectral_noise(n, rng, beta=1.4, fmin=30)
    jw = joint_m / 2 + (chip_n - 0.5) * 0.004
    joint = np.clip(1 - (edge - jw) / 0.0015, 0, 1)
    hsh = ((row * 73856093) ^ (col * 19349663)) % 1000 / 1000.0
    hsh2 = ((row * 83492791) ^ (col * 2654435761)) % 1000 / 1000.0
    face = spectral_noise(n, rng, beta=0.9, fmin=n / 10)
    blot = spectral_noise(n, rng, beta=2.2, fmin=12)
    tone = 0.82 + (hsh - 0.5) * 0.36 + (blot - 0.5) * 0.18 + (face - 0.5) * 0.12
    hue = np.stack([np.ones_like(hsh) + (hsh2 - 0.5) * 0.18, np.ones_like(hsh) - (hsh2 - 0.5) * 0.05, np.ones_like(hsh) - (hsh2 - 0.5) * 0.25], -1)
    dark = (hsh2 > 0.965)[..., None] * 0.55 + (hsh2 <= 0.965)[..., None] * 1.0  # occasional clinker headers
    b = tint(tone, color) * hue * dark
    m = tint(0.9 + (face - 0.5) * 0.2, mortar)
    base = b * (1 - joint[..., None]) + m * joint[..., None]
    rough = 0.86 + (face - 0.5) * 0.1 - joint * 0.02
    base, rough = weather(base, rough, rng, amount=0.7, streaks=0.6, joint=joint, dirt_color=(0.5, 0.46, 0.42))
    h = 0.6 - joint * 0.9 + face * 0.12 + (blot - 0.5) * 0.08 - np.clip(0.012 - edge, 0, 1) * 8 * (chip_n > 0.6)
    return TextureSet("brick", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.45), normal_from_height(h, 7.0),
                      {"seed": seed, "brick_m": list(brick_m), "color": list(color)})


def limestone_panel(n: int = 1024, seed: int = 111, panel=(1.5, 0.75), tile_m: float = 3.0, color=(0.80, 0.76, 0.68)) -> TextureSet:
    """Honed Indiana-type limestone cladding: fine fossil grain, soft clouding, 1.5 x 0.75 m panels
    with 5 mm sealant joints, gentle soot on upward-facing grain and rain-washed streaks."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    row, col, edge, joint = _slab_grid(xs, ys, panel[0], panel[1], 0.005, stagger=False)
    cloud = spectral_noise(n, rng, beta=2.6, fmin=2)
    grain = spectral_noise(n, rng, beta=0.4, fmin=n / 5)
    fossil_d, _ = cellular(n, 220, rng)
    fossil = np.clip(1 - fossil_d / 0.12, 0, 1) * (spectral_noise(n, rng, beta=1.0, fmin=8) > 0.6)
    tone = (((row * 7919 + col * 104729) % 89) / 89.0 - 0.5) * 0.05
    v = 0.88 + tone + (cloud - 0.5) * 0.08 + (grain - 0.5) * 0.05 - fossil * 0.06
    base = tint(v, color) * (1 - joint[..., None] * 0.22)
    rough = 0.72 + (grain - 0.5) * 0.1 + joint * 0.15
    base, rough = weather(base, rough, rng, amount=0.55, streaks=0.8, joint=joint, dirt_color=(0.52, 0.5, 0.47))
    h = grain * 0.15 + cloud * 0.1 - fossil * 0.2 - joint * 1.0
    return TextureSet("limestone_panel", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.4), normal_from_height(h, 4.0),
                      {"seed": seed, "panel_m": list(panel)})


def bronze_panel(n: int = 512, seed: int = 121, tile_m: float = 1.0, color=(0.30, 0.22, 0.15)) -> TextureSet:
    """Architectural bronze / dark anodised aluminium: vertical brushing, faint handling marks and
    soft oxidation in low areas. Metallic; roughness varies 0.3-0.5 so highlights break up."""
    rng = np.random.default_rng(seed)
    brush = spectral_noise(n, rng, beta=1.0, fmin=n / 16, aniso=(1.0, 0.03))
    cloud = spectral_noise(n, rng, beta=2.6, fmin=1)
    smudge = spectral_noise(n, rng, beta=2.0, fmin=6)
    v = 0.92 + (brush - 0.5) * 0.12 + (cloud - 0.5) * 0.14
    base = tint(v, color)
    patina = np.clip((cloud - 0.62) * 2.5, 0, 1)[..., None] * 0.35
    base = base * (1 - patina) + np.array([0.20, 0.19, 0.15]) * patina
    rough = 0.36 + (brush - 0.5) * 0.12 + (smudge - 0.5) * 0.14 + patina[..., 0] * 0.3
    return TextureSet("bronze_panel", tile_m, to_u8(base), orm(np.clip(rough, 0.2, 0.8), metal=0.95 - patina[..., 0] * 0.6),
                      normal_from_height(brush * 0.3, 1.0), {"seed": seed})


def granite_base(n: int = 1024, seed: int = 131, tile_m: float = 2.4, panel=(1.2, 0.6)) -> TextureSet:
    """Flamed/honed dark grey granite for a building base: speckled crystals, panel joints, splash dirt."""
    rng = np.random.default_rng(seed)
    ys, xs = np.mgrid[0:n, 0:n] / n * tile_m
    row, col, edge, joint = _slab_grid(xs, ys, panel[0], panel[1], 0.005, stagger=False)
    crystals = spectral_noise(n, rng, beta=0.1, fmin=n / 3)
    mid = spectral_noise(n, rng, beta=1.2, fmin=n / 16)
    v = 0.30 + (crystals - 0.5) * 0.28 + (mid - 0.5) * 0.08
    v = v + (crystals > 0.8) * 0.25
    base = tint(v, (0.95, 0.95, 0.97)) * (1 - joint[..., None] * 0.5)
    rough = 0.42 + (crystals - 0.5) * 0.2 + joint * 0.3
    base, rough = weather(base, rough, rng, amount=0.5, joint=joint, dirt_color=(0.45, 0.42, 0.38))
    h = crystals * 0.15 + mid * 0.1 - joint
    return TextureSet("granite_base", tile_m, to_u8(base), orm(rough, ao=1 - joint * 0.4), normal_from_height(h, 3.0), {"seed": seed})


def window_atlas(n: int = 1024, seed: int = 141, cells: int = 4) -> TextureSet:
    """Opaque window glazing seen from the street in daylight: a cells x cells atlas of room
    impressions behind low-iron glass (sheer curtains, roller blinds at different heights, dim
    rooms with a lamp, furniture silhouettes, ceiling light falloff). The glass reflection comes
    from the engine's environment map (roughness ~0.06, not metallic); this texture only supplies
    what you see through the glass, kept dark like real daytime glazing. Not tiling: each window
    maps one cell (U across, V up)."""
    rng = np.random.default_rng(seed)
    c = n // cells
    img = Image.new("RGB", (n, n))
    d = ImageDraw.Draw(img)
    for gy in range(cells):
        for gx in range(cells):
            x0, y0 = gx * c, gy * c
            kind = (gy * cells + gx) % 6
            wall = np.array(rng.choice([[58, 52, 46], [44, 44, 46], [64, 58, 50], [38, 36, 34]])) * rng.uniform(0.8, 1.1)
            for y in range(c):  # ceiling-lit room: brighter top, dark floor
                f = 0.55 + 0.6 * (1 - y / c) ** 1.6
                d.line([(x0, y0 + y), (x0 + c, y0 + y)], fill=tuple(int(min(255, v * f)) for v in wall))
            ceil = int(c * rng.uniform(0.05, 0.12))
            d.rectangle([x0, y0, x0 + c, y0 + ceil], fill=tuple(int(v * 1.35) for v in wall))
            if kind in (0, 3):  # furniture silhouettes and a lamp
                for _ in range(int(rng.integers(1, 3))):
                    fx = x0 + int(rng.uniform(0.05, 0.7) * c)
                    fw, fh = int(rng.uniform(0.15, 0.35) * c), int(rng.uniform(0.15, 0.3) * c)
                    d.rectangle([fx, y0 + c - fh, fx + fw, y0 + c], fill=tuple(int(v) for v in wall * 0.45))
                lx = x0 + int(rng.uniform(0.2, 0.8) * c)
                ly = y0 + int(c * 0.45)
                d.ellipse([lx - c // 18, ly - c // 22, lx + c // 18, ly + c // 22], fill=(235, 200, 150))
            if kind in (1, 4):  # roller blind lowered to a random height
                hb = int(c * rng.uniform(0.2, 0.75))
                bcol = tuple(int(v) for v in rng.choice([[205, 200, 188], [170, 165, 155], [120, 115, 108]]))
                d.rectangle([x0, y0, x0 + c, y0 + hb], fill=bcol)
                d.line([(x0, y0 + hb), (x0 + c, y0 + hb)], fill=tuple(int(v * 0.7) for v in bcol), width=3)
            if kind in (2, 5):  # sheer curtains drawn from the sides with folds
                cc = np.array(rng.choice([[215, 210, 198], [200, 196, 186], [190, 182, 168]]))
                open_w = rng.uniform(0.1, 0.5)
                for side in (0, 1):
                    w = int(c * (1 - open_w) / 2)
                    xa = x0 if side == 0 else x0 + c - w
                    for k in range(w):
                        fold = 0.82 + 0.18 * math.sin(k / max(c, 1) * 70 + side)
                        d.line([(xa + k, y0), (xa + k, y0 + c)], fill=tuple(int(v * fold) for v in cc))
    img = img.filter(ImageFilter.GaussianBlur(c / 160))
    base = np.asarray(img, np.float64) / 255.0
    # daylight glazing: the room reads through at ~35%, with a cool tint from low-e glass
    base = base * 0.42 * np.array([0.92, 0.97, 1.0]) + np.array([0.035, 0.045, 0.055])
    ys, xs = np.mgrid[0:n, 0:n] / c
    fy, fx = ys % 1, xs % 1
    edge = np.minimum(np.minimum(fx, 1 - fx), np.minimum(fy, 1 - fy))
    base = base * (0.7 + 0.3 * np.clip(edge / 0.08, 0, 1))[..., None]  # reveal shadow at the frame
    rough = np.full((n, n), 0.06) + spectral_noise(n, rng, beta=2.5, fmin=2) * 0.04
    nrm = np.zeros((n, n, 3), np.uint8)
    nrm[...] = (128, 128, 255)
    return TextureSet("window_atlas", 0.0, to_u8(base), orm(rough), nrm, {"seed": seed, "cells": cells})


LIBRARY.update({
    "brick": brick,
    "limestone_panel": limestone_panel,
    "bronze_panel": bronze_panel,
    "granite_base": granite_base,
    "window_atlas": window_atlas,
})


# ---------------------------------------------------------------- scanned surfaces (Fab / Megascans)

FAB_DIR = Path(__file__).resolve().parent.parent / "third_party" / "fab"   # == factory.fab_paths.FAB_ROOT


def scan(source_dir: str, name: str, n: int = 1024, size_m: float | None = None, color=(1.0, 1.0, 1.0),
         weathering: float = 0.0, seed: int = 0, tile_to_m: float | None = None) -> TextureSet:
    """Load a Megascans surface (glTF download: Textures/T_<id>_<res>_B|ORM|N.png) as a texture set.

    The files are licensed third-party data in git-ignored third_party/fab/<source_dir>/ (docs/FAB.md);
    only the recipe that names them is in the repository. `color` multiplies the scanned albedo
    (to sit the scan in the district palette), `weathering` adds the same procedural streaks and dirt
    the procedural sets use, `size_m` overrides the scan's physical size (default: from the JSON).
    `tile_to_m` repeats the (tileable) scan so one texture covers that many metres: generators that
    map a set at a fixed tile size (e.g. lime_render at 4 m) then keep the scan's real scale.
    """
    import json as _json
    from factory import fab_paths
    # same path-safety policy as the model importer: relative, no traversal, canonical, no symlink escapes
    src = fab_paths.source_dir(source_dir, FAB_DIR)

    def pick(suf):
        found = fab_paths.source_glob(src, f"Textures/T_*_{suf}.png", FAB_DIR, "scan texture", recursive=False)
        if not found:
            raise fab_paths.FabSourceMissing("scan", source_dir, f"no Textures/T_*_{suf}.png in {src}",
                                             "use the Megascans glTF download (Textures/T_<id>_<res>_B|ORM|N.png)")
        return sorted(found, key=lambda p: -p.stat().st_size)[0]
    reps = 1
    def load(path, mode):
        im = Image.open(path).convert(mode)
        if reps > 1:
            big = Image.new(mode, (im.size[0] * reps, im.size[1] * reps))
            for i in range(reps):
                for j in range(reps):
                    big.paste(im, (i * im.size[0], j * im.size[1]))
            im = big
        if im.size != (n, n):
            im = im.resize((n, n), Image.LANCZOS)
        return np.asarray(im)
    if size_m is None:
        size_m = 2.0
        for j in fab_paths.source_glob(src, "*.json", FAB_DIR, "scan metadata", recursive=False):
            try:
                meta = _json.loads(j.read_text())
                sz = meta.get("meta", [])
                for m in sz if isinstance(sz, list) else []:
                    if m.get("key") == "scanArea":
                        size_m = float(str(m["value"]).split("x")[0].strip().rstrip("m"))
            except Exception:
                pass
    if tile_to_m:
        reps = max(1, round(tile_to_m / size_m))
        size_m = size_m * reps
    base = load(pick("B"), "RGB").astype(np.float32) / 255.0
    ormv = load(pick("ORM"), "RGB")
    nrm = load(pick("N"), "RGB")
    base = base * np.asarray(color, np.float32)
    if weathering > 0:
        rng = np.random.default_rng(seed)
        rough = ormv[..., 1].astype(np.float32) / 255.0
        base, rough = weather(base, rough, rng, amount=weathering, streaks=0.9, dirt_color=(0.62, 0.58, 0.52))
        ormv = ormv.copy()
        ormv[..., 1] = np.clip(rough * 255, 0, 255).astype(np.uint8)
    return TextureSet(name, size_m, to_u8(base), ormv, nrm,
                      {"scan": source_dir, "scan_source": fab_paths.source_identity(src, FAB_DIR), "color": list(color), "weathering": weathering, "license": "Fab Standard (Megascans), see docs/FAB.md"})
