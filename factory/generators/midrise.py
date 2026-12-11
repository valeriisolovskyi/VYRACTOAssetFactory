"""Premium contemporary Manhattan-style mid-rise (art pass v0.2).

An original design in the idiom of recent New York residential buildings: a two-storey limestone
and granite base with double-height bronze storefronts and a recessed lobby under a thin bronze
canopy; a masonry shaft whose projecting piers carry the vertical rhythm, with deep window
reveals, bronze spandrel panels and slim bronze frames; a stepped limestone cornice; and a set-back
glazed crown with a planted terrace, a deep roof overhang and a screened mechanical bulkhead.
One side is a lot-line (party) wall with only a few windows, as on a real Manhattan lot.

Pivot: base centre at street level. Front faces glTF +Z (Blender -Y). Deterministic per seed.
Every dimension is a recipe parameter (assets/<id>/asset.json).
"""
from __future__ import annotations

import math

import numpy as np

from .. import bl
from ..bl import MeshBuilder
from .building import Facade, fbox, shrub


def materials(tex: dict, p: dict) -> dict:
    M = bl.MatSpec
    shaft = p.get("shaft_material", "brick")
    return {
        "shaft": M(f"vyr_{shaft}", tex=tex[shaft], tile_m=getattr(tex[shaft], "size_m", 0) or tex_tile(shaft, p), rough=0.86),
        "stone": M("vyr_limestone_panel", tex=tex["limestone_panel"], tile_m=getattr(tex["limestone_panel"], "size_m", 0) or 3.0, rough=0.72),
        "granite": M("vyr_granite_base", tex=tex["granite_base"], tile_m=2.4, rough=0.45),
        "bronze": M("vyr_bronze_panel", tex=tex["bronze_panel"], tile_m=1.0, rough=0.4, metal=1.0),
        "window": M("vyr_window_glazing", tex=tex["window_atlas"], tile_m=1.0, rough=0.06),
        "shopglass": M("vyr_glass_shop", color=(0.05, 0.06, 0.065, 0.32), rough=0.03, metal=0.0),
        "interior": M("vyr_shop_interior", tex=tex["shop_interior"], tile_m=1.0, rough=0.8, emissive_from_base=True, emissive_strength=0.6),
        "roof": M("vyr_roof_membrane", tex=tex["lime_render"], color=(0.42, 0.42, 0.42, 1), tile_m=4.0, rough=0.9),
        "paving": M("vyr_limestone_paving", tex=tex["limestone_paving"], tile_m=2.4, rough=0.8),
        "rail_glass": M("vyr_glass_balustrade", color=(0.60, 0.68, 0.70, 0.25), rough=0.03, metal=0.0, double_sided=True),
        "leaf": M("vyr_leaf", tex=tex["leaf_atlas"], tile_m=1.0, rough=0.85, alpha_clip=True, double_sided=True),
    }


def tex_tile(name: str, p: dict) -> float:
    return {"brick": 2.4, "limestone_panel": 3.0}.get(name, 2.4)


