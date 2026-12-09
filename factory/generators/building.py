"""Contemporary coastal mixed-use building (District 02 vertical slice).

Massing: travertine-clad retail ground floor with recessed bronze shopfronts, two white lime-render
residential floors cantilevered 0.6 m over the street with deep floor-to-ceiling openings,
staggered balconies with glass balustrades, a cedar louvre screen, and a set-back penthouse with
a roof terrace, cedar pergola and terracotta planters (Mediterranean accents).

Pivot: base centre of the footprint at street level. Front (main street facade) faces glTF +Z.
All parameters live in assets/<id>/asset.json; the generator is deterministic for a given seed.
"""
from __future__ import annotations

import math

import numpy as np

from .. import bl
from ..bl import MeshBuilder


class Facade:
    """A vertical facade frame: origin is its bottom-left corner seen from outside."""

    def __init__(self, origin, u, normal):
        self.o = np.asarray(origin, float)
        self.u = np.asarray(u, float)
        self.n = np.asarray(normal, float)
        self.z = np.array([0.0, 0.0, 1.0])

    def p(self, s, t, d=0.0):
        return self.o + self.u * s + self.z * t + self.n * d


def fbox(mb: MeshBuilder, f: Facade, s0, s1, t0, t1, d0, d1, mat, skip=()):
    """Box in facade space (s along facade, t up, d outward)."""
    P = lambda s, t, d: f.p(s, t, d)
    faces = {
        "out": ([P(s0, t0, d1), P(s1, t0, d1), P(s1, t1, d1), P(s0, t1, d1)], f.n),
        "in": ([P(s0, t0, d0), P(s1, t0, d0), P(s1, t1, d0), P(s0, t1, d0)], -f.n),
        "top": ([P(s0, t1, d0), P(s1, t1, d0), P(s1, t1, d1), P(s0, t1, d1)], f.z),
        "bot": ([P(s0, t0, d0), P(s1, t0, d0), P(s1, t0, d1), P(s0, t0, d1)], -f.z),
        "left": ([P(s0, t0, d0), P(s0, t1, d0), P(s0, t1, d1), P(s0, t0, d1)], -f.u),
        "right": ([P(s1, t0, d0), P(s1, t1, d0), P(s1, t1, d1), P(s1, t0, d1)], f.u),
    }
    for k, (pts, n) in faces.items():
        if k not in skip:
            mb.poly(pts, mat, normal=n)


def window(mb, f: Facade, s0, t0, s1, t1, depth, glass, frame, reveal_mat, sill_mat, mullions=(), transoms=(), detail=True, frame_w=0.06):
    op = (s0, t0, s1, t1)
    mb.reveal(f.p(0, 0), f.u, op, depth, reveal_mat, sill_mat=sill_mat, normal=f.n)
    mb.rect(f.p(s0, t0, -depth), f.u, f.z, s1 - s0, t1 - t0, glass, normal=f.n)
    if not detail:
        return
    d0, d1 = -depth, -depth + 0.07
    fw = frame_w
    fbox(mb, f, s0, s1, t0, t0 + fw, d0, d1, frame, skip=("in",))
    fbox(mb, f, s0, s1, t1 - fw, t1, d0, d1, frame, skip=("in",))
    fbox(mb, f, s0, s0 + fw, t0 + fw, t1 - fw, d0, d1, frame, skip=("in", "top", "bot"))
    fbox(mb, f, s1 - fw, s1, t0 + fw, t1 - fw, d0, d1, frame, skip=("in", "top", "bot"))
    for m in mullions:
        fbox(mb, f, s0 + m - fw / 2, s0 + m + fw / 2, t0 + fw, t1 - fw, d0, d1 + 0.02, frame, skip=("in", "top", "bot"))
    for tr in transoms:
        fbox(mb, f, s0 + fw, s1 - fw, t0 + tr - fw / 2, t0 + tr + fw / 2, d0, d1, frame, skip=("in", "left", "right"))


