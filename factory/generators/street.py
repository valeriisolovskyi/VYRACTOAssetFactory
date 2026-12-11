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
        "soil": M("vyr_mulch", color=(0.05, 0.038, 0.028, 1), rough=0.95),
        "concrete": M("vyr_precast_concrete", tex=tex["limestone_panel"], color=(0.86, 0.86, 0.85, 1), tile_m=3.0, rough=0.8),
        "cedar": M("vyr_cedar", tex=tex["cedar"], tile_m=1.92, rough=0.55),
        "powder": M("vyr_powdercoat_bronze", color=(0.13, 0.105, 0.085, 1), rough=0.48, metal=1.0),
        "alu": M("vyr_cast_aluminium_graphite", color=(0.085, 0.087, 0.09, 1), rough=0.48, metal=0.7),
        "steel": M("vyr_stainless", color=(0.62, 0.62, 0.62, 1), rough=0.22, metal=1.0),
        "glow": M("vyr_lamp_diffuser", color=(1.0, 0.95, 0.85, 1), rough=0.4, emissive=(1.0, 0.82, 0.6), emissive_strength=3.0),
        "warning": M("vyr_detectable_warning", color=(0.30, 0.07, 0.04, 1), rough=0.55),
        "iron": M("vyr_cast_iron", color=(0.07, 0.065, 0.06, 1), rough=0.6, metal=0.8),
        "gutter": M("vyr_concrete_gutter", tex=tex["concrete_sidewalk"], color=(0.8, 0.8, 0.8, 1), tile_m=3.0, rough=0.88),
        "yellow": M("vyr_road_marking_yellow", color=(0.80, 0.58, 0.08, 1), rough=0.6),
        "joint": M("vyr_curb_joint", color=(0.12, 0.12, 0.12, 1), rough=0.9),
        "liner": M("vyr_bin_liner", color=(0.02, 0.02, 0.02, 1), rough=0.95),
        "leaf": M("vyr_leaf", tex=tex["leaf_atlas"], tile_m=1.0, rough=0.85, alpha_clip=True, double_sided=True),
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


# ------------------------------------------------------------------ Manhattan street section (art pass v0.2)

