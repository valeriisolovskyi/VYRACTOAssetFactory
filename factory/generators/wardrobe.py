"""Wardrobe: body zones, item coverage (body-hide masks) and item extraction.

A wardrobe item is a GLB with one skinned garment mesh bound to UE-style bone names (the 53-bone
game_engine rig here; MetaHuman bodies use the same names plus extra spine/twist bones). It does
not depend on the body's topology: what an item hides is expressed as *zones* = (bone, band), where
band is the position along the bone (0 = head .. ZONE_BANDS-1 = tail). Any skinned body can compute
the same zones from its own weights and bone positions, so one item manifest works for MakeHuman
and later MetaHuman bodies. The body GLB carries a per-vertex `_ZONE` attribute and the zone table
in its extras; the runtime hides the zones an item lists (one draw call, discard in the shader).
See docs/WARDROBE.md."""
from __future__ import annotations

import numpy as np
import bpy
import bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ZONE_BANDS = 6
# draw/hide order: an item hides body zones AND the same zones on items of a lower layer
SLOT_LAYER = {"hair": 0, "brows": 0, "beard": 0, "feet": 1, "bottom": 2, "top": 3, "outer": 4, "head": 5,
              "eyes": 6, "ears": 6, "neck": 6, "wrist": 6, "bag": 7}
# bones whose skin is folded into a parent zone (fingers -> hand, toes -> foot)
FOLD = {"index": "hand", "middle": "hand", "ring": "hand", "pinky": "hand", "thumb": "hand", "ball": "foot"}


def zone_bone(name: str) -> str:
    for k, v in FOLD.items():
        if name.startswith(k):
            return f"{v}_{name.rsplit('_', 1)[-1]}"
    return name


def zones_for_points(P, W, names, heads, tails):
    """P (n,3) points, W (n,b) weights over `names`; heads/tails dict name -> (3,). Returns
    (ids (n,) int, table list of [bone, band]) with id = index into table."""
    dom = np.argmax(W, axis=1)
    table, index, ids = [], {}, np.zeros(len(P), int)
    for i, (p, b) in enumerate(zip(P, dom)):
        bone = zone_bone(names[b])
        h, t = np.asarray(heads[bone]), np.asarray(tails[bone])
        d = t - h
        tt = float(np.clip((p - h) @ d / max(d @ d, 1e-12), 0.0, 0.999))
        band = int(tt * ZONE_BANDS)
        key = (bone, band)
        if key not in index:
            index[key] = len(table)
            table.append([bone, band])
        ids[i] = index[key]
    return ids, table


def body_zones_B(B):
    """Zones of the MakeHuman base-body vertices (build space)."""
    heads = {n: B.bones[n]["head"] for n in B.names}
    tails = {n: B.bones[n]["tail"] for n in B.names}
    return zones_for_points(B.v, B.W, B.names, heads, tails)


def add_zone_attribute(obj, B, off) -> dict:
    """Per-vertex `_ZONE` (float id) on the body mesh + zone table in obj['vyr_zones']. Zones are
    computed on the MakeHuman base vertices (exactly as item coverage is) and transferred to the
    (decimated) body by nearest base vertex, so body and items always agree."""
    import json
    from mathutils.kdtree import KDTree
    ids, table = body_zones_B(B)
    P = B.v - off
    kd = KDTree(len(P))
    for i, p in enumerate(P):
        kd.insert(Vector(p), i)
    kd.balance()
    me = obj.data
    mw = obj.matrix_world
    z = np.array([ids[kd.find(mw @ v.co)[1]] for v in me.vertices], np.float32)
    at = me.attributes.get("_ZONE") or me.attributes.new("_ZONE", "FLOAT", "POINT")
    at.data.foreach_set("value", z.tolist())
    obj["vyr_zones"] = {"bands": ZONE_BANDS, "table_json": json.dumps(table)}   # [[bone, band], ...] by _ZONE id
    return {"zones": len(table)}


