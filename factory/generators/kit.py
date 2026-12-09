"""Shape helpers for product-grade props (art pass v0.2): chamfered boxes, lathe (turned) profiles
with smooth normals, profile extrusions and swept tubes. Everything goes through MeshBuilder, so
materials, world-scale UVs and the glTF export path are unchanged.

Why: the v0.1 props were built from sharp-edged boxes and straight cylinders. Real street furniture
is cast, rolled or machined; its edges are radiused and catch a highlight, and its profiles taper
and step. Those highlights and profile changes are most of what makes an object read as
manufactured at normal viewing distance, so they are modelled, not painted.
"""
from __future__ import annotations

import math

import numpy as np

from ..bl import MeshBuilder


def chamfer_box(mb: MeshBuilder, lo, hi, r: float, mat: str, skip_bottom: bool = False):
    """Axis-aligned box with every edge chamfered by r (6 faces + 12 edge strips + 8 corner tris).
    r is clamped to the box size.

    skip_bottom=True makes an open-bottomed shell for parts that sit on something (curb caps, a grate
    in the pavement, a fin on a lamp head): no bottom face, no bottom edge chamfers and no bottom
    corner triangles, and the four sides and four vertical edge chamfers run straight down to lo.z,
    so the bottom rim is one clean open loop (8 boundary edges at z = lo.z) and the top keeps all its
    chamfers. Before this fix the sides stopped r above lo.z while the bottom chamfer strips were
    still emitted and the bottom corners were dropped, which left slivers of holes at every corner.
    """
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    c, h = (lo + hi) / 2, (hi - lo) / 2
    r = float(min(r, *(h * 0.45)))
    hi_in = h - r

    def P(sx, sy, sz, ax):
        """Vertex of the corner (sx, sy, sz) lying on the face whose normal is axis ax."""
        v = np.array([sx * hi_in[0], sy * hi_in[1], sz * hi_in[2]])
        v[ax] = (sx, sy, sz)[ax] * h[ax]
        if skip_bottom and sz == -1:
            v[2] = -h[2]  # open bottom: everything that reaches the bottom goes all the way to lo.z
        return c + v

    S = (-1, 1)
    # 6 faces
    for ax in range(3):
        for s in S:
            if skip_bottom and ax == 2 and s == -1:
                continue
            a1, a2 = [k for k in range(3) if k != ax]
            pts = []
            for (u, v) in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                sg = [0, 0, 0]
                sg[ax], sg[a1], sg[a2] = s, u, v
                pts.append(P(*sg, ax))
            n = [0, 0, 0]
            n[ax] = s
            mb.poly(pts, mat, normal=n)
    # 12 edge chamfers
    for ax in range(3):  # edge runs along ax
        a1, a2 = [k for k in range(3) if k != ax]
        for s1 in S:
            for s2 in S:
                if skip_bottom and ((a1 == 2 and s1 == -1) or (a2 == 2 and s2 == -1)):
                    continue  # bottom edge of an open box
                pts = []
                for s in (-1, 1):
                    sg = [0, 0, 0]
                    sg[ax], sg[a1], sg[a2] = s, s1, s2
                    pts.append((P(*sg, a1), P(*sg, a2)))
                n = [0.0, 0.0, 0.0]
                n[a1], n[a2] = s1, s2
                mb.poly([pts[0][0], pts[1][0], pts[1][1], pts[0][1]], mat, normal=n)
    # 8 corner triangles
    for sx in S:
        for sy in S:
            for sz in S:
                if skip_bottom and sz == -1:
                    continue
                mb.poly([P(sx, sy, sz, 0), P(sx, sy, sz, 1), P(sx, sy, sz, 2)], mat, normal=(sx, sy, sz))


