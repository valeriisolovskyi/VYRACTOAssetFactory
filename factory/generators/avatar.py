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

def strand_atlas(path: Path, color, n: int = 1024, seed: int = 7) -> Path:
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
        for _ in range(170):
            x0 = mid + rng.normal(0, cl * 0.2)
            x1 = mid + bend + (x0 - mid) * rng.uniform(0.2, 0.6)
            strand(x0, x1, rng.uniform(0.75, 1.0) * tip_len, rng.uniform(1.0, 1.6), rng.uniform(0.75, 1.25), rng.uniform(0.2, 0.8), c0 + 1, c1 - 1)
    acc[:, : n // 2] = np.maximum(acc[:, : n // 2], core[:, : n // 2] * 0.95)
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
    rgb = srgb[None, None, :] * (br * root_dark)[..., None]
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
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = spec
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


# ------------------------------------------------------------------ hair cards

def hair_cards(B: human.Body, spec: dict, rng) -> tuple:
    bm = mh.basemesh()
    tree = skin_bvh(B)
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
        loc, nrm, _, _ = tree.find_nearest(Vector(root))
        if loc is None:
            continue
        root = np.array(loc)
        rel_front = c[1] - root[1]                 # >0 towards the face
        on_top = smoothstep(c[2] + 0.07, c[2] + 0.12, root[2])
        side = 1 - on_top
        L = rng.uniform(*spec["len_top"]) * on_top + rng.uniform(*spec["len_side"]) * side
        layer = rng.random()
        off0 = (0.0012 + 0.004 * layer) * (0.35 + 0.65 * on_top)
        vol = spec.get("volume", 0.012) * (0.4 + 0.6 * layer) * (0.35 + 0.65 * on_top)
        segs = spec.get("segments", 5)
        pts, sides = [], []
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
            d = d * (1 - on_top * spec.get("sweep_mix", 0.7)) + d2 * on_top * spec.get("sweep_mix", 0.7)
            d += np.array([0, 0, -1]) * 0.12 * side * t          # gravity on the sides
            d = d - n * (d @ n)
            d /= np.linalg.norm(d) + 1e-9
            q = np.array(loc) + n * (off0 + vol * math.sin(min(t, 0.7) / 0.7 * math.pi / 2) * (1 - 0.3 * t))
            pts.append(q)
            sides.append(np.cross(n, d))
            p = np.array(loc) + d * (L / (segs - 1))
        pts = np.array(pts)
        # hairline guard: front strands must not fall onto the forehead
        if rel_front > 0.03 and pts[:, 2].min() < brow_z + spec.get("fringe_floor", 0.035):
            keep = pts[:, 2] >= brow_z + spec.get("fringe_floor", 0.035)
            if keep.sum() < 2:
                continue
            pts = pts[keep]
            sides = [s for s, k in zip(sides, keep) if k]
        nape = c[2] + spec["shell"].get("back", -0.075) - 0.004
        keep = pts[:, 2] >= nape
        if keep.sum() < 2:
            continue
        pts = pts[keep]
        sides = [s for s, k in zip(sides, keep) if k]
        sides = np.array(sides)
        sides /= np.linalg.norm(sides, axis=1, keepdims=True) + 1e-9
        wid = rng.uniform(*spec.get("width", [0.012, 0.02]))
        widths = wid * np.linspace(1.0, 0.55, len(pts))
        k = rng.integers(0, 8)
        u0 = k / 16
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
    for _ in range(spec.get("smooth", 12)):
        bmesh.ops.smooth_vert(bmx, verts=[v for v in bmx.verts if not v.is_boundary], factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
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


def transfer_weights(dst, src):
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
    return m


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
    obj, rig, z0 = human.build_objects(B, A, params["name"])
    ank = (B.bones["foot_l"]["head"] + B.bones["foot_r"]["head"]) / 2
    off = np.array([0.0, ank[1], z0])

    tex_px = params.get("texture_px", 2048)
    paths = human_tex.paint(A, B, {**params, "outfit": outfit}, seed, tex_px, tdir, stem)
    obj.data.materials.append(human.make_material(stem, paths["base"], None, paths["normal"]))
    ao = tdir / f"{stem}_ao.png"
    human.bake_ao(obj, ao, tex_px // 2, params.get("ao_samples", 24))
    orm = human_tex.finish_orm(paths, ao, tdir / f"{stem}_orm.png")
    human_tex.bake_cavity(paths["base"], ao, params.get("cavity", 0.45))
    obj.data.materials.clear()
    obj.data.materials.append(human.make_material(stem, paths["base"], orm, paths["normal"]))

    human._detail_group(obj, B, A)
    human.decimate(obj, params.get("lod_tris", {}).get(str(lod), 16000), 1.0)
    obj.vertex_groups.remove(obj.vertex_groups["lod_keep"])
    objs = [rig, obj]
    info = {"garments": ginfo}

    # ---- cards (hair, brows, lashes) share one strand atlas / material
    atlas = strand_atlas(tdir / f"{stem}_strands.png", params["hair_color"], 1024, seed)
    cmat = card_material(f"{stem}_strands", atlas, params.get("card_cutoff", 0.4))
    cards = {}
    hc = params["hair_cards"]
    HV = [[], [], [], []]
    info["hair_cards"] = 0
    for ps in hc.get("passes", [{}]):
        hv = hair_cards(B, {**hc, **ps}, rng)
        base = len(HV[0])
        HV[0] += hv[0]
        HV[1] += [[i + base for i in f] for f in hv[1]]
        HV[2] += hv[2]
        HV[3] += hv[3]
        info["hair_cards"] += hv[4]
    cards["hair"] = tuple(HV)
    cards["brows"] = eyebrows(B, params.get("brows", {}), rng)
    cards["lashes"] = eyelashes(B)
    for name, (V, F, UV, W) in cards.items():
        o = new_mesh_obj(f"{stem}_{name}", np.array(V) - off, F, UV)
        o.data.materials.append(cmat)
        bind(o, rig, W)
        objs.append(o)

    # ---- cloth top (separate garment)
    top = params.get("cloth_top")
    if top:
        rest = bpy.data.objects.new("collider", obj.data.copy())
        bpy.context.scene.collection.objects.link(rest)
        t_obj = cloth_top(B, top, rest, off)
        transfer_weights(t_obj, obj)
        bpy.data.objects.remove(rest)
        knit = knit_textures(tdir / "knit", top["color"], 512, seed)
        t_obj.data.materials.append(fabric_material(f"{stem}_tee", knit, top.get("tile", 6.0)))
        t_obj.name = f"{stem}_top"
        t_obj.parent = rig
        md = t_obj.modifiers.new("Armature", "ARMATURE")
        md.object = rig
        objs.append(t_obj)
        info["top_tris"] = sum(len(p.vertices) - 2 for p in t_obj.data.polygons)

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
