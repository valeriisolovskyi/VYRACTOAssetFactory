"""Casual street NPC (man / woman) built from the CC0 MakeHuman base mesh.

Pipeline (all in this file + human_tex.py + human_anim.py):
  1. shape the base mesh with macro targets (gender, age, muscle, weight, height, ethnicity mix)
     and detail targets (face/body variation) -> an original person per recipe;
  2. garments as shells of the body itself: each garment claims body faces (by bone weights and
     anatomical landmarks), the claimed body faces are removed, the copy is smoothed (no toes,
     navel...), pushed out by the cloth thickness and stitched back to the body with a hem lip.
     Shells inherit UVs and skin weights, so the whole character is ONE mesh, ONE material and ONE
     texture set in the MakeHuman UV layout (skin + cloth + hair + eyes baked together);
  3. 53-bone game_engine skeleton (UE-style names) from the MakeHuman joint cubes;
  4. textures painted in UV space from 3D position maps (human_tex.py);
  5. procedural walk/idle clips (human_anim.py), LODs by decimation with face/hand protection.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

from factory import mh

BONE_ORDER = None  # filled lazily from the rig definition


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


# ------------------------------------------------------------------ body analysis

@dataclass
class Body:
    v: np.ndarray                 # all base-mesh vertices, shaped (Blender space, metres)
    bones: dict                   # bone layout
    names: list                   # bone names (column order of W)
    W: np.ndarray                 # (V, B) skin weights
    body_faces: np.ndarray        # face indices (into base mesh faces) of the skin
    eye_faces: np.ndarray
    normals: np.ndarray           # vertex normals of the skin
    lm: dict = field(default_factory=dict)  # landmarks

    def w(self, *bones) -> np.ndarray:
        return sum(self.W[:, self.names.index(b)] for b in bones)

    def t(self, bone) -> np.ndarray:
        """Projection parameter of every vertex along a bone (0 head, 1 tail)."""
        h, tl = self.bones[bone]["head"], self.bones[bone]["tail"]
        d = tl - h
        return (self.v - h) @ d / (d @ d)


def vertex_normals(v, faces) -> np.ndarray:
    n = np.zeros_like(v)
    for f in faces:
        p = v[f]
        fn = np.cross(p[1] - p[0], p[2] - p[0])
        if len(f) == 4:
            fn = fn + np.cross(p[2] - p[0], p[3] - p[0])
        n[f] += fn
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    return n / np.maximum(ln, 1e-12)


def analyse(macro: dict, details: dict) -> Body:
    bm = mh.basemesh()
    v = mh.shaped_vertices(macro, details)
    bones = mh.bone_layout(v)
    names = list(bones.keys())
    W = np.zeros((len(v), len(names)), np.float32)
    for b, lst in mh.rig_weights().items():
        if b in names and lst:
            a = np.array(lst)
            W[a[:, 0].astype(int), names.index(b)] = a[:, 1]
    s = W.sum(1, keepdims=True)
    W = np.where(s > 0, W / np.maximum(s, 1e-9), 0)
    body_faces = bm.faces_in("body")
    eye_faces = bm.faces_in("helper-l-eye", "helper-r-eye")
    n = vertex_normals(v, [bm.faces[i] for i in body_faces])
    B = Body(v, bones, names, W, body_faces, eye_faces, n)
    j = mh.joint_positions(v)
    B.lm = {
        "neck_base": bones["neck_01"]["head"], "head": bones["head"]["head"], "pelvis": bones["pelvis"]["head"],
        "hip_l": bones["thigh_l"]["head"], "knee_l": bones["calf_l"]["head"], "ankle_l": bones["foot_l"]["head"],
        "eye_l": j["joint-l-eye"], "eye_r": j["joint-r-eye"], "head_top": j["joint-head-2"],
        "floor": v[bm.group_vertices("body")][:, 2].min(),
    }
    return B


# ------------------------------------------------------------------ garment regions

def region_masks(B: Body, outfit: dict) -> dict[str, np.ndarray]:
    """Per-vertex membership (float 0..1) for every garment in the outfit."""
    v, lm = B.v, B.lm
    x, y, z = v[:, 0], v[:, 1], v[:, 2]
    out = {}
    hip_z = lm["hip_l"][2]
    neck = lm["neck_base"]

    top = outfit.get("top")
    if top:
        torso = B.w("spine_01", "spine_02", "spine_03", "clavicle_l", "clavicle_r", "pelvis")
        sl = top.get("sleeve", 0.45)  # 0..1 upper arm, 1..2 lower arm
        arms = np.zeros(len(v))
        for s in ("l", "r"):
            tu, tl = B.t(f"upperarm_{s}"), B.t(f"lowerarm_{s}")
            wu, wl = B.w(f"upperarm_{s}"), B.w(f"lowerarm_{s}")
            arm_pos = np.where(wl > wu, 1.0 + tl, tu)
            arms += (wu + wl) * (arm_pos < sl)
        m = torso + arms + B.w("neck_01") * 0.0
        # neckline: crew (depth ~0.01) or scoop (front deeper)
        front = smoothstep(0.0, 0.06, -(y - neck[1]))
        depth = top.get("neck_depth", 0.015) * front + top.get("neck_back", 0.0) * (1 - front)
        width = top.get("neck_width", 0.0)
        side = smoothstep(0.03, 0.03 + max(width, 1e-3), np.abs(x)) if width > 0 else 0
        rad = np.hypot(x - neck[0], (y - neck[1]) * 1.2)
        neckline = neck[2] - 0.005 - depth * (1 - side * 0.7)
        m = m * ((z < neckline) | (rad > 0.13 + 0.25 * np.maximum(z - neck[2], 0)))
        if top.get("straps"):  # tank top: bare shoulders except two straps
            sx, sw = top.get("strap_x", 0.095), top.get("strap_w", 0.02)
            strap = (np.abs(np.abs(x) - sx) < sw) & (B.w("neck_01", "head") < 0.5)
            sh = z > neck[2] - top.get("arm_cut", 0.1)
            m = np.where(sh, strap * (torso + B.w("neck_01") > 0.2), m) * (np.abs(x) < 0.2)
        hem = hip_z + top.get("hem", 0.02)
        m = m * (z > hem)
        out["top"] = np.clip(m, 0, 1)

    bottom = outfit.get("bottom")
    if bottom:
        legs = np.zeros(len(v))
        for s in ("l", "r"):
            tt, tc = B.t(f"thigh_{s}"), B.t(f"calf_{s}")
            wt, wc = B.w(f"thigh_{s}"), B.w(f"calf_{s}")
            leg_pos = np.where(wc > wt, 1.0 + tc, tt)
            legs += (wt + wc) * (leg_pos < bottom.get("length", 1.93))
        m = legs + B.w("pelvis", "spine_01")
        waist = hip_z + bottom.get("rise", 0.11)
        m = m * (z < waist)
        out["bottom"] = np.clip(m, 0, 1)

    shoes = outfit.get("shoes")
    if shoes:
        m = np.zeros(len(v))
        for s in ("l", "r"):
            tc = B.t(f"calf_{s}")
            m += B.w(f"foot_{s}", f"ball_{s}") + B.w(f"calf_{s}") * (tc > shoes.get("collar", 0.93))
        out["shoes"] = np.clip(m, 0, 1)

    hair = outfit.get("hair")
    if hair:
        c = (lm["eye_l"] + lm["eye_r"]) / 2
        h = z - c[2]
        f = -(y - c[1])                       # forward distance from the eyes' plane
        ax = np.abs(x)
        front_thr = hair.get("front", 0.05)    # hairline height above the eyes at the forehead
        back_thr = hair.get("back", -0.075)    # nape height relative to the eyes
        k = smoothstep(-0.11, 0.02, f)        # 0 at back of head, 1 at forehead
        thr = back_thr * (1 - k) + front_thr * k
        # temples / above the ears
        ear = np.exp(-((f + 0.035) / 0.035) ** 2) * smoothstep(0.045, 0.07, ax)
        thr = thr + ear * (hair.get("ear", 0.025) - thr) * 0.9
        ear_zone = (ax > 0.062) & (np.abs(f + 0.03) < 0.035) & (h < 0.035)
        m = B.w("head", "neck_01") * (h > thr) * ~ear_zone
        out["hair"] = np.clip(m, 0, 1)
    return out


def assign_faces(B: Body, masks: dict, order: list[str]) -> dict[str, list[int]]:
    """Each skin face goes to the first garment (outermost first) whose mask covers it."""
    bm = mh.basemesh()
    taken = set()
    out = {}
    for g in order:
        if g not in masks:
            continue
        m = masks[g]
        lst = []
        for fi in B.body_faces:
            if fi in taken:
                continue
            if m[bm.faces[fi]].mean() > 0.5:
                lst.append(fi)
        taken.update(lst)
        out[g] = lst
    return out


# ------------------------------------------------------------------ shells

def _adjacency(faces: list[list[int]]) -> tuple[dict, set]:
    nb: dict[int, set] = {}
    edge_count: dict[tuple, int] = {}
    for f in faces:
        for a, b in zip(f, f[1:] + f[:1]):
            nb.setdefault(a, set()).add(b)
            nb.setdefault(b, set()).add(a)
            e = (min(a, b), max(a, b))
            edge_count[e] = edge_count.get(e, 0) + 1
    boundary_edges = {e for e, c in edge_count.items() if c == 1}
    return nb, boundary_edges


def shell_positions(B: Body, faces: list[list[int]], thick: np.ndarray | float, smooth_iters: int, smooth_lambda=0.5,
                    min_ratio=0.6, extra=None, post_smooth=0, bridge=0) -> dict[int, np.ndarray]:
    """Offset copy of the faces' vertices: smoothed, never closer to the skin than min_ratio*thick."""
    nb, bedges = _adjacency(faces)
    verts = np.array(sorted(nb))
    idx = {v: i for i, v in enumerate(verts)}
    base = B.v[verts]
    n = B.normals[verts]
    th = np.broadcast_to(np.asarray(thick, dtype=float), (len(B.v),))[verts] if np.ndim(thick) else np.full(len(verts), float(thick))
    P = base + n * th[:, None]
    bverts = {a for e in bedges for a in e}
    fixed = np.array([v in bverts for v in verts])
    # neighbour index lists as padded array
    maxn = max(len(s) for s in nb.values())
    N = np.full((len(verts), maxn), -1)
    for v, s in nb.items():
        lst = [idx[u] for u in s]
        N[idx[v], :len(lst)] = lst
    valid = N >= 0
    cnt = valid.sum(1)
    # "bridged" body: the skin smoothed over the region, so cloth spans hollows and does not
    # print small anatomy (nipples, navel, toes); the real skin is only kept 20% of the
    # thickness away to avoid poke-through.
    base_s = base.copy()
    for _ in range(bridge):
        Q = np.where(valid[..., None], base_s[np.maximum(N, 0)], 0).sum(1) / cnt[:, None]
        base_s = np.where(fixed[:, None], base_s, base_s + 0.5 * (Q - base_s))
    base_s = np.where(((base_s - base) * n).sum(1, keepdims=True) > 0, base_s, base)   # only fill hollows
    for _ in range(smooth_iters):
        Q = np.where(valid[..., None], P[np.maximum(N, 0)], 0).sum(1) / cnt[:, None]
        P = np.where(fixed[:, None], P, P + smooth_lambda * (Q - P))
        d_s = ((P - base_s) * n).sum(1)
        d = ((P - base) * n).sum(1)
        push = np.maximum(np.maximum(min_ratio * th - d_s, 0.2 * th - d), 0)
        P = P + n * push[:, None]
    if extra is not None:
        P = extra(verts, P, base, n)
        for _ in range(post_smooth):
            Q = np.where(valid[..., None], P[np.maximum(N, 0)], 0).sum(1) / cnt[:, None]
            P = np.where(fixed[:, None], P, P + 0.5 * (Q - P))
    return {v: P[i] for i, v in enumerate(verts)}, bedges


