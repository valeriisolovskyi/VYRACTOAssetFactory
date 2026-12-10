"""Procedural accessories fitted to a MakeHuman body: sunglasses, cap, neck chain, ear studs/hoops.

All designs are original and generic (no brands). Each builder returns a Part: vertices, faces, UVs,
per-vertex bone weights and a small material description. Geometry is fitted to the skin with ray
casts, so the same recipe works on any body/face shape. Coordinates are the body's build space
(metres, Z up, front = -Y)."""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
from mathutils import Vector


@dataclass
class Part:
    name: str
    material: dict
    V: list = field(default_factory=list)
    F: list = field(default_factory=list)
    UV: list = field(default_factory=list)
    W: list = field(default_factory=list)

    def add(self, verts, faces, uvs=None, weights=None):
        base = len(self.V)
        self.V += [np.asarray(v, float) for v in verts]
        self.F += [[i + base for i in f] for f in faces]
        self.UV += uvs if uvs is not None else [[(0.5, 0.5)] * len(f) for f in faces]
        if isinstance(weights, dict) or weights is None:
            self.W += [dict(weights or {"head": 1.0}) for _ in verts]
        else:
            self.W += list(weights)


def _ray(tree, origin, direction, dist=0.5):
    hit = tree.ray_cast(Vector(tuple(map(float, origin))), Vector(tuple(map(float, direction))), dist)
    return None if hit[0] is None else np.array(hit[0])


def sweep_tube(path, radius, sides=6, closed=False, prof_scale=(1.0, 1.0), up_hint=(0, 0, 1)):
    """Tube along a polyline. Returns verts, faces. prof_scale stretches the section (w, h)."""
    path = np.asarray(path, float)
    n = len(path)
    verts, faces = [], []
    up_hint = np.asarray(up_hint, float)
    for i in range(n):
        a = path[(i - 1) % n] if (closed or i > 0) else path[i]
        b = path[(i + 1) % n] if (closed or i < n - 1) else path[i]
        t = b - a
        t /= np.linalg.norm(t) + 1e-12
        s = np.cross(t, up_hint)
        if np.linalg.norm(s) < 1e-6:
            s = np.cross(t, [1, 0, 0])
        s /= np.linalg.norm(s)
        u = np.cross(s, t)
        for k in range(sides):
            ang = 2 * math.pi * (k + 0.5) / sides
            verts.append(path[i] + radius * (math.cos(ang) * s * prof_scale[0] + math.sin(ang) * u * prof_scale[1]))
    segs = n if closed else n - 1
    for i in range(segs):
        i2 = (i + 1) % n
        for k in range(sides):
            k2 = (k + 1) % sides
            faces.append([i * sides + k, i * sides + k2, i2 * sides + k2, i2 * sides + k])
    if not closed:                      # caps
        for ring, rev in ((0, True), (n - 1, False)):
            f = [ring * sides + k for k in range(sides)]
            faces.append(f[::-1] if rev else f)
    return verts, faces


# ------------------------------------------------------------------ sunglasses