def materials(tex: dict) -> dict:
    M = bl.MatSpec
    return {
        "travertine": M("vyr_travertine", tex=tex["travertine"], tile_m=2.4, rough=0.65),
        "render": M("vyr_lime_render", tex=tex["lime_render"], tile_m=4.0, rough=0.85),
        "cedar": M("vyr_cedar", tex=tex["cedar"], tile_m=1.92, rough=0.55),
        "paving": M("vyr_limestone_paving", tex=tex["limestone_paving"], tile_m=2.4, rough=0.8),
        "glass": M("vyr_glass_dark", color=(0.10, 0.13, 0.15, 1), rough=0.04, metal=0.9),
        "glass_shop": M("vyr_glass_shop", color=(0.05, 0.06, 0.06, 0.38), rough=0.03, metal=0.0),
        "interior": M("vyr_shop_interior", tex=tex["shop_interior"], tile_m=1.0, rough=0.8, emissive_from_base=True, emissive_strength=0.55),
        "canvas": M("vyr_awning_canvas", tex=tex["canvas"], tile_m=1.0, rough=0.85),
        "glass_clear": M("vyr_glass_balustrade", color=(0.62, 0.72, 0.74, 0.28), rough=0.03, metal=0.0, double_sided=True),
        "bronze": M("vyr_bronze", color=(0.17, 0.13, 0.10, 1), rough=0.32, metal=1.0),
        "terracotta": M("vyr_terracotta", color=(0.60, 0.31, 0.20, 1), rough=0.82),
        "leaf": M("vyr_leaf", tex=tex["leaf_atlas"], tile_m=1.0, rough=0.55, alpha_clip=True, double_sided=True),
    }