# ------------------------------------------------------------------ assembly

@dataclass
class Assembled:
    verts: list            # positions
    vsrc: list             # base-mesh vertex each new vertex copies (for weights)
    faces: list            # vertex index lists
    uvs: list              # per-face list of (u, v)
    face_region: list      # region name per face (skin, eye, top, bottom, shoes, hair, extra...)
    extra_weights: dict = field(default_factory=dict)   # vertex -> {bone: w} for added geometry


GARMENT_ORDER = ["hair", "shoes", "top", "bottom"]


def smooth_boundaries(B: Body, claim: dict, iters: int = 10):
    """Straighten the jagged face-boundary cut lines (hems, necklines, hairline) by 1-D smoothing
    of the boundary loops on the skin itself; skin normals are recomputed afterwards."""
    bm = mh.basemesh()
    for g, lst in claim.items():
        if not lst:
            continue
        _, bedges = _adjacency([bm.faces[i] for i in lst])
        nb: dict[int, list] = {}
        for a, b in bedges:
            nb.setdefault(a, []).append(b)
            nb.setdefault(b, []).append(a)
        ids = np.array([v for v, l in nb.items() if len(l) == 2])
        if not len(ids):
            continue
        n1 = np.array([nb[v][0] for v in ids])
        n2 = np.array([nb[v][1] for v in ids])
        for _ in range(iters):
            B.v[ids] = 0.5 * B.v[ids] + 0.25 * (B.v[n1] + B.v[n2])
    B.normals = vertex_normals(B.v, [bm.faces[i] for i in B.body_faces])