def sunglasses(B, skin, spec: dict) -> list[Part]:
    """Two curved lenses + frame rims, bridge and temples. Shape: 'wayfarer' (trapezoid) or 'round'."""
    eye = {"l": B.lm["eye_l"], "r": B.lm["eye_r"]}
    w, h = spec.get("lens_w", 0.05), spec.get("lens_h", 0.036)
    shape = spec.get("shape", "wayfarer")
    zc = eye["l"][2] + spec.get("raise", 0.002)
    # frame plane: just in front of the most forward skin point behind the lenses (brow, cheeks, nose bridge)
    ys = []
    for x in np.linspace(-0.07, 0.07, 15):
        for z in np.linspace(zc - h * 0.5, zc + h * 0.6, 7):
            p = _ray(skin, (x, -0.4, z), (0, 1, 0), 0.6)
            if p is not None and 0.03 < abs(x) < 0.066:     # brow / cheek, not the nose
                ys.append(p[1])
    y0 = min(ys) - spec.get("standoff", 0.005)
    wrap = spec.get("wrap", 1.6)

    def place(x, z):
        return np.array([x, y0 + wrap * x * x, z])

    def outline(cx, side):
        pts = []
        N = 28
        for i in range(N):
            a = 2 * math.pi * i / N
            ux, uz = math.cos(a), math.sin(a)
            if shape == "round":
                r = 1.0
            else:   # soft trapezoid: wider at the top, rounded corners (superellipse)
                ex = spec.get("squareness", 3.0)
                r = (abs(ux) ** ex + abs(uz) ** ex) ** (-1 / ex)
                if uz < 0:
                    r *= 1 - 0.12 * abs(ux) ** 2
            x = cx + side * ux * r * w / 2 * (1 + 0.05 * uz)
            z = zc + uz * r * h / 2
            pts.append(place(x, z))
        return np.array(pts)

    lens = Part("lens", {"kind": "lens", "color": spec.get("lens_color", (0.05, 0.045, 0.04)), "rough": 0.06})
    frame = Part("frame", {"kind": "plastic" if not spec.get("metal") else "metal",
                           "color": spec.get("frame_color", (0.02, 0.02, 0.022)), "rough": spec.get("frame_rough", 0.28)})
    rims = {}
    gap = spec.get("bridge", 0.018)
    for s_name, side in (("l", 1), ("r", -1)):
        cx = side * (gap / 2 + w / 2)
        ol = outline(cx, 1)
        rims[s_name] = ol
        c = place(cx, zc)
        c[1] -= 0.002
        verts = [c] + list(ol)
        faces = [[0, 1 + (i + 1) % len(ol), 1 + i] if side > 0 else [0, 1 + i, 1 + (i + 1) % len(ol)] for i in range(len(ol))]
        lens.add(verts, faces)
        rv, rf = sweep_tube(ol, spec.get("rim", 0.0022), 6, closed=True, prof_scale=(1.0, 1.4 if shape != "round" else 1.0),
                            up_hint=(0, -1, 0))
        frame.add(rv, rf)
    # bridge (between the inner upper corners)
    li = rims["l"][np.argmin(rims["l"][:, 0] + -0.3 * rims["l"][:, 2])]
    ri = rims["r"][np.argmax(rims["r"][:, 0] + 0.3 * rims["r"][:, 2])]
    mid = (li + ri) / 2 + np.array([0, -0.002, 0.003])
    bv, bf = sweep_tube([li, mid, ri], 0.0022, 6)
    frame.add(bv, bf)
    # temples: from the outer upper corner back to the ear, hugging the side of the head
    for s_name, side in (("l", 1), ("r", -1)):
        ol = rims[s_name]
        hinge = ol[np.argmax(side * ol[:, 0] + 0.25 * ol[:, 2])]
        path = [hinge]
        z = hinge[2]
        for y in np.linspace(hinge[1] + 0.012, B.lm["head"][1] + spec.get("temple_back", 0.035), 9):
            p = _ray(skin, (side * 0.3, y, z), (-side, 0, 0), 0.4)
            if p is None:
                continue
            path.append(np.array([p[0] + side * 0.003, y, z]))
            z -= 0.0008
        tip = path[-1] + np.array([-side * 0.004, 0.012, -0.02])        # hooks behind the ear
        path.append(tip)
        tv, tf = sweep_tube(path, 0.0022, 6, prof_scale=(0.6, 1.4))
        frame.add(tv, tf)
    return [lens, frame]


# ------------------------------------------------------------------ cap