def coverage_hide(B, garments: list, off, threshold=0.92, reach=0.06) -> dict:
    """Zones of the base body that the garment objects cover: a body vertex is covered when a ray
    along its normal hits the garment within `reach`. A zone is hidden when >= threshold of its
    vertices are covered. Returns {bone: [bands]}."""
    from factory import mh
    V, F = [], []
    for o in garments:
        me = o.data
        base = len(V)
        mw = o.matrix_world
        V += [tuple(mw @ v.co) for v in me.vertices]
        F += [[base + i for i in p.vertices] for p in me.polygons]
    tree = BVHTree.FromPolygons([Vector(v) for v in V], F, all_triangles=False)
    bm = mh.basemesh()
    P = B.v - off
    N = np.zeros_like(P)
    for fi in B.body_faces:
        f = bm.faces[fi]
        q = P[f]
        n = np.cross(q[1] - q[0], q[2] - q[0])
        if len(f) == 4:
            n = n + np.cross(q[2] - q[0], q[3] - q[0])
        N[f] += n
    N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
    used = sorted({v for fi in B.body_faces for v in bm.faces[fi]})
    # base-mesh winding: make the normals point out of the body (torso verts vs the spine axis)
    sp = B.bones["spine_02"]["head"] - off
    tor = [v for v in used if abs(P[v, 2] - sp[2]) < 0.1 and abs(P[v, 0]) < 0.1]
    if np.mean([N[v, :2] @ (P[v, :2] - sp[:2]) for v in tor]) < 0:
        N = -N
    ids, table = body_zones_B(B)
    cov = np.zeros(len(table))
    tot = np.zeros(len(table))
    for vi in used:
        hit = tree.ray_cast(Vector(P[vi] + N[vi] * 0.0005), Vector(N[vi]), reach)
        if hit[0] is None:      # garment surface on or just under the skin (tight fit) still covers it
            hit = tree.ray_cast(Vector(P[vi] - N[vi] * 0.0005), Vector(-N[vi]), 0.05)
        if hit[0] is None:
            hit = tree.find_nearest(Vector(P[vi]), 0.004)
        tot[ids[vi]] += 1
        cov[ids[vi]] += hit[0] is not None
    hide = {}
    partial = {f"{b}:{k}": round(float(cov[z] / tot[z]), 2) for z, (b, k) in enumerate(table)
               if tot[z] >= 3 and 0.2 <= cov[z] / tot[z] < threshold}
    print("coverage partial zones:", partial)
    for z, (bone, band) in enumerate(table):
        if tot[z] >= 3 and cov[z] / tot[z] >= threshold:
            hide.setdefault(bone, []).append(band)
    return {b: sorted(v) for b, v in sorted(hide.items())}


def extract_regions(obj, regions: set, name: str):
    """Copy of `obj` keeping only the faces whose region is in `regions` (shell garments)."""
    names = list(obj["regions"])
    keep_ids = {i for i, n in enumerate(names) if n.split("@")[0] in regions}
    new = obj.copy()
    new.data = obj.data.copy()
    new.name = name
    bpy.context.scene.collection.objects.link(new)
    reg = [d.value for d in new.data.attributes["region"].data]
    bm = bmesh.new()
    bm.from_mesh(new.data)
    bm.faces.ensure_lookup_table()
    kill = [f for f in bm.faces if reg[f.index] not in keep_ids]
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.to_mesh(new.data)
    bm.free()
    new.data.update()
    # drop unused material slots (keeps the body atlas only)
    used = {p.material_index for p in new.data.polygons}
    for i in reversed(range(len(new.data.materials))):
        if i not in used and len(new.data.materials) > 1:
            new.data.materials.pop(index=i)
    return new


