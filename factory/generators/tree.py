"""Broadleaf street tree grown by space colonisation (Runions et al. 2007), deterministic per seed.

Pipeline: attractor cloud in a crown envelope -> branch skeleton -> pipe-model radii (da Vinci
exponent) -> generalised-cylinder bark mesh with world-scaled UVs -> alpha-tested leaf-cluster
cards with normals bent outward from the crown centre (soft, volumetric canopy shading).
LOD0 / LOD1 come from the same skeleton with different pruning; LOD2 is a cross-plane impostor
rendered from LOD0 (see run.py).

Blender space: Z up, pivot at the base of the trunk.
"""
from __future__ import annotations

import math

import numpy as np

from .. import bl
from ..bl import MeshBuilder


def grow(params: dict, rng: np.random.Generator):
    crown_c = np.array(params.get("crown_center", [0.0, 0.0, 5.2]))
    crown_r = np.array(params.get("crown_radii", [3.1, 3.1, 2.5]))
    n_attr = params.get("attractors", 2600)
    influence = params.get("influence_m", 1.7)
    kill = params.get("kill_m", 0.36)
    step = params.get("step_m", 0.2)
    trunk_h = params.get("trunk_m", 2.6)
    tropism = np.array(params.get("tropism", [0.0, 0.0, 0.12]))

    # crown envelope: squashed ellipsoid, flatter underside, density biased to the shell
    d = rng.normal(size=(n_attr * 3, 3))
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    r = 0.35 + 0.65 * rng.uniform(0, 1, n_attr * 3) ** 0.45
    pts = d * r[:, None] * crown_r
    pts[:, 2] = np.where(pts[:, 2] < 0, pts[:, 2] * 0.65, pts[:, 2])
    lobes = rng.normal(size=(5, 3)) * crown_r * 0.45  # irregular silhouette: carve some lobes
    keep = np.ones(len(pts), bool)
    for lb in lobes[:2]:
        keep &= np.linalg.norm(pts - lb * 1.8, axis=1) > crown_r.mean() * 0.7
    attr = (pts[keep][:n_attr] + crown_c)

    lean = rng.normal(0, 0.05, 2)
    nodes = [np.zeros(3)]
    parent = [-1]
    z = 0.0
    while z < trunk_h:
        z += step
        p = np.array([lean[0] * z + math.sin(z * 1.3) * 0.03, lean[1] * z, z])
        nodes.append(p)
        parent.append(len(nodes) - 2)

    for _ in range(params.get("iterations", 160)):
        if len(attr) == 0:
            break
        N = np.asarray(nodes)
        diff = attr[:, None, :] - N[None, :, :]
        dist = np.linalg.norm(diff, axis=2)
        nearest = dist.argmin(1)
        nd = dist[np.arange(len(attr)), nearest]
        active = nd < influence
        if not active.any():
            # grow the leader toward the crown if nothing is in reach yet
            tip = len(nodes) - 1
            nodes.append(N[tip] + np.array([0, 0, step]))
            parent.append(tip)
            continue
        grown = 0
        for ni in np.unique(nearest[active]):
            sel = active & (nearest == ni)
            v = (attr[sel] - N[ni])
            v = (v / np.linalg.norm(v, axis=1, keepdims=True)).sum(0)
            v = v / (np.linalg.norm(v) + 1e-9) + tropism + rng.normal(0, 0.08, 3)
            v /= np.linalg.norm(v)
            newp = N[ni] + v * step
            nodes.append(newp)
            parent.append(int(ni))
            grown += 1
        N = np.asarray(nodes)
        dmin = np.linalg.norm(attr[:, None, :] - N[None, -grown:, :], axis=2).min(1)
        attr = attr[(dmin > kill)]
        attr = attr[np.linalg.norm(attr[:, None, :] - N[None, :, :], axis=2).min(1) > kill]
    N = np.asarray(nodes)
    P = np.asarray(parent)

    # smooth positions slightly (Laplacian along parent links), keep the root fixed
    for _ in range(2):
        S = N.copy()
        for i in range(1, len(N)):
            S[i] = N[i] * 0.6 + N[P[i]] * 0.4 if P[i] >= 0 else N[i]
        S[: int(trunk_h / step) + 1] = N[: int(trunk_h / step) + 1]
        N = N * 0.5 + S * 0.5

    # pipe-model radii
    r_tip = params.get("tip_radius_m", 0.007)
    expo = params.get("pipe_exponent", 2.45)
    R = np.full(len(N), r_tip)
    acc = np.zeros(len(N))
    for i in range(len(N) - 1, 0, -1):
        R[i] = max(R[i], acc[i] ** (1 / expo)) if acc[i] > 0 else R[i]
        acc[P[i]] += R[i] ** expo
    R[0] = max(R[0], acc[0] ** (1 / expo))
    # calibrate to a target trunk calibre while keeping twigs visible
    R = R * (params.get("trunk_radius_m", 0.16) / R[0])
    R = np.maximum(R, params.get("min_radius_m", 0.006))
    flare = np.clip(0.6 - N[:, 2], 0, None) * params.get("flare", 0.9)
    R *= 1 + flare
    children = [[] for _ in range(len(N))]
    for i in range(1, len(N)):
        children[P[i]].append(i)
    return N, P, R, children, crown_c, crown_r