def cap(B, skin, spec: dict) -> list[Part]:
    """Six-panel cap: a crown shell offset from the skull + curved brim. spec.backwards flips the brim."""
    top = B.lm["head_top"]
    eye = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    ctr = np.array([0.0, B.lm["head"][1] + 0.005, eye[2] + 0.005])
    off = spec.get("offset", 0.005)
    front_z = eye[2] + spec.get("front_h", 0.035)
    back_z = eye[2] + spec.get("back_h", -0.005)
    nu, nv = spec.get("res", (24, 8))
    verts, uvs, rows = [], [], []
    for j in range(nv + 1):
        el = math.radians(84 * j / nv)           # 0 = rim .. near the top (closed by a fan)
        row = []
        for i in range(nu):
            az = 2 * math.pi * i / nu             # 0 = front
            d = np.array([math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)])
            # rim height follows a tilted plane (higher at the forehead, lower at the back)
            fr = 0.5 + 0.5 * math.cos(az)
            rim_z = back_z * (1 - fr) + front_z * fr
            org = np.array([ctr[0], ctr[1], rim_z])
            dd = d
            p = _ray(skin, org + dd * 0.3, -dd, 0.35)
            if p is None:
                p = org + dd * 0.09
            p = p + dd * (off + spec.get("crown_lift", 0.006) * math.sin(el) ** 1.5 + 0.007 * fr * math.sin(2 * el))
            row.append(len(verts))
            verts.append(p)
            uvs.append((i / nu, j / nv))
        rows.append(row)
    capc = len(verts)
    verts.append(np.array([0.0, ctr[1], max(v[2] for v in verts) + 0.002]))
    faces, fuv = [], []
    for j in range(nv):
        for i in range(nu):
            i2 = (i + 1) % nu
            f = [rows[j][i], rows[j][i2], rows[j + 1][i2], rows[j + 1][i]]
            faces.append(f[::-1])
    for i in range(nu):
        faces.append([rows[nv][(i + 1) % nu], rows[nv][i], capc][::-1])
    crown = Part("cap", {"kind": "fabric", "color": spec.get("color", (0.08, 0.09, 0.11)), "rough": 0.85})
    crown.add(verts, faces)
    # panel seams + button: thin raised tubes from rim to top
    seam = Part("cap_trim", {"kind": "fabric", "color": spec.get("trim_color", spec.get("color", (0.08, 0.09, 0.11))), "rough": 0.8})
    for i in range(0, nu, nu // 6):
        path = [verts[rows[j][i]] * 1.0 for j in range(1, nv + 1)] + [verts[capc]]
        n_out = [(p - ctr) / (np.linalg.norm(p - ctr) + 1e-9) for p in path]
        path = [p + n * 0.0012 for p, n in zip(path, n_out)]
        sv, sf = sweep_tube(path, 0.0012, 4)
        seam.add(sv, sf)
    bv, bf = sweep_tube([verts[capc] + np.array([0, 0, 0.0005]), verts[capc] + np.array([0, 0, 0.004])], 0.006, 10)
    seam.add(bv, bf)
    # brim: half-ellipse from the front rim, curved down at the sides
    brim = Part("brim", {"kind": "fabric", "color": spec.get("brim_color", spec.get("color", (0.08, 0.09, 0.11))), "rough": 0.8})
    back = spec.get("backwards", False)
    span = spec.get("brim_span", 100)                 # degrees of rim it attaches to
    length = spec.get("brim_len", 0.07)
    centre_az = math.pi if back else 0.0
    nb, nr = 20, 5
    bverts, bfaces = [], []
    for i in range(nb + 1):
        az = centre_az + math.radians(span) * (i / nb - 0.5)
        k = int(round(az / (2 * math.pi) * nu)) % nu
        # interpolate the rim point at this azimuth
        f = az / (2 * math.pi) * nu
        k0 = int(math.floor(f)) % nu
        t = f - math.floor(f)
        rp = verts[rows[0][k0]] * (1 - t) + verts[rows[0][(k0 + 1) % nu]] * t
        out = np.array([math.sin(az), -math.cos(az), 0.0])
        fall = 1 - (2 * (i / nb) - 1) ** 2               # 1 in the middle, 0 at the ends
        for r in range(nr + 1):
            s = r / nr
            L = length * fall ** 0.6 * s
            p = rp + out * L
            p[2] += -0.012 * s * s - 0.01 * (1 - fall) * s - (0.0 if not back else 0.0)
            p[2] -= 0.006 * (1 - fall) * s
            bverts.append(p)
    for i in range(nb):
        for r in range(nr):
            a = i * (nr + 1) + r
            b = (i + 1) * (nr + 1) + r
            bfaces.append([a, b, b + 1, a + 1] if not back else [a, a + 1, b + 1, b])
    # thickness: duplicate shell 2.5 mm below, reversed
    top_n = len(bverts)
    bverts += [p + np.array([0, 0, -0.0025]) for p in bverts]
    bfaces += [[i + top_n for i in f[::-1]] for f in bfaces[: nb * nr]]
    for i in range(nb):                              # outer edge strip
        a, b = i * (nr + 1) + nr, (i + 1) * (nr + 1) + nr
        bfaces.append([a, a + top_n, b + top_n, b] if not back else [a, b, b + top_n, a + top_n])
    brim.add(bverts, bfaces)
    return [crown, seam, brim]


def cap_rim(B, spec):
    """Rim height function z(x, y) of the cap (tilted: forehead high, back low)."""
    eye = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    cy = B.lm["head"][1] + 0.005
    front_z = eye[2] + spec.get("front_h", 0.035)
    back_z = eye[2] + spec.get("back_h", -0.005)

    def z_of(p):
        az = np.arctan2(p[..., 0], -(p[..., 1] - cy))
        fr = 0.5 + 0.5 * np.cos(az)
        return back_z * (1 - fr) + front_z * fr
    return z_of


# ------------------------------------------------------------------ neck chain

def chain(B, skin, spec: dict) -> list[Part]:
    """Curb-style chain of alternating torus links resting around the neck base and on the chest."""
    nb = B.lm["neck_base"]
    drop = spec.get("drop", 0.07)               # how far down the chest the front hangs
    clear = spec.get("clear", 0.014)            # clearance over skin (shirt collar)
    pts = []
    N = 72
    for i in range(N):
        az = 2 * math.pi * i / N                 # 0 = front
        d = np.array([math.sin(az), -math.cos(az), 0.0])
        fr = 0.5 + 0.5 * math.cos(az)
        z = nb[2] + 0.02 - drop * fr ** 2.2
        org = np.array([0.0, nb[1] + 0.012, z])
        p = _ray(skin, org + d * 0.3, -d, 0.3)
        if p is None:
            continue
        pts.append(p + d * (clear * (0.35 + 0.65 * fr)) + np.array([0, 0, 0.0]))
    pts = np.array(pts)
    # resample to equal spacing (link pitch)
    seg = np.linalg.norm(np.roll(pts, -1, 0) - pts, axis=1)
    L = seg.sum()
    pitch = spec.get("link", 0.009)
    n_links = int(L / pitch)
    cum = np.concatenate([[0], np.cumsum(seg)])
    P = np.concatenate([pts, pts[:1]])
    part = Part("chain", {"kind": "metal", "color": spec.get("color", (0.95, 0.74, 0.36)), "rough": spec.get("rough", 0.22)})
    rl, rw = pitch * 0.62, spec.get("wire", 0.0013)
    for k in range(n_links):
        s = k * L / n_links
        j = np.searchsorted(cum, s) - 1
        t = (s - cum[j]) / max(seg[j % len(seg)], 1e-9)
        c = P[j] * (1 - t) + P[j + 1] * t
        tan = P[j + 1] - P[j]
        tan /= np.linalg.norm(tan) + 1e-9
        nrm = np.array([c[0], c[1] - nb[1], 0.0])
        nrm /= np.linalg.norm(nrm) + 1e-9
        side = np.cross(tan, nrm)
        ax = side if k % 2 == 0 else nrm                 # alternate link planes
        ax = ax * 0.75 + (nrm if k % 2 == 0 else side) * 0.25   # curb twist
        ax /= np.linalg.norm(ax)
        bvec = np.cross(ax, tan)
        verts, faces = [], []
        nu_, nv_ = spec.get("link_res", (6, 3))
        for a in range(nu_):
            th = 2 * math.pi * a / nu_
            ring_c = c + tan * math.cos(th) * rl * 0.62 + bvec * math.sin(th) * rl * 0.38
            rd = tan * math.cos(th) + bvec * math.sin(th)
            for b in range(nv_):
                ph = 2 * math.pi * b / nv_
                verts.append(ring_c + rw * (math.cos(ph) * rd + math.sin(ph) * ax))
        for a in range(nu_):
            for b in range(nv_):
                a2, b2 = (a + 1) % nu_, (b + 1) % nv_
                faces.append([a * nv_ + b, a2 * nv_ + b, a2 * nv_ + b2, a * nv_ + b2])
        fr = 0.5 + 0.5 * (-nrm[1])
        wts = {"spine_03": 0.6 + 0.3 * fr, "neck_01": 0.4 - 0.3 * fr}
        part.add(verts, faces, weights=wts)
    if spec.get("pendant"):
        front = pts[np.argmin(pts[:, 1] * 0 + pts[:, 2])]
        pv, pf = sweep_tube([front + np.array([0, -0.003, -0.004]), front + np.array([0, -0.004, -0.03])], 0.0065, 4,
                            prof_scale=(1.0, 0.35), up_hint=(0, -1, 0))
        part.add(pv, pf, weights={"spine_03": 1.0})
    return [part]


# ------------------------------------------------------------------ earrings

def earrings(B, skin, spec: dict) -> list[Part]:
    """Small hoops (or studs) at the ear lobes, found by probing the side of the head."""
    eye = B.lm["eye_l"]
    part = Part("earrings", {"kind": "metal", "color": spec.get("color", (0.95, 0.74, 0.36)), "rough": 0.2})
    for side in (1, -1):
        best = None
        for z in np.linspace(eye[2] - 0.065, eye[2] - 0.02, 16):
            for y in np.linspace(B.lm["head"][1] - 0.03, B.lm["head"][1] + 0.03, 13):
                p = _ray(skin, (side * 0.3, y, z), (-side, 0, 0), 0.3)
                if p is not None and abs(p[0]) > 0.072 and (best is None or p[2] < best[2]):
                    best = p
        if best is None:
            continue
        lobe = best + np.array([-side * 0.002, 0.0, 0.004])
        r = spec.get("hoop_r", 0.008)
        if spec.get("style", "hoop") == "hoop":
            path = [lobe + np.array([side * 0.0015, r * math.sin(a), -r + r * math.cos(a)]) for a in np.linspace(0, 2 * math.pi, 17)[:-1]]
            v, f = sweep_tube(path, 0.0009, 5, closed=True, up_hint=(1, 0, 0))
        else:
            v, f = sweep_tube([lobe + np.array([side * 0.0005, 0, 0]), lobe + np.array([side * 0.0025, 0, 0])], 0.0022, 8,
                              up_hint=(0, 0, 1))
        part.add(v, f)
    return [part]


BUILDERS = {"sunglasses": sunglasses, "cap": cap, "chain": chain, "earrings": earrings}


# ------------------------------------------------------------------ afro / big natural curls

def afro(B, skin, spec: dict) -> list[Part]:
    """Rounded curly hair volume over the scalp: a closed shell grown out from the skull along rays,
    with a bumpy (coil-cluster) surface so the silhouette reads as curls rather than a helmet."""
    eye = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    ctr = np.array([0.0, B.lm["head"][1] + spec.get("back_shift", 0.012), eye[2] + 0.025])
    front_z = eye[2] + spec.get("front_h", 0.055)     # hairline height at the forehead
    back_z = eye[2] + spec.get("back_h", -0.075)      # at the nape
    side_z = eye[2] + spec.get("side_h", 0.005)       # in front of the ears
    vol_top, vol_side, vol_back = spec.get("top", 0.06), spec.get("side", 0.045), spec.get("back", 0.05)
    rng = np.random.default_rng(spec.get("seed", 11))
    waves = [(rng.normal(size=3), rng.uniform(0, 6.3), f) for f in rng.uniform(140, 260, 26)]
    big = [(rng.normal(size=3), rng.uniform(0, 6.3), f) for f in rng.uniform(35, 60, 6)]
    nu, nv = spec.get("res", (48, 20))
    verts, rows = [], []
    rim_pts, rim_el = [], []
    for i in range(nu):                                   # hairline ring first
        az = 2 * math.pi * i / nu
        c, s_ = math.cos(az), math.sin(az)
        rim = front_z * max(c, 0) ** 1.5 + back_z * max(-c, 0) ** 1.2 + side_z * (1 - abs(c))
        d = np.array([s_, -c, 0.0])
        org = np.array([ctr[0], ctr[1], rim])
        p = _ray(skin, org, d, 0.2)
        p = org + d * 0.09 if p is None else p
        rim_pts.append(p)
        v = p - ctr
        rim_el.append(math.asin(max(-1.0, min(1.0, v[2] / (np.linalg.norm(v) + 1e-9)))))
    for j in range(nv + 1):
        row = []
        for i in range(nu):
            az = 2 * math.pi * i / nu
            c, s_ = math.cos(az), math.sin(az)
            el = rim_el[i] + (math.radians(86) - rim_el[i]) * j / nv
            d = np.array([s_ * math.cos(el), -c * math.cos(el), math.sin(el)])
            if j == 0:
                p = rim_pts[i]
            else:                                     # from inside the skull outwards: never hits the shoulders
                p = _ray(skin, ctr, d, 0.2)
                p = ctr + d * 0.09 if p is None else p
            up = max(math.sin(el), 0.0)
            vol = vol_top * up ** 0.8 + (vol_side * abs(s_) + vol_back * max(-c, 0) + 0.25 * vol_side * max(c, 0)) * (1 - up)
            vol *= 1 - spec.get("front_thin", 0.5) * max(c, 0) * (1 - up)
            fade = min(1.0, j / spec.get("fade_rows", 9.0)) ** 1.4      # grows out gradually from the hairline
            pn = d / (np.linalg.norm(d) + 1e-9)
            q = p + pn * (0.003 + vol * fade)
            bump = sum(math.sin(float(q @ k) * f + ph) for k, ph, f in waves) / math.sqrt(len(waves))
            lump = sum(math.sin(float(q @ k) * f + ph) for k, ph, f in big) / math.sqrt(len(big))
            q = q + pn * (spec.get("curl", 0.0045) * max(bump, -0.8) + 0.008 * lump) * fade
            row.append(len(verts))
            verts.append(q)
        rows.append(row)
    top = len(verts)
    verts.append(np.mean([verts[k] for k in rows[nv]], 0) + np.array([0, 0, 0.004]))
    faces = []
    for j in range(nv):
        for i in range(nu):
            i2 = (i + 1) % nu
            faces.append([rows[j][i], rows[j + 1][i], rows[j + 1][i2], rows[j][i2]])
    for i in range(nu):
        faces.append([rows[nv][i], top, rows[nv][(i + 1) % nu]])
    tile = spec.get("tile", 9.0)
    uvs = []
    for f in faces:
        q = []
        for k in f:
            if k == top:
                q.append((0.5 * tile, tile * 0.5))
            else:
                j, i = divmod(k, nu)
                q.append((i / nu * tile * 2, j / nv * tile * 0.6))
        # unwrap the seam at i = nu-1 -> 0
        us = [a for a, _ in q]
        if max(us) - min(us) > tile:
            q = [(a + 2 * tile if a < tile else a, b) for a, b in q]
        uvs.append(q)
    part = Part("afro", {"kind": "hair", "color": spec.get("color", (0.05, 0.035, 0.03)), "rough": 0.8})
    part.add(verts, faces, uvs)
    return [part]


BUILDERS["afro"] = afro


def curl_textures(out_dir, color, n=512, seed=5):
    """Tiling texture of tight coils (base colour + normal map) for curly hair volumes."""
    from pathlib import Path
    from PIL import Image
    rng = np.random.default_rng(seed)
    h = np.zeros((n, n), np.float32)
    shade = np.zeros((n, n), np.float32)
    for _ in range(2600):
        cx, cy = rng.uniform(0, n, 2)
        r = rng.uniform(2.5, 5.5)
        turns = rng.uniform(1.2, 2.5)
        a0 = rng.uniform(0, 6.3)
        drift = rng.normal(0, 1, 2) * 1.2
        br = rng.uniform(0.6, 1.3)
        for t in np.linspace(0, 1, int(60 * turns)):
            a = a0 + t * turns * 2 * np.pi
            x = cx + r * np.cos(a) + drift[0] * t * 6
            y = cy + r * np.sin(a) + drift[1] * t * 6
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    w = 1.0 - 0.35 * (abs(dx) + abs(dy))
                    xi, yi = int(x + dx) % n, int(y + dy) % n
                    if w > h[yi, xi]:
                        h[yi, xi] = w
                        shade[yi, xi] = br * (0.75 + 0.25 * np.sin(a))
    col = np.array(color, np.float32)
    v = np.where(h > 0, 0.55 + 0.45 * shade * h, 0.35)
    rgb = np.clip(col[None, None, :] * v[..., None] * 1.6, 0, 1)
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
    nrm = np.dstack([-gx * 2.5, gy * 2.5, np.ones_like(h)])
    nrm /= np.linalg.norm(nrm, axis=2, keepdims=True)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    pb, pn = out_dir / "curl_base.png", out_dir / "curl_normal.png"
    Image.fromarray((rgb * 255).astype(np.uint8)).save(pb)
    Image.fromarray(((nrm * 0.5 + 0.5) * 255).astype(np.uint8)).save(pn)
    return {"base": pb, "normal": pn}


# ------------------------------------------------------------------ watch / belt bag (wardrobe accessories)

def _box(c, ex, ey, ez, R=None):
    """Axis box (half extents) around c, optionally rotated by R (3x3). Returns verts, quads."""
    s = np.array([[x, y, z] for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)], float) * [ex, ey, ez]
    if R is not None:
        s = s @ np.asarray(R).T
    v = list(np.asarray(c) + s)
    f = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
    return v, f


