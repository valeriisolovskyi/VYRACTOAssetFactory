"""Branching archetype: trees, shrubs, bushes, climbers.

Skeleton: one or more stems (single trunk, low split into leaders, or many basal stems) grown into
a crown envelope by space colonisation (Runions et al. 2007). Radii follow the pipe model with a
species exponent, plus root flare, bulges and a fluted cross-section for gnarled trunks. Foliage:
alpha-tested cluster cards (folded at LOD0) attached near branch tips, flower cards biased to the
sunlit outer shell. Envelope shapes cover the categories: ellipsoid (round street trees), umbrella
(jacaranda, acacia), vase, dome (shrubs from the ground), column (cypress), wall (climbers on a
support plane), cone (conifers).

Parameters (strategy.params) - all optional, metres / degrees:
  trunk:   {height_m, radius_m, stems, stem_spread_deg, stem_ring_m, split_height_m, leaders,
            leader_spread_deg, lean_deg, sinuosity, flare, bulge, lobes, twist}
  crown:   {shape (ellipsoid|umbrella|vase|dome|column|ovate|cone|wall), lobe_shell, centre_z, radii, attractors, influence_m, kill_m, step_m, tropism, iterations,
            shell_bias, lobes}
  pipe:    {exponent, tip_radius_m, min_radius_m}
  foliage: {cards, card_m, fold_deg, tip_depth, normal_bend, flower_fraction, flower_card_m,
            flower_shell, ao_floor, tint_jitter, droop, min_height_frac, aspect,
            ground_clearance_m}
"""
from __future__ import annotations

import math

import numpy as np

from ...bl import MeshBuilder
from .common import UP, ao_ellipsoid, card, pick_sprite, tube, unit


def _envelope(shape, n, rng, radii, shell_bias, lobes, lobe_shell=False):
    d = rng.normal(size=(n * 3, 3))
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    r = (1 - shell_bias) + shell_bias * rng.uniform(0, 1, n * 3) ** 0.45
    r = 0.25 + 0.75 * r
    pts = d * r[:, None] * radii
    if shape == "umbrella":       # flat-topped, wide, thin underside
        pts[:, 2] = np.where(pts[:, 2] > 0, pts[:, 2] * 0.75, pts[:, 2] * 0.45)
    elif shape == "vase":         # narrow at the bottom, wide at the top
        z = (pts[:, 2] / radii[2] + 1) / 2
        pts[:, :2] *= (0.35 + 0.65 * z)[:, None]
    elif shape == "dome":         # shrub from the ground: no points below the base
        pts[:, 2] = np.abs(pts[:, 2])
    elif shape == "column":
        pts[:, :2] *= (1 - np.abs(pts[:, 2] / radii[2]) ** 3 * 0.6)[:, None]
    elif shape == "ovate":        # pyramidal-oval (pin oak, linden): broad base, tapering top, round shoulders
        z = (pts[:, 2] / radii[2] + 1) / 2
        pts[:, :2] *= (1.08 - 0.6 * z ** 1.6)[:, None]
    elif shape == "cone":
        z = (pts[:, 2] / radii[2] + 1) / 2
        pts[:, :2] *= (1 - z)[:, None] * 1.2
    elif shape == "wall":         # climber: thin slab in X/Z (support plane is y = 0)
        pts[:, 1] = np.abs(pts[:, 1]) * 0.35
    elif shape == "ellipsoid":
        pts[:, 2] = np.where(pts[:, 2] < 0, pts[:, 2] * 0.7, pts[:, 2])
    else:
        raise ValueError(f"unknown crown shape {shape}")
    keep = np.ones(len(pts), bool)
    lbs = rng.normal(size=(lobes, 3))
    if lobe_shell:   # gaps only bite into the silhouette, never hollow out the crown centre
        lbs = lbs / np.linalg.norm(lbs, axis=1, keepdims=True) * 1.25
    for lb in lbs * radii * 0.5:   # carve gaps -> irregular silhouette
        keep &= np.linalg.norm((pts - lb * 1.7) / radii, axis=1) > 0.55
    return pts[keep][:n]


