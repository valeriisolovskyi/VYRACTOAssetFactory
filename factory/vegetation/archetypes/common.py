"""Geometry helpers shared by the vegetation archetypes (pure numpy + MeshBuilder)."""
from __future__ import annotations

import math

import numpy as np

UP = np.array([0.0, 0.0, 1.0])


def unit(v):
    v = np.asarray(v, float)
    n = np.linalg.norm(v)
    return v / n if n > 1e-12 else v


def any_perp(t):
    ref = np.array([1.0, 0.0, 0.0]) if abs(t[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    return unit(np.cross(t, ref))


def transport_frames(pts):
    """Parallel-transport frames along a polyline: (tangents, normals, binormals)."""
    pts = np.asarray(pts, float)
    t = np.gradient(pts, axis=0) if len(pts) > 1 else np.array([UP])
    t /= np.linalg.norm(t, axis=1, keepdims=True) + 1e-12
    n = any_perp(t[0])
    ns = [n]
    for i in range(1, len(pts)):
        b = np.cross(t[i - 1], t[i])
        if np.linalg.norm(b) > 1e-8:
            b = unit(b)
            ang = math.acos(float(np.clip(np.dot(t[i - 1], t[i]), -1, 1)))
            n = n * math.cos(ang) + np.cross(b, n) * math.sin(ang) + b * np.dot(b, n) * (1 - math.cos(ang))
        n = unit(n - t[i] * np.dot(n, t[i]))
        ns.append(n)
    ns = np.asarray(ns)
    return t, ns, np.cross(t, ns)


def ao_ellipsoid(p, centre, radii, floor=0.35, up_bias=0.28):
    """Cheap baked occlusion inside a crown: dark core and underside, bright sunlit shell."""
    d = np.linalg.norm((np.asarray(p) - centre) / radii)
    up = np.clip(((p[2] - centre[2]) / radii[2] + 1) / 2, 0, 1)
    ao = floor + (1 - floor) * np.clip(d, 0, 1) ** 1.6
    return float(np.clip(ao * (1 - up_bias + up_bias * up), floor, 1.0))


def tube(mb, pts, radii, mat, sides, tile=(0.5, 1.0), ao=None, lobes=None, u0=0.0, cap_end=False):
    """Generalised cylinder along a polyline with world-scaled UVs (U around, V along).
    lobes = (amplitude, count, phase) gives an irregular, fluted cross-section (olive, old trunks)."""
    pts = np.asarray(pts, float)
    if len(pts) < 2:
        return
    t, n, b = transport_frames(pts)
    angs = np.linspace(0, 2 * math.pi, sides, endpoint=False)
    circ = 2 * math.pi * float(np.max(radii))
    u_rep = max(1, round(circ / tile[0]))
    rings, norms, vs = [], [], []
    v = 0.0
    for i, p in enumerate(pts):
        if i:
            v += float(np.linalg.norm(pts[i] - pts[i - 1]))
        dirs = [n[i] * math.cos(a) + b[i] * math.sin(a) for a in angs]
        r = radii[i]
        if lobes is not None:
            amp, cnt, ph = lobes
            fade = amp[i] if hasattr(amp, "__len__") else amp
            rr = [r * (1 + fade * math.sin(cnt * a + ph + v * 0.9)) for a in angs]
        else:
            rr = [r] * sides
        rings.append([p + d * q for d, q in zip(dirs, rr)])
        norms.append(dirs)
        vs.append(v / tile[1])
    for i in range(len(pts) - 1):
        for k in range(sides):
            k1 = (k + 1) % sides
            quad = [rings[i][k], rings[i][k1], rings[i + 1][k1], rings[i + 1][k]]
            uv = [(u0 + k / sides * u_rep, vs[i]), (u0 + (k + 1) / sides * u_rep, vs[i]),
                  (u0 + (k + 1) / sides * u_rep, vs[i + 1]), (u0 + k / sides * u_rep, vs[i + 1])]
            cols = None
            if ao is not None:
                cols = [(g, g, g) for g in (ao(q) for q in quad)]
            mb.poly(quad, mat, uv=uv, smooth=True,
                    loop_normals=[tuple(norms[i][k]), tuple(norms[i][k1]), tuple(norms[i + 1][k1]), tuple(norms[i + 1][k])],
                    normal=norms[i][k] + norms[i][k1], colors=cols)
    if cap_end:
        last = rings[-1]
        c = pts[-1]
        for k in range(sides):
            mb.poly([c, last[k], last[(k + 1) % sides]], mat, uv=[(0.5, 0.5), (0.5, 0.6), (0.6, 0.6)], normal=t[-1])


TWO_SIDED = {"duplicate": True}  # set per LOD by build.py: emit back faces explicitly


def _emit(mb, q, mat, uv, ln, face_n, cols):
    """One foliage quad. With duplicated two-siding, the back copy keeps the *outward* bent
    normals: three.js flips normals of double-sided back faces (lighting them from inside the
    crown, grey-blue), so foliage ships single-sided front + back geometry instead."""
    mb.poly(q, mat, uv=uv, loop_normals=ln, normal=face_n, colors=cols)
    if TWO_SIDED["duplicate"]:
        mb.poly(q, mat, uv=uv, loop_normals=ln, normal=-np.asarray(face_n), colors=cols)


def card(mb, origin, axis, side, size, sprite, normal_dir, mat="foliage", fold_deg=0.0, bend=0.7,
         centre=None, radii=None, color=(1, 1, 1), ao=None, aspect=1.0, base_offset=0.08):
    """Alpha-tested foliage card. The sprite's stem (bottom centre) sits at `origin`; the card grows
    along `axis`. With fold_deg > 0 the card is two quads folded along its spine (V shape), which
    removes the paper-flat look from close up. Normals are bent toward the crown's outward
    direction (bend) so the canopy shades as a volume instead of as individual planes."""
    axis, side = unit(axis), unit(side)
    h = size
    w = size * aspect
    o = np.asarray(origin, float) - axis * h * base_offset
    u0, v0, u1, v1 = sprite["uv"]
    face_n = unit(np.cross(side, axis))
    if np.dot(face_n, normal_dir) < 0:
        face_n = -face_n
    def bent(p):
        if centre is None:
            return tuple(face_n)
        out = unit((np.asarray(p) - centre) / radii)
        return tuple(unit(out * bend + face_n * (1 - bend)))
    def col(p):
        g = ao(p) if ao else 1.0
        return tuple(float(np.clip(c * g, 0, 1)) for c in color)
    if fold_deg <= 0:
        a, b_ = o - side * w / 2, o + side * w / 2
        c, e = b_ + axis * h, a + axis * h
        q = [a, b_, c, e]
        _emit(mb, q, mat, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)], [bent(p) for p in q], face_n, [col(p) for p in q])
        return 1
    f = math.radians(fold_deg)
    lift = face_n * math.sin(f) * w / 2
    half = side * math.cos(f) * w / 2
    um = (u0 + u1) / 2
    a, m0, b_ = o - half + lift, o, o + half + lift
    e, m1, c = a + axis * h, m0 + axis * h, b_ + axis * h
    for q, uv in (([a, m0, m1, e], [(u0, v0), (um, v0), (um, v1), (u0, v1)]),
                  ([m0, b_, c, m1], [(um, v0), (u1, v0), (u1, v1), (um, v1)])):
        _emit(mb, q, mat, uv, [bent(p) for p in q], face_n, [col(p) for p in q])
    return 2