def watch(B, skin, spec: dict) -> list[Part]:
    """Band around the left wrist (found from the skin envelope around the forearm axis) + a round
    case on the top of the wrist. Weighted to the forearm."""
    side = spec.get("side", "l")
    h = np.asarray(B.bones[f"hand_{side}"]["head"], float)
    e = np.asarray(B.bones[f"lowerarm_{side}"]["head"], float)
    ax = (h - e) / np.linalg.norm(h - e)
    c0 = h - ax * spec.get("from_wrist", 0.03)
    up = np.array([0, 0, 1.0]) - ax * ax[2]
    up /= np.linalg.norm(up)
    sd = np.cross(ax, up)
    arm = B.v[np.nonzero(B.w(f"lowerarm_{side}", f"hand_{side}") > 0.3)[0]]
    near = arm[np.abs((arm - c0) @ ax) < 0.008]
    rel = near - c0
    pts = []
    for a in np.linspace(0, 2 * math.pi, 25)[:-1]:
        d = up * math.cos(a) + sd * math.sin(a)
        proj = rel @ d
        r = (proj.max() if len(proj) else 0.025) + spec.get("gap", 0.003)
        pts.append(c0 + d * r)
    band = Part("watch_band", {"kind": "plastic", "color": spec.get("band_color", (0.08, 0.08, 0.09)), "rough": 0.6})
    v, f = sweep_tube(pts, 0.0035, 6, closed=True, prof_scale=(1.0, 3.2), up_hint=tuple(ax))
    band.add(v, f, weights={f"lowerarm_{side}": 1.0})
    case = Part("watch_case", {"kind": "metal", "color": spec.get("case_color", (0.8, 0.8, 0.82)), "rough": 0.25})
    top = pts[0] + up * 0.004
    ring = [top + (sd * math.cos(a) + ax * math.sin(a)) * spec.get("case_r", 0.017) for a in np.linspace(0, 2 * math.pi, 21)[:-1]]
    v, f = sweep_tube(ring, 0.003, 6, closed=True, up_hint=tuple(up))
    case.add(v, f, weights={f"lowerarm_{side}": 1.0})
    face = Part("watch_face", {"kind": "lens", "color": spec.get("face_color", (0.05, 0.06, 0.08)), "rough": 0.1})
    face.add([top + up * 0.001] + [p + up * 0.001 for p in ring], [[0, i + 1, (i + 1) % len(ring) + 1] for i in range(len(ring))],
             weights={f"lowerarm_{side}": 1.0})
    return [band, case, face]