def skirt(B, spec: dict):
    """Lofted skirt around the hips and both legs (B coordinates, z up). Rings from the waist down;
    each ring is the body's radial envelope at that height (arms excluded) plus ease, never narrower
    than the ring above (A-line), plus `flare` per metre of drop. Weights blend pelvis -> thighs.
    spec: rise (waist above hip joint), length (waist to hem, m), ease, flare, rings, segments.
    Returns V, F, UV (per face corner), W ({bone: w} per vertex)."""
    hip_l, hip_r = B.bones["thigh_l"]["head"], B.bones["thigh_r"]["head"]
    c = (hip_l + hip_r) / 2
    z_top = c[2] + spec.get("rise", 0.07)
    knee_z = (B.bones["calf_l"]["head"][2] + B.bones["calf_r"]["head"][2]) / 2
    if "length_k" in spec:                   # relative: 1 = waist to knee (fits short and tall bodies)
        length = (z_top - knee_z) * spec["length_k"]
    else:
        length = spec.get("length", 0.5)
    nr, na = spec.get("rings", 16), spec.get("segments", 56)
    ease, flare = spec.get("ease", 0.012), spec.get("flare", 0.12)
    legw = B.w("pelvis", "spine_01", "thigh_l", "thigh_r", "calf_l", "calf_r")
    armw = B.w("hand_l", "hand_r", "lowerarm_l", "lowerarm_r", "upperarm_l", "upperarm_r")
    sel = np.nonzero((legw > 0.5) & (armw < 0.05))[0]
    P = B.v[sel]
    ang = np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0])
    rad = np.hypot(P[:, 0] - c[0], P[:, 1] - c[1])
    th = np.linspace(-np.pi, np.pi, na, endpoint=False)
    bins = ((ang + np.pi) / (2 * np.pi) * na).astype(int) % na
    V, W, prev = [], [], None
    sgn_l = np.sign(hip_l[0] - c[0]) or 1.0
    for i in range(nr + 1):
        s = i / nr
        z = z_top - length * s
        band = np.abs(P[:, 2] - z) < 0.015
        env = np.full(na, np.nan)
        for k in range(na):
            m = band & (bins == k)
            if m.any():
                env[k] = rad[m].max()
        if np.isnan(env).all():
            env[:] = prev if prev is not None else 0.15
        ok = ~np.isnan(env)
        idx = np.arange(na)
        env = np.interp(idx, idx[ok], env[ok], period=na)
        for _ in range(3):                                   # circular smoothing
            env = 0.25 * np.roll(env, 1) + 0.5 * env + 0.25 * np.roll(env, -1)
        r = env + ease
        if prev is not None:
            r = np.maximum(r, prev + flare * length / nr)
        prev = r
        for k in range(na):
            x, y = c[0] + r[k] * np.cos(th[k]), c[1] + r[k] * np.sin(th[k])
            V.append(np.array([x, y, z]))
            side = 1.0 / (1.0 + np.exp(-((x - c[0]) * sgn_l) / 0.035))   # 1 = left leg side
            leg = 0.65 * smoothstep_np(0.15, 1.0, s)
            top = 0.35 * (1 - smoothstep_np(0.0, 0.25, s))
            wd = {"pelvis": max(1e-3, 1.0 - leg - top), "thigh_l": leg * side, "thigh_r": leg * (1 - side)}
            if top > 0:
                wd["spine_01"] = top
            W.append({b: w for b, w in wd.items() if w > 1e-3})
    F, UV = [], []
    circ = 2 * np.pi * 0.2
    for i in range(nr):
        for k in range(na):
            k1 = (k + 1) % na
            a, b, cc, d = i * na + k, i * na + k1, (i + 1) * na + k1, (i + 1) * na + k
            F.append([a, d, cc, b])
            u0, u1 = k / na * circ * 2.0, (k + 1) / na * circ * 2.0
            v0, v1 = -i / nr * length * 2.0, -(i + 1) / nr * length * 2.0
            UV.append([(u0, v0), (u0, v1), (u1, v1), (u1, v0)])
    return V, F, UV, W


def smoothstep_np(a, b, x):
    t = min(max((x - a) / (b - a), 0.0), 1.0)
    return t * t * (3 - 2 * t)


def _rot(axis, ang):
    """Rotation matrix about a unit axis (Rodrigues)."""
    a = np.asarray(axis, float) / np.linalg.norm(axis)
    K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + np.sin(ang) * K + (1 - np.cos(ang)) * K @ K