def street_section_manhattan(mb: MeshBuilder, p: dict, rng, detail: bool):
    """Manhattan-style street: limestone frontage strip, 1.5 m concrete flags, tree pits with
    mulch, granite edging and low steel guards, a battered granite curb with a chamfered arris, a
    concrete gutter with storm-drain inlets, asphalt with parking lanes, double yellow centre line,
    a continental (bar) crosswalk with curb ramps and detectable-warning plates, a manhole cover,
    and a far-side curb and sidewalk. Street runs along X; the frontage line is y = 0."""
    L = p.get("length_m", 36.0)
    x0, x1 = -L / 2, L / 2
    front_w, walk_w = p.get("frontage_m", 1.0), p.get("sidewalk_m", 4.2)
    curb_w, h = 0.32, 0.16
    gutter_w, road_w, far_walk = 0.5, p.get("road_m", 10.4), p.get("far_sidewalk_m", 3.0)
    yf = -front_w
    yc = yf - walk_w                 # back of curb (sidewalk edge)
    yg = yc - curb_w                 # curb face
    yr0 = yg - gutter_w
    yr1 = yr0 - road_w
    cw0, cw1 = p.get("crosswalk_x", [10.0, 14.0])
    ramp = 1.4

    def flat(xa, xb, ya, yb_, z, mat):
        mb.poly([(xa, ya, z), (xb, ya, z), (xb, yb_, z), (xa, yb_, z)], mat, normal=(0, 0, 1))

    flat(x0, x1, yf, 0.0, h, "paving")
    # sidewalk with tree pits and the curb ramp cut out
    pits = [x for x in p.get("tree_pits_x", [-12.0, -3.0, 5.0]) if not (cw0 - 2 <= x <= cw1 + 2)]
    pit_l, pit_w = 3.0, 1.5
    yp0, yp1 = yc + 0.45, yc + 0.45 + pit_w
    xs = sorted({x0, x1, cw0 - 0.6, cw1 + 0.6, *[x - pit_l / 2 for x in pits], *[x + pit_l / 2 for x in pits]})
    for xa, xb in zip(xs[:-1], xs[1:]):
        mid = (xa + xb) / 2
        if cw0 - 0.6 <= mid <= cw1 + 0.6:          # ramp zone: flat walk behind, ramp in front
            flat(xa, xb, yc + ramp, yf, h, "sidewalk")
            continue
        if any(abs(mid - x) < pit_l / 2 for x in pits):
            flat(xa, xb, yc, yp0, h, "sidewalk")
            flat(xa, xb, yp1, yf, h, "sidewalk")
            continue
        flat(xa, xb, yc, yf, h, "sidewalk")
    # curb ramp: sloped run down to gutter level, flared sides, warning plate at the bottom
    za = 0.02
    rx0, rx1 = cw0, cw1
    mb.poly([(rx0, yc, za), (rx1, yc, za), (rx1, yc + ramp, h), (rx0, yc + ramp, h)], "sidewalk", normal=(0, -0.1, 1))
    for (xa, xb, sgn) in ((cw0 - 0.6, rx0, -1), (rx1, cw1 + 0.6, 1)):
        outer = xa if sgn < 0 else xb
        inner = xb if sgn < 0 else xa
        mb.poly([(outer, yc, h), (inner, yc, za), (inner, yc + ramp, h), (outer, yc + ramp, h)], "sidewalk", normal=(sgn * -0.1, -0.05, 1))
    flat(rx0 + 0.15, rx1 - 0.15, yc + 0.02, yc + 0.62, za + 0.012, "warning")
    mb.poly([(rx0 + 0.15, yc + 0.02, za), (rx1 - 0.15, yc + 0.02, za), (rx1 - 0.15, yc + 0.02, za + 0.012), (rx0 + 0.15, yc + 0.02, za + 0.012)], "warning", normal=(0, -1, 0))
    for x in pits:  # tree pit: mulch, granite edging, low steel guard
        xa, xb = x - pit_l / 2, x + pit_l / 2
        flat(xa, xb, yp0, yp1, h - 0.07, "soil")
        for (a, b, c, d) in ((xa, xb, yp0, yp0 + 0.1), (xa, xb, yp1 - 0.1, yp1), (xa, xa + 0.1, yp0, yp1), (xb - 0.1, xb, yp0, yp1)):
            kit.chamfer_box(mb, (a, c, h - 0.07), (b, d, h + 0.01), 0.012 if detail else 0.0, "curb", skip_bottom=True)
        if True:  # low steel tree guard (balusters only in LOD0)
            gx0, gx1, gy0, gy1 = xa + 0.05, xb - 0.05, yp0 + 0.05, yp1 - 0.05
            corners = [(gx0, gy0), (gx1, gy0), (gx1, gy1), (gx0, gy1)]
            for (cx_, cy_) in corners:
                kit.tube(mb, [(cx_, cy_, h + 0.01), (cx_, cy_, h + 0.46)], 0.022, 8 if detail else 4, "powder")
            ring = corners + [corners[0]]
            for (a2, b2) in zip(ring[:-1], ring[1:]):
                kit.tube(mb, [(a2[0], a2[1], h + 0.45), (b2[0], b2[1], h + 0.45)], 0.016, 6 if detail else 4, "powder", cap_end=False)
                n_b = int(math.hypot(b2[0] - a2[0], b2[1] - a2[1]) / 0.6) if detail else 0
                for k in range(1, n_b):
                    t = k / n_b
                    bx, by = a2[0] + (b2[0] - a2[0]) * t, a2[1] + (b2[1] - a2[1]) * t
                    mb.box((bx - 0.008, by - 0.008, h + 0.01), (bx + 0.008, by + 0.008, h + 0.45), "powder", skip=("-z", "+z"))
    # granite curb: top, chamfered arris, battered face, except along the ramp
    ch = 0.025
    for (xa, xb) in ((x0, rx0), (rx1, x1)):
        mb.poly([(xa, yc, h), (xb, yc, h), (xb, yg + ch, h), (xa, yg + ch, h)], "curb", normal=(0, 0, 1))
        mb.poly([(xa, yg + ch, h), (xb, yg + ch, h), (xb, yg, h - ch), (xa, yg, h - ch)], "curb", normal=(0, -1, 1))
        mb.poly([(xa, yg, h - ch), (xb, yg, h - ch), (xb, yg - 0.02, 0.02), (xa, yg - 0.02, 0.02)], "curb", normal=(0, -1, 0.1))
        for xx in np.arange(xa + 1.8, xb - 0.1, 1.8):  # curb stone joints
            if detail:
                mb.box((xx - 0.004, yg - 0.021, 0.02), (xx + 0.004, yc, h + 0.002), "joint", skip=("-z",))
    flat(rx0, rx1, yg - 0.02, yc, za, "gutter")
    # gutter (concrete), asphalt, storm drains and a manhole cover
    flat(x0, x1, yr0, yg - 0.02, 0.02, "gutter")
    mb.poly([(x0, yr0, 0.02), (x1, yr0, 0.02), (x1, yr0, 0.0), (x0, yr0, 0.0)], "gutter", normal=(0, -1, 0))
    flat(x0, x1, yr1, yr0, 0.0, "asphalt")
    if detail:
        for dx in p.get("drains_x", [-8.0, 7.5]):
            kit.chamfer_box(mb, (dx - 0.45, yg - 0.48, 0.0), (dx + 0.45, yg - 0.04, 0.026), 0.01, "iron", skip_bottom=True)
            for k in range(9):
                bx = dx - 0.38 + k * 0.095
                mb.box((bx - 0.018, yg - 0.44, 0.026), (bx + 0.018, yg - 0.08, 0.03), "iron", skip=("-z",))
        mx, my = p.get("manhole", [-4.0, yr0 - 3.0])
        kit.lathe(mb, [(0.36, 0.0), (0.36, 0.012), (0.33, 0.018), (0.0, 0.022)], 24, "iron", hard=(1,), center=(mx, my))
    # road markings: double yellow centre line, white parking-lane lines, continental crosswalk
    zc = (yr0 + yr1) / 2
    for dy in (-0.09, 0.09):
        for (xa, xb) in ((x0, cw0 - 1.5), (cw1 + 1.5, x1)):
            flat(xa, xb, zc + dy - 0.05, zc + dy + 0.05, 0.004, "yellow")
    for yl in (yr0 - 2.4, yr1 + 2.4):
        for (xa, xb) in ((x0, cw0 - 1.5), (cw1 + 1.5, x1)):
            flat(xa, xb, yl - 0.05, yl + 0.05, 0.004, "marking")
    yb = yr0 - 0.3
    while yb - 0.6 > yr1 + 0.3:
        flat(cw0, cw1, yb - 0.6, yb, 0.005, "marking")
        yb -= 1.2
    for (xa, xb) in ((cw0 - 1.2, cw0 - 0.9),):  # stop bar
        flat(xa, xb, zc + 0.15, yr0 - 0.2, 0.005, "marking")
    # far side: curb and sidewalk
    mb.box((x0, yr1 - curb_w, 0), (x1, yr1, h), "curb", skip=("-z", "+y"))
    mb.poly([(x0, yr1, 0), (x1, yr1, 0), (x1, yr1, h), (x0, yr1, h)], "curb", normal=(0, 1, 0))
    flat(x0, x1, yr1 - curb_w - far_walk, yr1 - curb_w, h, "sidewalk")
    mb.poly([(x0, yr1 - curb_w - far_walk, 0), (x1, yr1 - curb_w - far_walk, 0), (x1, yr1 - curb_w - far_walk, h), (x0, yr1 - curb_w - far_walk, h)], "sidewalk", normal=(0, -1, 0))
    for xa in (x0, x1):  # end caps of the raised sidewalk
        n = (-1, 0, 0) if xa == x0 else (1, 0, 0)
        mb.poly([(xa, 0.0, 0), (xa, yc, 0), (xa, yc, h), (xa, 0.0, h)], "sidewalk", normal=n)
    return {"tree_pits": [[x, (yp0 + yp1) / 2] for x in pits], "curb_y": yg, "frontage_y": 0.0, "sidewalk_top_m": h,
            "crosswalk_x": [cw0, cw1]}