def assemble(B: Body, outfit: dict) -> tuple[Assembled, dict]:
    bm = mh.basemesh()
    masks = region_masks(B, outfit)
    claim = assign_faces(B, masks, GARMENT_ORDER)
    smooth_boundaries(B, claim, outfit.get("boundary_smooth", 10))
    claimed = {f for lst in claim.values() for f in lst}

    A = Assembled([], [], [], [], [])
    vmap: dict[int, int] = {}

    def body_vertex(i):
        if i not in vmap:
            vmap[i] = len(A.verts)
            A.verts.append(B.v[i].copy())
            A.vsrc.append(i)
        return vmap[i]

    def add_face(vidx, uvs, region):
        A.faces.append(vidx)
        A.uvs.append(uvs)
        A.face_region.append(region)

    for fi in list(B.body_faces):
        if fi in claimed:
            continue
        add_face([body_vertex(i) for i in bm.faces[fi]], [tuple(bm.uvs[t]) for t in bm.face_uvs[fi]], "skin")
    for fi in B.eye_faces:
        add_face([body_vertex(i) for i in bm.faces[fi]], [tuple(bm.uvs[t]) for t in bm.face_uvs[fi]], "eye")

    info = {}
    for g in GARMENT_ORDER:
        if g not in claim or not claim[g]:
            continue
        spec = outfit[g]
        if g == "shoes" and spec.get("model", "last") == "last":
            for side in ("l", "r"):
                _add_sneaker(A, B, spec, side)
            info[g] = {"faces": len(claim[g]), "model": "procedural last"}
            continue
        fl = [bm.faces[i] for i in claim[g]]
        thick = spec.get("thick", 0.006)
        extra = None
        if spec.get("fit"):
            extra = _radial_fit(B, spec["fit"])
        if g == "shoes":
            extra = _shoe_shape(B, spec)
        if g == "hair":
            extra = _hair_tousle(B, spec)
            thick = _hair_thickness(B, spec, masks["hair"]) * _boundary_falloff(fl, len(B.v), spec.get("taper_hops", 4))
        pos, bedges = shell_positions(B, fl, thick, spec.get("smooth", 12), min_ratio=spec.get("min_ratio", 0.6), extra=extra,
                                       post_smooth=spec.get("post_smooth", (10 if g == "shoes" else 4) if extra else 0),
                                       bridge=spec.get("bridge", {"top": 25, "shoes": 30, "bottom": 10}.get(g, 0)))
        cmap = {}
        for vsrc, p in pos.items():
            cmap[vsrc] = len(A.verts)
            A.verts.append(p)
            A.vsrc.append(vsrc)
        # face uv lookup per (face, vertex) for lip uvs
        vert_uv = {}
        for fi in claim[g]:
            f, t = bm.faces[fi], bm.face_uvs[fi]
            cu = np.mean([bm.uvs[k] for k in t], axis=0)
            add_face([cmap[i] for i in f], [tuple(bm.uvs[k]) for k in t], g)
            for a, k in zip(f, t):
                vert_uv.setdefault(a, []).append(0.7 * np.array(bm.uvs[k]) + 0.3 * cu)
        # hem lip: garment boundary -> skin boundary
        oriented = {}
        for fi in claim[g]:
            f = bm.faces[fi]
            for a, b in zip(f, f[1:] + f[:1]):
                if (min(a, b), max(a, b)) in bedges:
                    oriented[(a, b)] = True
        for (a, b) in oriented:
            ua, ub = np.mean(vert_uv[a], 0), np.mean(vert_uv[b], 0)
            # garment face winding a->b; lip continues outward-down: (b', a', a, b) keeps orientation
            add_face([cmap[b], cmap[a], body_vertex(a), body_vertex(b)], [tuple(ub), tuple(ua), tuple(ua), tuple(ub)], g + "_lip")
        info[g] = {"faces": len(claim[g]), "boundary_edges": len(oriented)}

    if outfit.get("hair", {}).get("ponytail"):
        _add_ponytail(A, B, outfit["hair"])
    if outfit.get("hair", {}).get("locks"):
        info["hair_locks"] = _add_hair_locks(A, B, outfit["hair"])
    return A, info