def branches(N, P, R, children, min_r, stride):
    """Decompose the skeleton into chains (main child continues the chain)."""
    out = []
    stack = [0]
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
    return out


def sides_for(r, lod):
    s = 12 if r > 0.12 else 9 if r > 0.06 else 7 if r > 0.03 else 5 if r > 0.015 else 4
    return max(3, s - (3 if lod else 0) if s > 5 else s - (1 if lod else 0))


def bark_mesh(mb: MeshBuilder, N, R, chains, lod, crown=None):
    for chain in chains:
        pts = N[chain]
        rad = R[chain]
        sides = sides_for(rad[0], lod)
        # parallel-transport frames
        t = np.gradient(pts, axis=0)
        t /= np.linalg.norm(t, axis=1, keepdims=True) + 1e-9
        ref = np.array([1.0, 0.0, 0.0]) if abs(t[0][0]) < 0.9 else np.array([0.0, 1.0, 0.0])
        n = np.cross(t[0], ref)
        n /= np.linalg.norm(n)
        rings = []
        vlen = 0.0
        vs = []
        for i, p in enumerate(pts):
            if i:
                b = np.cross(t[i - 1], t[i])
                if np.linalg.norm(b) > 1e-6:
                    b /= np.linalg.norm(b)
                    ang = math.acos(np.clip(np.dot(t[i - 1], t[i]), -1, 1))
                    n = n * math.cos(ang) + np.cross(b, n) * math.sin(ang) + b * np.dot(b, n) * (1 - math.cos(ang))
                vlen += np.linalg.norm(pts[i] - pts[i - 1])
            bn = np.cross(t[i], n)
            ring = [p + (n * math.cos(a) + bn * math.sin(a)) * rad[i] for a in np.linspace(0, 2 * math.pi, sides, endpoint=False)]
            rings.append((ring, [(n * math.cos(a) + bn * math.sin(a)) for a in np.linspace(0, 2 * math.pi, sides, endpoint=False)]))
            vs.append(vlen)
        u_rep = max(1, round(2 * math.pi * rad[0] / 0.45))
        for i in range(len(rings) - 1):
            (ra, na), (rb, nb) = rings[i], rings[i + 1]
            for k in range(sides):
                k1 = (k + 1) % sides
                uv = [(k / sides * u_rep, vs[i] / 0.9), ((k + 1) / sides * u_rep, vs[i] / 0.9),
                      ((k + 1) / sides * u_rep, vs[i + 1] / 0.9), (k / sides * u_rep, vs[i + 1] / 0.9)]
                quad = [ra[k], ra[k1], rb[k1], rb[k]]
                cols = None
                if crown is not None:
                    cols = [(g, g, g) for g in (max(0.45, crown_ao(q, *crown, floor=0.45)) for q in quad)]
                mb.poly(quad, "bark", uv=uv, smooth=True,
                        loop_normals=[tuple(na[k]), tuple(na[k1]), tuple(nb[k1]), tuple(nb[k])],
                        normal=na[k] + na[k1], colors=cols)


def crown_ao(p, crown_c, crown_r, floor=0.32):
    """Cheap baked occlusion for a crown: dark in the core and underside, bright on the sunlit shell."""
    d = np.linalg.norm((p - crown_c) / crown_r)
    up = np.clip(((p[2] - crown_c[2]) / crown_r[2] + 1) / 2, 0, 1)
    ao = floor + (1 - floor) * np.clip(d, 0, 1) ** 1.6
    return float(np.clip(ao * (0.72 + 0.28 * up), floor, 1.0))


