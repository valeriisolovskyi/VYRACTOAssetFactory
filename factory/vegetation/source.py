"""Source strategies (A licensed source model, C AI-assisted model, D hybrid): Blender import,
cleanup, inspection, material assignment and vegetation-aware LODs for external meshes.

Every source must be registered in sources/registry.json with licence, URL, author, files and
checksums; species validation refuses unregistered or unlicensed sources. AI-generated meshes are
registered the same way with an extra `ai` block (tool, model/version, inputs, terms, cost).
"""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def registry() -> dict:
    from .species import SOURCES
    return json.loads((SOURCES / "registry.json").read_text(encoding="utf-8"))["sources"]


def import_file(path: Path) -> list:
    before = set(bpy.data.objects)
    ext = path.suffix.lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(path))
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=str(path), forward_axis="NEGATIVE_Z", up_axis="Y")
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(path))
    elif ext == ".blend":
        with bpy.data.libraries.load(str(path)) as (src, dst):
            dst.objects = src.objects
        for o in dst.objects:
            bpy.context.scene.collection.objects.link(o)
    else:
        raise ValueError(f"unsupported source format {ext}")
    return [o for o in bpy.data.objects if o not in before]


def cleanup(objs, merge_dist=1e-5) -> tuple[bpy.types.Object, dict]:
    """Delete non-mesh objects, apply transforms, join, merge doubles, drop loose geometry."""
    report = {"imported_objects": len(objs)}
    meshes = [o for o in objs if o.type == "MESH"]
    for o in objs:
        if o.type != "MESH":
            bpy.data.objects.remove(o, do_unlink=True)
    if not meshes:
        raise ValueError("source contains no meshes")
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    v0 = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=merge_dist)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    degenerate = [f for f in bm.faces if f.calc_area() < 1e-12]
    bmesh.ops.delete(bm, geom=degenerate, context="FACES")
    report.update({"merged_vertices": v0 - len(bm.verts) - len(loose), "loose_vertices": len(loose), "degenerate_faces": len(degenerate)})
    bm.to_mesh(obj.data)
    bm.free()
    return obj, report


def inspect(obj) -> dict:
    """Geometry inspection used for both sources and generated meshes."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold and not e.is_boundary)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    islands = 0
    seen = set()
    for f in bm.faces:
        if f.index in seen:
            continue
        islands += 1
        stack = [f]
        while stack:
            g = stack.pop()
            if g.index in seen:
                continue
            seen.add(g.index)
            stack.extend(l.link_loop_radial_next.face for l in g.loops if l.link_loop_radial_next.face.index not in seen)
    bm.free()
    me = obj.data
    return {"vertices": len(me.vertices), "faces": len(me.polygons), "uv_layers": [u.name for u in me.uv_layers],
            "materials": [m.name for m in me.materials if m], "non_manifold_edges": non_manifold, "boundary_edges": boundary,
            "islands": islands}


def assign_slots(obj, material_map: dict, materials: dict) -> dict:
    """Map source material names (regex -> slot) onto factory materials. Unmapped keep their own."""
    import re
    used = {}
    for i, m in enumerate(obj.data.materials):
        for pat, slot in material_map.items():
            if m and re.search(pat, m.name, re.I) and slot in materials:
                obj.data.materials[i] = materials[slot]
                used[m.name] = slot
                break
    return used


def prune_foliage_islands(obj, foliage_mat_names: set, keep: float, scale: float, seed: int) -> int:
    """Vegetation-aware LOD for card foliage: delete whole cards/clusters (mesh islands) instead of
    collapsing edges (which destroys alpha cards), and enlarge the survivors to keep coverage."""
    if keep >= 0.999:
        return 0
    rng = np.random.default_rng(seed)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    mats = obj.data.materials
    fol = {f.index for f in bm.faces if mats[f.material_index] and mats[f.material_index].name in foliage_mat_names}
    seen, islands = set(), []
    for fi in fol:
        if fi in seen:
            continue
        isl, stack = [], [bm.faces[fi]]
        while stack:
            g = stack.pop()
            if g.index in seen:
                continue
            seen.add(g.index)
            isl.append(g)
            for e in g.edges:
                stack.extend(x for x in e.link_faces if x.index in fol and x.index not in seen)
        islands.append(isl)
    drop = [isl for isl in islands if rng.uniform() > keep]
    for isl in islands:
        if isl in drop:
            continue
        verts = list({v for f in isl for v in f.verts})
        c = sum((v.co for v in verts[1:]), verts[0].co.copy()) / len(verts)
        for v in verts:
            v.co = c + (v.co - c) * scale
    bmesh.ops.delete(bm, geom=[f for isl in drop for f in isl], context="FACES_ONLY")
    bm.to_mesh(obj.data)
    bm.free()
    return len(drop)


def decimate(obj, ratio: float, exclude_mats: set):
    """Collapse decimation for opaque parts (trunks, stems); foliage is handled by pruning."""
    if ratio >= 0.999:
        return
    mod = obj.modifiers.new("lod_decimate", "DECIMATE")
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    if exclude_mats:
        vg = obj.vertex_groups.new(name="opaque")
        mats = obj.data.materials
        idx = [v for p in obj.data.polygons if not (mats[p.material_index] and mats[p.material_index].name in exclude_mats) for v in p.vertices]
        vg.add(sorted(set(idx)), 1.0, "REPLACE")
        mod.vertex_group = "opaque"
        mod.vertex_group_factor = 1.0
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)


def load_source(source_id: str) -> tuple[list[Path], dict]:
    src = registry()[source_id]
    files = []
    for f in src["files"]:
        from .species import SOURCES
        p = SOURCES / f["path"]
        if not p.exists():
            raise FileNotFoundError(f"source file missing: {f['path']} (see sources/README.md to fetch it)")
        if f.get("sha256") and hashlib.sha256(p.read_bytes()).hexdigest() != f["sha256"]:
            raise ValueError(f"checksum mismatch for {f['path']}: source changed since it was registered")
        files.append(p)
    return files, src


def build(recipe: dict, materials: dict, lod_cfg: dict, seed: int):
    """Import + process a registered source for one LOD. Returns (object, info)."""
    st = recipe["vegetation"]["strategy"]
    files, src = load_source(st["source_id"])
    objs = import_file(files[0])
    obj, rep = cleanup(objs)
    rep["inspection"] = inspect(obj)
    rot = src.get("import_rotation_deg")
    if rot:
        from mathutils import Euler
        obj.data.transform(Euler([math.radians(a) for a in rot]).to_matrix().to_4x4())
    if src.get("unit_scale"):
        from mathutils import Matrix
        obj.data.transform(Matrix.Diagonal((src["unit_scale"],) * 3 + (1,)))
    mmap = st.get("material_map") or src.get("material_map", {})
    rep["material_slots"] = assign_slots(obj, mmap, materials)
    fol_names = {materials["foliage"].name} if "foliage" in materials else set()
    fol_names |= {n for n, s in rep["material_slots"].items() if s == "foliage"}
    for op in st.get("source_ops", []):
        if op["op"] == "tint_foliage" and "foliage" in materials:
            pass  # colour variation comes from the procedural atlas palette (variation knobs)
    rep["pruned_islands"] = prune_foliage_islands(obj, fol_names, lod_cfg.get("foliage", 1.0), lod_cfg.get("card_scale", 1.0) ** 0.5, seed)
    decimate(obj, lod_cfg.get("decimate", 1.0), fol_names)
    return [obj], rep