def _add_hair_locks(A: Assembled, B: Body, spec: dict) -> int:
    """Hair locks (art pass v0.2): tapered 'tent' ribbons laid over the hair shell along a combing
    direction, so the hairline, crown and silhouette break up into strands instead of reading as a
    cap. Each lock reuses the UVs of the shell under its root, so it shows the same painted strand
    colour; locks are excluded from texture painting (region 'hair_lock'). Weighted to the head."""
    ls = spec["locks"]
    rng = np.random.default_rng(spec.get("seed", 11) + 101)
    hair_f = [i for i, r in enumerate(A.face_region) if r == "hair"]
    V = np.asarray(A.verts, float)
    vn = np.zeros_like(V)
    vuv: dict[int, list] = {}
    for fi in hair_f:
        f = A.faces[fi]
        p = V[f]
        n = np.cross(p[1] - p[0], p[2] - p[0])
        if len(f) == 4:
            n += np.cross(p[2] - p[0], p[3] - p[0])
        vn[f] += n
        for vi, uv in zip(f, A.uvs[fi]):
            vuv.setdefault(vi, []).append(uv)
    ids = np.array(sorted(vuv))
    if not len(ids):
        return 0
    N = vn[ids] / np.maximum(np.linalg.norm(vn[ids], axis=1, keepdims=True), 1e-9)
    P = V[ids]
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    top = B.lm["head_top"]
    O = np.array([0.0, c[1] + 0.02, c[2] + 0.01])          # head centre (MakeHuman: face towards -Y)
    crown = np.array([0.0, top[1] + 0.035, top[2]])
    tie = np.array([0.0, P[:, 1].max(), c[2] + spec.get("tie_h", 0.03)])
    part_x = ls.get("part_x", 0.025)
    count = ls.get("count", 160)
    # roots: favour the visible hairline band and the crown, keep some everywhere
    w = np.ones(len(ids))
    w *= 0.6 + 0.8 * (P[:, 2] > c[2] + 0.04)
    sel = rng.choice(len(ids), size=min(count, len(ids)), replace=False, p=w / w.sum())
    # lock colour: sample the painted strands well inside the hair region (the shell edge fades to scalp)
    uv_pool = np.nonzero(P[:, 2] > c[2] + 0.07)[0]
    if not len(uv_pool):
        uv_pool = np.arange(len(ids))
    lo_len, hi_len = ls.get("length", [0.04, 0.07])
    lo_w, hi_w = ls.get("width", [0.012, 0.02])
    seg = ls.get("segments", 4)
    lift = ls.get("lift", 0.003)
    thick = ls.get("thick", 0.004)
    floor_front = c[2] + ls.get("fringe_floor", 0.03)   # front locks stop above the brows
    made = 0
    for k in sel:
        p0, n0 = P[k], N[k]
        if ls.get("style", "radial") == "back":
            target = tie
            d = target - p0
        else:
            d = p0 - crown
            d[0] += np.sign(p0[0] - part_x) * 0.02
        d = d - n0 * np.dot(d, n0)
        if np.linalg.norm(d) < 1e-6:
            continue
        d /= np.linalg.norm(d)
        d = d + rng.normal(0, 0.12, 3)
        d -= n0 * np.dot(d, n0)
        d /= np.linalg.norm(d)
        L = rng.uniform(lo_len, hi_len)
        wd = rng.uniform(lo_w, hi_w)
        pts, nrms = [], []
        q = p0.copy()
        for i in range(seg + 1):
            sgm = i / seg
            off = lift * (0.5 + math.sin(math.pi * min(sgm * 1.2, 1.0))) * (1 - 0.6 * sgm) + 0.0008
            if i > 0:
                q = q + d * (L / seg)
                if ls.get("style", "radial") == "back":
                    d2 = tie - q
                    d = (d + 0.6 * d2 / max(np.linalg.norm(d2), 1e-6))
                    d /= np.linalg.norm(d)
            # snap onto the shell: inverse-distance blend of the 4 nearest shell vertices
            dist = np.linalg.norm(P - q, axis=1)
            nn = np.argpartition(dist, 4)[:4]
            wgt = 1.0 / np.maximum(dist[nn], 1e-4)
            wgt /= wgt.sum()
            sp = (P[nn] * wgt[:, None]).sum(0)
            sn = (N[nn] * wgt[:, None]).sum(0)
            sn /= np.linalg.norm(sn)
            q = sp
            d = d - sn * np.dot(d, sn)
            d /= max(np.linalg.norm(d), 1e-9)
            pts.append(sp + sn * off)
            nrms.append(sn)
        pts = np.array(pts)
        if ls.get("style", "radial") != "back" and pts[-1][1] < c[1] + 0.03 and pts[-1][2] < floor_front:
            continue  # would hang into the face
        rings = []
        for i in range(seg + 1):
            sgm = i / seg
            t = pts[min(i + 1, seg)] - pts[max(i - 1, 0)]
            t /= np.linalg.norm(t)
            side = np.cross(nrms[i], t)
            side /= np.linalg.norm(side)
            ww = wd * 0.5 * (1 - 0.75 * sgm) * (0.75 if i == 0 else 1.0)
            tt = thick * (1 - 0.6 * sgm)
            ring = []
            for pt in (pts[i] - side * ww, pts[i] + nrms[i] * tt, pts[i] + side * ww):
                ring.append(len(A.verts))
                A.verts.append(pt)
                A.vsrc.append(-1)
                A.extra_weights[ring[-1]] = {"head": 1.0} if pt[2] > c[2] - 0.06 else {"head": 0.6, "neck_01": 0.4}
            rings.append(ring)
        uv0 = np.mean(vuv[ids[uv_pool[int(rng.integers(0, len(uv_pool)))]]], axis=0)
        for i in range(seg):
            for a, b in ((0, 1), (1, 2)):
                f = [rings[i][a], rings[i + 1][a], rings[i + 1][b], rings[i][b]]
                du = 0.0015 * (a - 0.5)
                uv = [(uv0[0] + du, uv0[1] + 0.004 * i), (uv0[0] + du, uv0[1] + 0.004 * (i + 1)),
                      (uv0[0] + du + 0.0015, uv0[1] + 0.004 * (i + 1)), (uv0[0] + du + 0.0015, uv0[1] + 0.004 * i)]
                # outward winding: normal should point away from the head
                fp = np.asarray([A.verts[j] for j in f])
                fn = np.cross(fp[1] - fp[0], fp[2] - fp[0])
                if np.dot(fn, nrms[i]) < 0:
                    f, uv = f[::-1], uv[::-1]
                A.faces.append(f)
                A.uvs.append(uv)
                A.face_region.append("hair_lock")
        tip_f = rings[-1]
        fp = np.asarray([A.verts[j] for j in tip_f])
        fn = np.cross(fp[1] - fp[0], fp[2] - fp[0])
        tf = tip_f if np.dot(fn, pts[-1] - pts[-2]) > 0 else tip_f[::-1]
        A.faces.append(list(tf))
        A.uvs.append([tuple(uv0)] * 3)
        A.face_region.append("hair_lock")
        made += 1
    return made


def _radial_fit(B: Body, fit: dict):
    """Loose fit: keep shell vertices at least r(t) from a bone axis. fit = {bone_stem: [[t, r], ...]}
    e.g. {"calf": [[0, 0.06], [1, 0.075]]} gives straight-leg trousers; applied to _l and _r."""
    def extra(verts, P, base, n):
        P = P.copy()
        for stem, prof in fit.items():
            prof = np.array(prof, float)
            for s in ("l", "r"):
                bone = f"{stem}_{s}"
                h, tl = B.bones[bone]["head"], B.bones[bone]["tail"]
                d = tl - h
                L2 = d @ d
                wgt = B.w(bone)[verts]
                t = np.clip((P - h) @ d / L2, 0, 1)
                foot = h + t[:, None] * d
                rv = P - foot
                r = np.linalg.norm(rv, axis=1)
                rmin = np.interp(t, prof[:, 0], prof[:, 1])
                k = np.clip(wgt * 1.5, 0, 1)[:, None]
                target = foot + rv / np.maximum(r, 1e-6)[:, None] * np.maximum(r, rmin)[:, None]
                P = P + k * (target - P)
        return P
    return extra


