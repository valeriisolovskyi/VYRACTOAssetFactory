"""Street kit for District 02: a street section (frontage paving, sidewalk with tree pits, granite
curb, gutter, worn asphalt road with markings, cobble plaza patch) and street furniture
(bench, lamp, bollard, litter bin, planter). One generator, selected by params["kind"].

Pivots: props at base centre; the street section at the building frontage line (y = 0 in
Blender, the street runs along X and extends towards glTF +Z). Sidewalk top is +0.15 m, road 0.
"""
from __future__ import annotations

import math

import numpy as np

from .. import bl
from ..bl import MeshBuilder
from .building import shrub


def materials(tex: dict) -> dict:
    M = bl.MatSpec
    return {
        "sidewalk": M("vyr_concrete_sidewalk", tex=tex["concrete_sidewalk"], tile_m=3.0, rough=0.85),
        "paving": M("vyr_limestone_paving", tex=tex["limestone_paving"], tile_m=2.4, rough=0.8),
        "cobble": M("vyr_cobble_fan", tex=tex["cobble_fan"], tile_m=3.2, rough=0.7),
        "curb": M("vyr_granite_curb", tex=tex["granite_curb"], tile_m=2.0, rough=0.7),
        "asphalt": M("vyr_asphalt", tex=tex["asphalt"], tile_m=4.0, rough=0.88),
        "marking": M("vyr_road_marking", color=(0.86, 0.85, 0.80, 1), rough=0.6),
        "bronze": M("vyr_bronze", color=(0.17, 0.13, 0.10, 1), rough=0.32, metal=1.0),
        "soil": M("vyr_mulch", color=(0.16, 0.12, 0.09, 1), rough=0.95),
        "concrete": M("vyr_precast_concrete", tex=tex["lime_render"], color=(0.86, 0.85, 0.83, 1), tile_m=2.0, rough=0.8),
        "cedar": M("vyr_cedar", tex=tex["cedar"], tile_m=1.92, rough=0.55),
        "glow": M("vyr_lamp_diffuser", color=(1.0, 0.95, 0.85, 1), rough=0.4, emissive=(1.0, 0.82, 0.6), emissive_strength=3.0),
        "liner": M("vyr_bin_liner", color=(0.05, 0.05, 0.05, 1), rough=0.6),
        "leaf": M("vyr_leaf", tex=tex["leaf_atlas"], tile_m=1.0, rough=0.55, alpha_clip=True, double_sided=True),
    }


# ------------------------------------------------------------------ street section

