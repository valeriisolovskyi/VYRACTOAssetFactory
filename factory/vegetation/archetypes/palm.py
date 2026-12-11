"""Palm archetype: single unbranched trunk + spiral crown of pinnate (or palmate) fronds.

Trunk: curved stem with base swell and optional bulge, leaf-base texture (bark slot). Crown:
fronds on a phyllotactic spiral (137.5 deg), young fronds upright, old fronds lower and drooping,
each frond a keeled strip following an arching rachis and carrying the pinnae sprite. Optional
dead-frond skirt (brown sprite) and a leaf-base "boot" ring under the crown.

Parameters (strategy.params):
  trunk: {height_m, radius_base_m, radius_top_m, swell, bulge, lean_deg, curve, segments}
  crown: {fronds, frond_length_m, frond_width_m, elevation_deg [top, bottom], droop, keel_deg,
          segments, dead_fronds, boot_fronds, petiole_frac}
"""
from __future__ import annotations

import math

import numpy as np

from ...bl import MeshBuilder
from .common import UP, ribbon, tube, unit


def build(recipe: dict, tex: dict, lod_cfg: dict, seed: int):
    p = recipe["params"]
    knobs = recipe["vegetation"]["variation"]
    rng = np.random.default_rng(seed)
    tr, cr = p.get("trunk", {}), p.get("crown", {})
    mb = MeshBuilder({})

    # ---- trunk
    H = tr.get("height_m", 8.0)
    segs = max(4, int(tr.get("segments", 24) * lod_cfg.get("segments", 1.0)))
    lean = math.radians(tr.get("lean_deg", 0) + knobs.get("trunk_lean_deg", 0))
    la = rng.uniform(0, 2 * math.pi)
    curve = tr.get("curve", 0.08) * knobs.get("trunk_sinuosity", 1.0)
    ts = np.linspace(0, 1, segs + 1)
    pts = []
    for t in ts:
        off = math.sin(lean) * H * t + curve * H * math.sin(math.pi * t) * 0.5
        pts.append(np.array([math.cos(la) * off, math.sin(la) * off, H * t * math.cos(lean)]))
    pts = np.asarray(pts)
    r0, r1 = tr.get("radius_base_m", 0.35), tr.get("radius_top_m", 0.3)
    rad = r0 + (r1 - r0) * ts
    rad *= 1 + tr.get("swell", 0.35) * np.exp(-ts * H / 0.6)
    if tr.get("bulge", 0):
        rad *= 1 + tr["bulge"] * np.sin(math.pi * np.clip(ts * 1.1, 0, 1)) ** 2
    sides = max(5, int(round(14 * lod_cfg.get("ring_sides", 1.0))))
    tube(mb, pts, rad, "bark", sides, tex["bark"]["tile_m"], ao=lambda q: 0.85 + 0.15 * min(1, q[2] / H), cap_end=True)
    top = pts[-1]
    tdir = unit(pts[-1] - pts[-2])

    # ---- fronds
    atlas = tex["foliage"]["atlas"]
    live = atlas.of_kind("frond")
    dead = atlas.of_kind("dead_frond") or live
    n = max(6, int(cr.get("fronds", 30) * knobs.get("leaf_density", 1.0) * lod_cfg.get("foliage", 1.0)))
    L0 = cr.get("frond_length_m", 4.5)
    W0 = cr.get("frond_width_m", 1.4)
    el_top, el_bot = cr.get("elevation_deg", [15, 105])
    fseg = max(3, int(cr.get("segments", 12) * lod_cfg.get("segments", 1.0)))
    keel = cr.get("keel_deg", 25) if lod_cfg.get("fold", True) else 0
    golden = math.radians(137.508)
    centre = top + UP * L0 * 0.1
    radii = np.array([L0, L0, L0 * 0.6])
    tris = 0

    def frond(az, elev_deg, L, W, sprite, droop, tint, base_z):
        nonlocal tris
        el = math.radians(elev_deg)
        d0 = np.array([math.cos(az) * math.sin(el), math.sin(az) * math.sin(el), math.cos(el)])
        side0 = unit(np.cross(UP, d0)) if abs(d0[2]) < 0.999 else np.array([1.0, 0, 0])
        base = top + UP * base_z + d0 * rad[-1] * 0.8
        pts_ = [base]
        v = d0.copy()
        step = L / fseg
        for k in range(fseg):
            v = unit(v - UP * droop * (k + 1) / fseg * 0.35)   # gravity bends the rachis progressively
            pts_.append(pts_[-1] + v * step)
        pts_ = np.asarray(pts_)
        tng = np.gradient(pts_, axis=0)
        tng /= np.linalg.norm(tng, axis=1, keepdims=True)
        sides_ = []
        norms = []
        twist = rng.normal(0, 0.15)
        for k, t in enumerate(tng):
            s = unit(side0 - t * np.dot(side0, t))
            ang = twist * k / fseg
            nrm = unit(np.cross(s, t))
            if nrm[2] < 0:
                nrm = -nrm
            s = unit(s * math.cos(ang) + nrm * math.sin(ang))
            sides_.append(s)
            norms.append(unit(nrm * 0.6 + unit(pts_[k] - centre) * 0.4))
        t_ = np.linspace(0, 1, len(pts_))
        widths = W * np.clip(np.minimum(t_ / 0.12, 1.0), 0.15, 1) * (1 - 0.55 * t_ ** 2.5)
        ao = lambda q: float(np.clip(0.55 + 0.45 * (q[2] - top[2] + L * 0.3) / (L * 0.6), 0.5, 1.0))
        tris += ribbon(mb, pts_, widths, np.asarray(sides_), sprite, normals=np.asarray(norms), color=tint, ao=ao, fold_deg=keel)

    for i in range(n):
        f = i / max(1, n - 1)
        az = i * golden + rng.normal(0, 0.08)
        elev = el_top + (el_bot - el_top) * f ** 0.9 + rng.normal(0, 4)
        L = L0 * (0.75 + 0.25 * math.sin(math.pi * min(1, 0.25 + f))) * rng.uniform(0.92, 1.05)
        droop = cr.get("droop", 0.9) * (0.4 + f)
        tint = tuple(np.clip(1 + rng.normal(0, 0.05, 3) * np.array([0.5, 1, 0.3]), 0, 1))
        frond(az, elev, L, W0 * rng.uniform(0.9, 1.05), live[i % len(live)], droop, tint, -0.15 * f)
    nd = int(cr.get("dead_fronds", 0) * lod_cfg.get("foliage", 1.0))
    for i in range(nd):
        az = rng.uniform(0, 2 * math.pi)
        frond(az, rng.uniform(150, 172), L0 * rng.uniform(0.6, 0.85), W0 * 0.6, dead[i % len(dead)], 0.1, (1, 1, 1), -0.35)
    return mb, {"fronds": n, "dead_fronds": nd, "trunk_height_m": H}