def _shoe_shape(B: Body, spec):
    """Sneaker volume: per foot, the shell is pushed out to a smoothed slice-wise envelope of the
    foot (fills the gaps between toes), widened at the sole and flattened at the floor."""
    floor = B.lm["floor"]
    sole = spec.get("sole", 0.025)
    th = spec.get("thick", 0.008)

    def extra(verts, P, base, n):
        P = P.copy()
        for side in ("l", "r"):
            ank = B.bones[f"foot_{side}"]["head"]
            toe = B.bones[f"ball_{side}"]["tail"]
            fwd = toe - ank
            fwd[2] = 0
            fwd /= np.linalg.norm(fwd)
            sel = np.nonzero((B.w(f"foot_{side}", f"ball_{side}", f"calf_{side}")[verts] > 0.3))[0]
            if not len(sel):
                continue
            Q = P[sel]
            # analytic sneaker last: superellipse sections along the foot, heel -> toe
            lat = np.cross(fwd, [0, 0, 1.0])
            fb = B.v[np.nonzero(B.w(f"foot_{side}", f"ball_{side}") > 0.5)[0]]
            along_b = (fb - ank) @ fwd
            s0, s1 = along_b.min() - 0.012, along_b.max() + 0.018
            L = s1 - s0
            sv = np.clip(((Q - ank) @ fwd - s0) / L, 0, 1)
            u = (Q - ank) @ lat
            ctr_u = np.interp(sv, [0, 0.5, 1], [0.0, -0.004, -0.012]) * (1 if side == "l" else -1)
            wid = spec.get("width", 0.1) * np.interp(sv, [0, 0.08, 0.3, 0.7, 0.9, 1], [0.55, 0.8, 0.88, 1.0, 0.86, 0.35])
            hgt = np.interp(sv, [0, 0.25, 0.55, 0.8, 1], [0.105, 0.1, 0.075, 0.05, 0.03])
            zc = floor - sole + hgt / 2
            vz = Q[:, 2] - zc
            uu = u - ctr_u
            th_ = np.arctan2(vz / (hgt / 2), uu / (wid / 2))
            e = 2.6
            c_, s_ = np.abs(np.cos(th_)) ** (2 / e) * np.sign(np.cos(th_)), np.abs(np.sin(th_)) ** (2 / e) * np.sign(np.sin(th_))
            tu, tz = c_ * wid / 2, s_ * hgt / 2
            r_now = np.hypot(uu, vz)
            r_t = np.hypot(tu, tz)
            core = B.w(f"foot_{side}", f"ball_{side}")[verts][sel] > 0.6
            grow = max(1.0, float(np.percentile((r_now / r_t)[core], 96))) if core.any() else 1.0
            r_t = r_t * grow
            scale = r_t / np.maximum(r_now, 1e-6)    # every foot vertex onto the last surface
            newQ = Q.copy()
            newQ[:, 2] = zc + vz * scale
            newQ += np.outer(uu * (scale - 1), lat)
            # extend the toe and heel to the last length
            along = (Q - ank) @ fwd
            tip = np.clip((sv - 0.85) / 0.15, 0, 1)
            heel = np.clip((0.12 - sv) / 0.12, 0, 1)
            newQ += np.outer(tip * np.maximum(0, s1 - along) * 0.8 - heel * np.maximum(0, along - s0) * 0.6, fwd)
            k = smoothstep(0.1, 0.5, B.w(f"foot_{side}", f"ball_{side}")[verts][sel])[:, None]
            P[sel] = Q + k * (newQ - Q)
        bz = base[:, 2] - floor
        low = smoothstep(0.05, 0.012, bz)
        out_xy = n.copy()
        out_xy[:, 2] = 0
        P += out_xy * (low * spec.get("welt", 0.007))[:, None]
        flat = P[:, 2] < floor + 0.018
        P[:, 2] = np.where(flat, floor - sole, P[:, 2] - low * sole * 0.6)
        return P
    return extra


SHOE_UV = {"l": (0.832, 0.836, 0.911, 0.99), "r": (0.916, 0.836, 0.995, 0.99)}   # free atlas area (MH helper islands)


def _add_sneaker(A: Assembled, B: Body, spec: dict, side: str):
    """Closed, lofted sneaker around the (removed) foot: superellipse sections heel -> toe, flat
    sole, toe spring, high heel counter; the leg passes through its top (hidden inside).
    Weights: foot bone, blending to the ball bone across the toe joint."""
    floor = B.lm["floor"]
    sole = spec.get("sole", 0.025)
    ank = B.bones[f"foot_{side}"]["head"]
    ball = B.bones[f"ball_{side}"]["head"]
    toe = B.bones[f"ball_{side}"]["tail"]
    fwd = toe - ank
    fwd[2] = 0
    fwd /= np.linalg.norm(fwd)
    lat = np.cross(fwd, [0, 0, 1.0])            # points to the character's right for both feet
    fb = B.v[np.nonzero(B.w(f"foot_{side}", f"ball_{side}") > 0.5)[0]]
    rel = fb - ank
    along = rel @ fwd
    s0, s1 = along.min() - 0.012, along.max() + 0.02
    # foot centre line and size from the actual foot
    u_mid = np.median(rel @ lat)
    foot_w = np.percentile(np.abs(rel @ lat - u_mid), 98) * 2
    W0 = max(spec.get("width", 0.0), foot_w + 0.022)
    ns, na = 20, 22
    rings = []
    u0, v0, u1, v1 = SHOE_UV[side]
    sgn_in = 1 if side == "l" else -1           # inner side of the foot (towards the other foot)
    ball_s = ((ball - ank) @ fwd - s0) / (s1 - s0)
    for i in range(ns + 1):
        sv = i / ns
        sv_e = 0.5 - 0.5 * math.cos(math.pi * sv)        # denser at the ends
        a = s0 + (s1 - s0) * sv_e
        wid = W0 * np.interp(sv_e, [0, 0.06, 0.25, 0.65, 0.85, 0.96, 1], [0.35, 0.72, 0.85, 1.0, 0.9, 0.6, 0.15])
        hgt = np.interp(sv_e, [0, 0.05, 0.3, 0.5, 0.75, 0.92, 1], [0.05, 0.125, 0.12, 0.085, 0.06, 0.045, 0.02])
        spring = 0.012 * smoothstep(0.82, 1.0, sv_e)
        ctr = ank + fwd * a + lat * (u_mid - sgn_in * 0.004 * sv_e)
        ring = []
        for k in range(na):
            th = 2 * math.pi * k / na
            c, sn = math.cos(th), math.sin(th)
            e = 2.2 if sn > 0 else 6.0                   # rounded top, flat sole
            pu = math.copysign(abs(c) ** (2 / e), c) * wid / 2
            pz = math.copysign(abs(sn) ** (2 / e), sn) * hgt / 2
            p = ctr + lat * pu
            p = np.array([p[0], p[1], floor - sole + hgt / 2 + pz + spring * (1 + sn) * 0.5])
            if sn < 0:
                p[2] = max(p[2], floor - sole) + (spring if sv_e > 0.85 else 0) * 0.5
            ring.append(len(A.verts))
            A.verts.append(p)
            A.vsrc.append(-1)
            t = smoothstep(ball_s - 0.06, ball_s + 0.06, sv_e)
            A.extra_weights[ring[-1]] = {f"foot_{side}": 1 - t, f"ball_{side}": t}
        rings.append(ring)
    for i in range(ns):
        for k in range(na):
            k2 = (k + 1) % na
            f = [rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]]
            uv = [(u0 + (u1 - u0) * k / na, v0 + (v1 - v0) * i / ns), (u0 + (u1 - u0) * (k + 1) / na, v0 + (v1 - v0) * i / ns),
                  (u0 + (u1 - u0) * (k + 1) / na, v0 + (v1 - v0) * (i + 1) / ns), (u0 + (u1 - u0) * k / na, v0 + (v1 - v0) * (i + 1) / ns)]
            A.faces.append(f[::-1])      # outward winding
            A.uvs.append(uv[::-1])
            A.face_region.append("shoes")
    # caps (heel, toe)
    for ring, end_uv in ((rings[0], (u0 + 0.002, v0 + 0.002)), (rings[-1], (u1 - 0.002, v1 - 0.002))):
        c = len(A.verts)
        A.verts.append(np.mean([A.verts[j] for j in ring], 0))
        A.vsrc.append(-1)
        A.extra_weights[c] = dict(A.extra_weights[ring[0]])
        for k in range(na):
            A.faces.append([ring[(k + 1) % na], ring[k], c] if ring is rings[-1] else [ring[k], ring[(k + 1) % na], c])
            A.uvs.append([end_uv] * 3)
            A.face_region.append("shoes")