def street_section(mb: MeshBuilder, p: dict, rng, detail: bool):
    L = p.get("length_m", 36.0)
    x0, x1 = -L / 2, L / 2
    front_w = p.get("frontage_m", 1.4)
    walk_w = p.get("sidewalk_m", 4.2)
    curb_w, curb_h = 0.3, 0.15
    gutter_w = 0.45
    road_w = p.get("road_m", 8.0)
    far_walk = p.get("far_sidewalk_m", 3.0)
    yb = 0.0
    yf = -front_w
    yc = yf - walk_w
    yg = yc - curb_w
    yr0 = yg - gutter_w
    yr1 = yr0 - road_w
    h = curb_h
    plaza = p.get("plaza_x", [9.0, 18.0])  # cobble plaza replaces the sidewalk between these x

    def flat(xa, xb, ya, yb_, z, mat):
        mb.poly([(xa, ya, z), (xb, ya, z), (xb, yb_, z), (xa, yb_, z)], mat, normal=(0, 0, 1))

    # frontage strip (limestone) and sidewalk (concrete) with tree pits; plaza in cobbles
    flat(x0, x1, yf, yb, h, "paving")
    pits = [x for x in p.get("tree_pits_x", [-12.0, -3.0, 6.0]) if not (plaza[0] - 1 <= x <= plaza[1] + 1)]
    pit = 1.6
    ypit0, ypit1 = yc + 0.5, yc + 0.5 + pit
    xs = sorted({x0, x1, plaza[0], plaza[1], *[x - pit / 2 for x in pits], *[x + pit / 2 for x in pits]})
    for xa, xb in zip(xs[:-1], xs[1:]):
        mid = (xa + xb) / 2
        if plaza[0] <= mid <= plaza[1]:
            flat(xa, xb, yc, yf, h, "cobble")
            continue
        if any(abs(mid - x) < pit / 2 for x in pits):
            flat(xa, xb, yc, ypit0, h, "sidewalk")
            flat(xa, xb, ypit1, yf, h, "sidewalk")
            continue
        flat(xa, xb, yc, yf, h, "sidewalk")
    # limestone border bands framing the plaza
    for x in plaza:
        flat(x - 0.2, x + 0.2, yc, yf, h + 0.002, "paving")
    for x in pits:  # tree pit: mulch 8 cm down, granite edge, bronze grate
        xa, xb = x - pit / 2, x + pit / 2
        flat(xa, xb, ypit0, ypit1, h - 0.08, "soil")
        for (a, b, c, d) in ((xa, xb, ypit0, ypit0 + 0.08), (xa, xb, ypit1 - 0.08, ypit1), (xa, xa + 0.08, ypit0, ypit1), (xb - 0.08, xb, ypit0, ypit1)):
            mb.box((a, c, h - 0.08), (b, d, h + 0.005), "curb", skip=("-z",))
        if detail:
            for k in range(1, 12):
                gx = xa + 0.08 + k * (pit - 0.16) / 12
                for half in (0, 1):  # two grate halves around the trunk opening
                    ga, gb = (ypit0 + 0.08, ypit0 + pit / 2 - 0.25) if half == 0 else (ypit0 + pit / 2 + 0.25, ypit1 - 0.08)
                    if abs(gx - x) < 0.25:
                        continue
                    mb.box((gx - 0.012, ga, h - 0.03), (gx + 0.012, gb, h - 0.002), "bronze", skip=("-z",))
    # granite curb with a small arris chamfer, then gutter and road
    ch = 0.02
    mb.poly([(x0, yc, h), (x1, yc, h), (x1, yg + ch, h), (x0, yg + ch, h)], "curb", normal=(0, 0, 1))
    mb.poly([(x0, yg + ch, h), (x1, yg + ch, h), (x1, yg, h - ch), (x0, yg, h - ch)], "curb", normal=(0, -1, 1))
    mb.poly([(x0, yg, h - ch), (x1, yg, h - ch), (x1, yg, 0.01), (x0, yg, 0.01)], "curb", normal=(0, -1, 0))
    flat(x0, x1, yr0, yg, 0.01, "sidewalk")
    flat(x0, x1, yr1, yr0, 0.0, "asphalt")
    for xa in (x0, x1):  # end caps of the raised sidewalk
        n = (-1, 0, 0) if xa == x0 else (1, 0, 0)
        mb.poly([(xa, yb, 0), (xa, yc, 0), (xa, yc, h), (xa, yb, h)], "sidewalk", normal=n)
    # road markings: dashed centre line, solid edge lines, a zebra crossing at the plaza
    zc = (yr0 + yr1) / 2
    x = x0 + 1.0
    while x < x1 - 3:
        if not (plaza[0] - 1 < x < plaza[1] + 1):
            flat(x, x + 3.0, zc - 0.06, zc + 0.06, 0.004, "marking")
        x += 6.0
    for yl in (yr0 - 0.3, yr1 + 0.3):
        flat(x0, x1, yl - 0.06, yl + 0.06, 0.004, "marking")
    if p.get("crossing", True):
        for k in range(int((plaza[1] - plaza[0] - 3) / 1.0)):
            xa = plaza[0] + 1.5 + k * 1.0
            flat(xa, xa + 0.5, yr1 + 0.5, yr0 - 0.5, 0.005, "marking")
    # far side: curb and a strip of sidewalk to close the section
    mb.box((x0, yr1 - curb_w, 0), (x1, yr1, h), "curb", skip=("-z", "+y"))
    mb.poly([(x0, yr1, 0), (x1, yr1, 0), (x1, yr1, h), (x0, yr1, h)], "curb", normal=(0, 1, 0))
    flat(x0, x1, yr1 - curb_w - far_walk, yr1 - curb_w, h, "sidewalk")
    mb.poly([(x0, yr1 - curb_w - far_walk, 0), (x1, yr1 - curb_w - far_walk, 0), (x1, yr1 - curb_w - far_walk, h), (x0, yr1 - curb_w - far_walk, h)], "sidewalk", normal=(0, -1, 0))
    return {"tree_pits": [[x, (ypit0 + ypit1) / 2] for x in pits], "curb_y": yg, "frontage_y": yb, "sidewalk_top_m": h}