def heel_pose(B, angle_deg: float):
    """Pose for heeled shoes: each foot rotates about its ankle (toes down) by angle, the ball bone
    counter-rotates so the toes stay flat, and the whole body lifts so the toes touch the floor.
    Returns {side: {ankle, ball, R, Rb}, lift}. The runtime applies the same pose (docs/WARDROBE.md)."""
    floor = B.lm["floor"][2] if np.ndim(B.lm["floor"]) else B.lm["floor"]
    out, lifts = {}, []
    for s in ("l", "r"):
        ank = np.asarray(B.bones[f"foot_{s}"]["head"], float)
        ball = np.asarray(B.bones[f"ball_{s}"]["head"], float)
        fwd = ball - ank
        fwd[2] = 0
        fwd /= np.linalg.norm(fwd)
        lat = np.cross(fwd, [0, 0, 1.0])
        a = np.radians(angle_deg)
        R = _rot(lat, a)
        if (R @ fwd)[2] > 0:                      # pick the sign that points the toes down
            R = _rot(lat, -a)
        Rb = R.T                                   # ball: undo the foot rotation (toes flat)
        ball_p = ank + R @ (ball - ank)
        toes = B.v[np.nonzero(B.w(f"ball_{s}") > 0.5)[0]]
        toes_p = ball_p + (toes - ball)            # R then Rb about the posed ball = translation
        lifts.append(floor - toes_p[:, 2].min())
        out[s] = {"ankle": ank, "ball": ball, "R": R, "fwd": fwd}
    out["lift"] = float(max(lifts))
    return out


def stiletto(B, pose: dict, spec: dict):
    """Heel block + stiletto per foot, modelled in the posed (heeled) space and mapped back to the
    rest pose through the foot bone, so it is vertical when the runtime applies `pose`."""
    floor = B.lm["floor"][2] if np.ndim(B.lm["floor"]) else B.lm["floor"]
    lift = pose["lift"]
    V, F, UV, W = [], [], [], []
    seg = spec.get("segments", 10)
    r_top, r_bot = spec.get("r_top", 0.014), spec.get("r_bottom", 0.005)
    for s in ("l", "r"):
        p = pose[s]
        ank, R = p["ankle"], p["R"]
        foot = B.v[np.nonzero(B.w(f"foot_{s}") > 0.5)[0]]
        heel = foot[((foot - ank) @ p["fwd"]) < -0.01]
        posed = ank + (heel - ank) @ R.T
        posed[:, 2] += lift
        hp = posed[np.argmin(posed[:, 2])].copy()
        hp[2] += 0.004                             # start just inside the shoe shell
        hp += p["fwd"] * 0.012                     # under the heel bone, not at its back edge
        top, bot = hp, np.array([hp[0], hp[1], floor])
        base = len(V)
        rings = [(top, r_top), (top + (bot - top) * 0.35, r_top * 0.55), (bot, r_bot)]
        for c, r in rings:
            for k in range(seg):
                t = 2 * np.pi * k / seg
                v = c + r * np.array([np.cos(t), np.sin(t), 0.0])
                v_rest = ank + R.T @ (v - [0, 0, lift] - ank)   # posed -> rest through the foot bone
                V.append(v_rest)
                W.append({f"foot_{s}": 1.0})
        for i in range(len(rings) - 1):
            for k in range(seg):
                k1 = (k + 1) % seg
                a, b = base + i * seg + k, base + i * seg + k1
                F.append([a, a + seg, b + seg, b])
                UV.append([(0.5, 0.5)] * 4)
        F.append([base + (len(rings) - 1) * seg + k for k in range(seg)][::-1])   # cap
        UV.append([(0.5, 0.5)] * seg)
    return V, F, UV, W