def belt_bag(B, skin, spec: dict) -> list[Part]:
    """Belt bag: a strap ring around the waist (skin envelope + ease) and a rounded pouch worn on
    the front, slightly to one side. Weighted to pelvis / spine_01."""
    hl, hr = np.asarray(B.bones["thigh_l"]["head"], float), np.asarray(B.bones["thigh_r"]["head"], float)
    c = (hl + hr) / 2
    z = c[2] + spec.get("height", 0.09)
    torso = B.v[np.nonzero((B.w("pelvis", "spine_01", "spine_02") > 0.5) & (np.abs(B.v[:, 2] - z) < 0.012))[0]]
    pts = []
    for a in np.linspace(-math.pi, math.pi, 33)[:-1]:
        d = np.array([math.cos(a), math.sin(a), 0.0])
        proj = (torso - [c[0], c[1], z]) @ d
        r = (proj.max() if len(proj) else 0.15) + spec.get("ease", 0.012)
        pts.append(np.array([c[0], c[1], z]) + d * r)
    W = {"pelvis": 0.6, "spine_01": 0.4}
    strap = Part("bag_strap", {"kind": "fabric", "color": spec.get("strap_color", (0.1, 0.1, 0.1)), "rough": 0.8})
    v, f = sweep_tube(pts, 0.002, 4, closed=True, prof_scale=(1.0, 6.0), up_hint=(0, 0, 1))
    strap.add(v, f, weights=W)
    front = min(pts, key=lambda p: p[1])                    # -y is the front
    off = spec.get("offset_x", 0.05)
    p = min(pts, key=lambda q: np.hypot(q[0] - (front[0] + off), q[1] - front[1]))
    pouch = Part("bag", {"kind": "fabric", "color": spec.get("color", (0.86, 0.86, 0.84)), "rough": 0.7})
    v, f = _box(p + np.array([0, -0.03, 0]), spec.get("w", 0.11), 0.028, spec.get("h", 0.05))
    pouch.add(v, f, weights=W)
    return [strap, pouch]


BUILDERS["watch"] = watch
BUILDERS["belt_bag"] = belt_bag