# ------------------------------------------------------------------ props

def bench(mb, p, rng, detail):
    w = p.get("width_m", 2.0)
    for sx in (-w / 2 + 0.25, w / 2 - 0.25):  # precast concrete plinths
        mb.box((sx - 0.09, -0.24, 0), (sx + 0.09, 0.24, 0.40), "concrete")
    n = 5
    for k in range(n):  # seat slats
        y = -0.25 + k * 0.105
        mb.box((-w / 2, y, 0.40), (w / 2, y + 0.085, 0.44), "cedar")
    for k in range(3):  # backrest slats (kept in LOD1: silhouette)
        z = 0.55 + k * 0.12
        y = 0.24 + (z - 0.5) * 0.18
        mb.box((-w / 2 + 0.05, y, z), (w / 2 - 0.05, y + 0.035, z + 0.085), "cedar", skip=() if detail else ("-x", "+x"))
    if detail:
        for sx in (-w / 2 + 0.25, w / 2 - 0.25):
            mb.box((sx - 0.02, 0.2, 0.4), (sx + 0.02, 0.26, 0.9), "bronze")
            mb.box((sx - 0.02, -0.24, 0.44), (sx + 0.02, 0.24, 0.46), "bronze")


def lamp(mb, p, rng, detail):
    h = p.get("height_m", 5.2)
    sides = 16 if detail else 8
    mb.cylinder((0, 0, 0), 0.03, 0.17, 0.17, sides, "bronze")            # base plate
    mb.cylinder((0, 0, 0.03), 0.35, 0.11, 0.09, sides, "bronze")         # base sleeve
    mb.cylinder((0, 0, 0.38), h - 0.38, 0.065, 0.045, sides, "bronze")   # tapered pole
    arm = p.get("arm_m", 0.9)
    mb.box((-0.03, -arm, h - 0.1), (0.03, 0.0, h - 0.04), "bronze")
    mb.box((-0.14, -arm - 0.5, h - 0.16), (0.14, -arm + 0.05, h - 0.02), "bronze", skip=("-z",))
    mb.poly([(-0.12, -arm - 0.48, h - 0.161), (0.12, -arm - 0.48, h - 0.161), (0.12, -arm + 0.03, h - 0.161), (-0.12, -arm + 0.03, h - 0.161)], "glow", normal=(0, 0, -1))


def bollard(mb, p, rng, detail):
    sides = 16 if detail else 8
    mb.cylinder((0, 0, 0), 0.82, 0.1, 0.1, sides, "bronze", caps=False)
    mb.cylinder((0, 0, 0.82), 0.06, 0.1, 0.07, sides, "bronze")
    if detail:
        mb.cylinder((0, 0, 0.7), 0.04, 0.102, 0.102, sides, "glow", caps=False)


