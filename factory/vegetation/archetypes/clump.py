"""Clump archetype: grasses, strap-leaved perennials, flowering perennials, sub-shrubs, ground cover.

Three independent layers, each optional:
  blades:  arching ribbons from a basal tuft (grass, agapanthus straps, phormium, iris)
  mound:   alpha cards in a dome (lavender, rosemary, ground cover mats)
  stalks:  flower stems carrying head cards: mode "on_stalk" (ribbon stalk + crossed head cards:
           agapanthus, allium) or "full_card" (sprite includes the stem: grass plumes, lavender spikes)

Parameters (strategy.params):
  blades: {count, length_m [min, max], width_m, base_radius_m, tilt_deg [min, max], arch, twist_deg, segments, fold_deg}
  mound:  {cards, radius_m, height_m, card_m, tilt_deg}
  stalks: {count, height_m [min, max], tilt_deg [min, max], mode, head_m, head_cards, stalk_width_m, arch}
"""
from __future__ import annotations

import math

import numpy as np

from ...bl import MeshBuilder
from .common import UP, card, pick_sprite, ribbon, unit


def _arc(base, direction, length, arch, segs):
    pts = [np.asarray(base, float)]
    v = unit(direction)
    for k in range(segs):
        v = unit(v - UP * arch * 1.6 / segs)
        nxt = pts[-1] + v * length / segs
        if nxt[2] < length * 0.04:          # leaves rest on the ground instead of piercing it
            v = unit(np.array([v[0], v[1], max(v[2], 0.0)]))
            nxt = pts[-1] + v * length / segs
        pts.append(nxt)
    return np.asarray(pts)