def grow(p: dict, knobs: dict, rng: np.random.Generator):
    tr = p.get("trunk", {})
    cr = p.get("crown", {})
    pipe = p.get("pipe", {})
    shape = cr.get("shape", "ellipsoid")
    radii = np.array(cr.get("radii", [3.0, 3.0, 2.5]), float)
    radii[2] *= knobs.get("crown_shape", 1.0)
    centre = np.array([0.0, 0.0, cr.get("centre_z", 5.0)])
    n_attr = int(cr.get("attractors", 2400) * knobs.get("branch_density", 1.0))
    step = cr.get("step_m", 0.2)
    influence = cr.get("influence_m", 1.6)
    kill = cr.get("kill_m", 0.35)
    tropism = np.array(cr.get("tropism", [0, 0, 0.1]), float)
    attr = _envelope(shape, n_attr, rng, radii, cr.get("shell_bias", 0.6), cr.get("lobes", 2),
                     cr.get("lobe_shell", False)) + centre

    # ---- stems
    nodes, parent = [], []
    stems = int(tr.get("stems", 1))
    trunk_h = tr.get("height_m", 2.5)
    lean = math.radians(knobs.get("trunk_lean_deg", 0.0) + tr.get("lean_deg", 0.0))
    lean_dir = rng.uniform(0, 2 * math.pi)
    sin_amp = tr.get("sinuosity", 0.03) * knobs.get("trunk_sinuosity", 1.0)
    roots = []
    for s in range(stems):
        a = 2 * math.pi * s / stems + rng.normal(0, 0.3)
        ring = tr.get("stem_ring_m", 0.0) * (rng.uniform(0.3, 1.0) if stems > 1 else 0)
        base = np.array([math.cos(a) * ring, math.sin(a) * ring, 0.0])
        spread = math.radians(tr.get("stem_spread_deg", 0.0)) * rng.uniform(0.6, 1.1)
        dirv = unit(np.array([math.cos(a) * math.sin(spread), math.sin(a) * math.sin(spread), math.cos(spread)]))
        dirv = unit(dirv + np.array([math.cos(lean_dir), math.sin(lean_dir), 0]) * math.tan(lean))
        h = trunk_h * (rng.uniform(0.75, 1.1) if stems > 1 else 1.0)
        z = 0.0
        prev = -1
        ph = rng.uniform(0, 6.28, 2)
        while z <= h:
            q = base + dirv * z
            q = q + np.array([math.sin(z * 1.7 + ph[0]), math.sin(z * 1.3 + ph[1]), 0]) * sin_amp * min(1, z)
            nodes.append(q)
            parent.append(prev)
            if prev == -1:
                roots.append(len(nodes) - 1)
            prev = len(nodes) - 1
            z += step
    # leaders: a low split into a few scaffold limbs (olive, jacaranda, many street trees)
    leaders = int(tr.get("leaders", 0))
    if leaders and stems == 1:
        top = len(nodes) - 1
        lh = tr.get("leader_length_m", 1.5)
        for l in range(leaders):
            a = 2 * math.pi * l / leaders + rng.normal(0, 0.35)
            spr = math.radians(tr.get("leader_spread_deg", 30)) * rng.uniform(0.7, 1.2)
            d = unit(np.array([math.cos(a) * math.sin(spr), math.sin(a) * math.sin(spr), math.cos(spr)]))
            prev = top
            for k in range(1, int(lh * rng.uniform(0.7, 1.15) / step) + 1):
                q = nodes[top] + d * k * step + np.array([math.sin(k * 0.9 + a), math.cos(k * 0.7 + a), 0]) * sin_amp * 1.5
                nodes.append(q)
                parent.append(prev)
                prev = len(nodes) - 1
    fixed = len(nodes)
    # clear stem: stem nodes below the crown base may not sprout (no water shoots on the bole)
    clear_z = tr.get("clear_stem_m", trunk_h * 0.85 if stems == 1 else 0.0)
    blocked = np.array([i < fixed and nodes[i][2] < clear_z for i in range(fixed)])

    # ---- space colonisation
    for _ in range(int(cr.get("iterations", 150))):
        if len(attr) == 0:
            break
        N = np.asarray(nodes)
        dist = np.linalg.norm(attr[:, None, :] - N[None, :, :], axis=2)
        dist[:, :fixed][:, blocked] = np.inf
        nearest = dist.argmin(1)
        nd = dist[np.arange(len(attr)), nearest]
        active = nd < influence
        if not active.any():
            tips = [i for i in range(len(nodes)) if i not in set(parent)]
            for t_ in tips[:3]:
                nodes.append(N[t_] + unit(centre - N[t_] + UP) * step)
                parent.append(t_)
            continue
        grown = 0
        for ni in np.unique(nearest[active]):
            sel = active & (nearest == ni)
            v = attr[sel] - N[ni]
            v = unit((v / np.linalg.norm(v, axis=1, keepdims=True)).sum(0)) + tropism + rng.normal(0, 0.08, 3)
            nodes.append(N[ni] + unit(v) * step)
            parent.append(int(ni))
            grown += 1
        N = np.asarray(nodes)
        dmin = np.linalg.norm(attr[:, None, :] - N[None, -grown:, :], axis=2).min(1)
        attr = attr[dmin > kill]
    N = np.asarray(nodes)
    P = np.asarray(parent)

    # light smoothing of grown nodes (stems keep their designed shape)
    for _ in range(2):
        S = N.copy()
        for i in range(fixed, len(N)):
            S[i] = N[i] * 0.6 + N[P[i]] * 0.4
        N = N * 0.5 + S * 0.5

    # ---- pipe-model radii
    expo = pipe.get("exponent", 2.45)
    R = np.full(len(N), pipe.get("tip_radius_m", 0.006))
    acc = np.zeros(len(N))
    for i in range(len(N) - 1, -1, -1):
        if acc[i] > 0:
            R[i] = max(R[i], acc[i] ** (1 / expo))
        if P[i] >= 0:
            acc[P[i]] += R[i] ** expo
    rbase = max(R[r] for r in roots)
    R *= tr.get("radius_m", 0.15) / rbase
    R = np.maximum(R, pipe.get("min_radius_m", 0.005))
    R *= 1 + np.clip(0.6 - N[:, 2], 0, None) / 0.6 * tr.get("flare", 0.5)
    if tr.get("bulge", 0):
        R[:fixed] *= 1 + tr["bulge"] * np.sin(N[:fixed, 2] * 2.3 + 1.0) ** 2
    children = [[] for _ in range(len(N))]
    for i in range(len(N)):
        if P[i] >= 0:
            children[P[i]].append(i)
    return N, P, R, children, roots, centre, radii