# ------------------------------------------------------------------ props (art pass v0.2)
# v0.1 props were sharp boxes and straight cylinders (56-204 triangles). These are rebuilt from
# turned profiles, chamfered castings and rounded timber sections so edges catch light and the
# silhouettes read as manufactured street furniture. Budget: street_prop LOD0 <= 1500 tris.

from . import kit  # noqa: E402


def bench(mb, p, rng, detail):
    """Backed bench: three cast-aluminium frames, rounded hardwood slats, tubular armrests."""
    w = p.get("width_m", 2.0)
    seat_h, depth = 0.45, 0.52
    back_tilt = math.radians(16)
    frame_xs = (-w / 2 + 0.12, 0.0, w / 2 - 0.12) if detail else (-w / 2 + 0.12, w / 2 - 0.12)
    t = 0.045
    # side frame silhouette (y forward = -Y is the sitting side, z up): foot, leg, seat arm, back post
    prof = [(-0.30, 0.0), (-0.18, 0.0), (-0.16, 0.06), (0.04, 0.06), (0.06, 0.0), (0.24, 0.0), (0.22, 0.05),
            (0.12, 0.38), (0.24, 0.42), (0.24 + 0.46 * math.sin(back_tilt), 0.42 + 0.46 * math.cos(back_tilt)),
            (0.20 + 0.46 * math.sin(back_tilt), 0.42 + 0.46 * math.cos(back_tilt)), (0.20, 0.44), (-0.26, seat_h - 0.05),
            (-0.28, seat_h - 0.09), (-0.24, 0.10)]
    prof = [(y, z) for (y, z) in prof]
    for fx in frame_xs:
        kit.extrude_x(mb, prof[::-1], fx - t / 2, fx + t / 2, "alu", smooth=False)
    # seat slats: 5 rounded hardwood sections
    n_seat = 5
    for k in range(n_seat):
        y = -0.27 + k * (depth - 0.04) / (n_seat - 1) * 0.92
        z = seat_h - 0.02 - 0.012 * k
        kit.extrude_x(mb, kit.rounded_rect(0.085, 0.034, 0.012, seg=2 if detail else 1, cy=y, cz=z)[::-1], -w / 2, w / 2, "cedar", tile_m=1.92)
    # back slats: 3 sections tilted with the back post
    for k in range(4):
        d = 0.08 + k * 0.105
        y = 0.22 + d * math.sin(back_tilt) + 0.03
        z = 0.44 + d * math.cos(back_tilt)
        pr = kit.rounded_rect(0.034, 0.095, 0.012, seg=2 if detail else 1)
        ca, sa = math.cos(-back_tilt), math.sin(-back_tilt)
        pr = [(y + py * ca - pz * sa, z + py * sa + pz * ca) for (py, pz) in pr]
        kit.extrude_x(mb, pr[::-1], -w / 2 + 0.04, w / 2 - 0.04, "cedar", tile_m=1.92)
    if detail:  # tubular armrests on the end frames
        for fx in (frame_xs[0], frame_xs[-1]):
            kit.tube(mb, [(fx, -0.28, seat_h + 0.18), (fx, -0.1, seat_h + 0.21), (fx, 0.12, seat_h + 0.2), (fx, 0.22, seat_h + 0.02)], 0.018, 8, "alu", cap_start=True)
            kit.tube(mb, [(fx, -0.27, seat_h - 0.06), (fx, -0.28, seat_h + 0.18)], 0.016, 8, "alu", cap_end=False)


