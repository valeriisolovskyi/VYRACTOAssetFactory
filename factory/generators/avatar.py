"""Avatar prototype (2026-12-09): the factory character, upgraded with separate card / cloth layers.

Builds on generators/human.py (MakeHuman CC0 body, rig, painted skin, jeans, sneakers) and adds:
  * hair cards   : guide strands grown over the scalp along a combing field, turned into layered
                   alpha cards that sample a procedurally drawn strand atlas (no shell "helmet");
  * eyebrows     : small strand cards laid along a brow arc projected onto the skin;
  * eyelashes    : the MakeHuman eyelash helper strips (CC0), textured with lash strands;
  * cloth top    : a separate garment mesh: the body shell is inflated with ease, smoothed into
                   fabric, draped with Blender cloth simulation against the body (gravity, pinned
                   at the shoulders), given thickness + a clean hem, and skinned by weight transfer;
                   it gets its own knit material (tiling) instead of the body atlas.
Everything is skinned to the same 53-bone game_engine rig, so the clips from human_anim apply.
"""
from __future__ import annotations

import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from PIL import Image

from factory import mh
from factory.generators import human
from factory.generators.human import smoothstep


# ------------------------------------------------------------------ strand atlas

def strand_atlas(path: Path, color, n: int = 1024, seed: int = 7, core=0.95, clump_strands=170, tint=1.0) -> Path:
    """RGBA atlas, 4 columns: 0-1 hair clumps (long), 2 brow strands (short, fine), 3 lashes.
    Strands are splatted as thin wavy lines; alpha tapers to the tip (v = 1 at the top of the image
    is the root, image row 0 = v 1)."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((n, n), np.float32)      # coverage
    shade = np.zeros((n, n), np.float32)    # per-strand brightness * coverage
    cw = n // 4

    def strand(x0, x1, length, width, bright, wave, col0, col1):
        steps = int(length * n * 1.5)
        t = np.linspace(0, 1, steps)
        x = x0 + (x1 - x0) * t + wave * np.sin(t * rng.uniform(2, 6) + rng.uniform(0, 6.3))
        y = (n - 1) * (1 - t * length)            # root at the bottom row (v = 0)
        xi = np.clip(x, col0, col1 - 1)
        a = (1 - t ** 3) ** 0.8 * (0.85 + 0.15 * rng.random())
        for dx in range(-1, 2):
            w = np.clip(width - abs(dx) * 0.6, 0, 1)
            if w <= 0:
                continue
            xs = np.clip(np.round(xi + dx).astype(int), col0, col1 - 1)
            ys = np.clip(np.round(y).astype(int), 0, n - 1)
            np.maximum.at(acc, (ys, xs), a * w)
            np.add.at(shade, (ys, xs), bright * a * w * 0.5)

    # hair clumps: columns 0-1 hold 8 clump variants (each 1/16 of the width = 64 px at 1024).
    # Each lock has a soft solid core (clean, readable silhouette: tapered lock shape) with
    # individual strands drawn over it for detail and a few stray strands outside.
    cl = n // 16
    core_k = core
    core = np.zeros((n, n), np.float32)
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    tt = 1 - yy / (n - 1)                                  # 0 root (bottom row) .. 1 tip
    for k in range(8):
        c0, c1 = k * cl, (k + 1) * cl
        mid = (c0 + c1) / 2 + rng.normal(0, 2)
        bend = rng.normal(0, cl * 0.08)
        tip_len = rng.uniform(0.8, 0.97)
        half = cl * 0.42 * np.clip(1 - (tt / tip_len) ** 2.2, 0, 1) ** 0.6
        cx = mid + bend * tt ** 2
        d = np.abs(xx - cx) - half
        lock = np.clip(0.5 - d / 2.5, 0, 1) * ((xx >= c0) & (xx < c1))
        core = np.maximum(core, lock)
        for _ in range(clump_strands):
            x0 = mid + rng.normal(0, cl * 0.2)
            x1 = mid + bend + (x0 - mid) * rng.uniform(0.2, 0.6)
            strand(x0, x1, rng.uniform(0.75, 1.0) * tip_len, rng.uniform(1.0, 1.6), rng.uniform(0.75, 1.25), rng.uniform(0.2, 0.8), c0 + 1, c1 - 1)
    acc[:, : n // 2] = np.maximum(acc[:, : n // 2], core[:, : n // 2] * core_k)
    shade[:, : n // 2] += (core[:, : n // 2] * 0.95 - np.minimum(core[:, : n // 2] * 0.95, 0)) * 0.0
    # brows: column 2, short strands
    for _ in range(700):
        c0, c1 = 2 * cw, 3 * cw
        x0 = rng.uniform(c0 + 4, c1 - 4)
        strand(x0, x0 + rng.normal(0, 10), rng.uniform(0.45, 0.95), rng.uniform(0.7, 1.2), rng.uniform(0.8, 1.2), rng.uniform(0, 2), c0, c1)
    # lashes: column 3, curved strands
    for _ in range(70):
        c0, c1 = 3 * cw, 4 * cw
        x0 = rng.uniform(c0 + 4, c1 - 4)
        strand(x0, x0 + rng.normal(0, 10), rng.uniform(0.5, 0.95), rng.uniform(0.8, 1.1), 0.6, rng.uniform(1, 3), c0, c1)

    cov = np.clip(acc, 0, 1)
    br = np.where(shade > 1e-4, shade / np.maximum(acc, 1e-4), 0.85)
    br = np.where((shade < 0.2 * acc), 0.8 + 0.1 * rng.random(acc.shape), br)
    br = np.clip(br, 0.5, 1.4)
    srgb = np.array(color, np.float32)          # recipe colours are sRGB
    rows = np.linspace(1, 0, n)[:, None]                 # v: 0 root (bottom) .. 1 tip (top)
    root_dark = 0.7 + 0.3 * smoothstep(0.0, 0.35, 1 - rows)   # darker towards the root
    rgb = srgb[None, None, :] * (br * root_dark * tint)[..., None]
    # columns 2-3 (brows, lashes) a touch darker
    img = np.dstack([np.clip(rgb, 0, 1), cov])
    Image.fromarray((img * 255).astype(np.uint8), "RGBA").save(path)
    return path


def knit_textures(out_dir: Path, color, n: int = 512, seed: int = 3) -> dict:
    """Tiling jersey knit: colour with heather noise + a normal map of fine wales (columns of V loops)."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    wales = 64                                    # loops across one tile
    u = (xx / n * wales) % 1.0
    v = (yy / n * wales * 1.4) % 1.0
    loop = np.abs(u - 0.5) * 2                    # V-shaped loop profile
    h = 1 - np.abs((loop + v * 0.35) % 1.0 - 0.5) * 2
    h = h * 0.6 + 0.4 * np.sin(u * math.pi) ** 2
    noise = rng.normal(0, 1, (n, n)).astype(np.float32)
    k = np.fft.fftfreq(n)
    kk = np.sqrt(k[None, :] ** 2 + k[:, None] ** 2)
    low = np.real(np.fft.ifft2(np.fft.fft2(noise) * np.exp(-(kk * 40) ** 2)))
    low = (low - low.min()) / (np.ptp(low) + 1e-9)
    srgb = np.array(color, np.float32)
    col = srgb[None, None, :] * (0.88 + 0.1 * h + 0.12 * (low - 0.5))[..., None]
    gy, gx = np.gradient(h * 1.4)
    nrm = np.dstack([-gx, gy, np.ones_like(h)])
    nrm /= np.linalg.norm(nrm, axis=2, keepdims=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    p_col, p_nrm = out_dir / "knit_base.png", out_dir / "knit_normal.png"
    Image.fromarray((np.clip(col, 0, 1) * 255).astype(np.uint8)).save(p_col)
    Image.fromarray(((nrm * 0.5 + 0.5) * 255).astype(np.uint8)).save(p_nrm)
    return {"base": p_col, "normal": p_nrm}


# ------------------------------------------------------------------ helpers

def skin_bvh(B: human.Body):
    bm = mh.basemesh()
    polys = [bm.faces[i] for i in B.body_faces]
    return BVHTree.FromPolygons([Vector(p) for p in B.v], polys, all_triangles=False)


def new_mesh_obj(name, verts, faces, uvs=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, p)) for p in verts], [], faces)
    if uvs is not None:
        uvl = me.uv_layers.new(name="UVMap")
        uvl.data.foreach_set("uv", [c for f in uvs for xy in f for c in xy])
    me.polygons.foreach_set("use_smooth", [True] * len(faces))
    me.validate()
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def bind(obj, rig, weights_per_vertex):
    """weights_per_vertex: list of {bone: w}. Parent to rig with an Armature modifier."""
    groups = {}
    for vi, wd in enumerate(weights_per_vertex):
        s = sum(wd.values()) or 1.0
        for b, w in sorted(wd.items(), key=lambda kv: -kv[1])[:4]:
            if b not in groups:
                groups[b] = obj.vertex_groups.new(name=b)
            groups[b].add([vi], w / s, "REPLACE")
    obj.parent = rig
    md = obj.modifiers.new("Armature", "ARMATURE")
    md.object = rig