class Ctx:
    def __init__(self, mb: MeshBuilder, rng, detail: bool, cells: int = 4):
        self.mb, self.rng, self.detail, self.cells = mb, rng, detail, cells

    def glass(self, f: Facade, s0, t0, s1, t1, d):
        """Opaque daylight glazing mapped to one random cell of the window atlas."""
        c = self.cells
        k = int(self.rng.integers(0, c * c))
        u0, v0 = (k % c) / c, (k // c) / c
        e = 0.004
        self.mb.poly([f.p(s0, t0, d), f.p(s1, t0, d), f.p(s1, t1, d), f.p(s0, t1, d)], "window", normal=f.n,
                     uv=[(u0 + e, v0 + e), (u0 + 1 / c - e, v0 + e), (u0 + 1 / c - e, v0 + 1 / c - e), (u0 + e, v0 + 1 / c - e)])


def frame(cx: Ctx, f: Facade, s0, t0, s1, t1, d, fw=0.06, depth=0.08, mullions=(), transoms=()):
    """Bronze window frame (perimeter + mullions/transoms) standing proud of the glass at depth d."""
    mb = cx.mb
    d0, d1 = d, d + depth
    fbox(mb, f, s0, s1, t0, t0 + fw, d0, d1, "bronze", skip=("in",))
    fbox(mb, f, s0, s1, t1 - fw, t1, d0, d1, "bronze", skip=("in",))
    fbox(mb, f, s0, s0 + fw, t0 + fw, t1 - fw, d0, d1, "bronze", skip=("in", "top", "bot"))
    fbox(mb, f, s1 - fw, s1, t0 + fw, t1 - fw, d0, d1, "bronze", skip=("in", "top", "bot"))
    for m in mullions:
        fbox(mb, f, s0 + m - fw * 0.6, s0 + m + fw * 0.6, t0 + fw, t1 - fw, d0, d1 + 0.03, "bronze", skip=("in", "top", "bot"))
    for tr in transoms:
        fbox(mb, f, s0 + fw, s1 - fw, t0 + tr - fw * 0.5, t0 + tr + fw * 0.5, d0, d1, "bronze", skip=("in", "left", "right"))


def bay_edges(length: float, bays: int, corner_w: float, pier_w: float):
    """Pier strips [(s0, s1)] and clear bay openings [(s0, s1)] along a facade."""
    inner = length - 2 * corner_w
    step = inner / bays
    piers = [(0.0, corner_w)]
    for b in range(1, bays):
        c = corner_w + b * step
        piers.append((c - pier_w / 2, c + pier_w / 2))
    piers.append((length - corner_w, length))
    openings = [(piers[b][1], piers[b + 1][0]) for b in range(bays)]
    return piers, openings


def shaft_facade(cx: Ctx, f: Facade, length: float, floors: int, fh: float, bays: int, p: dict, lot_line=False):
    """Masonry shaft: wall plane at d=0, piers proud of it, recessed bay windows with bronze spandrels."""
    mb, detail = cx.mb, cx.detail
    H = floors * fh
    corner_w, pier_w, pier_d = p.get("corner_pier_m", 1.1), p.get("pier_m", 0.62), p.get("pier_depth_m", 0.28)
    reveal = p.get("reveal_m", 0.26)
    spandrel = p.get("spandrel_m", 0.8)
    band = p.get("floor_band_m", 0.55)
    piers, bays_s = bay_edges(length, bays, corner_w, pier_w)
    ops = []
    if lot_line:  # party wall: two stacks of small lot-line windows near the front corner
        stack = [s for s in (2.2, 5.2) if s + 1.3 < length - 1]
        for fl in range(floors):
            for s in stack:
                ops.append((s, fl * fh + 1.0, s + 1.2, fl * fh + 2.6))
        mb.wall(f.p(0, 0), f.u, length, H, ops, "shaft", normal=f.n)
        for (s0, t0, s1, t1) in ops:
            mb.reveal(f.p(0, 0), f.u, (s0, t0, s1, t1), 0.2, "shaft", sill_mat="stone", normal=f.n)
            cx.glass(f, s0, t0, s1, t1, -0.2)
            if detail:
                frame(cx, f, s0, t0, s1, t1, -0.2, fw=0.05, depth=0.06)
                fbox(mb, f, s0 - 0.06, s1 + 0.06, t0 - 0.1, t0, -0.02, 0.05, "stone", skip=("in",))
        return
    for fl in range(floors):
        t0 = fl * fh
        for (s0, s1) in bays_s:
            ops.append((s0, t0, s1, t0 + fh - band))
    mb.wall(f.p(0, 0), f.u, length, H, ops, "shaft", normal=f.n)
    for (s0, t0, s1, t1) in ops:
        mb.reveal(f.p(0, 0), f.u, (s0, t0, s1, t1), reveal, "shaft", sill_mat="shaft", normal=f.n)
        d = -reveal
        sp = t0 + spandrel
        # bronze spandrel panel with a drip ledge, glazing above
        mb.poly([f.p(s0, t0, d), f.p(s1, t0, d), f.p(s1, sp, d), f.p(s0, sp, d)], "bronze", normal=f.n)
        cx.glass(f, s0, sp, s1, t1, d)
        if detail:
            span = s1 - s0
            fbox(mb, f, s0, s1, sp - 0.05, sp + 0.02, d, d + 0.12, "bronze", skip=("in",))
            n_m = max(1, round(span / 1.25))
            mulls = [span * k / (n_m + 1) for k in range(1, n_m + 1)]
            frame(cx, f, s0, sp, s1, t1, d, fw=0.055, depth=0.08, mullions=mulls)
            for k in range(1, 4):  # fluted spandrel: three shallow vertical ribs per panel
                s = s0 + span * k / 4
                fbox(mb, f, s - 0.02, s + 0.02, t0 + 0.08, sp - 0.1, d, d + 0.025, "bronze", skip=("in", "bot"))
    # piers stand proud of the wall; corner piers deeper so the corners read as solid masonry
    for i, (s0, s1) in enumerate(piers):
        corner = i in (0, len(piers) - 1)
        dd = pier_d + (0.08 if corner else 0.0)
        fbox(mb, f, s0, s1, 0, H, 0, dd, "shaft", skip=("in", "bot"))
        if detail and not corner:  # recessed slot down the pier face: one more shadow line
            fbox(mb, f, (s0 + s1) / 2 - 0.035, (s0 + s1) / 2 + 0.035, 0, H, dd, dd + 0.002, "bronze", skip=("in", "bot", "top"))
    if detail:  # bronze head flashing at each window head (drip line), recessed into the band
        for (s0, t0, s1, t1) in ops:
            fbox(mb, f, s0, s1, t1 - 0.04, t1, -reveal, -reveal + 0.1, "bronze", skip=("in", "top"))


def base_facade(cx: Ctx, f: Facade, length: float, gf: float, mz: float, bays: int, p: dict, lobby_bay: int | None, back=False):
    """Two-storey base: limestone piers on granite plinths, double-height bronze storefronts with a
    signage band, shallow lit shop rooms behind the glass, recessed lobby with doors and a canopy."""
    mb, detail = cx.mb, cx.detail
    H = gf + mz
    corner_w, pier_w = p.get("corner_pier_m", 1.1), p.get("base_pier_m", 0.85)
    piers, bays_s = bay_edges(length, bays, corner_w, pier_w)
    sign0, sign1 = gf - 0.85, gf
    ops = [(s0, 0.0, s1, H - 0.7) for (s0, s1) in bays_s]
    mb.wall(f.p(0, 0), f.u, length, H, ops, "stone", normal=f.n)
    rd = 0.45  # storefront set back from the wall face
    for b, (s0, _, s1, top) in enumerate(ops):
        span = s1 - s0
        lobby = b == lobby_bay
        dd = 1.6 if lobby else rd
        mb.reveal(f.p(0, 0), f.u, (s0, 0.0, s1, top), dd, "stone", sill_mat="paving", normal=f.n)
        if back:  # service frontage: solid bronze-framed panels and a door
            mb.poly([f.p(s0, 0, -dd), f.p(s1, 0, -dd), f.p(s1, top, -dd), f.p(s0, top, -dd)], "bronze", normal=f.n)
            continue
        # signage band (bronze) between the shop glazing and the mezzanine window
        mb.poly([f.p(s0, sign0, -dd), f.p(s1, sign0, -dd), f.p(s1, sign1, -dd), f.p(s0, sign1, -dd)], "bronze", normal=f.n)
        cx.glass(f, s0, sign1, s1, top, -dd)  # mezzanine glazing
        n_m = max(2, round(span / 1.4))
        mulls = [span * k / n_m for k in range(1, n_m)]
        if detail:
            frame(cx, f, s0, sign1, s1, top, -dd, fw=0.07, depth=0.1, mullions=mulls)
            fbox(mb, f, s0, s1, sign0, sign0 + 0.08, -dd, -dd + 0.12, "bronze", skip=("in",))
        if lobby:
            # lobby: bronze portal, glass doors with pulls, lit lobby wall behind
            mb.poly([f.p(s0, 0, -dd - 3.0), f.p(s1, 0, -dd - 3.0), f.p(s1, sign0, -dd - 3.0), f.p(s0, sign0, -dd - 3.0)], "stone", normal=f.n)
            mb.poly([f.p(s0, sign0, -dd), f.p(s1, sign0, -dd), f.p(s1, sign0, -dd - 3.0), f.p(s0, sign0, -dd - 3.0)], "bronze", normal=-f.z)
            for side, s in ((1, s0), (-1, s1)):
                mb.poly([f.p(s, 0, -dd), f.p(s, 0, -dd - 3.0), f.p(s, sign0, -dd - 3.0), f.p(s, sign0, -dd)], "stone", normal=f.u * side)
            mb.poly([f.p(s0, 0.005, -dd), f.p(s1, 0.005, -dd), f.p(s1, 0.005, -dd - 3.0), f.p(s0, 0.005, -dd - 3.0)], "granite", normal=f.z)
            mb.poly([f.p(s0, 0, -dd), f.p(s1, 0, -dd), f.p(s1, sign0, -dd), f.p(s0, sign0, -dd)], "shopglass", normal=f.n)
            if detail:
                frame(cx, f, s0, 0, s1, sign0, -dd, fw=0.08, depth=0.1, mullions=(span * 0.25, span * 0.5, span * 0.75), transoms=(2.7,))
                for s in (span * 0.5 - 0.12, span * 0.5 + 0.12):  # door pulls
                    fbox(mb, f, s0 + s - 0.015, s0 + s + 0.015, 0.8, 1.9, -dd + 0.1, -dd + 0.16, "bronze")
            # thin bronze canopy on two hangers
            c0, c1 = s0 - 0.6, s1 + 0.6
            fbox(mb, f, c0, c1, sign1 - 0.15, sign1, 0.0, 2.2, "bronze")
            if detail:
                for s in (c0 + 0.4, c1 - 0.4):
                    a, b2 = f.p(s, sign1 + 1.6, 0.0), f.p(s, sign1, 2.0)
                    dirn = b2 - a
                    side = np.cross(dirn / np.linalg.norm(dirn), f.u) * 0.02
                    w = f.u * 0.02
                    mb.poly([a - w, b2 - w, b2 + w, a + w], "bronze", normal=side)
                    mb.poly([a - w, b2 - w, b2 + w, a + w], "bronze", normal=-side)
            continue
        # storefront: transparent glass, lit shop room behind
        mb.poly([f.p(s0, 0, -dd), f.p(s1, 0, -dd), f.p(s1, sign0, -dd), f.p(s0, sign0, -dd)], "shopglass", normal=f.n)
        room = 2.6
        back_d = -dd - room
        v0 = 0.5 if b % 2 else 0.0
        u_off = (b * 0.37) % 0.5
        mb.poly([f.p(s0, 0, back_d), f.p(s1, 0, back_d), f.p(s1, sign0, back_d), f.p(s0, sign0, back_d)], "interior",
                normal=f.n, uv=[(u_off, v0), (u_off + 0.5, v0), (u_off + 0.5, v0 + 0.5), (u_off, v0 + 0.5)])
        if detail:
            mb.poly([f.p(s0, 0, -dd), f.p(s0, 0, back_d), f.p(s0, sign0, back_d), f.p(s0, sign0, -dd)], "roof", normal=f.u)
            mb.poly([f.p(s1, 0, -dd), f.p(s1, 0, back_d), f.p(s1, sign0, back_d), f.p(s1, sign0, -dd)], "roof", normal=-f.u)
            mb.poly([f.p(s0, sign0, -dd), f.p(s1, sign0, -dd), f.p(s1, sign0, back_d), f.p(s0, sign0, back_d)], "roof", normal=-f.z)
            mb.poly([f.p(s0, 0.01, -dd), f.p(s1, 0.01, -dd), f.p(s1, 0.01, back_d), f.p(s0, 0.01, back_d)], "paving", normal=f.z)
            frame(cx, f, s0, 0, s1, sign0, -dd, fw=0.07, depth=0.1, mullions=mulls, transoms=(sign0 - 0.9,))
            fbox(mb, f, s0, s1, 0, 0.3, -dd, -dd + 0.1, "bronze", skip=("in",))  # kick plate
    # limestone piers on granite plinths, base cornice
    for i, (s0, s1) in enumerate(piers):
        fbox(mb, f, s0, s1, 0.6, H, 0, 0.3, "stone", skip=("in", "bot"))
        fbox(mb, f, s0 - 0.03, s1 + 0.03, 0, 0.6, 0, 0.36, "granite", skip=("in", "bot"))
    fbox(mb, f, -0.05, length + 0.05, H - 0.7, H - 0.1, 0, 0.32, "stone", skip=("in",))
    fbox(mb, f, -0.1, length + 0.1, H - 0.1, H + 0.15, 0, 0.46, "stone", skip=("in",))


def cornice(mb, f: Facade, length: float, t: float):
    """Stepped limestone cornice: fascia, corona with drip, and a thin cap."""
    fbox(mb, f, -0.12, length + 0.12, t, t + 0.45, 0, 0.42, "stone", skip=("in",))
    fbox(mb, f, -0.25, length + 0.25, t + 0.45, t + 0.7, 0, 0.62, "stone", skip=("in",))
    fbox(mb, f, -0.18, length + 0.18, t + 0.7, t + 0.82, 0, 0.5, "stone", skip=("in",))


def curtain_wall(cx: Ctx, f: Facade, length: float, floors: int, fh: float, module=1.5):
    """Crown storeys: full-height glazing on a 1.5 m bronze mullion grid with slab bands."""
    mb, detail = cx.mb, cx.detail
    H = floors * fh
    n = max(1, round(length / module))
    m = length / n
    for fl in range(floors):
        t0 = fl * fh
        mb.poly([f.p(0, t0, 0), f.p(length, t0, 0), f.p(length, t0 + 0.6, 0), f.p(0, t0 + 0.6, 0)], "bronze", normal=f.n)
        for k in range(n):
            cx.glass(f, k * m, t0 + 0.6, (k + 1) * m, t0 + fh, -0.02)
    if detail:
        for k in range(n + 1):
            s = k * m
            fbox(mb, f, s - 0.04, s + 0.04, 0, H, -0.02, 0.18, "bronze", skip=("in", "bot"))
        for fl in range(floors + 1):
            fbox(mb, f, -0.04, length + 0.04, fl * fh + 0.55, fl * fh + 0.62, -0.02, 0.1, "bronze", skip=("in",))


def facades(x0, x1, y0, y1, z):
    """front (-Y), right (+X), back (+Y), left (-X), each with its length."""
    return {
        "front": (Facade((x0, y0, z), (1, 0, 0), (0, -1, 0)), x1 - x0),
        "right": (Facade((x1, y0, z), (0, 1, 0), (1, 0, 0)), y1 - y0),
        "back": (Facade((x1, y1, z), (-1, 0, 0), (0, 1, 0)), x1 - x0),
        "left": (Facade((x0, y1, z), (0, -1, 0), (-1, 0, 0)), y1 - y0),
    }


def build(params: dict, tex: dict, lod: int, seed: int):
    p = params
    rng = np.random.default_rng(seed)
    detail = lod == 0
    W, D = p.get("width_m", 24.0), p.get("depth_m", 18.0)
    gf, mz = p.get("ground_floor_m", 5.4), p.get("mezzanine_m", 4.2)
    floors, fh = p.get("shaft_floors", 10), p.get("floor_m", 3.3)
    crown_floors, crown_fh = p.get("crown_floors", 2), p.get("crown_floor_m", 3.6)
    setback = p.get("crown_setback_m", 2.6)
    bays_front, bays_side = p.get("bays_front", 6), p.get("bays_side", 4)
    mats = materials(tex, p)
    mb = MeshBuilder(mats)
    cx = Ctx(mb, rng, detail)
    x0, x1, y0, y1 = -W / 2, W / 2, -D / 2, D / 2
    lot_line = p.get("lot_line_side", "left")

    # ---- base
    fb = facades(x0, x1, y0, y1, 0.0)
    base_facade(cx, fb["front"][0], W, gf, mz, bays_front, p, lobby_bay=p.get("lobby_bay", bays_front // 2))
    base_facade(cx, fb["right"][0], D, gf, mz, bays_side, p, lobby_bay=None) if lot_line != "right" else shaft_facade(cx, fb["right"][0], D, 3, (gf + mz) / 3, bays_side, p, lot_line=True)
    base_facade(cx, fb["back"][0], W, gf, mz, bays_front, p, lobby_bay=None, back=True)
    if lot_line == "left":
        shaft_facade(cx, fb["left"][0], D, 3, (gf + mz) / 3, bays_side, p, lot_line=True)
    else:
        base_facade(cx, fb["left"][0], D, gf, mz, bays_side, p, lobby_bay=None)

    # ---- shaft
    zb = gf + mz + 0.15
    fs = facades(x0, x1, y0, y1, zb)
    for key, (f, length) in fs.items():
        nb = bays_front if key in ("front", "back") else bays_side
        shaft_facade(cx, f, length, floors, fh, nb, p, lot_line=(key == lot_line))
    zt = zb + floors * fh
    for key, (f, length) in facades(x0, x1, y0, y1, zt).items():
        if key == lot_line:
            fbox(mb, f, 0, length, 0, 0.5, 0, 0.12, "stone", skip=("in",))
        else:
            cornice(mb, f, length, 0)

    # ---- roof terrace (front setback) and crown
    zr = zt + 0.82
    cy0 = y0 + setback
    mb.rect((x0, y0, zr), (1, 0, 0), (0, 1, 0), W, D, "roof", normal=(0, 0, 1))
    mb.rect((x0 + 0.6, y0 + 0.4, zr + 0.01), (1, 0, 0), (0, 1, 0), W - 1.2, setback - 0.4, "paving", normal=(0, 0, 1))
    # parapet: glass balustrade on the terrace edge, masonry elsewhere
    for key, (f, length) in facades(x0, x1, y0, y1, zr).items():
        if key == "front":
            fbox(mb, f, 0.3, length - 0.3, 0, 1.05, -0.35, -0.33, "rail_glass")
            if detail:
                fbox(mb, f, 0.3, length - 0.3, 1.05, 1.1, -0.37, -0.31, "bronze")
        else:
            fbox(mb, f, 0, length, 0, 1.1, -0.3, 0.0, "shaft", skip=("bot",))
            fbox(mb, f, -0.03, length + 0.03, 1.1, 1.2, -0.33, 0.03, "stone", skip=("bot",))
    cw = facades(x0 + 0.9, x1 - 0.9, cy0, y1 - 0.9, zr)
    for key, (f, length) in cw.items():
        if key == "front" or (key == "right" and lot_line != "right") or (key == "left" and lot_line != "left"):
            curtain_wall(cx, f, length, crown_floors, crown_fh)
        else:
            shaft_facade(cx, f, length, crown_floors, crown_fh, max(2, round(length / 4)), {**p, "corner_pier_m": 0.6, "pier_depth_m": 0.15}, lot_line=False)
    zc = zr + crown_floors * crown_fh
    # crown roof slab with a deep overhang over the terrace
    f_top, Lc = facades(x0 + 0.9, x1 - 0.9, cy0, y1 - 0.9, zc)["front"]
    fbox(mb, f_top, -0.4, Lc + 0.4, 0, 0.35, -(y1 - 0.9 - cy0) - 0.3, 1.4, "stone")
    # mechanical bulkhead behind a bronze louvre screen
    mx0, mx1, my0, my1 = x0 + 5.0, x1 - 5.0, cy0 + 2.5, y1 - 3.0
    mb.box((mx0, my0, zc + 0.35), (mx1, my1, zc + 3.1), "roof", skip=("-z",))
    if detail:
        n_f = int((mx1 - mx0) / 0.25)
        for k in range(n_f + 1):
            x = mx0 + k * (mx1 - mx0) / n_f
            mb.box((x - 0.03, my0 - 0.35, zc + 0.35), (x + 0.03, my0 - 0.15, zc + 3.0), "bronze", skip=("-z",))
        mb.box((mx0 - 0.1, my0 - 0.4, zc + 3.0), (mx1 + 0.1, my0 - 0.1, zc + 3.12), "bronze")
    # terrace planters (granite troughs with clipped shrubs)
    for k, x in enumerate(np.linspace(x0 + 3.0, x1 - 3.0, 4)):
        lo, hi = (x - 1.0, y0 + 0.9, zr), (x + 1.0, y0 + 1.5, zr + 0.6)
        mb.box(lo, hi, "granite")
        if detail:
            shrub(mb, (x, y0 + 1.2, zr + 0.55), 0.6, 0.8, rng, cards=10)

    obj = mb.build(p.get("name", "midrise"), {k: bl.make_material(v) for k, v in mats.items() if k in set(mb.face_mat)})
    bl.merge_by_distance(obj, 1e-5)
    return [obj]