def lamp(mb, p, rng, detail):
    """Contemporary street light: turned cast base with access door, tapered pole, swept mast arm
    and a slim LED luminaire with a lit diffuser."""
    h = p.get("height_m", 6.0)
    arm = p.get("arm_m", 1.3)
    sides = 16 if detail else 8
    base = [(0.19, 0.0), (0.19, 0.035), (0.165, 0.055), (0.15, 0.09), (0.135, 0.42), (0.125, 0.5), (0.112, 0.53),
            (0.112, 0.56), (0.095, 0.6)]
    kit.lathe(mb, base, sides, "powder", hard=(1, 2, 6, 7), cap_top=False)
    kit.lathe(mb, [(0.095, 0.6), (0.082, 0.62), (0.058, h - 0.25), (0.052, h - 0.1), (0.04, h - 0.04), (0.0, h)], sides, "powder", hard=(1,))
    if detail:  # access door on the base
        mb.poly([(-0.045, -0.142, 0.18), (0.045, -0.142, 0.18), (0.045, -0.132, 0.36), (-0.045, -0.132, 0.36)], "alu", normal=(0, -1, 0.1))
        kit.lathe(mb, [(0.065, 2.6), (0.07, 2.62), (0.07, 2.68), (0.062, 2.7)], sides, "alu", cap_top=False, hard=(1, 2))  # banner collar
    # swept arm: rises from the pole and curves out to horizontal
    pts = []
    for k in range(9 if detail else 5):
        a = k / (8 if detail else 4) * math.pi / 2
        pts.append((0.0, -(1 - math.cos(a)) * 0.55, h - 0.55 + math.sin(a) * 0.5))
    pts.append((0.0, -arm, h - 0.05))
    kit.tube(mb, pts, 0.032, 10 if detail else 6, "powder")
    # luminaire: flattened lozenge housing with chamfered edges, diffuser underneath
    hy0, hy1 = -arm - 0.62, -arm + 0.06
    kit.chamfer_box(mb, (-0.13, hy0, h - 0.13), (0.13, hy1, h - 0.03), 0.03 if detail else 0.0, "powder")
    mb.poly([(-0.105, hy0 + 0.05, h - 0.132), (0.105, hy0 + 0.05, h - 0.132), (0.105, hy1 - 0.08, h - 0.132), (-0.105, hy1 - 0.08, h - 0.132)], "glow", normal=(0, 0, -1))
    if detail:
        kit.chamfer_box(mb, (-0.03, hy0 + 0.12, h - 0.03), (0.03, hy1 - 0.15, h), 0.01, "powder", skip_bottom=True)  # cooling fin