def leaf_cards(mb: MeshBuilder, N, P, R, children, crown_c, crown_r, rng, count, size, normal_bend=0.75):
    # leaf-bearing nodes: within a few segments of a branch tip (topological, scale-free)
    height = np.zeros(len(N), int)
    for i in range(len(N) - 1, 0, -1):
        height[P[i]] = max(height[P[i]], height[i] + 1)
    cand = [i for i in range(1, len(N)) if height[i] <= 4 and N[i][2] > crown_c[2] - crown_r[2] * 0.95]
    cand = np.asarray(cand)
    w = 1.0 / (1.0 + height[cand])
    pick = list(rng.choice(cand, size=count, replace=count > len(cand), p=w / w.sum()))
    up = np.array([0.0, 0.0, 1.0])
    for i in pick:
        p = N[i]
        d = N[i] - N[P[i]]
        d /= np.linalg.norm(d) + 1e-9
        out = (p - crown_c) / (crown_r + 1e-9)
        out /= np.linalg.norm(out) + 1e-9
        axis = d * 0.55 + out * 0.45 + up * rng.uniform(-0.1, 0.25)
        axis /= np.linalg.norm(axis)
        side = np.cross(axis, rng.normal(size=3))
        side /= np.linalg.norm(side) + 1e-9
        s = size * rng.uniform(0.75, 1.2)
        a = p - side * s / 2 - axis * s * 0.08
        b = p + side * s / 2 - axis * s * 0.08
        c, e = b + axis * s, a + axis * s
        q = int(rng.integers(0, 4))
        u0, v0 = (q % 2) * 0.5, (0.5 if q < 2 else 0.0)
        uv = [(u0, v0), (u0 + 0.5, v0), (u0 + 0.5, v0 + 0.5), (u0, v0 + 0.5)]
        tint_ = np.array([1.0, 1.0, 1.0]) * rng.uniform(0.85, 1.1) + np.array([0.06, 0.04, -0.04]) * rng.uniform(-1, 1)
        cols = [tuple(np.clip(tint_ * crown_ao(v, crown_c, crown_r), 0, 1)) for v in (a, b, c, e)]
        lns = []
        face_n = np.cross(side, axis)
        if np.dot(face_n, out) < 0:
            face_n = -face_n
        for v in (a, b, c, e):
            sph = (v - crown_c) / crown_r
            sph /= np.linalg.norm(sph) + 1e-9
            nn = sph * normal_bend + face_n * (1 - normal_bend)
            lns.append(tuple(nn / np.linalg.norm(nn)))
        mb.poly([a, b, c, e], "leaf", uv=uv, loop_normals=lns, normal=face_n, colors=cols)


def materials(tex: dict, params: dict) -> dict:
    M = bl.MatSpec
    return {
        "bark": M("vyr_bark", tex=tex["bark"], tile_m=1.0, rough=0.9, vertex_color=True),
        "leaf": M("vyr_leaf_broadleaf", tex=tex["leaf_atlas"], tile_m=1.0, rough=0.55, alpha_clip=True, double_sided=True, vertex_color=True),
    }


def build(params: dict, tex: dict, lod: int, seed: int):
    rng = np.random.default_rng(seed)
    N, P, R, children, cc, cr = grow(params, rng)
    mats = materials(tex, params)
    mb = MeshBuilder(mats)
    lrng = np.random.default_rng(seed + 1000)
    if lod == 0:
        chains = branches(N, P, R, children, min_r=params.get("lod0_min_branch_r", 0.02), stride=2)
        bark_mesh(mb, N, R, chains, 0, crown=(cc, cr))
        leaf_cards(mb, N, P, R, children, cc, cr, lrng, params.get("lod0_cards", 650), params.get("card_m", 0.95))
    else:
        chains = branches(N, P, R, children, min_r=params.get("lod1_min_branch_r", 0.035), stride=4)
        bark_mesh(mb, N, R, chains, 1, crown=(cc, cr))
        n = params.get("lod1_cards", 200)
        leaf_cards(mb, N, P, R, children, cc, cr, lrng, n, params.get("card_m", 0.95) * math.sqrt(params.get("lod0_cards", 650) / n) * 0.8)
    obj = mb.build(params.get("name", "tree"), {k: bl.make_material(v) for k, v in mats.items()})
    return [obj], {"skeleton_nodes": int(len(N)), "branch_chains": len(chains)}


def impostor_mesh(png_path, width, height, name="impostor"):
    """LOD2: two crossed alpha-tested quads carrying a render of LOD0 (pivot at the trunk base)."""
    spec = bl.MatSpec("vyr_tree_impostor", tex={"base": png_path}, tile_m=1.0, rough=0.8, alpha_clip=True, double_sided=True)
    mb = MeshBuilder({"imp": spec})
    w = width / 2
    for ang in (0.0, math.pi / 2):
        c, s_ = math.cos(ang), math.sin(ang)
        pts = [(-w * c, -w * s_, 0), (w * c, w * s_, 0), (w * c, w * s_, height), (-w * c, -w * s_, height)]
        mb.poly(pts, "imp", uv=[(0, 0), (1, 0), (1, 1), (0, 1)])
    obj = mb.build(name, {"imp": bl.make_material(spec)})
    return [obj]