def ribbon(mb, pts, widths, sides_dir, sprite, mat="foliage", normals=None, color=(1, 1, 1), ao=None, u_range=(0.0, 1.0),
           fold_deg=0.0):
    """Strip along a polyline (grass blades, strap leaves, palm fronds). UV: U across the sprite cell,
    V along. sides_dir[i] = unit vector across the strip at point i. fold_deg > 0 adds a keel."""
    pts = np.asarray(pts, float)
    u0, v0, u1, v1 = sprite["uv"]
    ua, ub = u0 + (u1 - u0) * u_range[0], u0 + (u1 - u0) * u_range[1]
    um = (ua + ub) / 2
    L = len(pts)
    tris = 0
    for i in range(L - 1):
        va = v0 + (v1 - v0) * i / (L - 1)
        vb = v0 + (v1 - v0) * (i + 1) / (L - 1)
        def edge(j, s):
            p = pts[j] + sides_dir[j] * widths[j] / 2 * s * math.cos(math.radians(fold_deg))
            if fold_deg and normals is not None:
                p = p + normals[j] * widths[j] / 2 * math.sin(math.radians(fold_deg))
            return p
        def c(p, j):
            g = ao(p) if ao else 1.0
            return tuple(float(np.clip(x * g, 0, 1)) for x in color)
        nrm = [tuple(normals[i]) if normals is not None else None, tuple(normals[i + 1]) if normals is not None else None]
        if fold_deg:
            quads = [([edge(i, -1), pts[i], pts[i + 1], edge(i + 1, -1)], [(ua, va), (um, va), (um, vb), (ua, vb)]),
                     ([pts[i], edge(i, 1), edge(i + 1, 1), pts[i + 1]], [(um, va), (ub, va), (ub, vb), (um, vb)])]
        else:
            quads = [([edge(i, -1), edge(i, 1), edge(i + 1, 1), edge(i + 1, -1)], [(ua, va), (ub, va), (ub, vb), (ua, vb)])]
        for q, uv in quads:
            ln = [nrm[0], nrm[0], nrm[1], nrm[1]] if normals is not None else None
            fn = normals[i] if normals is not None else np.cross(q[1] - q[0], q[3] - q[0])
            if ln is None:
                ln = [tuple(unit(fn))] * 4
            _emit(mb, q, mat, uv, ln, fn, [c(p, i) for p in q])
            tris += 4 if TWO_SIDED["duplicate"] else 2
    return tris


def pick_sprite(sprites, rng):
    return sprites[int(rng.integers(len(sprites)))]