def _hair_tousle(B: Body, spec):
    """Low-frequency clumps on the hair shell so the silhouette is not a helmet."""
    amp = spec.get("tousle", 0.5)
    rng = np.random.default_rng(spec.get("seed", 7))
    waves = [(rng.normal(size=3) * rng.uniform(40, 120), rng.uniform(0, 6.3)) for _ in range(7)]

    gr = spec.get("grooves")
    top = B.lm["head_top"]
    crown = np.array([gr.get("whorl_x", 0.015), top[1] + gr.get("whorl_back", 0.07), top[2] - 0.01]) if gr else None

    def extra(verts, P, base, n):
        d = P - base
        th = np.linalg.norm(d, axis=1)
        q = sum(np.sin(base @ k + ph) for k, ph in waves) / len(waves) ** 0.5
        off = th * amp * np.clip(q, -0.6, 1.0)
        if gr:
            # combed ridges: lines radiating from the crown whorl (sculpted / stylised hair mass);
            # the cross-flow coordinate is the azimuth around the crown, wobbled by low noise
            r = base - crown
            phi = np.arctan2(r[:, 0], -r[:, 1])
            dist = np.linalg.norm(r, axis=1)
            wob = sum(np.sin(base @ k * 0.5 + ph) for k, ph in waves[:3]) / 3 ** 0.5
            ph = phi * gr.get("n", 36) / 2 + gr.get("wobble", 1.2) * wob + gr.get("twist", 1.5) * np.sqrt(dist / 0.1)
            ridge = 1 - np.abs(np.sin(ph)) ** gr.get("sharp", 0.7)          # rounded locks, narrow gaps
            near = smoothstep(0.0, 0.03, dist)                              # calm at the whorl
            off = off + th * gr.get("amp", 0.4) * (ridge - 0.5) * near
        return P + n * off[:, None]
    return extra


def _boundary_falloff(faces, nverts, hops):
    """0 at the region boundary rising to 1 after `hops` edges (graph distance)."""
    nb, bedges = _adjacency(faces)
    dist = np.full(nverts, hops, float)
    front = {a for e in bedges for a in e}
    for d in range(hops):
        nxt = set()
        for v in front:
            if dist[v] > d:
                dist[v] = d
                nxt |= {u for u in nb[v] if dist[u] > d + 1}
        front = nxt
    return 0.15 + 0.85 * smoothstep(0, hops, dist)


def _hair_thickness(B: Body, spec, mask):
    """Thickness map: full volume on top, thinning to ~1 mm at the hairline."""
    nb_mask = mask.astype(float)
    t = np.full(len(B.v), spec.get("thick", 0.01))
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    h = B.v[:, 2] - c[2]
    top = smoothstep(-0.02, 0.09, h)
    vol = spec.get("thick", 0.01) * (0.25 + 0.75 * top) + spec.get("top_extra", 0.0) * top
    return np.where(nb_mask > 0, vol, t)


def _add_ponytail(A: Assembled, B: Body, spec):
    """Tapered, slightly curved tube from the crown to below the nape; weights: head/neck/spine."""
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    head_top = B.lm["head_top"]
    # anchor on the back of the head
    back = B.v[(B.w("head") > 0.9)]
    by = back[:, 1].max()
    root = np.array([0.0, by - 0.012, c[2] + spec.get("tie_h", 0.03)])
    L = spec.get("pony_len", 0.26)
    seg, sides = 9, 10
    r0, r1 = spec.get("pony_r", 0.03), 0.006
    rings = []
    u0, v0, u1, v1 = 0.012, 0.865, 0.19, 0.99   # free atlas area (top-left)
    centers = []
    for i in range(seg + 1):
        s = i / seg
        ang = math.radians(25 + 55 * s)        # leaves the head backwards, falls down
        ctr = root + np.array([0.0, L * 0.55 * math.sin(ang) * s, -L * s * math.cos(math.radians(10 + 25 * s))])
        ctr[1] += 0.03 * s
        r = r0 * (1 - s) ** 0.7 + r1 * s + (0.008 if i == 0 else 0) + 0.01 * math.sin(math.pi * min(s * 1.6, 1))
        centers.append((ctr.copy(), r, 1.0 - 0.5 * smoothstep(0.3, 1.0, s)))
        ring = []
        for k in range(sides):
            a = 2 * math.pi * k / sides
            p = ctr + np.array([r * math.cos(a), r * 0.85 * math.sin(a) * 0.6, r * 0.85 * math.sin(a) * 0.8])
            ring.append(len(A.verts))
            A.verts.append(p)
            A.vsrc.append(-1)
            wh = 1.0 - 0.5 * smoothstep(0.3, 1.0, s)
            A.extra_weights[ring[-1]] = {"head": wh, "neck_01": 1 - wh}
        rings.append(ring)
    for i in range(seg):
        for k in range(sides):
            k2 = (k + 1) % sides
            f = [rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]]
            uv = [(u0 + (u1 - u0) * k / sides, v1 - (v1 - v0) * i / seg), (u0 + (u1 - u0) * (k + 1) / sides, v1 - (v1 - v0) * i / seg),
                  (u0 + (u1 - u0) * (k + 1) / sides, v1 - (v1 - v0) * (i + 1) / seg), (u0 + (u1 - u0) * k / sides, v1 - (v1 - v0) * (i + 1) / seg)]
            A.faces.append(f[::-1])
            A.uvs.append(uv[::-1])
            A.face_region.append("ponytail")
    # cap the tip
    tip = len(A.verts)
    A.verts.append(np.mean([A.verts[i] for i in rings[-1]], 0) + np.array([0, 0.005, -0.012]))
    A.vsrc.append(-1)
    A.extra_weights[tip] = {"head": 0.5, "neck_01": 0.5}
    for k in range(sides):
        A.faces.append([rings[-1][(k + 1) % sides], rings[-1][k], tip][::-1])
        A.uvs.append([(u0 + 0.01, v0 + 0.01)] * 3)
        A.face_region.append("ponytail")
    if spec.get("pony_strands", 0):
        _ponytail_strands(A, centers, spec, (u0, v0, u1, v1))