def lathe(mb: MeshBuilder, profile, sides: int, mat: str, center=(0.0, 0.0), cap_top=True, cap_bottom=False,
          hard=(), uv_scale: float = 1.0, squash=(1.0, 1.0)):
    """Surface of revolution around Z from profile [(radius, z), ...] (bottom to top). Normals are
    smooth around and along the profile except at indices in `hard`, where the profile creases.
    squash scales X/Y (an oval section)."""
    cx, cy = center
    prof = [(float(r), float(z)) for r, z in profile]
    n = len(prof)

    def tangent_normal(i, side):
        # 2D normal of the profile segment (i, i+1) pointing outwards
        r0, z0 = prof[i]
        r1, z1 = prof[i + 1]
        dr, dz = r1 - r0, z1 - z0
        ln = math.hypot(dr, dz) or 1.0
        return (dz / ln, -dr / ln)

    seg_n = [tangent_normal(i, 0) for i in range(n - 1)]
    length = [0.0]
    for i in range(n - 1):
        length.append(length[-1] + math.hypot(prof[i + 1][0] - prof[i][0], prof[i + 1][1] - prof[i][1]))
    circ = 2 * math.pi * max(r for r, _ in prof)
    for i in range(n - 1):
        def vn(k, seg):
            if k in hard or k == 0 or k == n - 1:
                return seg_n[seg]
            a, b = seg_n[k - 1], seg_n[k]
            m = (a[0] + b[0], a[1] + b[1])
            ln = math.hypot(*m) or 1.0
            return (m[0] / ln, m[1] / ln)
        n0, n1 = vn(i, i), vn(i + 1, i)
        (r0, z0), (r1, z1) = prof[i], prof[i + 1]
        if r0 < 1e-6 and r1 < 1e-6:
            continue
        for s in range(sides):
            a0, a1 = 2 * math.pi * s / sides, 2 * math.pi * (s + 1) / sides
            def pt(r, z, a):
                return (cx + r * math.cos(a) * squash[0], cy + r * math.sin(a) * squash[1], z)
            def nn(nr, nz, a):
                v = np.array([nr * math.cos(a) / squash[0], nr * math.sin(a) / squash[1], nz])
                return tuple(v / np.linalg.norm(v))
            pts = [pt(r0, z0, a0), pt(r0, z0, a1), pt(r1, z1, a1), pt(r1, z1, a0)]
            lns = [nn(*n0, a0), nn(*n0, a1), nn(*n1, a1), nn(*n1, a0)]
            uv = [(s / sides * circ * uv_scale, length[i] * uv_scale), ((s + 1) / sides * circ * uv_scale, length[i] * uv_scale),
                  ((s + 1) / sides * circ * uv_scale, length[i + 1] * uv_scale), (s / sides * circ * uv_scale, length[i + 1] * uv_scale)]
            if r0 < 1e-6:
                pts, lns, uv = [pts[0], pts[2], pts[3]], [lns[0], lns[2], lns[3]], [uv[0], uv[2], uv[3]]
            elif r1 < 1e-6:
                pts, lns, uv = pts[:3], lns[:3], uv[:3]
            mid = (a0 + a1) / 2
            mb.poly(pts, mat, normal=nn(*seg_n[i], mid), uv=uv, loop_normals=lns)
    for (r, z, cap, nz) in ((prof[0][0], prof[0][1], cap_bottom, -1), (prof[-1][0], prof[-1][1], cap_top, 1)):
        if cap and r > 1e-6:
            pts = [(cx + r * math.cos(2 * math.pi * s / sides) * squash[0], cy + r * math.sin(2 * math.pi * s / sides) * squash[1], z) for s in range(sides)]
            mb.poly(pts, mat, normal=(0, 0, nz))