def bollard(mb, p, rng, detail):
    """Cast security bollard: footed base ring, slightly tapered body, recessed reflective band,
    chamfered domed cap."""
    sides = 20 if detail else 10
    prof = [(0.125, 0.0), (0.125, 0.025), (0.112, 0.045), (0.105, 0.06), (0.1, 0.66), (0.094, 0.665), (0.094, 0.705),
            (0.1, 0.71), (0.098, 0.85), (0.09, 0.87), (0.07, 0.9), (0.04, 0.913), (0.0, 0.917)]
    kit.lathe(mb, prof, sides, "powder", hard=(1, 2, 4, 5, 6, 7, 8))
    if detail:
        kit.lathe(mb, [(0.0945, 0.67), (0.0945, 0.70)], sides, "steel", cap_top=False)


def litter_bin(mb, p, rng, detail):
    """Steel litter bin: rolled base ring, vertical flat-bar cage, dark liner, hooded domed lid."""
    r, h = 0.27, 0.86
    sides = 20 if detail else 10
    kit.lathe(mb, [(r + 0.02, 0.0), (r + 0.02, 0.06), (r + 0.005, 0.08), (r, 0.085)], sides, "powder", hard=(1, 2), cap_top=False)
    kit.lathe(mb, [(r - 0.02, 0.07), (r - 0.02, h - 0.03)], 12 if detail else 8, "liner", cap_top=False)
    n = 28 if detail else 14
    bw, bt = 0.022, 0.008
    for k in range(n):
        a = 2 * math.pi * k / n
        c, s = math.cos(a), math.sin(a)
        rad, tan = np.array([c, s, 0.0]), np.array([-s, c, 0.0])
        o = rad * r
        for (z0, z1) in ((0.085, h - 0.05),):
            corners = [o - tan * bw / 2, o + tan * bw / 2, o + tan * bw / 2 + rad * bt, o - tan * bw / 2 + rad * bt]
            # outer face, two sides (inner face hidden by the liner)
            q = [(corners[3], corners[2]), (corners[2], corners[1]), (corners[0], corners[3])]
            nrm = [rad, tan, -tan]
            for (pa, pb), nn in zip(q, nrm):
                mb.poly([pa + [0, 0, z0], pb + [0, 0, z0], pb + [0, 0, z1], pa + [0, 0, z1]], "powder", normal=nn)
    for z in (0.3, h - 0.2):  # stiffening hoops
        kit.lathe(mb, [(r + 0.012, z), (r + 0.016, z + 0.012), (r + 0.016, z + 0.03), (r + 0.012, z + 0.042)], sides, "powder", cap_top=False, hard=(1, 2))
    lid = [(r + 0.025, h - 0.06), (r + 0.03, h - 0.04), (r + 0.03, h), (r + 0.01, h + 0.04), (r - 0.06, h + 0.09), (0.12, h + 0.12), (0.0, h + 0.13)]
    kit.lathe(mb, lid, sides, "powder", hard=(1, 2), cap_bottom=True)