def _ponytail_strands(A: Assembled, centers, spec, uvbox):
    """Art pass v0.2: wrap the ponytail core in tapered strand ribbons with varied length and spread,
    so it reads as gathered hair rather than a smooth cone. Same atlas box as the core."""
    rng = np.random.default_rng(spec.get("seed", 7) + 202)
    u0, v0, u1, v1 = uvbox
    n = spec["pony_strands"]
    C = np.array([c for c, _, _ in centers])
    for j in range(n):
        a = rng.uniform(0, 2 * math.pi)
        rf = rng.uniform(0.75, 1.25)
        ln = rng.uniform(0.7, 1.05)
        wd = rng.uniform(0.010, 0.018)
        spread = rng.uniform(0.0, 0.012)
        pts, outs = [], []
        m = len(centers)
        for i in range(m):
            s = i / (m - 1) * ln
            fi = s * (m - 1)
            i0 = min(int(fi), m - 2)
            t = fi - i0
            ctr = C[i0] * (1 - t) + C[i0 + 1] * t
            r = centers[i0][1] * (1 - t) + centers[i0 + 1][1] * t
            aa = a + 0.6 * s * rng.normal(0, 0.3)
            o = np.array([math.cos(aa), 0.6 * math.sin(aa), 0.8 * math.sin(aa)])
            o /= np.linalg.norm(o)
            pts.append(ctr + o * (r * rf + spread * s * s))
            outs.append(o)
        rings = []
        for i, (p, o) in enumerate(zip(pts, outs)):
            sgm = i / (len(pts) - 1)
            tng = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
            tng /= np.linalg.norm(tng)
            side = np.cross(o, tng)
            side /= np.linalg.norm(side)
            ww = wd * 0.5 * (1 - 0.8 * sgm)
            ring = []
            for q in (p - side * ww, p + o * 0.003 * (1 - sgm), p + side * ww):
                ring.append(len(A.verts))
                A.verts.append(q)
                A.vsrc.append(-1)
                wh = centers[min(int(sgm * (len(centers) - 1)), len(centers) - 1)][2]
                A.extra_weights[ring[-1]] = {"head": wh, "neck_01": 1 - wh}
            rings.append(ring)
        uc = rng.uniform(u0 + 0.02, u1 - 0.02)
        for i in range(len(rings) - 1):
            for a_, b_ in ((0, 1), (1, 2)):
                f = [rings[i][a_], rings[i + 1][a_], rings[i + 1][b_], rings[i][b_]]
                vv0, vv1 = v1 - (v1 - v0) * i / (len(rings) - 1), v1 - (v1 - v0) * (i + 1) / (len(rings) - 1)
                uv = [(uc, vv0), (uc, vv1), (uc + 0.01, vv1), (uc + 0.01, vv0)]
                fp = np.asarray([A.verts[k] for k in f])
                fn = np.cross(fp[1] - fp[0], fp[2] - fp[0])
                if np.dot(fn, outs[i]) < 0:
                    f, uv = f[::-1], uv[::-1]
                A.faces.append(f)
                A.uvs.append(uv)
                A.face_region.append("hair_lock")


# ------------------------------------------------------------------ Blender objects