def build(recipe: dict, tex: dict, lod_cfg: dict, seed: int):
    p = recipe["params"]
    knobs = recipe["vegetation"]["variation"]
    rng = np.random.default_rng(seed)
    atlas = tex["foliage"]["atlas"]
    mb = MeshBuilder({})
    info = {}
    dens = knobs.get("leaf_density", 1.0) * lod_cfg.get("foliage", 1.0)
    H_est = max(p.get("blades", {}).get("length_m", [0, 0.5])[1], p.get("stalks", {}).get("height_m", [0, 0.5])[1],
                p.get("mound", {}).get("height_m", 0.3))
    ao_fn = lambda q: float(np.clip(0.45 + 0.55 * (q[2] / (H_est * 0.7)) ** 0.7, 0.45, 1.0))

    b = p.get("blades")
    if b:
        sprites = atlas.of_kind("blade")
        n0 = max(3, int(b.get("count", 60) * knobs.get("leaf_density", 1.0)))
        n = max(3, int(b.get("count", 60) * dens))
        segs = max(2, int(round(b.get("segments", 6) * lod_cfg.get("segments", 1.0))))
        wmul = lod_cfg.get("card_scale", 1.0) ** 0.5
        # LOD-stable: draw every LOD0 blade, then keep a subset that always includes the blades
        # with the widest reach / greatest height, so lower LODs keep the LOD0 silhouette
        brng = np.random.default_rng(seed + 11)
        A = brng.uniform(0, 2 * math.pi, n0)
        Rr = b.get("base_radius_m", 0.08) * np.sqrt(brng.uniform(size=n0))
        T = np.radians(brng.uniform(*b.get("tilt_deg", [5, 55]), n0))
        Ls = brng.uniform(*b.get("length_m", [0.4, 0.8]), n0)
        reach = Ls * np.sin(T)
        sector = (A / (2 * math.pi) * 6).astype(int) % 6          # widest blade per 60-degree sector
        extremes = {int(np.flatnonzero(sector == k)[np.argmax(reach[sector == k])]) for k in range(6) if (sector == k).any()}
        extremes |= set(np.argsort(-(Ls * np.cos(T)))[:1].tolist())   # and the tallest
        rest = [i for i in brng.permutation(n0) if i not in extremes]
        keep = sorted(list(extremes) + rest[: max(0, n - len(extremes))])
        for i in keep:
            a, r, tilt, L = A[i], Rr[i], T[i], Ls[i]
            base = np.array([math.cos(a) * r, math.sin(a) * r, 0.0])
            d = np.array([math.cos(a) * math.sin(tilt), math.sin(a) * math.sin(tilt), math.cos(tilt)])
            arch = b.get("arch", 0.5) * (0.5 + tilt / math.radians(60))
            pts = _arc(base, d, L, arch, segs)
            tw = math.radians(b.get("twist_deg", 20)) * rng.normal()
            side0 = unit(np.cross(UP, d)) if abs(d[2]) < 0.999 else np.array([1.0, 0, 0])
            sides, norms = [], []
            tng = np.gradient(pts, axis=0)
            for k in range(len(pts)):
                t = unit(tng[k])
                s = unit(side0 - t * np.dot(side0, t))
                nn = unit(np.cross(s, t))
                ang = tw * k / segs
                s = unit(s * math.cos(ang) + nn * math.sin(ang))
                nn = unit(np.cross(s, t))
                if nn[2] < 0:
                    nn = -nn
                sides.append(s)
                norms.append(unit(nn * 0.5 + unit(np.array([pts[k][0], pts[k][1], 0.3 * L])) * 0.5))
            widths = np.full(len(pts), b.get("width_m", 0.01) * wmul * rng.uniform(0.8, 1.2))
            tint = tuple(np.clip(1 + rng.normal(0, b.get("tint_jitter", 0.07), 3) * np.array([0.6, 1, 0.4]), 0, 1))
            ribbon(mb, pts, widths, np.asarray(sides), pick_sprite(sprites, rng), normals=np.asarray(norms), color=tint, ao=ao_fn,
                   fold_deg=b.get("fold_deg", 0) if lod_cfg.get("fold") else 0)
        info["blades"] = len(keep)

    m = p.get("mound")
    if m:
        sprites = atlas.of_kind("leaf")
        n = max(4, int(m.get("cards", 80) * dens))
        R, Hm = m.get("radius_m", 0.4), m.get("height_m", 0.4)
        centre = np.array([0, 0, Hm * 0.35])
        radii = np.array([R, R, Hm * 0.7])
        for i in range(n):
            a = rng.uniform(0, 2 * math.pi)
            r = R * 0.85 * math.sqrt(rng.uniform())
            base = np.array([math.cos(a) * r * 0.55, math.sin(a) * r * 0.55, rng.uniform(0, Hm * 0.35)])
            out = unit(np.array([math.cos(a) * r / R, math.sin(a) * r / R, 0]) + UP * 1.2)
            tilt = unit(out + rng.normal(0, 0.15, 3))
            side = unit(np.cross(tilt, rng.normal(size=3)))
            sp = pick_sprite(sprites, rng)
            size = m.get("card_m", 0.4) * lod_cfg.get("card_scale", 1.0) * rng.uniform(0.8, 1.15)
            tint = tuple(np.clip(1 + rng.normal(0, 0.06, 3) * np.array([0.6, 1, 0.4]), 0, 1))
            card(mb, base, tilt, side, size, sp, out, fold_deg=18 if lod_cfg.get("fold") else 0, bend=0.65,
                 centre=centre, radii=radii, color=tint, aspect=sp["aspect"], ao=ao_fn, base_offset=0.0)
        info["mound_cards"] = n

    s = p.get("stalks")
    if s:
        heads = atlas.of_kind("flower")
        stalk_sprite = (atlas.of_kind("blade") or atlas.of_kind("leaf"))[0]
        n = max(1, int(round(s.get("count", 8) * knobs.get("flower_density", 1.0))))  # same stalks on every LOD (silhouette); LODs thin them geometrically
        for i in range(n):
            a = rng.uniform(0, 2 * math.pi)
            tilt = math.radians(rng.uniform(*s.get("tilt_deg", [0, 20])))
            d = np.array([math.cos(a) * math.sin(tilt), math.sin(a) * math.sin(tilt), math.cos(tilt)])
            Hs = rng.uniform(*s.get("height_m", [0.6, 1.0]))
            base = np.array([math.cos(a), math.sin(a), 0]) * s.get("base_radius_m", 0.06) * rng.uniform()
            sp = pick_sprite(heads, rng)
            ncross = s.get("head_cards", 2) if lod_cfg.get("lod", 0) < 2 else 1
            if s.get("mode", "on_stalk") == "full_card":
                # sprite carries its own stem: crossed tall cards from the base, slightly arched
                axis = unit(d)
                for k in range(ncross):
                    ang = math.pi * k / ncross + rng.uniform(0, 1)
                    side = unit(np.cross(axis, np.array([math.cos(ang), math.sin(ang), 0.0])))
                    card(mb, base, axis, side, Hs, sp, unit(np.array([math.cos(a), math.sin(a), 0.4])),
                         aspect=sp["aspect"], base_offset=0.0, color=(1, 1, 1), ao=ao_fn)
            else:
                segs = max(2, int(round(5 * lod_cfg.get("segments", 1.0))))
                pts = _arc(base, d, Hs, s.get("arch", 0.05), segs)
                side0 = unit(np.cross(UP, d)) if abs(d[2]) < 0.999 else np.array([1.0, 0, 0])
                wid = np.full(len(pts), s.get("stalk_width_m", 0.012))
                for k in range(2 if lod_cfg.get("lod", 0) < 2 else 1):
                    sd = side0 if k == 0 else unit(np.cross(d, side0))
                    ribbon(mb, pts, wid, np.tile(sd, (len(pts), 1)), stalk_sprite, color=(0.95, 1, 0.9), ao=ao_fn, u_range=(0.4, 0.6))
                head = pts[-1]
                hs = s.get("head_m", 0.25) * rng.uniform(0.85, 1.1)
                tng = unit(pts[-1] - pts[-2])
                for k in range(ncross):
                    ang = math.pi * k / ncross
                    side = unit(np.cross(tng, np.array([math.cos(ang), math.sin(ang), 0.0])))
                    card(mb, head - tng * hs * 0.5, tng, side, hs, sp, UP, aspect=sp["aspect"], base_offset=0.0,
                         color=tuple(np.clip(1 + rng.normal(0, 0.05, 3), 0, 1)))
        info["stalks"] = n
    return mb, info