def extrude_x(mb: MeshBuilder, profile, x0: float, x1: float, mat: str, smooth=True, caps=True, hard=(), tile_m: float = 1.0):
    """Extrude a closed 2D profile [(y, z), ...] (counter-clockwise seen from +X) along X.
    Smooth normals across profile vertices except those in `hard`. UVs: U runs around the profile,
    V along X, so a grain texture with its grain along V (cedar boards) follows the extrusion."""
    prof = [np.array(p, float) for p in profile]
    n = len(prof)
    per = [0.0]
    for i in range(n):
        per.append(per[-1] + float(np.linalg.norm(prof[(i + 1) % n] - prof[i])))
    seg_n = []
    for i in range(n):
        a, b = prof[i], prof[(i + 1) % n]
        d = b - a
        nn = np.array([d[1], -d[0]])
        seg_n.append(nn / (np.linalg.norm(nn) or 1.0))
    for i in range(n):
        j = (i + 1) % n
        a, b = prof[i], prof[j]
        def vn(k, seg):
            if not smooth or k in hard:
                return seg_n[seg]
            m = seg_n[(k - 1) % n] + seg_n[k]
            return m / (np.linalg.norm(m) or 1.0)
        na, nb = vn(i, i), vn(j, i)
        pts = [(x0, a[0], a[1]), (x1, a[0], a[1]), (x1, b[0], b[1]), (x0, b[0], b[1])]
        lns = [(0, *na), (0, *na), (0, *nb), (0, *nb)]
        ua, ub = per[i] / tile_m, per[i + 1] / tile_m
        uv = [(ua, x0 / tile_m), (ua, x1 / tile_m), (ub, x1 / tile_m), (ub, x0 / tile_m)]
        mb.poly(pts, mat, normal=(0, *seg_n[i]), loop_normals=lns, uv=uv)
    if caps:
        mb.poly([(x1, p[0], p[1]) for p in prof], mat, normal=(1, 0, 0))
        mb.poly([(x0, p[0], p[1]) for p in prof], mat, normal=(-1, 0, 0))


def rounded_rect(w: float, h: float, r: float, seg: int = 3, cy: float = 0.0, cz: float = 0.0):
    """Closed rounded-rectangle profile (y, z) centred on (cy, cz), counter-clockwise."""
    r = min(r, w / 2 - 1e-4, h / 2 - 1e-4)
    pts = []
    for (qy, qz, a0) in ((w / 2 - r, -h / 2 + r, -90), (w / 2 - r, h / 2 - r, 0), (-w / 2 + r, h / 2 - r, 90), (-w / 2 + r, -h / 2 + r, 180)):
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cy + qy + r * math.cos(a), cz + qz + r * math.sin(a)))
    return pts


def tube(mb: MeshBuilder, path, radius, sides: int, mat: str, cap_end=True, cap_start=False):
    """Swept circular tube along a polyline [(x, y, z), ...]; radius may be a float or per-point list."""
    P = [np.asarray(p, float) for p in path]
    R = radius if isinstance(radius, (list, tuple)) else [radius] * len(P)
    # Rotation-minimising (parallel-transport) frames: each ring's frame is the previous one carried
    # onto the new tangent. The old per-point choice of reference axis flipped by 90 degrees where a path
    # turned from vertical to horizontal (lamp arm), which twisted and pinched the tube there.
    frames = []
    up = np.array([0.0, 0.0, 1.0])
    for i, p in enumerate(P):
        t = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)])
        t /= np.linalg.norm(t)
        if not frames:
            ref = up if abs(np.dot(t, up)) < 0.95 else np.array([1.0, 0.0, 0.0])
            a = np.cross(t, ref)
        else:
            a = frames[-1][0] - np.dot(frames[-1][0], t) * t
            if np.linalg.norm(a) < 1e-9:  # path reversed on itself: fall back to a fresh frame
                a = np.cross(t, up if abs(np.dot(t, up)) < 0.95 else np.array([1.0, 0.0, 0.0]))
        a /= np.linalg.norm(a)
        b = np.cross(t, a)
        frames.append((a, b))
    rings = []
    for i, p in enumerate(P):
        a, b = frames[i]
        rings.append([(p + (a * math.cos(2 * math.pi * s / sides) + b * math.sin(2 * math.pi * s / sides)) * R[i],
                       a * math.cos(2 * math.pi * s / sides) + b * math.sin(2 * math.pi * s / sides)) for s in range(sides)])
    for i in range(len(P) - 1):
        for s in range(sides):
            s1 = (s + 1) % sides
            pts = [rings[i][s][0], rings[i][s1][0], rings[i + 1][s1][0], rings[i + 1][s][0]]
            lns = [tuple(rings[i][s][1]), tuple(rings[i][s1][1]), tuple(rings[i + 1][s1][1]), tuple(rings[i + 1][s][1])]
            mb.poly(pts, mat, normal=(rings[i][s][1] + rings[i][s1][1]), loop_normals=lns)
    if cap_end:
        mb.poly([r[0] for r in rings[-1]], mat, normal=P[-1] - P[-2])
    if cap_start:
        mb.poly([r[0] for r in rings[0]], mat, normal=P[0] - P[1])