def slides(B, spec: dict):
    """Slides / sandals: a sole slab under each foot (outline = foot footprint, rounded) and a wide
    strap over the instep. The sole is `sole` thick; the runtime lifts the body by the same amount
    through vyr_item.pose {angle_deg: 0, lift}. Returns V, F, UV, W in rest (B) coordinates."""
    floor = B.lm["floor"]
    sole = spec.get("sole", 0.016)
    V, F, UV, W = [], [], [], []
    for s in ("l", "r"):
        ank = np.asarray(B.bones[f"foot_{s}"]["head"], float)
        ball = np.asarray(B.bones[f"ball_{s}"]["head"], float)
        fwd = ball - ank
        fwd[2] = 0
        fwd /= np.linalg.norm(fwd)
        lat = np.cross(fwd, [0, 0, 1.0])
        fv = B.v[np.nonzero(B.w(f"foot_{s}", f"ball_{s}") > 0.4)[0]]
        fv = fv[fv[:, 2] < floor + 0.06]
        a = (fv - ank) @ fwd
        u = (fv - ank) @ lat
        # ---- sole outline: per slice along the foot, min/max lateral extent (+margin)
        n = 14
        s0, s1 = a.min() - 0.006, a.max() + 0.01
        ring = []
        for side in (1, -1):
            for k in range(n + 1):
                t = s0 + (s1 - s0) * (k / n if side == 1 else 1 - k / n)
                m = np.abs(a - t) < (s1 - s0) / n
                if m.any():
                    w = (u[m].max() if side == 1 else u[m].min()) + side * 0.006
                    w = w if np.isfinite(w) else 0.0
                else:
                    w = side * 0.02
                ring.append(ank + fwd * t + lat * w)
        ring = np.array(ring)
        ring[:, 2] = 0
        nr = len(ring)
        base = len(V)
        for z in (floor - sole, floor):          # rest pose: the sole sits under the floor, the pose lifts it
            for p in ring:
                V.append(np.array([p[0], p[1], z]))
                W.append({f"foot_{s}": 0.7, f"ball_{s}": 0.3} if (p - ank) @ fwd > (ball - ank) @ fwd else {f"foot_{s}": 1.0})
        for k in range(nr):
            k1 = (k + 1) % nr
            F.append([base + k, base + k1, base + nr + k1, base + nr + k])
            UV.append([(0.1, 0.1)] * 4)
        F.append([base + nr + k for k in range(nr)])
        UV.append([(0.1, 0.1)] * nr)
        F.append([base + k for k in range(nr)][::-1])
        UV.append([(0.1, 0.1)] * nr)
        # ---- strap: arch of the foot cross-section over the instep
        fv2 = B.v[np.nonzero(B.w(f"foot_{s}", f"ball_{s}") > 0.4)[0]]
        a2 = (fv2 - ank) @ fwd
        L = s1 - s0
        cols, rows = 16, 5
        base = len(V)
        for i in range(rows):
            t = s0 + L * (spec.get("strap_from", 0.42) + (spec.get("strap_to", 0.62) - spec.get("strap_from", 0.42)) * i / (rows - 1))
            m = np.abs(a2 - t) < 0.008
            Q = fv2[m] if m.sum() > 8 else fv2[np.argsort(np.abs(a2 - t))[:20]]
            cu = ((Q - ank) @ lat)
            cz = Q[:, 2]
            c_u, c_z = (cu.max() + cu.min()) / 2, floor
            ang = np.arctan2(cz - c_z, cu - c_u)
            rad = np.hypot(cz - c_z, cu - c_u)
            for j in range(cols + 1):
                th = np.pi * j / cols                              # 0 = outer side .. pi = inner side
                sel = np.abs(ang - th) < np.pi / cols
                r = (rad[sel].max() if sel.any() else rad.max()) + spec.get("strap_gap", 0.004)
                p = ank + fwd * t + lat * (c_u + r * np.cos(th))
                p[2] = c_z + max(r * np.sin(th), 0.0)
                V.append(p)
                W.append({f"foot_{s}": 1.0})
        for i in range(rows - 1):
            for j in range(cols):
                a_, b_ = base + i * (cols + 1) + j, base + i * (cols + 1) + j + 1
                F.append([a_, b_, b_ + cols + 1, a_ + cols + 1])
                UV.append([(0.6, 0.6)] * 4)
    return V, F, UV, W


