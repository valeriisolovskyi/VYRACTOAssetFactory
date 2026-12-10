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
SLOT_LAYER = {"hair": 0, "feet": 1, "bottom": 2, "top": 3, "outer": 4, "head": 5}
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