def clipped_shrub(mb: MeshBuilder, center, radius: float, height: float, rng, cards: int = 70, mat: str = "leaf"):
    """Dense clipped shrub (box/privet hedge ball): many small leaf-cluster cards scattered over a
    domed volume, each facing outwards, normals bent to the dome so the mass shades as one form."""
    cx, cy, cz = center
    # Even coverage: a jittered Fibonacci spiral over the upper hemisphere (equal area per card), from
    # the pole down to the soil line. The v0.2 build drew uniform random points with the top 18 degrees
    # excluded, which left an open hole in the crown and random gaps down the sides.
    golden = math.pi * (3 - math.sqrt(5))
    th0 = rng.uniform(0, 2 * math.pi)
    for k in range(cards):
        zc = 1 - (k + rng.uniform(0.25, 0.75)) / cards     # cos(polar angle), uniform in area
        ph = math.acos(min(max(zc, 0.0), 1.0))
        th = th0 + k * golden + rng.uniform(-0.15, 0.15)
        dirn = np.array([math.sin(ph) * math.cos(th), math.sin(ph) * math.sin(th), math.cos(ph)])
        # shallow depth jitter; crown cards (within ~25 deg of the pole) sit in the lower part of the range
        # so no single flat card stands proud of the top of the dome
        rr = rng.uniform(0.9, 1.0) if ph > 0.45 else rng.uniform(0.88, 0.92)
        pos = np.array([cx, cy, cz]) + dirn * np.array([radius, radius, height]) * rr
        # The dome is taller than it is wide, so the crown is the most curved part: smaller cards there
        # stay on the surface instead of standing off it as flat plates.
        size = radius * rng.uniform(0.45, 0.7) * (0.55 + 0.45 * math.sin(ph))
        t1 = np.cross(dirn, [0, 0, 1.0]) if abs(dirn[2]) < 0.95 else np.array([1.0, 0, 0])
        t1 /= np.linalg.norm(t1)
        t2 = np.cross(dirn, t1)
        rot = rng.uniform(0, 2 * math.pi)
        a = t1 * math.cos(rot) + t2 * math.sin(rot)
        b = np.cross(dirn, a)
        pts = [pos - a * size / 2 - b * size / 2, pos + a * size / 2 - b * size / 2, pos + a * size / 2 + b * size / 2, pos - a * size / 2 + b * size / 2]
        q = int(rng.integers(0, 4))
        u0, v0 = (q % 2) * 0.5, 0.5 if q < 2 else 0.0
        uv = [(u0, v0), (u0 + 0.5, v0), (u0 + 0.5, v0 + 0.5), (u0, v0 + 0.5)]
        lns = []
        for p in pts:
            d = (p - np.array([cx, cy, cz])) / np.array([radius, radius, height])
            lns.append(tuple(d / (np.linalg.norm(d) or 1.0)))
        shade = 0.55 + 0.45 * rr * (0.6 + 0.4 * dirn[2])
        mb.poly(pts, mat, normal=dirn, uv=uv, loop_normals=lns, colors=[(shade, shade, shade)] * 4)