def planter(mb, p, rng, detail):
    """Precast concrete planter with chamfered arrises and a drip rim, soil, and a dense clipped
    shrub (many small leaf clusters on a dome instead of a few large crossed cards)."""
    w, h = p.get("width_m", 1.2), p.get("height_m", 0.55)
    t = 0.07
    kit.chamfer_box(mb, (-w / 2 + 0.02, -w / 2 + 0.02, 0.0), (w / 2 - 0.02, w / 2 - 0.02, h - 0.06), 0.02, "concrete", skip_bottom=True)
    for (a0, a1, b0, b1) in ((-w / 2, w / 2, -w / 2, -w / 2 + t), (-w / 2, w / 2, w / 2 - t, w / 2),
                             (-w / 2, -w / 2 + t, -w / 2 + t, w / 2 - t), (w / 2 - t, w / 2, -w / 2 + t, w / 2 - t)):
        kit.chamfer_box(mb, (a0, b0, h - 0.08), (a1, b1, h), 0.016, "concrete")
    mb.poly([(-w / 2 + t, -w / 2 + t, h - 0.05), (w / 2 - t, -w / 2 + t, h - 0.05), (w / 2 - t, w / 2 - t, h - 0.05), (-w / 2 + t, w / 2 - t, h - 0.05)], "soil", normal=(0, 0, 1))
    if p.get("shrub", True):
        kit.clipped_shrub(mb, (0, 0, h - 0.06), w * 0.42, p.get("shrub_m", 0.75), rng, cards=160 if detail else 40)


KINDS = {"street_section": lambda mb, p, rng, d: (street_section_manhattan if p.get("style") == "manhattan" else street_section)(mb, p, rng, d), "bench": bench, "lamp": lamp, "bollard": bollard, "bin": litter_bin, "planter": planter}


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