def chains(N, P, R, children, roots, min_r, stride, max_chains=None):
    """Bark tubes as chains following the thickest child. max_chains keeps only the thickest chains
    (pipe-model radii shrink outward, so a parent chain always outranks its children)."""
    out = []
    stack = list(roots)
    while stack:
        start = stack.pop()
        chain = [P[start]] if P[start] >= 0 else []
        cur = start
        while True:
            chain.append(cur)
            ch = sorted(children[cur], key=lambda c: -R[c])
            for c in ch[1:]:
                if R[c] >= min_r:
                    stack.append(c)
            if not ch or R[ch[0]] < min_r:
                break
            cur = ch[0]
        if len(chain) >= 2:
            keep = chain[:1] + chain[1:-1][::stride] + chain[-1:]
            out.append(keep)
    if max_chains and len(out) > max_chains:
        rank = sorted(range(len(out)), key=lambda k: -R[out[k][1]])[:max_chains]
        out = [out[k] for k in sorted(rank)]
    return out


def _sides(r, mult):
    s = 14 if r > 0.15 else 11 if r > 0.08 else 8 if r > 0.04 else 6 if r > 0.02 else 4
    return max(3, int(round(s * mult)))


def build(recipe: dict, tex: dict, lod_cfg: dict, seed: int):
    p = recipe["params"]
    knobs = recipe["vegetation"]["variation"]
    rng = np.random.default_rng(seed)
    N, P, R, children, roots, centre, radii = grow(p, knobs, rng)
    fo = p.get("foliage", {})
    if fo.get("ground_clearance_m") is not None:   # drooping low limbs may not sink into the ground
        low = (P >= 0) & (N[:, 2] < fo["ground_clearance_m"] + R)
        N[low, 2] = fo["ground_clearance_m"] + R[low]
    tr = p.get("trunk", {})
    mb = MeshBuilder({})
    floor = fo.get("ao_floor", 0.35)
    ao = lambda q: max(0.5, ao_ellipsoid(q, centre, radii, floor=0.5))
    tile = tex["bark"]["tile_m"]
    ch = chains(N, P, R, children, roots, lod_cfg.get("min_branch_r", 0.012), lod_cfg.get("stride", 1),
                lod_cfg.get("max_chains"))
    lob = tr.get("lobes", 0.0)
    for c in ch:
        rad = R[c]
        lobes = None
        if lob and rad[0] > 0.05:
            fade = np.clip((rad - 0.05) / 0.1, 0, 1) * lob
            lobes = (fade, int(tr.get("lobe_count", 5)), float(rng.uniform(0, 6.28)))
        tube(mb, N[c], rad, "bark", _sides(rad[0], lod_cfg.get("ring_sides", 1.0)), tile, ao=ao, lobes=lobes)

    # ---- foliage cards
    atlas = tex["foliage"]["atlas"]
    leaves, flowers = atlas.of_kind("leaf"), atlas.of_kind("flower")
    height = np.zeros(len(N), int)
    for i in range(len(N) - 1, -1, -1):
        if P[i] >= 0:
            height[P[i]] = max(height[P[i]], height[i] + 1)
    zmin = centre[2] - radii[2] * fo.get("min_height_frac", 0.95)
    cand = np.array([i for i in range(len(N)) if P[i] >= 0 and height[i] <= fo.get("tip_depth", 4) and N[i][2] > zmin])
    w = 1.0 / (1.0 + height[cand])
    count = int(fo.get("cards", 600) * knobs.get("leaf_density", 1.0) * lod_cfg.get("foliage", 1.0))
    size0 = fo.get("card_m", 0.9) * lod_cfg.get("card_scale", 1.0)
    fold = fo.get("fold_deg", 28) if lod_cfg.get("fold") else 0
    ffrac = fo.get("flower_fraction", 0.0) * knobs.get("flower_density", 1.0) if flowers else 0.0
    picks = rng.choice(cand, size=count, replace=count > len(cand), p=w / w.sum())
    jitter = fo.get("tint_jitter", 0.08)
    n_leaf = n_flower = 0
    for i in picks:
        q = N[i]
        d = unit(N[i] - N[P[i]])
        out = unit((q - centre) / radii)
        shell = float(np.dot(out, UP) * 0.5 + 0.5) * 0.5 + float(np.linalg.norm((q - centre) / radii)) * 0.5
        is_flower = ffrac > 0 and rng.uniform() < ffrac * (0.4 + 1.2 * shell ** fo.get("flower_shell", 1.5))
        axis = unit(d * 0.55 + out * 0.45 + UP * rng.uniform(-0.15, 0.25) - UP * fo.get("droop", 0.0))
        side = unit(np.cross(axis, rng.normal(size=3)))
        s = (fo.get("flower_card_m", size0) * lod_cfg.get("card_scale", 1.0) if is_flower else size0) * rng.uniform(0.75, 1.2)
        tint = 1 + rng.normal(0, jitter, 3) * np.array([0.6, 1.0, 0.4])
        sp = pick_sprite(flowers if is_flower else leaves, rng)
        # enlarged LOD cards are pulled inward so the LOD silhouette stays within the LOD0 extent
        q = q - axis * s * (1 - 1 / lod_cfg.get("card_scale", 1.0)) * 0.6 - out * s * (1 - 1 / lod_cfg.get("card_scale", 1.0)) * 0.35
        gc = fo.get("ground_clearance_m")
        if gc is not None:   # low-skirted conifers: lift any card whose lowest corner would dip into the ground
            a_, s_ = unit(axis), unit(side)
            w_ = s * sp["aspect"] * fo.get("aspect", 1.0)
            low = q[2] - a_[2] * s * 0.08 + min(0.0, a_[2] * s) - abs(s_[2]) * w_ / 2
            if low < gc:
                q = np.array([q[0], q[1], q[2] + gc - low])
        card(mb, q, axis, side, s, sp, out, fold_deg=fold, bend=fo.get("normal_bend", 0.7), centre=centre, radii=radii,
             color=tuple(np.clip(tint * rng.uniform(0.9, 1.05), 0, 1.0)), aspect=sp["aspect"] * fo.get("aspect", 1.0),
             ao=lambda x: ao_ellipsoid(x, centre, radii, floor=floor))
        n_flower += is_flower
        n_leaf += not is_flower
    return mb, {"skeleton_nodes": int(len(N)), "branch_chains": len(ch), "leaf_cards": n_leaf, "flower_cards": n_flower,
                "stems": len(roots)}