def litter_bin(mb, p, rng, detail):
    r, h = 0.27, 0.92
    n = 18 if detail else 10
    mb.cylinder((0, 0, 0.05), h - 0.1, r - 0.03, r - 0.03, 12, "liner", caps=False)
    for k in range(n):
        a = 2 * math.pi * k / n
        c, s = math.cos(a), math.sin(a)
        t = np.array([-s, c, 0.0])
        ctr = np.array([c * r, s * r, 0.0])
        w = 2 * math.pi * r / n * 0.38
        pts = lambda z, d: [ctr - t * w + np.array([c, s, 0]) * d + [0, 0, z], ctr + t * w + np.array([c, s, 0]) * d + [0, 0, z]]
        a0, a1 = pts(0.06, 0.0)
        b0, b1 = pts(h - 0.06, 0.0)
        mb.poly([a0, a1, b1, b0], "cedar", normal=(c, s, 0), uv=[(0, 0), (0.08, 0), (0.08, 0.9), (0, 0.9)])
    for z in (0.0, h - 0.07):
        mb.cylinder((0, 0, z), 0.07, r + 0.012, r + 0.012, 18 if detail else 10, "bronze")


def planter(mb, p, rng, detail):
    w, h = p.get("width_m", 1.2), p.get("height_m", 0.55)
    t = 0.08
    mb.box((-w / 2, -w / 2, 0), (w / 2, w / 2, h), "concrete", skip=("+z",))
    for (a, b, c, d) in ((-w / 2, w / 2, -w / 2, -w / 2 + t), (-w / 2, w / 2, w / 2 - t, w / 2), (-w / 2, -w / 2 + t, -w / 2, w / 2), (w / 2 - t, w / 2, -w / 2, w / 2)):
        mb.poly([(a, c, h), (b, c, h), (b, d, h), (a, d, h)], "concrete", normal=(0, 0, 1))
    mb.poly([(-w / 2 + t, -w / 2 + t, h - 0.06), (w / 2 - t, -w / 2 + t, h - 0.06), (w / 2 - t, w / 2 - t, h - 0.06), (-w / 2 + t, w / 2 - t, h - 0.06)], "soil", normal=(0, 0, 1))
    for (a, b, c, d, n) in ((-w / 2 + t, w / 2 - t, -w / 2 + t, -w / 2 + t, (0, 1, 0)), (-w / 2 + t, w / 2 - t, w / 2 - t, w / 2 - t, (0, -1, 0))):
        mb.poly([(a, c, h - 0.06), (b, d, h - 0.06), (b, d, h), (a, c, h)], "concrete", normal=n)
    for (a, b, n) in ((-w / 2 + t, -w / 2 + t, (1, 0, 0)), (w / 2 - t, w / 2 - t, (-1, 0, 0))):
        mb.poly([(a, -w / 2 + t, h - 0.06), (b, w / 2 - t, h - 0.06), (b, w / 2 - t, h), (a, -w / 2 + t, h)], "concrete", normal=n)
    if p.get("shrub", True):
        shrub(mb, (0, 0, h - 0.06), w * 0.42, p.get("shrub_m", 0.9), rng, cards=14 if detail else 6)


KINDS = {"street_section": street_section, "bench": bench, "lamp": lamp, "bollard": bollard, "bin": litter_bin, "planter": planter}


def build(params: dict, tex: dict, lod: int, seed: int):
    rng = np.random.default_rng(seed)
    mats = materials(tex)
    mb = MeshBuilder(mats)
    info = KINDS[params["kind"]](mb, params, rng, lod == 0) or {}
    used = {m for m in mb.face_mat}
    obj = mb.build(params.get("name", params["kind"]), {k: bl.make_material(v) for k, v in mats.items() if k in used})
    bl.merge_by_distance(obj, 1e-5)
    if params["kind"] == "street_section":
        # centre the section on its footprint; record where the frontage line ends up (glTF +Z)
        from mathutils import Matrix
        ys = [v.co.y for v in obj.data.vertices]
        cy = (min(ys) + max(ys)) / 2
        obj.data.transform(Matrix.Translation((0, -cy, 0)))
        info["frontage_line_gltf_z"] = round(cy, 3)
        info["curb_line_gltf_z"] = round(cy - info["curb_y"], 3)
    return [obj], info