def build_objects(B: Body, A: Assembled, name: str) -> tuple[bpy.types.Object, bpy.types.Object, float]:
    verts = np.array(A.verts)
    z0 = verts[:, 2].min()
    ank = (B.bones["foot_l"]["head"] + B.bones["foot_r"]["head"]) / 2
    off = np.array([0.0, ank[1], z0])          # pivot: floor, between the ankles
    verts = verts - off

    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(p) for p in verts], [], A.faces)
    uvl = me.uv_layers.new(name="UVMap")
    uvl.data.foreach_set("uv", [c for uv in A.uvs for xy in uv for c in xy])
    me.polygons.foreach_set("use_smooth", [True] * len(A.faces))
    regions = sorted(set(A.face_region))
    attr = me.attributes.new("region", "INT", "FACE")
    attr.data.foreach_set("value", [regions.index(r) for r in A.face_region])
    me.validate(clean_customdata=False)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    obj["regions"] = regions

    # armature
    arm = bpy.data.armatures.new(name + "_rig")
    rig = bpy.data.objects.new(name + "_rig", arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    eb = {}
    for bname, b in B.bones.items():
        e = arm.edit_bones.new(bname)
        e.head = Vector(b["head"] - off)
        e.tail = Vector(b["tail"] - off)
        if (e.tail - e.head).length < 1e-4:
            e.tail = e.head + Vector((0, 0, 0.02))
        e.roll = b["roll"]
        eb[bname] = e
    for bname, b in B.bones.items():
        if b["parent"]:
            eb[bname].parent = eb[b["parent"]]
    # Root at the floor (pivot base centre)
    eb["Root"].head = Vector((0, 0, 0))
    bpy.ops.object.mode_set(mode="OBJECT")

    # weights
    names = B.names
    vgs = {b: obj.vertex_groups.new(name=b) for b in names if b != "Root"}
    for vi, src in enumerate(A.vsrc):
        if src >= 0:
            row = B.W[src]
            nz = np.nonzero(row)[0]
            pairs = sorted(((row[j], names[j]) for j in nz), reverse=True)[:4]
        else:
            pairs = sorted(((w, b) for b, w in A.extra_weights[vi].items()), reverse=True)[:4]
        s = sum(w for w, _ in pairs) or 1.0
        if not pairs:
            pairs, s = [(1.0, "pelvis")], 1.0
        for w, b in pairs:
            if b in vgs and w / s > 0.004:
                vgs[b].add([vi], float(w / s), "REPLACE")
    obj.parent = rig
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    return obj, rig, float(z0)


# ------------------------------------------------------------------ material / bake

def make_material(name: str, base_png, orm_png=None, normal_png=None) -> bpy.types.Material:
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    def img(p, non_color):
        i = bpy.data.images.load(str(p), check_existing=False)
        if non_color:
            i.colorspace_settings.name = "Non-Color"
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = i
        return node
    b = img(base_png, False)
    nt.links.new(b.outputs["Color"], bsdf.inputs["Base Color"])
    if orm_png:
        o = img(orm_png, True)
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(o.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        # glTF occlusion: exporter picks up a glTF Material Output/Settings group 'Occlusion'
        grp = bpy.data.node_groups.get("glTF Material Output") or bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        if not grp.interface.items_tree:
            grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        gn = nt.nodes.new("ShaderNodeGroup")
        gn.node_tree = grp
        nt.links.new(sep.outputs["Red"], gn.inputs["Occlusion"])
    else:
        bsdf.inputs["Roughness"].default_value = 0.7
    if normal_png:
        nn = img(normal_png, True)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(nn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return m


def bake_ao(obj, out_png, n=1024, samples=24, distance=0.08):
    """Cycles AO bake of the rest pose into the atlas layout."""
    scn = bpy.context.scene
    scn.render.engine = "CYCLES"
    scn.cycles.device = "CPU"
    scn.cycles.samples = samples
    scn.world = scn.world or bpy.data.worlds.new("w")
    scn.world.light_settings.distance = distance
    img = bpy.data.images.new("ao_bake", n, n, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    mat = obj.data.materials[0]
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = img
    mat.node_tree.nodes.active = node
    mods = [(md, md.show_render) for md in obj.modifiers]
    for md, _ in mods:
        md.show_render = False
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scn.render.bake.margin = 8
    bpy.ops.object.bake(type="AO")
    for md, s in mods:
        md.show_render = s
    img.filepath_raw = str(out_png)
    img.file_format = "PNG"
    img.save()
    mat.node_tree.nodes.remove(node)
    bpy.data.images.remove(img)


# ------------------------------------------------------------------ factory entry point

LOD_TRIS = {0: 16000, 1: 5000, 2: 1600}
LOD_PROTECT = {0: 1.0, 1: 0.6, 2: 0.15}


def _detail_group(obj, B: Body, A: Assembled):
    """Vertex group 'lod_keep' (1 = keep detail): face, ears, hands, garment edges, hair."""
    vg = obj.vertex_groups.new(name="lod_keep")
    edge = set()
    for f, r in zip(A.faces, A.face_region):
        if r.endswith("_lip"):
            edge.update(f)
    hair = {v for f, r in zip(A.faces, A.face_region) if r in ("hair", "ponytail", "hair_lock") for v in f}
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    for vi, src in enumerate(A.vsrc):
        if src < 0:
            vg.add([vi], 0.5 if vi in hair else 0.0, "REPLACE")
            continue
        p = B.v[src]
        face = B.W[src, B.names.index("head")] > 0.5 and (c[1] - p[1]) > -0.06 and p[2] < c[2] + 0.05
        hand = sum(B.W[src, B.names.index(b)] for b in B.names if any(k in b for k in ("index", "middle", "ring", "pinky", "thumb", "hand"))) > 0.5
        w = 1.0 if face else (0.6 if hand else 0.0)
        if vi in edge:
            w = max(w, 0.9)
        elif vi in hair:
            w = max(w, 0.5)
        vg.add([vi], w, "REPLACE")
    return vg


def decimate(obj, target_tris: int, protect: float = 1.0) -> float:
    """Collapse-decimate to ~target_tris, keeping more detail where 'lod_keep' is high
    (face, hands). The vertex-group weighting makes the ratio non-linear, so it is searched."""
    keep = obj.vertex_groups.get("lod_keep")
    if keep is not None:   # Blender: group weight = how much a vertex may collapse
        for v in obj.data.vertices:
            for g in v.groups:
                if g.group == keep.index:
                    g.weight = 1.0 - 0.75 * protect * g.weight
    md = obj.modifiers.new("Decimate", "DECIMATE")
    md.decimate_type = "COLLAPSE"
    md.use_collapse_triangulate = True
    if keep is not None:
        md.vertex_group = keep.name
        md.vertex_group_factor = 1.0
    obj.modifiers.move(obj.modifiers.find("Decimate"), 0)
    arm = obj.modifiers.get("Armature")
    if arm:
        arm.show_viewport = False
    full = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    ratio = min(1.0, target_tris / full)
    for _ in range(12):
        md.ratio = ratio
        deps = bpy.context.evaluated_depsgraph_get()
        me = obj.evaluated_get(deps).to_mesh()
        tris = sum(len(p.vertices) - 2 for p in me.polygons)
        obj.evaluated_get(deps).to_mesh_clear()
        if (abs(tris - target_tris) / target_tris < 0.04 and tris <= target_tris * 1.02) or ratio <= 0.003:
            break
        ratio = max(0.003, min(1.0, ratio * (target_tris / max(tris, 1)) ** 1.3))
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Decimate")
    if arm:
        arm.show_viewport = True
    return ratio


_CACHE: dict = {}


def build(params: dict, tex: dict, lod: int, seed: int):
    """Factory generator: returns ([rig, mesh], info). params = recipe 'params' + name/_work."""
    from pathlib import Path
    from factory.generators import human_tex, human_anim

    work = Path(params["_work"])
    stem = params["name"].rsplit("_LOD", 1)[0]
    B = analyse(params["macro"], params.get("details", {}))
    A, ginfo = assemble(B, params["outfit"])
    obj, rig, z0 = build_objects(B, A, params["name"])
    tdir = work / "textures"
    tex_px = params.get("texture_px", 2048)
    key = (stem, tex_px)
    if key not in _CACHE:
        spec = {**params, "outfit": params["outfit"]}
        paths = human_tex.paint(A, B, spec, seed, tex_px, tdir, stem)
        mat = make_material(stem, paths["base"], None, paths["normal"])
        obj.data.materials.append(mat)
        ao = tdir / f"{stem}_ao.png"
        bake_ao(obj, ao, tex_px // 2, params.get("ao_samples", 24))
        orm = human_tex.finish_orm(paths, ao, tdir / f"{stem}_orm.png")
        human_tex.bake_cavity(paths["base"], ao, params.get("cavity", 0.45))
        _CACHE[key] = {"base": paths["base"], "orm": orm, "normal": paths["normal"]}
        obj.data.materials.clear()
    t = _CACHE[key]
    obj.data.materials.append(make_material(stem, t["base"], t["orm"], t["normal"]))
    tris_full = sum(len(p.vertices) - 2 for p in obj.data.polygons)
    _detail_group(obj, B, A)
    target = params.get("lod_tris", {}).get(str(lod), LOD_TRIS.get(lod, 13000))
    ratio = decimate(obj, target, LOD_PROTECT.get(lod, 0.5))
    obj.vertex_groups.remove(obj.vertex_groups["lod_keep"])
    clips = human_anim.make_clips(rig, params.get("male", True), params.get("motion"))
    acts = clips.pop("actions")
    rig.animation_data.action = acts[1]     # idle pose for previews
    bpy.context.scene.frame_set(1)
    rig["vyr_clips"] = clips
    info = {"garments": ginfo, "assembled_triangles": tris_full, "decimate_ratio": ratio, "clips": clips,
            "bones": len(rig.data.bones), "texture_px": tex_px}
    return [rig, obj], info