BEARD_STYLES = {   # region boxes relative to the eye centre (m): z below the eyes, |x| limit
    "stubble": {"zone": "full", "len": (0.002, 0.004), "density": 0.6, "underlay": 0.55},
    "short": {"zone": "full", "len": (0.006, 0.011), "density": 2.2, "underlay": 1.0},
    "goatee": {"zone": "goatee", "len": (0.006, 0.012), "density": 1.2, "underlay": 1.0},
    "mustache": {"zone": "mustache", "len": (0.005, 0.009), "density": 0.8, "underlay": 1.0},
}


def beard(B, spec: dict, rng):
    """Facial hair as short cards rooted on the skin of the beard zone (cheeks, jaw, chin, upper
    lip, under the jaw), pointing down along the face. Weights: head (no jaw bone in this rig).
    Returns V, F, UV (strand atlas columns), W."""
    st = {**BEARD_STYLES[spec.get("style", "short")], **spec}
    c = (np.asarray(B.lm["eye_l"]) + np.asarray(B.lm["eye_r"])) / 2
    v, nrm = B.v, B.normals
    dz = v[:, 2] - c[2]
    ax = np.abs(v[:, 0] - c[0])
    front = v[:, 1] < c[1] + 0.045                 # -y is the front of the face
    head = B.w("head", "neck_01") > 0.5
    lips = (ax < 0.03) & (dz < -0.058) & (dz > -0.088) & (v[:, 1] < c[1] - 0.04)
    zone = st["zone"]
    if zone == "mustache":
        m = (ax < 0.034) & (dz < -0.05) & (dz > -0.066)
    elif zone == "goatee":
        m = ((ax < 0.026) & (dz < -0.085) & (dz > -0.13)) | ((ax < 0.034) & (dz < -0.05) & (dz > -0.066))
    else:
        cheek_top = -0.045 - 0.02 * np.clip((ax - 0.03) / 0.04, 0, 1)
        m = (dz < cheek_top) & (dz > -0.15) & (ax < 0.074)
    m &= head & front & ~lips
    idx = np.nonzero(m)[0]
    if len(idx) == 0:
        return [], [], [], [], None
    # underlay: the skin faces of the zone, lifted 0.6 mm (reads as the dense part of the beard)
    from factory import mh
    bm = mh.basemesh()
    mm = np.zeros(len(v), bool)
    mm[idx] = True
    uf = [bm.faces[f] for f in B.body_faces if all(mm[i] for i in bm.faces[f])]
    used = sorted({i for f in uf for i in f})
    remap = {i: k for k, i in enumerate(used)}
    U = (v[used] + nrm[used] / (np.linalg.norm(nrm[used], axis=1, keepdims=True) + 1e-9) * 0.0006, [[remap[i] for i in f] for f in uf])
    n_cards = int(st.get("cards", 900) * st["density"])
    pick = rng.choice(idx, size=min(n_cards, len(idx) * 6), replace=True)
    V, F, UV, W = [], [], [], []
    down = np.array([0, 0, -1.0])
    for i in pick:
        n = nrm[i] / (np.linalg.norm(nrm[i]) + 1e-9)
        # scatter the root on the vertex's neighbourhood
        p = v[i] + rng.normal(0, 0.003, 3)
        p = p - n * ((p - v[i]) @ n) + n * 0.0006
        d = down - n * (down @ n) + rng.normal(0, 0.12, 3)    # along the skin, downwards
        d /= np.linalg.norm(d) + 1e-9
        d = d + n * 0.25                                     # slightly off the skin
        d /= np.linalg.norm(d)
        L = rng.uniform(*st["len"])
        side = np.cross(d, n)
        side /= np.linalg.norm(side) + 1e-9
        w = st.get("width", 0.005)
        b = len(V)
        V += [p - side * w / 2, p + side * w / 2, p + d * L + side * w * 0.25, p + d * L - side * w * 0.25]
        k = rng.integers(0, 16)
        u0, u1 = k / 16, (k + 1) / 16
        F.append([b, b + 1, b + 2, b + 3])
        UV.append([(u0, 0.0), (u1, 0.0), (u1, 0.6), (u0, 0.6)])
        W += [{"head": 1.0}] * 4
    return V, F, UV, W, U