def shrub(mb: MeshBuilder, center, radius, height, rng, cards=10):
    """Small shrub from crossed leaf-cluster cards with outward-bent normals."""
    cx, cy, cz = center
    for k in range(cards):
        a = rng.uniform(0, math.pi)
        tilt = rng.uniform(-0.35, 0.35)
        w = radius * rng.uniform(1.4, 2.0)
        h = height * rng.uniform(0.8, 1.15)
        ox, oy = rng.normal(0, radius * 0.25, 2)
        dx, dy = math.cos(a) * w / 2, math.sin(a) * w / 2
        base = np.array([cx + ox, cy + oy, cz])
        top_off = np.array([-math.sin(a) * tilt * h, math.cos(a) * tilt * h, h])
        p0, p1 = base - [dx, dy, 0], base + [dx, dy, 0]
        q = int(rng.integers(0, 4))
        u0, v0 = (q % 2) * 0.5, (1 - q // 2) * 0.5 - 0.5 + 0.5  # quadrant origin in UV (V up)
        v0 = 0.5 if q < 2 else 0.0
        uv = [(u0, v0), (u0 + 0.5, v0), (u0 + 0.5, v0 + 0.5), (u0, v0 + 0.5)]
        pts = [p0, p1, p1 + top_off, p0 + top_off]
        ctr = np.array([cx, cy, cz + height * 0.35])
        lns = []
        for p in pts:
            d = p - ctr
            d[2] += height * 0.6
            lns.append(tuple(d / np.linalg.norm(d)))
        mb.poly(pts, "leaf", uv=uv, loop_normals=lns)


def build(params: dict, tex: dict, lod: int, seed: int):
    rng = np.random.default_rng(seed)
    detail = lod == 0
    W, D = params.get("width_m", 20.0), params.get("depth_m", 14.0)
    gf_h, fl_h = params.get("ground_floor_m", 4.6), params.get("floor_m", 3.4)
    floors = params.get("upper_floors", 2)
    cant = params.get("cantilever_m", 0.6)
    bays = params.get("bays", 4)
    pent_set = params.get("penthouse_setback_m", 2.6)
    mats = materials(tex)
    mb = MeshBuilder(mats)

    x0, x1 = -W / 2, W / 2
    yf, yb = -D / 2, D / 2              # Blender -Y is the glTF +Z front
    yfu = yf - cant                      # upper-floor front plane
    bay_w = W / bays

    # ------------------------------------------------ ground floor (travertine + shopfronts)
    front = bl_facade_front(x0, yf, 0.0)
    piers = 0.6
    shop_top = gf_h - 0.6
    openings = []
    for b in range(bays):
        s0 = b * bay_w + (piers if b == 0 else piers / 2)
        s1 = (b + 1) * bay_w - (piers if b == bays - 1 else piers / 2)
        openings.append((s0, 0.0, s1, shop_top))
    mb.wall(front.p(0, 0), front.u, W, gf_h, openings, "travertine", normal=front.n)
    for b, op in enumerate(openings):
        span = op[2] - op[0]
        n_m = max(2, round(span / 1.45))
        mull = [span * k / n_m for k in range(1, n_m)]
        door = b == 1
        window(mb, front, *op, depth=0.5, glass="glass_shop", frame="bronze", reveal_mat="travertine", sill_mat="travertine",
               mullions=mull, transoms=(3.0,) if not door else (3.0,), detail=detail, frame_w=0.07)
        if detail:  # bronze kick plate
            fbox(mb, front, op[0], op[2], 0, 0.18, -0.5, -0.42, "bronze", skip=("in",))
    # shallow shop rooms behind the glass: lit interior card + side walls, ceiling, floor
    room_d = 2.2
    for b, op in enumerate(openings):
        s0, _, s1, t1 = op
        back = -0.5 - room_d
        v0 = 0.5 if b % 2 else 0.0
        u_off = (b * 0.37) % 0.5
        mb.poly([front.p(s0, 0, back), front.p(s1, 0, back), front.p(s1, t1, back), front.p(s0, t1, back)], "interior",
                normal=front.n, uv=[(u_off, v0), (u_off + 0.5, v0), (u_off + 0.5, v0 + 0.5), (u_off, v0 + 0.5)])
        if detail:
            mb.poly([front.p(s0, 0, -0.5), front.p(s0, 0, back), front.p(s0, t1, back), front.p(s0, t1, -0.5)], "render", normal=front.u)
            mb.poly([front.p(s1, 0, -0.5), front.p(s1, 0, back), front.p(s1, t1, back), front.p(s1, t1, -0.5)], "render", normal=-front.u)
            mb.poly([front.p(s0, t1, -0.5), front.p(s1, t1, -0.5), front.p(s1, t1, back), front.p(s0, t1, back)], "render", normal=-front.z)
            mb.poly([front.p(s0, 0.01, -0.5), front.p(s1, 0.01, -0.5), front.p(s1, 0.01, back), front.p(s0, 0.01, back)], "paving", normal=front.z)
    # canopy over the two centre bays (white concrete, bronze fascia)
    c0, c1 = bay_w * 1.0 + 0.1, bay_w * (bays - 1) - 0.1
    fbox(mb, front, c0, c1, shop_top + 0.05, shop_top + 0.27, 0, 1.7, "render")
    if detail:
        fbox(mb, front, c0, c1, shop_top + 0.05, shop_top + 0.11, 1.7, 1.74, "bronze")
    # canvas awnings over the outer bays: sloped panel, valance, side cheeks, bronze arms
    for b in (0, bays - 1):
        a0, a1 = openings[b][0] + 0.1, openings[b][2] - 0.1
        top, proj, drop = shop_top + 0.1, 1.5, 0.55
        p_top0, p_top1 = front.p(a0, top, 0.02), front.p(a1, top, 0.02)
        p_lo0, p_lo1 = front.p(a0, top - drop, proj), front.p(a1, top - drop, proj)
        span = a1 - a0
        slope = float(np.hypot(proj, drop))
        mb.poly([p_lo0, p_lo1, p_top1, p_top0], "canvas", normal=front.n + front.z, uv=[(0, 0), (span, 0), (span, slope), (0, slope)])
        mb.poly([p_lo0, p_lo1, p_top1, p_top0], "canvas", normal=-(front.n + front.z), uv=[(0, 0), (span, 0), (span, slope), (0, slope)])
        val = 0.28
        mb.poly([front.p(a0, top - drop - val, proj), front.p(a1, top - drop - val, proj), p_lo1, p_lo0], "canvas", normal=front.n,
                uv=[(0, 0), (span, 0), (span, val), (0, val)])
        mb.poly([front.p(a0, top - drop - val, proj), front.p(a1, top - drop - val, proj), p_lo1, p_lo0], "canvas", normal=-front.n,
                uv=[(0, 0), (span, 0), (span, val), (0, val)])
        for a in (a0, a1):
            mb.poly([front.p(a, top, 0.02), front.p(a, top - drop, proj), front.p(a, top - drop - val, proj)], "canvas", normal=front.u, uv=[(0, 1), (1.5, 0.4), (1.5, 0.1)])
            mb.poly([front.p(a, top, 0.02), front.p(a, top - drop, proj), front.p(a, top - drop - val, proj)], "canvas", normal=-front.u, uv=[(0, 1), (1.5, 0.4), (1.5, 0.1)])
    # sides and back of the ground floor
    for f, length in sides_and_back(x0, x1, yf, yb, 0.0):
        ops = [(s, 0.9, s + 1.8, shop_top - 0.4) for s in np.arange(2.0, length - 2.5, 4.0)]
        mb.wall(f.p(0, 0), f.u, length, gf_h, ops, "travertine", normal=f.n)
        for op in ops:
            window(mb, f, *op, depth=0.3, glass="glass", frame="bronze", reveal_mat="travertine", sill_mat="travertine", detail=detail)

    # ------------------------------------------------ residential floors (white render, cantilever)
    z_up0 = gf_h
    z_up1 = gf_h + floors * fl_h
    mb.rect((x0, yfu, z_up0), (1, 0, 0), (0, 1, 0), W, yf - yfu, "render", normal=(0, 0, -1))  # cantilever soffit
    fu = bl_facade_front(x0, yfu, z_up0)
    louvre_bay = bays - 1
    balconies = params.get("balconies", [[0, 2], [1]])
    up_ops = []
    for fl in range(floors):
        t0 = fl * fl_h + 0.1
        for b in range(bays):
            s0, s1 = b * bay_w + 0.55, (b + 1) * bay_w - 0.55
            up_ops.append((b, fl, (s0, t0, s1, t0 + 2.75)))
    mb.wall(fu.p(0, 0), fu.u, W, z_up1 - z_up0, [o for _, _, o in up_ops], "render", normal=fu.n)
    for b, fl, op in up_ops:
        span = op[2] - op[0]
        window(mb, fu, *op, depth=0.45, glass="glass", frame="bronze", reveal_mat="render", sill_mat="travertine",
               mullions=(span * 0.62,), detail=detail)
        if b == louvre_bay:
            continue
        if b in balconies[fl % len(balconies)]:
            s0, s1 = op[0] - 0.25, op[2] + 0.25
            t = op[1] - 0.1
            fbox(mb, fu, s0, s1, t - 0.22, t, 0, 1.5, "render")                        # slab
            if detail:
                fbox(mb, fu, s0 + 0.05, s1 - 0.05, t, t + 0.04, 0, 1.45, "paving", skip=("bot",))
            # glass balustrade on three sides + bronze handrail
            for (a0, a1, d0, d1) in ((s0 + 0.05, s1 - 0.05, 1.42, 1.44), (s0 + 0.05, s0 + 0.07, 0.02, 1.44), (s1 - 0.07, s1 - 0.05, 0.02, 1.44)):
                fbox(mb, fu, a0, a1, t + 0.06, t + 1.02, d0, d1, "glass_clear")
            if detail:
                fbox(mb, fu, s0 + 0.03, s1 - 0.03, t + 1.02, t + 1.07, 1.40, 1.46, "bronze")
                fbox(mb, fu, s0 + 0.03, s0 + 0.09, t + 1.02, t + 1.07, 0.0, 1.46, "bronze")
                fbox(mb, fu, s1 - 0.09, s1 - 0.03, t + 1.02, t + 1.07, 0.0, 1.46, "bronze")
    # cedar louvre screen over the last bay, both floors
    ls0, ls1 = louvre_bay * bay_w + 0.3, W - 0.3
    lt0, lt1 = 0.0, floors * fl_h - 0.1
    if detail:
        n_fins = int((ls1 - ls0) / 0.19)
        for k in range(n_fins + 1):
            s = ls0 + k * (ls1 - ls0) / n_fins
            fbox(mb, fu, s - 0.03, s + 0.03, lt0 + 0.05, lt1, 0.05, 0.27, "cedar")
        fbox(mb, fu, ls0 - 0.05, ls1 + 0.05, lt1, lt1 + 0.12, 0.0, 0.32, "bronze")
    else:
        fbox(mb, fu, ls0, ls1, lt0 + 0.05, lt1, 0.05, 0.27, "cedar", skip=("in",))
    # floor bands: slim travertine string course at each slab
    for fl in range(floors + 1):
        t = fl * fl_h
        fbox(mb, fu, -0.02, W + 0.02, t - 0.02, t + 0.08, 0, 0.05, "travertine", skip=("in",))
    # sides and back, upper floors
    for f, length in sides_and_back(x0, x1, yfu, yb, z_up0):
        ops = []
        for fl in range(floors):
            t0 = fl * fl_h + 0.6
            for s in np.arange(1.6, length - 2.0, 3.6):
                ops.append((s, t0, s + 1.8, t0 + 2.2))
        mb.wall(f.p(0, 0), f.u, length, z_up1 - z_up0, ops, "render", normal=f.n)
        for op in ops:
            window(mb, f, *op, depth=0.3, glass="glass", frame="bronze", reveal_mat="render", sill_mat="travertine", detail=detail)

    # ------------------------------------------------ roof terrace and penthouse
    zr = z_up1
    mb.rect((x0, yfu, zr), (1, 0, 0), (0, 1, 0), W, yb - yfu, "paving", normal=(0, 0, 1))
    # parapet: travertine coping band all round + glass balustrade on the terrace edge
    cope = 0.35
    for f, length in [(bl_facade_front(x0, yfu, zr), W), *sides_and_back(x0, x1, yfu, yb, zr)]:
        fbox(mb, f, 0, length, 0, cope, -0.25, 0.0, "travertine", skip=("in",))
        fbox(mb, f, 0, length, cope, cope + 0.98, -0.14, -0.12, "glass_clear")
        if detail:
            fbox(mb, f, 0, length, cope + 0.98, cope + 1.03, -0.16, -0.10, "bronze")
    # penthouse volume
    px0, px1 = x0 + 1.5, x1 - 1.5
    pyf = yfu + pent_set
    ph = params.get("penthouse_m", 3.3)
    pf = bl_facade_front(px0, pyf, zr)
    pw = px1 - px0
    n_p = 5
    pops = []
    for k in range(n_p):
        s0 = k * pw / n_p + 0.35
        pops.append((s0, 0.05, s0 + pw / n_p - 0.7, 2.75))
    mb.wall(pf.p(0, 0), pf.u, pw, ph, pops, "render", normal=pf.n)
    for op in pops:
        window(mb, pf, *op, depth=0.25, glass="glass", frame="bronze", reveal_mat="render", sill_mat="travertine",
               mullions=((op[2] - op[0]) / 2,), detail=detail)
    for f, length in sides_and_back(px0, px1, pyf, yb - 1.0, zr):
        ops = [(s, 0.6, s + 1.6, 2.6) for s in np.arange(1.2, length - 2.0, 3.4)]
        mb.wall(f.p(0, 0), f.u, length, ph, ops, "render", normal=f.n)
        for op in ops:
            window(mb, f, *op, depth=0.25, glass="glass", frame="bronze", reveal_mat="render", sill_mat="travertine", detail=detail)
    # penthouse roof slab with a deep overhang towards the terrace
    fbox(mb, pf, -0.3, pw + 0.3, ph, ph + 0.3, -(yb - 1.0 - pyf) - 0.3, 1.2, "render")
    # cedar pergola over the terrace (Mediterranean accent)
    tz = zr + ph - 0.1
    if detail:
        for k in range(11):
            x = px0 + 0.5 + k * (pw - 1.0) / 10
            mb.box((x - 0.05, yfu + 0.6, tz - 0.18), (x + 0.05, pyf, tz), "cedar")
        for y in (yfu + 0.6, yfu + 0.6 + (pyf - yfu - 0.6) / 2):
            mb.box((px0 + 0.3, y - 0.07, tz - 0.36), (px1 - 0.3, y + 0.07, tz - 0.18), "cedar")
        for x in (px0 + 0.4, px1 - 0.4):
            mb.box((x - 0.08, yfu + 0.52, zr), (x + 0.08, yfu + 0.68, tz - 0.36), "bronze")
    # terracotta planters with shrubs along the terrace edge
    for k, x in enumerate(np.linspace(x0 + 2.5, x1 - 2.5, 4)):
        lo, hi = (x - 0.9, yfu + 0.4, zr), (x + 0.9, yfu + 1.0, zr + 0.55)
        mb.box(lo, hi, "terracotta")
        if detail:
            shrub(mb, (x, yfu + 0.7, zr + 0.5), 0.55, 0.9, rng, cards=9)

    obj = mb.build(params.get("name", "building"), {k: bl.make_material(v) for k, v in mats.items()})
    bl.merge_by_distance(obj, 1e-5)
    return [obj]


def bl_facade_front(x0, y, z):
    return Facade((x0, y, z), (1, 0, 0), (0, -1, 0))


def sides_and_back(x0, x1, yf, yb, z):
    """Right (+X), back (+Y), left (-X) facades with their lengths."""
    return [
        (Facade((x1, yf, z), (0, 1, 0), (1, 0, 0)), yb - yf),
        (Facade((x1, yb, z), (-1, 0, 0), (0, 1, 0)), x1 - x0),
        (Facade((x0, yb, z), (0, -1, 0), (-1, 0, 0)), yb - yf),
    ]