def acc_material(name, m: dict):
    """Solid accessory material. m: kind (metal|plastic|lens|fabric), color (sRGB), rough."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    b = mat.node_tree.nodes["Principled BSDF"]
    lin = [c ** 2.2 for c in m["color"]]
    b.inputs["Base Color"].default_value = (*lin, 1.0)
    b.inputs["Roughness"].default_value = m.get("rough", 0.5)
    b.inputs["Metallic"].default_value = 1.0 if m["kind"] == "metal" else 0.0
    if m.get("tex"):
        nt = mat.node_tree
        tb = nt.nodes.new("ShaderNodeTexImage")
        tb.image = bpy.data.images.load(str(m["tex"]["base"]), check_existing=True)
        nt.links.new(tb.outputs["Color"], b.inputs["Base Color"])
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = bpy.data.images.load(str(m["tex"]["normal"]), check_existing=True)
        tn.image.colorspace_settings.name = "Non-Color"
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    mat.use_backface_culling = False
    return mat


def card_material(name, atlas: Path, cutoff=0.4, rough=0.55, spec=0.35):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    t = nt.nodes.new("ShaderNodeTexImage")
    t.image = bpy.data.images.load(str(atlas), check_existing=True)
    t.image.alpha_mode = "STRAIGHT"
    nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
    # glTF exporter: alpha through "1 - (a < cutoff)" -> alphaMode MASK with alphaCutoff
    lt = nt.nodes.new("ShaderNodeMath")
    lt.operation = "LESS_THAN"
    lt.inputs[1].default_value = cutoff
    inv = nt.nodes.new("ShaderNodeMath")
    inv.operation = "SUBTRACT"
    inv.inputs[0].default_value = 1.0
    nt.links.new(t.outputs["Alpha"], lt.inputs[0])
    nt.links.new(lt.outputs[0], inv.inputs[1])
    nt.links.new(inv.outputs[0], bsdf.inputs["Alpha"])
    bsdf.inputs["Roughness"].default_value = rough
    m.use_backface_culling = False
    try:
        m.surface_render_method = "DITHERED"
    except Exception:
        pass
    return m


def add_card(V, F, UV, W, pts, side_vecs, widths, uv_rect, bone_w):
    """Ribbon through pts (k,3); side_vecs (k,3) unit; widths (k,). uv_rect=(u0,u1,v0,v1)."""
    u0, u1, v0, v1 = uv_rect
    k = len(pts)
    base = len(V)
    for i in range(k):
        t = i / (k - 1)
        for s, u in ((-0.5, u0), (0.5, u1)):
            V.append(pts[i] + side_vecs[i] * widths[i] * s)
            W.append(bone_w)
        UV.append(None)  # per-face uvs filled below
        UV.pop()
    for i in range(k - 1):
        a, b, c, d = base + 2 * i, base + 2 * i + 1, base + 2 * i + 3, base + 2 * i + 2
        ta, tb = i / (k - 1), (i + 1) / (k - 1)
        F.append([a, b, c, d])
        UV.append([(u0, v0 + (v1 - v0) * ta), (u1, v0 + (v1 - v0) * ta), (u1, v0 + (v1 - v0) * tb), (u0, v0 + (v1 - v0) * tb)])


def add_lock(V, F, UV, W, pts, side_vecs, up_vecs, widths, thick_ratio, uv_rect, bone_w, ring=6):
    """Solid sculpted lock: a flattened tube (ellipse ring) along pts, tapering to a point at the
    tip. Opaque, smooth-shaded: a clean silhouette (stylised-realistic hair, no alpha cards)."""
    u0, u1, v0, v1 = uv_rect
    k = len(pts)
    base = len(V)
    for i in range(k):
        for j in range(ring + 1):                       # duplicate seam column for UVs
            a = 2 * math.pi * j / ring
            off = side_vecs[i] * math.cos(a) * widths[i] * 0.5 + up_vecs[i] * math.sin(a) * widths[i] * 0.5 * thick_ratio
            V.append(pts[i] + off)
            W.append(bone_w)
    for i in range(k - 1):
        for j in range(ring):
            a = base + i * (ring + 1) + j
            b = a + 1
            c = b + (ring + 1)
            d = a + (ring + 1)
            F.append([a, b, c, d])
            ua, ub = u0 + (u1 - u0) * j / ring, u0 + (u1 - u0) * (j + 1) / ring
            va, vb = v0 + (v1 - v0) * i / (k - 1), v0 + (v1 - v0) * (i + 1) / (k - 1)
            UV.append([(ua, va), (ub, va), (ub, vb), (ua, vb)])


# ------------------------------------------------------------------ hair cards

def hair_cards(B: human.Body, spec: dict, rng, shell=None) -> tuple:
    """`shell`: BVH of the hair-mass garment; cards then root on (and follow) its surface."""
    bm = mh.basemesh()
    skin = skin_bvh(B)
    tree = shell or skin
    masks = human.region_masks(B, {"hair": spec["shell"]})
    hm = masks["hair"]
    faces = [bm.faces[i] for i in B.body_faces if min(hm[bm.faces[i]]) > 0.5]
    P = B.v
    tri_a, tri_c = [], []
    for f in faces:
        p = P[f]
        a = np.linalg.norm(np.cross(p[1] - p[0], p[2] - p[0])) * (2 if len(f) == 4 else 1) / 2
        tri_a.append(a)
        tri_c.append(f)
    tri_a = np.array(tri_a)
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    top = B.lm["head_top"]
    crown = np.array([spec.get("whorl_x", 0.015), top[1] + spec.get("whorl_back", 0.05), top[2] - 0.01])
    brow_z = c[2] + 0.03
    V, F, UV, W = [], [], [], []
    count = spec.get("cards", 700)
    choice = rng.choice(len(tri_c), size=count, p=tri_a / tri_a.sum())
    head_w = {"head": 1.0}
    made = 0
    for ci in choice:
        f = tri_c[ci]
        bc = rng.dirichlet(np.ones(len(f)))
        root = (P[f] * bc[:, None]).sum(0)
        loc, nrm, _, _ = skin.find_nearest(Vector(root))
        if loc is None:
            continue
        root = np.array(loc)
        if shell is not None:
            hit = shell.ray_cast(Vector(root + np.array(nrm) * 0.06), -Vector(nrm), 0.08)
            if hit[0] is None:
                continue
            root = np.array(hit[0])
        rel_front = c[1] - root[1]                 # >0 towards the face
        on_top = smoothstep(c[2] + 0.07, c[2] + 0.12, root[2])
        if spec.get("top_only"):
            in_top = root[2] > c[2] + spec.get("top_min", 0.085) or (rel_front > 0.0 and abs(root[0]) < spec.get("front_half_w", 0.055))
            if not in_top:
                continue
        side = 1 - on_top
        L = rng.uniform(*spec["len_top"]) * on_top + rng.uniform(*spec["len_side"]) * side
        layer = rng.random()
        off0 = (0.0012 + 0.004 * layer) * (0.35 + 0.65 * on_top)
        vol = spec.get("volume", 0.012) * (0.4 + 0.6 * layer) * (0.35 + 0.65 * on_top)
        segs = spec.get("segments", 5)
        pts, sides, ups = [], [], []
        p = root.copy()
        # combing field: away from the whorl, top sweeps back/sideways (or forward for a fringe)
        sweep = np.array(spec.get("sweep", [0.0, 0.6, 0.15]))
        for i in range(segs):
            t = i / (segs - 1)
            loc, n, _, _ = tree.find_nearest(Vector(p))
            n = np.array(n)
            d = p - crown
            d = d - n * (d @ n)
            d = d / (np.linalg.norm(d) + 1e-9)
            d2 = sweep - n * (sweep @ n)
            d2 = d2 / (np.linalg.norm(d2) + 1e-9)
            mix = spec.get("sweep_mix", 0.7) * (1.0 if spec.get("top_only") else on_top)
            if d @ d2 >= 0:
                d = d * (1 - mix) + d2 * mix
            else:                                    # opposed (front of a swept-back top): no cancelling blend
                d = d2 if mix > 0.35 else d
            d += np.array([0, 0, -1]) * 0.12 * side * t          # gravity on the sides
            d = d - n * (d @ n)
            d /= np.linalg.norm(d) + 1e-9
            q = np.array(loc) + n * (off0 + vol * math.sin(min(t, 0.7) / 0.7 * math.pi / 2) * (1 - 0.3 * t))
            pts.append(q)
            sides.append(np.cross(n, d))
            ups.append(n)
            p = np.array(loc) + d * (L / (segs - 1))
        pts = np.array(pts)
        # hairline guard: front strands must not fall onto the forehead
        if rel_front > 0.03 and pts[:, 2].min() < brow_z + spec.get("fringe_floor", 0.035):
            keep = pts[:, 2] >= brow_z + spec.get("fringe_floor", 0.035)
            if keep.sum() < 2:
                continue
            pts = pts[keep]
            sides = [s for s, k in zip(sides, keep) if k]
            ups = [u for u, k in zip(ups, keep) if k]
        nape = c[2] + spec["shell"].get("back", -0.075) - 0.004
        keep = pts[:, 2] >= nape
        if keep.sum() < 2:
            continue
        pts = pts[keep]
        sides = [s for s, k in zip(sides, keep) if k]
        ups = [u for u, k in zip(ups, keep) if k]
        sides = np.array(sides)
        sides /= np.linalg.norm(sides, axis=1, keepdims=True) + 1e-9
        wid = rng.uniform(*spec.get("width", [0.012, 0.02]))
        widths = wid * np.linspace(1.0, 0.55, len(pts))
        k = rng.integers(0, 8)
        u0 = k / 16
        if spec.get("mode") == "locks":
            widths = wid * np.clip(1.0 - np.linspace(0, 1, len(pts)) ** 1.6, 0.02, 1) ** 0.7
            add_lock(V, F, UV, W, pts, sides, np.array(ups), widths, spec.get("thick_ratio", 0.4),
                     (u0 + 0.01, u0 + 1 / 16 - 0.01, 0.0, 0.6), head_w, spec.get("ring", 6))
        else:
            add_card(V, F, UV, W, pts, sides, widths, (u0, u0 + 1 / 16, 0.0, 0.97), head_w)
        made += 1
    return V, F, UV, W, made


def eyebrows(B: human.Body, spec: dict, rng):
    tree = skin_bvh(B)
    V, F, UV, W = [], [], [], []
    for side, e in (("l", B.lm["eye_l"]), ("r", B.lm["eye_r"])):
        sx = 1.0 if e[0] > 0 else -1.0
        for _ in range(spec.get("tufts", 70)):
            t = rng.random()                                    # 0 inner .. 1 outer
            x = e[0] + sx * (-0.017 + 0.042 * t)
            z = e[2] + spec.get("height", 0.019) + 0.007 * math.sin(min(t / 0.7, 1) * math.pi / 2) - 0.006 * max(t - 0.7, 0) / 0.3
            z += rng.normal(0, 0.0018) * (1 - 0.5 * t)
            hit = tree.ray_cast(Vector((x, e[1] - 0.2, z)), Vector((0, 1, 0)), 0.4)
            if hit[0] is None:
                continue
            p, n = np.array(hit[0]), np.array(hit[1])
            # direction: inner tufts point up, outer ones sweep outwards and slightly down
            ang = math.radians(80 - 75 * t ** 0.7)
            d = np.array([sx * math.cos(ang), 0.0, math.sin(ang)])
            d = d - n * (d @ n)
            d /= np.linalg.norm(d)
            L = rng.uniform(*spec.get("length", [0.005, 0.009]))
            pts = np.array([p + n * 0.0006, p + d * L * 0.5 + n * 0.0009, p + d * L + n * 0.0008])
            s = np.cross(n, d)
            s /= np.linalg.norm(s)
            wid = rng.uniform(*spec.get("width", [0.002, 0.0032]))
            u0 = 0.5 + rng.uniform(0, 0.2)
            add_card(V, F, UV, W, pts, np.array([s] * 3), np.array([wid, wid * 0.8, wid * 0.5]), (u0, u0 + 0.04, 0.0, 0.9), {"head": 1.0})
    return V, F, UV, W


def eyelashes(B: human.Body):
    bm = mh.basemesh()
    V, F, UV, W = [], [], [], []
    for g in ("helper-l-eyelashes-2", "helper-r-eyelashes-2"):          # upper lashes only
        fs = bm.faces_in(g)
        vs = bm.group_vertices(g)
        eye = B.lm["eye_l"] if "-l-" in g else B.lm["eye_r"]
        P = B.v[vs]
        d = np.linalg.norm(P - eye, axis=1)
        x = P[:, 0]
        vmap = {}
        for i, vi in enumerate(vs):
            vmap[vi] = len(V)
            V.append(B.v[vi])
            W.append({"head": 1.0})
        uu = (x - x.min()) / (np.ptp(x) + 1e-9)
        vv = (d - d.min()) / (np.ptp(d) + 1e-9)
        uvd = {vi: (0.76 + 0.22 * uu[i], 0.05 + 0.85 * vv[i]) for i, vi in enumerate(vs)}
        for fi in fs:
            f = bm.faces[fi]
            F.append([vmap[i] for i in f])
            UV.append([uvd[i] for i in f])
    return V, F, UV, W


# ------------------------------------------------------------------ cloth top

def taubin(bmx, iters: int, lam=0.5, mu=-0.53):
    """Taubin (lambda|mu) smoothing of the interior vertices: removes small bumps (nipples, pec and
    ab definition) without the shrinkage of plain Laplacian smoothing."""
    bmx.verts.index_update()
    X = np.array([v.co[:] for v in bmx.verts])
    nb = [[e.other_vert(v).index for e in v.link_edges] for v in bmx.verts]
    free = np.array([not v.is_boundary and len(n) > 0 for v, n in zip(bmx.verts, nb)])
    deg = np.array([max(len(n), 1) for n in nb], float)
    rows = np.repeat(np.arange(len(nb)), [len(n) for n in nb])
    cols = np.array([c for n in nb for c in n], int)
    for _ in range(iters):
        for f in (lam, mu):
            acc = np.zeros_like(X)
            np.add.at(acc, rows, X[cols])
            L = acc / deg[:, None] - X
            X[free] += f * L[free]
    for v, p in zip(bmx.verts, X):
        v.co = p


def cloth_top(B: human.Body, spec: dict, body_obj_rest, off):
    """Separate draped garment. Returns the object (rest pose, pivot space) with UVs."""
    bm = mh.basemesh()
    masks = human.region_masks(B, {"top": spec["region"]})
    m = masks["top"]
    fids = [i for i in B.body_faces if min(m[bm.faces[i]]) > 0.5]
    used = sorted({v for i in fids for v in bm.faces[i]})
    remap = {v: k for k, v in enumerate(used)}
    verts = B.v[used].copy()
    faces = [[remap[v] for v in bm.faces[i]] for i in fids]
    obj = new_mesh_obj("top_cloth", verts - off, faces)
    # inflate + smooth into fabric (removes navel, nipples, muscle detail), then subdivide for the sim
    bpy.context.view_layer.objects.active = obj
    me = obj.data
    bmx = bmesh.new()
    bmx.from_mesh(me)
    bmx.normal_update()
    taubin(bmx, spec.get("smooth", 12))
    bmx.normal_update()
    # clean openings: Laplacian smoothing along the boundary loops only (neckline, armholes, hems)
    bverts = [v for v in bmx.verts if v.is_boundary]
    for _ in range(spec.get("edge_smooth", 25)):
        new = {}
        for v in bverts:
            nb = [e.other_vert(v) for e in v.link_edges if e.is_boundary]
            if len(nb) == 2:
                new[v] = v.co * 0.5 + (nb[0].co + nb[1].co) * 0.25
        for v, c in new.items():
            v.co = c
    bmx.normal_update()
    ease = spec.get("ease", 0.018)
    for v in bmx.verts:
        v.co += v.normal * ease
    bmesh.ops.subdivide_edges(bmx, edges=bmx.edges[:], cuts=1, use_grid_fill=True)
    for _ in range(4):
        bmesh.ops.smooth_vert(bmx, verts=[v for v in bmx.verts if not v.is_boundary], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    # extend the hem a little (straight down) so the tee hangs below the belt line
    bnd = [e for e in bmx.edges if e.is_boundary]
    hem_z = B.lm["hip_l"][2] - off[2] + 0.06
    hem_edges = [e for e in bnd if all(v.co.z < hem_z for v in e.verts)]
    ext = bmesh.ops.extrude_edge_only(bmx, edges=hem_edges)
    new_v = [g for g in ext["geom"] if isinstance(g, bmesh.types.BMVert)]
    for v in new_v:
        v.co.z -= spec.get("hem_drop", 0.045)
    bmx.to_mesh(me)
    bmx.free()
    me.update()

    # UVs: smart project (fabric tiles, so seams matter little)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")

    # pin group: shoulders + neckline (top of the garment), soft falloff
    co = np.array([v.co for v in me.vertices])
    neck_z = B.lm["neck_base"][2] - off[2]
    pin = smoothstep(neck_z - 0.10, neck_z - 0.03, co[:, 2]) * (np.abs(co[:, 0]) < 0.17)
    vg = obj.vertex_groups.new(name="pin")
    for i, w in enumerate(pin):
        if w > 0.01:
            vg.add([i], float(w), "REPLACE")

    # collision body (static copy of the rest-pose skin, slightly inflated)
    col = body_obj_rest
    cm = col.modifiers.new("Collision", "COLLISION")
    col.collision.thickness_outer = 0.004
    col.collision.cloth_friction = 5.0

    cl = obj.modifiers.new("Cloth", "CLOTH")
    s = cl.settings
    s.quality = 6
    s.mass = 0.15
    s.tension_stiffness = 12
    s.compression_stiffness = 12
    s.shear_stiffness = 6
    s.bending_stiffness = spec.get("bending", 0.4)
    s.vertex_group_mass = "pin"
    s.pin_stiffness = 0.8
    s.shrink_min = spec.get("shrink", 0.02)
    cl.collision_settings.use_self_collision = False
    cl.collision_settings.distance_min = 0.003
    cl.point_cache.frame_start = 1
    cl.point_cache.frame_end = spec.get("frames", 30)
    scn = bpy.context.scene
    before = np.array([v.co[:] for v in me.vertices])
    for f in range(1, spec.get("frames", 30) + 1):
        scn.frame_set(f)
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps).to_mesh()
    after = np.array([v.co[:] for v in ev.vertices])
    obj.evaluated_get(deps).to_mesh_clear()
    print("cloth sim displacement mean/max (m):", float(np.linalg.norm(after - before, axis=1).mean()), float(np.linalg.norm(after - before, axis=1).max()))
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Cloth")
    if spec.get("tris"):                       # game budget: the solidify below doubles this, plus rims
        decimate_plain(obj, int(spec["tris"]))
    col.modifiers.remove(cm)
    scn.frame_set(1)
    # thickness and a soft hem
    so = obj.modifiers.new("Solidify", "SOLIDIFY")
    so.thickness = spec.get("thickness", 0.0025)
    so.offset = 1.0
    so.use_rim = True
    bpy.ops.object.modifier_apply(modifier="Solidify")
    obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
    return obj


def hide_under(obj, region: str, keep_rings=3) -> int:
    """Body-hide mask: delete the body faces of `region` that a separate garment covers, keeping a
    band of `keep_rings` face rings at the openings (neckline, sleeves, hem) so no gap shows. Stops
    skin (and the painted shell layer) poking through the garment, and saves triangles."""
    names = list(obj["regions"])
    if region not in names:
        return 0
    rid = names.index(region)
    me = obj.data
    reg = [d.value for d in me.attributes["region"].data]
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    bm.verts.ensure_lookup_table()
    inside = {f.index for f in bm.faces if reg[f.index] == rid}
    edge_v = set()
    for f in bm.faces:
        if f.index in inside:
            for e in f.edges:
                if e.is_boundary or any(lf.index not in inside for lf in e.link_faces):
                    edge_v.update(v.index for v in e.verts)
    near = set(edge_v)
    front = set(edge_v)
    for _ in range(keep_rings):
        nxt = set()
        for vi in front:
            for e in bm.verts[vi].link_edges:
                o = e.other_vert(bm.verts[vi]).index
                if o not in near:
                    nxt.add(o)
        near |= nxt
        front = nxt
    kill = [f for f in bm.faces if f.index in inside and not any(v.index in near for v in f.verts)]
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    bm.to_mesh(me)
    bm.free()
    me.update()
    return len(kill)


def tri_count(obj) -> int:
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def budget_decimate(obj, B, A, target: int, face_keep=0.06):
    """Collapse-decimate the body to the game budget, spending the triangles on the face.
    Per-vertex collapse weight (Blender: 0 = keep): face front ~face_keep, rest of the head (scalp
    under the hair, back, neck) 0.5, hands 0.4, garment openings 0.35, everything else 1."""
    vg = obj.vertex_groups.new(name="collapse")
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    hidx = B.names.index("head")
    hand_ids = [i for i, b in enumerate(B.names) if any(k in b for k in ("index", "middle", "ring", "pinky", "thumb", "hand"))]
    edge = {v for f, r in zip(A.faces, A.face_region) if r.endswith("_lip") for v in f}
    # vertex ids in obj follow A (build_objects keeps A's vertex order; hidden faces only drop faces)
    n = len(obj.data.vertices)
    for vi in range(n):
        src = A.vsrc[vi] if vi < len(A.vsrc) else -1
        if src < 0:
            w = 0.5
        else:
            p = B.v[src]
            hw = B.W[src, hidx]
            face = hw > 0.5 and (c[1] - p[1]) > -0.05 and p[2] > c[2] - 0.12
            if face:
                w = face_keep
            elif hw > 0.5:
                w = 0.5
            elif B.W[src, hand_ids].sum() > 0.5:
                w = 0.4
            else:
                w = 1.0
            if vi in edge:
                w = min(w, 0.35)
        vg.add([vi], w, "REPLACE")
    md = obj.modifiers.new("Decimate", "DECIMATE")
    md.decimate_type = "COLLAPSE"
    md.use_collapse_triangulate = True
    md.vertex_group = vg.name
    md.vertex_group_factor = 1.0
    obj.modifiers.move(obj.modifiers.find("Decimate"), 0)
    arm = obj.modifiers.get("Armature")
    if arm:
        arm.show_viewport = False
    full = tri_count(obj)
    ratio = min(1.0, target / full)
    for _ in range(14):
        md.ratio = ratio
        deps = bpy.context.evaluated_depsgraph_get()
        me = obj.evaluated_get(deps).to_mesh()
        tris = sum(len(p.vertices) - 2 for p in me.polygons)
        obj.evaluated_get(deps).to_mesh_clear()
        if (tris <= target and tris > target * 0.95) or ratio <= 0.01:
            break
        ratio = max(0.01, min(1.0, ratio * (target / max(tris, 1)) ** 1.2))
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Decimate")
    if arm:
        arm.show_viewport = True
    g = obj.vertex_groups.get("collapse")
    if g is not None:
        obj.vertex_groups.remove(g)


def decimate_plain(obj, target: int):
    """Collapse-decimate a separate mesh (garment, accessory) to about `target` triangles."""
    full = tri_count(obj)
    if full <= target:
        return
    md = obj.modifiers.new("Dec", "DECIMATE")
    md.decimate_type = "COLLAPSE"
    md.use_collapse_triangulate = True
    md.ratio = target / full
    obj.modifiers.move(obj.modifiers.find("Dec"), 0)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier="Dec")


def transfer_weights(dst, src, smooth=0):
    """Copy skin weights from the body (nearest face, interpolated)."""
    for vg in src.vertex_groups:
        if vg.name not in dst.vertex_groups and vg.name not in ("lod_keep",):
            dst.vertex_groups.new(name=vg.name)
    dt = dst.modifiers.new("dt", "DATA_TRANSFER")
    dt.object = src
    dt.use_vert_data = True
    dt.data_types_verts = {"VGROUP_WEIGHTS"}
    dt.vert_mapping = "POLYINTERP_NEAREST"
    dt.layers_vgroup_select_src = "ALL"
    dt.layers_vgroup_select_dst = "NAME"
    bpy.context.view_layer.objects.active = dst
    bpy.ops.object.modifier_apply(modifier="dt")
    if smooth:      # fabric does not follow every skin-weight detail (stops cones over the chest in pose)
        bpy.ops.object.select_all(action="DESELECT")
        dst.select_set(True)
        bpy.ops.object.mode_set(mode="WEIGHT_PAINT")
        bpy.ops.object.vertex_group_smooth(group_select_mode="ALL", factor=0.5, repeat=smooth)
        bpy.ops.object.mode_set(mode="OBJECT")
        bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    for n in ("pin",):
        if n in dst.vertex_groups:
            dst.vertex_groups.remove(dst.vertex_groups[n])


def fabric_material(name, tex: dict, tile: float, rough=0.85):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    uv = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (tile, tile, 1)
    nt.links.new(uv.outputs["UV"], mp.inputs["Vector"])
    tc = nt.nodes.new("ShaderNodeTexImage")
    tc.image = bpy.data.images.load(str(tex["base"]), check_existing=True)
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = bpy.data.images.load(str(tex["normal"]), check_existing=True)
    tn.image.colorspace_settings.name = "Non-Color"
    for t in (tc, tn):
        nt.links.new(mp.outputs["Vector"], t.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.6
    nt.links.new(tc.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    bsdf.inputs["Roughness"].default_value = rough
    m.use_backface_culling = False      # glTF doubleSided: decimated cloth may flip a few faces
    return m


# ------------------------------------------------------------------ head texture (face texel density)

def head_uv_split(A, B: human.Body, spec: dict):
    """Move the head (skin, hair shell, eyes) to its own UV space / texture. MakeHuman's atlas gives
    the face only ~350 px of a 2048 map; here a warped cylindrical unwrap spends about half the
    width on the front 120 degrees, and each eye gets its own box. Returns the head face ids."""
    V = np.asarray(A.verts, float)
    hidx = B.names.index("head")
    nidx = B.names.index("neck_01")
    c = (B.lm["eye_l"] + B.lm["eye_r"]) / 2
    z_lo = B.lm["neck_base"][2] + spec.get("neck_extra", 0.03)
    z_hi = B.lm["head_top"][2] + 0.03
    ax = np.array([0.0, c[1] + 0.07, 0.0])           # head axis (vertical through the skull centre)
    head = []
    inward = set()
    for fi, (f, r) in enumerate(zip(A.faces, A.face_region)):
        if r not in ("skin", "hair", "hair_lip", "eye"):
            continue
        ok = True
        for v in f:
            src = A.vsrc[v]
            if src < 0 or B.W[src, hidx] + B.W[src, nidx] < 0.5 or V[v, 2] < z_lo:
                ok = False
                break
        if ok and r != "eye":
            # keep only outward-facing surface: inner mouth, eye sockets, nostrils and the backs of the
            # ears would fold onto the skull in a cylindrical unwrap (overlapping texels)
            P = V[f]
            nrm = np.cross(P[1] - P[0], P[2] - P[0])
            if len(f) == 4:
                nrm = nrm + np.cross(P[2] - P[0], P[3] - P[0])
            nrm /= np.linalg.norm(nrm) + 1e-12
            cen = P.mean(0)
            rad = cen - np.array([0.0, ax[1], c[2] + 0.01])
            rad[2] *= 0.6
            rad /= np.linalg.norm(rad) + 1e-12
            if float(nrm @ rad) <= spec.get("min_facing", 0.35):
                inward.add(fi)
        if ok:
            head.append(fi)
    hv = 0.86
    warp = spec.get("warp", 0.6)
    eyes = {"l": B.lm["eye_l"], "r": B.lm["eye_r"]}
    # pass 1: warped cylinder / eye boxes for every head face
    orig = {fi: list(A.uvs[fi]) for fi in head}
    for fi in head:
        f = A.faces[fi]
        P = V[f]
        if A.face_region[fi] == "eye":
            side = "l" if P[:, 0].mean() * np.sign(B.lm["eye_l"][0]) > 0 else "r"
            e = eyes[side]
            d = P - e
            d /= np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
            if d[:, 1].mean() < 0:
                cx = 0.07 if side == "l" else 0.21
                uv = [(cx + 0.06 * dd[0], 0.93 + 0.06 * dd[2]) for dd in d]
            else:
                uv = [(0.3 + 0.01 * dd[0], 0.93 + 0.01 * dd[2]) for dd in d]
        else:
            th = np.arctan2(P[:, 0] - ax[0], -(P[:, 1] - ax[1]))          # 0 = front (-Y)
            if th.max() - th.min() > math.pi:                              # straddles the back seam
                th = np.where(th < 0, th + 2 * math.pi, th)
                th = np.minimum(th, math.pi)
            u = 0.5 + 0.5 * np.sign(th) * (np.abs(th) / math.pi) ** warp
            v = (P[:, 2] - z_lo) / (z_hi - z_lo) * hv
            uv = list(zip(u, v))
        A.uvs[fi] = [tuple(map(float, t)) for t in uv]

    if spec.get("mode") == "mh":
        # MakeHuman's own head unwrap (no folds, no overlaps), repacked: the main head island fills
        # the left half at full height, ears / mouth interior / small bits and the eye boxes go right.
        skin = [fi for fi in head if A.face_region[fi] != "eye"]
        groups = {"main": [], "ears": [], "mouth": [], "bits": []}
        for fi in skin:
            cu, cv = np.mean(orig[fi], axis=0)
            g = "ears" if cu < 0.3 else "mouth" if cv < 0.13 else "bits" if cv > 0.88 else "main"
            groups[g].append(fi)
        slots = {"main": (0.005, 0.005, 0.49, 0.99), "ears": (0.53, 0.47, 0.46, 0.34),
                 "mouth": (0.53, 0.1, 0.3, 0.34), "bits": (0.53, 0.01, 0.3, 0.07)}
        for g, ids in groups.items():
            if not ids:
                continue
            ouv = np.array([t for fi in ids for t in orig[fi]])
            lo, hi = ouv.min(0), ouv.max(0)
            x, y, w, h = slots[g]
            sc = min(w / max(hi[0] - lo[0], 1e-6), h / max(hi[1] - lo[1], 1e-6))
            for fi in ids:
                A.uvs[fi] = [(float(x + (a - lo[0]) * sc), float(y + (b - lo[1]) * sc)) for a, b in orig[fi]]
            print("head_uv mh", g, len(ids), "scale", round(float(sc), 2))
        for fi in head:                                   # eye boxes: move to the right column
            if A.face_region[fi] == "eye":
                A.uvs[fi] = [(u + 0.55, v) for u, v in A.uvs[fi]]
        return head

    # pass 2: folds. Faces whose UV winding is flipped, or that face inwards, would overlap other
    # texels (inner lids, lid creases, nostrils, ear backs). They keep their own MakeHuman UVs,
    # scaled into a strip at the top of the texture: no overlaps, still painted and baked.
    def area(uv):
        uv = np.asarray(uv)
        x, y = uv[:, 0], uv[:, 1]
        return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))
    skin_faces = [fi for fi in head if A.face_region[fi] != "eye"]
    sgn = np.sign(np.median([area(A.uvs[fi]) for fi in skin_faces]))
    for fi in skin_faces:
        if area(A.uvs[fi]) * sgn <= 0:
            inward.add(fi)
    # any remaining overlap (id-buffer at 1024 px): the less outward-facing face of a pair moves
    facing = {}
    for fi in skin_faces:
        P = V[A.faces[fi]]
        nrm = np.cross(P[1] - P[0], P[2] - P[0])
        if len(P) == 4:
            nrm = nrm + np.cross(P[2] - P[0], P[3] - P[0])
        nrm /= np.linalg.norm(nrm) + 1e-12
        rad = P.mean(0) - np.array([0.0, ax[1], c[2] + 0.01])
        rad /= np.linalg.norm(rad) + 1e-12
        facing[fi] = float(nrm @ rad)
    R = 1024
    owner = np.full((R, R), -1, np.int64)
    for fi in sorted(skin_faces, key=lambda k: -facing[k]):       # most outward first
        if fi in inward:
            continue
        uv = np.asarray(A.uvs[fi]) * R
        x0, y0 = np.floor(uv.min(0)).astype(int)
        x1, y1 = np.ceil(uv.max(0)).astype(int)
        x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, R - 1), min(y1, R - 1)
        if x1 < x0 or y1 < y0:
            continue
        ys, xs = np.mgrid[y0:y1 + 1, x0:x1 + 1]
        pts = np.stack([xs + 0.5, ys + 0.5], -1)
        inside = np.zeros(xs.shape, bool)
        for tri in ((0, 1, 2), (0, 2, 3)) if len(uv) == 4 else ((0, 1, 2),):
            a, b, cc = uv[list(tri)]
            d = (b[1] - cc[1]) * (a[0] - cc[0]) + (cc[0] - b[0]) * (a[1] - cc[1])
            if abs(d) < 1e-12:
                continue
            l1 = ((b[1] - cc[1]) * (pts[..., 0] - cc[0]) + (cc[0] - b[0]) * (pts[..., 1] - cc[1])) / d
            l2 = ((cc[1] - a[1]) * (pts[..., 0] - cc[0]) + (a[0] - cc[0]) * (pts[..., 1] - cc[1])) / d
            inside |= (l1 > 0.05) & (l2 > 0.05) & (1 - l1 - l2 > 0.05)
        cells = owner[ys[inside], xs[inside]]
        if (cells >= 0).sum() > 0.3 * max(inside.sum(), 1) and inside.sum() > 0:
            inward.add(fi)                                            # overlaps a more outward face
        else:
            owner[ys[inside], xs[inside]] = fi
    if inward:
        ouv = np.array([t for fi in inward for t in orig[fi]])
        lo, hi = ouv.min(0), ouv.max(0)
        span = np.maximum(hi - lo, 1e-6)
        for fi in inward:
            t = (np.array(orig[fi]) - lo) / span
            A.uvs[fi] = [(0.34 + 0.64 * a, 0.875 + 0.12 * b) for a, b in t]
    return head


class _Sub:
    def __init__(self, A, ids):
        self.verts = A.verts
        self.faces = [A.faces[i] for i in ids]
        self.uvs = [A.uvs[i] for i in ids]
        self.face_region = [A.face_region[i] for i in ids]


def bake_ao_multi(obj, outs: list, n: int, samples=24, distance=0.08):
    """AO bake into one image per material (material order)."""
    scn = bpy.context.scene
    scn.render.engine = "CYCLES"
    scn.cycles.device = "CPU"
    scn.cycles.samples = samples
    scn.world = scn.world or bpy.data.worlds.new("w")
    scn.world.light_settings.distance = distance
    imgs, nodes = [], []
    for mat, out in zip(obj.data.materials, outs):
        img = bpy.data.images.new("ao_" + mat.name, n, n, alpha=False)
        img.colorspace_settings.name = "Non-Color"
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = img
        mat.node_tree.nodes.active = node
        imgs.append(img)
        nodes.append((mat, node))
    mods = [(md, md.show_render) for md in obj.modifiers]
    for md, _ in mods:
        md.show_render = False
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scn.render.bake.margin = 40
    scn.render.bake.margin_type = "EXTEND"   # ADJACENT_FACES copies from the strip islands and leaves holes black
    bpy.ops.object.bake(type="AO")
    for md, sr in mods:
        md.show_render = sr
    for img, out, (mat, node) in zip(imgs, outs, nodes):
        img.filepath_raw = str(out)
        img.file_format = "PNG"
        img.save()
        mat.node_tree.nodes.remove(node)
        bpy.data.images.remove(img)


# ------------------------------------------------------------------ entry point

def build(params: dict, tex: dict, lod: int, seed: int):
    from factory.generators import human_tex, human_anim

    rng = np.random.default_rng(seed)
    work = Path(params["_work"])
    stem = params["name"].rsplit("_LOD", 1)[0]
    tdir = work / "textures"
    tdir.mkdir(parents=True, exist_ok=True)
    B = human.analyse(params["macro"], params.get("details", {}))
    outfit = params["outfit"]
    A, ginfo = human.assemble(B, outfit)
    orig_uvs = list(A.uvs)
    head_ids = head_uv_split(A, B, params.get("head_uv", {})) if params.get("head_texture_px") else []
    saved_regions = list(A.face_region)
    for i in head_ids:
        A.face_region[i] = A.face_region[i] + "@head"     # tag survives mesh validation (face attribute)
    obj, rig, z0 = human.build_objects(B, A, params["name"])
    A.face_region[:] = saved_regions
    head_poly = []
    if head_ids:
        names = list(obj["regions"])
        ra = obj.data.attributes["region"]
        head_poly = [pi for pi, d in enumerate(ra.data) if names[d.value].endswith("@head")]
    ank = (B.bones["foot_l"]["head"] + B.bones["foot_r"]["head"]) / 2
    off = np.array([0.0, ank[1], z0])

    tex_px = params.get("texture_px", 2048)
    pspec = {**params, "outfit": outfit}
    if head_ids:
        hs = set(head_ids)
        body_ids = [i for i in range(len(A.faces)) if i not in hs]
        hsub = _Sub(A, head_ids)
        hsub.orig_uvs = [orig_uvs[i] for i in head_ids]
        hsub.dilate_px = 40
        sets = [(stem, _Sub(A, body_ids), tex_px), (stem + "_head", hsub, params["head_texture_px"])]
    else:
        sets = [(stem, A, tex_px)]
    paths = [human_tex.paint(sub, B, pspec, seed, px, tdir, nm) for nm, sub, px in sets]
    for (nm, _, _), pth in zip(sets, paths):
        obj.data.materials.append(human.make_material(nm, pth["base"], None, pth["normal"]))
    if head_ids:
        mi = np.zeros(len(obj.data.polygons), int)
        mi[head_poly] = 1
        obj.data.polygons.foreach_set("material_index", mi.tolist())
    aos = [tdir / f"{nm}_ao.png" for nm, _, _ in sets]
    bake_ao_multi(obj, aos, tex_px // 2, params.get("ao_samples", 24))
    orms = []
    for (nm, _, _), pth, ao in zip(sets, paths, aos):
        orms.append(human_tex.finish_orm(pth, ao, tdir / f"{nm}_orm.png"))
        human_tex.bake_cavity(pth["base"], ao, params.get("cavity", 0.45))
    obj.data.materials.clear()
    for (nm, _, _), pth, orm in zip(sets, paths, orms):
        obj.data.materials.append(human.make_material(nm, pth["base"], orm, pth["normal"]))
    if head_poly:                                   # materials.clear() resets the indices
        mi = np.zeros(len(obj.data.polygons), int)
        mi[head_poly] = 1
        obj.data.polygons.foreach_set("material_index", mi.tolist())
        obj.data.update()

    budget = params.get("budget", {})
    if lod > 0:
        human._detail_group(obj, B, A)
        human.decimate(obj, params.get("lod_tris", {}).get(str(lod), 16000), 1.0)
        obj.vertex_groups.remove(obj.vertex_groups["lod_keep"])
    objs = [rig, obj]
    info = {"garments": ginfo}

    # ---- cards (hair, brows, lashes) share one strand atlas / material
    atlas = strand_atlas(tdir / f"{stem}_strands.png", params["hair_color"], 1024, seed, params.get("card_core", 0.95), params.get("clump_strands", 170), params.get("card_tint", 1.0))
    cmat = card_material(f"{stem}_strands", atlas, params.get("card_cutoff", 0.4))
    cards = {}
    hc = params["hair_cards"]
    shell_tree = None
    if hc.get("on_shell"):
        hf = [i for i, r in enumerate(A.face_region) if r == "hair"]
        shell_tree = BVHTree.FromPolygons([Vector(tuple(map(float, p))) for p in A.verts], [A.faces[i] for i in hf], all_triangles=False)
    HV = [[], [], [], []]
    info["hair_cards"] = 0
    for ps in hc.get("passes", [{}]):
        hv = hair_cards(B, {**hc, **ps}, rng, shell_tree)
        base = len(HV[0])
        HV[0] += hv[0]
        HV[1] += [[i + base for i in f] for f in hv[1]]
        HV[2] += hv[2]
        HV[3] += hv[3]
        info["hair_cards"] += hv[4]
    capspec = (params.get("accessories") or {}).get("cap")
    if capspec and HV[1]:                      # body-hide: hair cards under the cap are dropped
        from factory.generators import accessories as accm
        z_rim = accm.cap_rim(B, capspec)
        Vh = np.array(HV[0])
        under = Vh[:, 2] > z_rim(Vh) - 0.012
        keep = [k for k, f in enumerate(HV[1]) if not under[f].any()]
        HV[1] = [HV[1][k] for k in keep]
        HV[2] = [HV[2][k] for k in keep]
    cards["hair"] = tuple(HV)
    cards["brows"] = eyebrows(B, params.get("brows", {}), rng) if params.get("brows", {}).get("tufts", 1) else ([], [], [], [])
    cards["lashes"] = eyelashes(B)
    hmat = cmat
    if hc.get("mode") == "locks":
        hmat = bpy.data.materials.new(f"{stem}_hair")
        hmat.use_nodes = True
        nt = hmat.node_tree
        bs = nt.nodes["Principled BSDF"]
        ti = nt.nodes.new("ShaderNodeTexImage")
        ti.image = bpy.data.images.load(str(atlas), check_existing=True)
        nt.links.new(ti.outputs["Color"], bs.inputs["Base Color"])
        bs.inputs["Roughness"].default_value = hc.get("roughness", 0.42)
    if params.get("brows", {}).get("tufts", 1) == 0:
        cards.pop("brows")
    for name, (V, F, UV, W) in cards.items():
        if not F:
            continue
        o = new_mesh_obj(f"{stem}_{name}", np.array(V) - off, F, UV)
        o.data.materials.append(hmat if name == "hair" else cmat)
        bind(o, rig, W)
        objs.append(o)

    # ---- accessories (sunglasses, cap, chain, earrings): separate objects, fitted to the skin
    acc = params.get("accessories") or {}
    if acc:
        from factory.generators import accessories as accm
        skin = skin_bvh(B)
        fit_faces = [A.faces[i] for i, r in enumerate(A.face_region) if r in ("skin", "hair", "hair_lip")]
        head_fit = BVHTree.FromPolygons([Vector(tuple(map(float, p))) for p in A.verts], fit_faces, all_triangles=False)
        info["accessories"] = {}
        for kind, aspec in acc.items():
            for part in accm.BUILDERS[kind](B, head_fit if kind == "cap" else skin, aspec):
                if part.material["kind"] == "hair" and aspec.get("texture", True):
                    part.material["tex"] = accm.curl_textures(tdir / "curls", part.material["color"], 512, seed)
                o = new_mesh_obj(f"{stem}_acc_{part.name}", np.array(part.V) - off, part.F, part.UV)
                o.data.materials.append(acc_material(f"{stem}_{part.name}", part.material))
                bind(o, rig, part.W)
                objs.append(o)
                info["accessories"][part.name] = sum(len(f) - 2 for f in part.F)

    # ---- cloth top (separate garment)
    top = params.get("cloth_top")
    if top:
        rest = bpy.data.objects.new("collider", obj.data.copy())
        bpy.context.scene.collection.objects.link(rest)
        cb = bmesh.new()                       # smoothed collider: fabric bridges nipples / navel / muscle detail
        cb.from_mesh(rest.data)
        for _ in range(top.get("collider_smooth", 0)):
            bmesh.ops.smooth_vert(cb, verts=cb.verts[:], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        cb.to_mesh(rest.data)
        cb.free()
        t_obj = cloth_top(B, top, rest, off)
        transfer_weights(t_obj, obj, top.get("weight_smooth", 12))
        # the chest panel follows the ribcage only: arm weights there pinch the fabric into cones
        # when the arms come down from the A-pose
        core_x = top.get("chest_core_x", 0.11)
        arm = [g for g in t_obj.vertex_groups if g.name.startswith(("upperarm", "clavicle"))]
        sp = t_obj.vertex_groups.get("spine_03") or t_obj.vertex_groups.new(name="spine_03")
        for v in t_obj.data.vertices:
            ax = abs(v.co.x)
            if ax >= core_x + 0.03:
                continue
            k = 1.0 - smoothstep(core_x - 0.02, core_x + 0.03, ax)
            moved = 0.0
            for g in arm:
                try:
                    w = g.weight(v.index)
                except RuntimeError:
                    continue
                cut = w * k * (1.0 if g.name.startswith("upperarm") else 0.6)
                if cut > 0:
                    g.add([v.index], w - cut, "REPLACE")
                    moved += cut
            if moved > 0:
                try:
                    w0 = sp.weight(v.index)
                except RuntimeError:
                    w0 = 0.0
                sp.add([v.index], w0 + moved, "REPLACE")
        bpy.data.objects.remove(rest)
        info["body_hidden_faces"] = hide_under(obj, "top", top.get("hide_keep_rings", 3))
        knit = knit_textures(tdir / "knit", top["color"], 512, seed)
        t_obj.data.materials.append(fabric_material(f"{stem}_tee", knit, top.get("tile", 6.0)))
        t_obj.name = f"{stem}_top"
        t_obj.parent = rig
        md = t_obj.modifiers.new("Armature", "ARMATURE")
        md.object = rig
        objs.append(t_obj)
        info["top_tris"] = sum(len(p.vertices) - 2 for p in t_obj.data.polygons)

    role = params.get("role", "avatar")
    if role == "item":
        # wardrobe item: export only the garment (+ the rig it is skinned to); the body built
        # around it is just the fitting form. Hide zones come from coverage of the base body.
        from factory.generators import wardrobe
        it = params["item"]
        src = it["source"]
        if src == "cloth_top":
            garments = [o for o in objs if o.name == f"{stem}_top"]
        elif src == "skirt":                    # lofted around hips + legs, own fabric material
            sk = it["skirt"]
            V, F, UV, W = wardrobe.skirt(B, sk)
            gobj = new_mesh_obj(f"{stem}_skirt", np.array(V) - off, F, UV)
            gobj.data.materials.append(fabric_material(f"{stem}_skirt", knit_textures(tdir / "skirt", sk["color"], 512, seed), 1.0))
            bind(gobj, rig, W)
            garments = [gobj]
        elif src == "heels":                    # shell pump (body region) + stiletto in the heel pose
            hs = it["heels"]
            pose = wardrobe.heel_pose(B, hs.get("angle_deg", 30))
            garments = [wardrobe.extract_regions(obj, {"shoes", "shoes_lip"}, f"{stem}_feet")]
            V, F, UV, W = wardrobe.stiletto(B, pose, hs)
            hobj = new_mesh_obj(f"{stem}_heel", np.array(V) - off, F, UV)
            hobj.data.materials.append(acc_material(f"{stem}_heel", {"kind": "plastic", "color": hs.get("heel_color", [0.08, 0.08, 0.09]), "rough": 0.3}))
            bind(hobj, rig, W)
            garments.append(hobj)
            it = {**it, "pose": {"angle_deg": hs.get("angle_deg", 30), "lift": round(pose["lift"], 4)}}
        elif src == "slides":                   # sole slab + instep strap, body lifted by the sole
            ss = it["slides"]
            V, F, UV, W = wardrobe.slides(B, ss)
            gobj = new_mesh_obj(f"{stem}_slides", np.array(V) - off, F, UV)
            gobj.data.materials.append(acc_material(f"{stem}_slides", {"kind": "plastic", "color": ss.get("color", [0.1, 0.1, 0.1]), "rough": 0.55}))
            bind(gobj, rig, W)
            garments = [gobj]
            it = {**it, "pose": {"angle_deg": 0, "lift": ss.get("sole", 0.016)}}
        elif src == "acc":                      # accessories: built by accessories.BUILDERS from params.accessories
            garments = [o for o in objs if o.name.startswith(f"{stem}_acc_")]
        elif src == "beard":                    # facial hair cards on the strand atlas
            V, F, UV, W, U = wardrobe.beard(B, it["beard"], rng)
            gobj = new_mesh_obj(f"{stem}_beard", np.array(V) - off, F, UV)
            gobj.data.materials.append(cmat)
            bind(gobj, rig, W)
            garments = [gobj]
            if U is not None and U[1]:              # dense underlay, opacity faked by a darker/lighter tone
                k = wardrobe.BEARD_STYLES[it["beard"]["style"]].get("underlay", 1.0)
                col = [c * (0.75 + 0.25 * (1 - k)) for c in params["hair_color"]]
                uobj = new_mesh_obj(f"{stem}_beard_base", np.array(U[0]) - off, U[1], [[(0.5, 0.5)] * len(f) for f in U[1]])
                uobj.data.materials.append(acc_material(f"{stem}_beard_base", {"kind": "fabric", "color": col, "rough": 0.9}))
                bind(uobj, rig, [{"head": 1.0}] * len(U[0]))
                garments.append(uobj)
        elif src == "brows":                    # card brows over the painted ones
            garments = [o for o in objs if o.name == f"{stem}_brows"]
        elif src == "hair":                     # shell (body region) + cards + hair accessories
            garments = [wardrobe.extract_regions(obj, {"hair", "hair_lip"}, f"{stem}_shell")] if outfit.get("hair") else []
            garments += [o for o in objs if o.name == f"{stem}_hair" or o.name.startswith(f"{stem}_acc_")]
        else:
            g = src.split(":", 1)[1]
            garments = [wardrobe.extract_regions(obj, {g, g + "_lip"}, f"{stem}_{it['slot']}")]
        # hair hides nothing and carries no zones (clothing layers must never cut a ponytail)
        hide = {} if src in ("hair", "acc", "beard", "brows") else wardrobe.coverage_hide(B, garments, off, it.get("hide_threshold", 0.85))
        # inner layers are hidden only where this item covers them completely (no gaps at hems)
        hide_items = {} if src in ("hair", "acc", "beard", "brows") else wardrobe.coverage_hide(B, garments, off, 0.97)
        for bone in it.get("hide_drop_last", []):     # short hems: the band the hem ends in stays visible
            if hide.get(bone):
                hide[bone] = sorted(hide[bone])[:-1]
        for gobj in garments:
            if it.get("tris"):
                decimate_plain(gobj, int(it["tris"]))
        layer = it.get("layer", wardrobe.SLOT_LAYER.get(it["slot"], 2))
        info["item"] = {"slot": it["slot"], "layer": layer, "hide": hide,
                        "tris": sum(tri_count(o) for o in garments)}
        for gobj in garments:
            # garments carry body zones too, so an outer layer can hide the parts of inner
            # layers it covers (jeans waistband under a tee hem) with the same mask mechanism
            if src not in ("hair", "acc", "beard", "brows"):
                wardrobe.add_zone_attribute(gobj, B, off)
            gobj["vyr_item"] = {"slot": it["slot"], "style": it.get("style"), "layer": layer, "hide": hide,
                                "hide_items": hide_items,
                                "tint": it.get("tint"), "fits": it.get("fits")}
            if it.get("pose"):
                gobj["vyr_item"]["pose"] = it["pose"]
            if it.get("hide_hair"):
                gobj["vyr_item"]["hide_hair"] = True
        if rig.animation_data:
            rig.animation_data.action = None
        return [rig] + garments, info

    if lod == 0 and budget.get("body"):          # after the garment: hidden faces do not count
        info["body_tris_before"] = tri_count(obj)
        budget_decimate(obj, B, A, budget["body"], budget.get("face_keep", 0.06))
        info["body_tris_after"] = tri_count(obj)
    if role == "body":
        from factory.generators import wardrobe
        info["zones"] = wardrobe.add_zone_attribute(obj, B, off)

    if params.get("anim_source") == "ual":
        from factory import retarget
        clips = retarget.retarget(rig, params.get("anim_clips"))
    else:
        clips = human_anim.make_clips(rig, params.get("male", True), params.get("motion"))
    acts = clips.pop("actions")
    rig.animation_data.action = acts[0]
    bpy.context.scene.frame_set(1)
    rig["vyr_clips"] = clips
    info["clips"] = clips
    info["tris"] = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs[1:]}
    return objs, info
