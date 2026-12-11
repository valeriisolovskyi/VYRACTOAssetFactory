"""Import generator for licensed third-party sources (Fab / Quixel Megascans, CC0 scans).

The source files are NOT in this repository: they live in third_party/fab/<source_dir>/ on the
machine that builds (git-ignored, see .gitignore and docs/FAB.md). Fab Standard License content
may not be redistributed on its own, so neither the sources nor the built GLBs of these recipes
may be committed or published outside the game build.

Two kinds of recipe:

  kind "model"    a scanned 3D asset (plant, prop). Imports the glTF (or FBX) download, keeps the
                  meshes whose names match the LOD's select pattern, rebuilds one glTF-friendly
                  PBR material from the Megascans texture maps (base+opacity, ORM, normal), puts
                  the pivot at the base centre, optionally decimates.
  kind "surface"  a scanned material (facade render, concrete). Builds a 1 x 1 tile swatch plane
                  that carries base, ORM and normal textures, so the material can be inspected and
                  its KTX2 textures reused by the engine.

Recipe params (asset.json "params"):
  kind, source_dir, model_glob ("*.gltf"), select {"<lod>": regex} or select_all regex,
  decimate {"<lod>": ratio}, scale_to_height_m, rotate_x_deg, rotate_z_deg, tile_m (surface), normal_flip_green,
  alpha_clip (auto when an opacity map exists), double_sided,
  material ("rebuild" from loose maps | "source": keep the glTF's own materials).
"""
from __future__ import annotations

import logging
import math
import re
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

from factory import bl
from factory import fab_paths

ROOT = Path(__file__).resolve().parents[2]
FAB = fab_paths.FAB_ROOT   # all access goes through factory/fab_paths.py (path-safety policy)
log = logging.getLogger("factory")

# Megascans map name suffixes, most specific first.
MAPS = {
    "base": ("basecolor", "albedo", "diffuse", "base_color"),
    "opacity": ("opacity", "alpha", "mask"),
    "normal": ("normal_lod0", "normal"),
    "roughness": ("roughness",),
    "gloss": ("gloss",),
    "ao": ("ao", "ambientocclusion", "occlusion", "cavity"),
    "metal": ("metalness", "metallic"),
}
IMG_EXT = (".png", ".jpg", ".jpeg", ".exr", ".tga", ".tif", ".tiff")


def source_dir(params: dict) -> Path:
    """Canonical source directory; rejects unsafe or missing paths (factory/fab_paths.py)."""
    return fab_paths.source_dir(params.get("source_dir"), FAB)


def _rel(p: Path) -> str:
    try:
        return p.relative_to(FAB.resolve()).as_posix()
    except (ValueError, OSError):
        return p.name


def find_maps(src: Path) -> dict[str, Path]:
    """Pick the largest-resolution file per map type (Megascans names: <id>_<res>_<Map>.<ext>)."""
    files = [p for p in fab_paths.source_files(src, FAB) if p.suffix.lower() in IMG_EXT]
    found: dict[str, Path] = {}
    for key, names in MAPS.items():
        cands = []
        for p in files:
            stem = p.stem.lower()
            tail = re.split(r"[_\-. ]", stem)
            for rank, n in enumerate(names):
                if stem.endswith(n) or n in tail:
                    # skip bump/displacement/normal-bump look-alikes
                    if key == "normal" and ("bump" in stem or "displacement" in stem):
                        continue
                    if key == "ao" and n == "cavity" and any(x in stem for x in ("_ao", "occlusion")):
                        continue
                    cands.append((rank, -p.stat().st_size, p))
                    break
        if cands:
            found[key] = sorted(cands)[0][2]
    return found


def _load(path: Path, mode: str, size: int | None):
    from PIL import Image
    im = Image.open(path)
    if im.mode in ("I;16", "I;16B", "I", "F"):
        a = np.asarray(im, dtype=np.float32)
        a = a / (65535.0 if a.max() > 255 else 255.0)
        im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), "L")
    im = im.convert(mode)
    if size and max(im.size) > size:
        im = im.resize((size, size) if im.size[0] == im.size[1] else
                       (size, max(1, round(im.size[1] * size / im.size[0]))), Image.LANCZOS)
    return im


def prepare_textures(maps: dict[str, Path], out: Path, stem: str, max_px: int, flip_green: bool) -> dict:
    """Write glTF-ready PNGs: base (RGBA, opacity in alpha), orm (R=AO, G=rough, B=metal), normal."""
    from PIL import Image
    out.mkdir(parents=True, exist_ok=True)
    res = {"files": {}}
    if "base" not in maps:
        raise SystemExit(f"no base colour map among {sorted(p.name for p in maps.values())}")
    base = _load(maps["base"], "RGBA", max_px)
    if "opacity" not in maps and min(base.getchannel("A").getextrema()) == 255:
        base = base.convert("RGB")   # no real alpha: keep the texture opaque
    elif "opacity" not in maps:
        res["alpha"] = True          # cut-out leaves carried in the base colour alpha
    size = base.size
    if "opacity" in maps:
        a = _load(maps["opacity"], "L", None).resize(size)
        base = Image.merge("RGBA", (*base.convert("RGB").split(), a))
        res["alpha"] = True
    p = out / f"{stem}_base.png"
    base.save(p, optimize=True)
    res["base"] = p
    ones = Image.new("L", size, 255)
    ao = _load(maps["ao"], "L", None).resize(size) if "ao" in maps else ones
    if "roughness" in maps:
        rough = _load(maps["roughness"], "L", None).resize(size)
    elif "gloss" in maps:
        rough = Image.fromarray(255 - np.asarray(_load(maps["gloss"], "L", None).resize(size)))
    else:
        rough = Image.new("L", size, 200)
    metal = _load(maps["metal"], "L", None).resize(size) if "metal" in maps else Image.new("L", size, 0)
    p = out / f"{stem}_orm.png"
    Image.merge("RGB", (ao, rough, metal)).save(p, optimize=True)
    res["orm"] = p
    if "normal" in maps:
        n = _load(maps["normal"], "RGB", max_px).resize(size)
        if flip_green:
            r, g, b = n.split()
            n = Image.merge("RGB", (r, Image.fromarray(255 - np.asarray(g)), b))
        p = out / f"{stem}_normal.png"
        n.save(p, optimize=True)
        res["normal"] = p
    res["files"] = {k: _rel(v) for k, v in maps.items()}
    return res


def _import_model(src: Path, glob: str) -> list:
    files = fab_paths.source_glob(src, glob, FAB)
    if not files:
        raise SystemExit(f"no {glob} in {src}")
    f = files[0]
    before = set(bpy.data.objects)
    if f.suffix.lower() in (".gltf", ".glb"):
        bpy.ops.import_scene.gltf(filepath=str(f))
    elif f.suffix.lower() == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(f))
    else:
        raise SystemExit(f"unsupported model file {f.name}")
    log.info("imported %s", _rel(f))
    return [o for o in bpy.data.objects if o not in before]


def _images_to_png(out: Path, max_px: int) -> None:
    """The Node optimiser decodes PNG only: rewrite every imported image (often JPEG) as PNG."""
    from PIL import Image
    import io
    out.mkdir(parents=True, exist_ok=True)
    for i, img in enumerate(list(bpy.data.images)):
        if img.source != "FILE" and not img.packed_file:
            continue
        data = img.packed_file.data if img.packed_file else Path(bpy.path.abspath(img.filepath)).read_bytes()
        im = Image.open(io.BytesIO(data))
        im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
        # power-of-two sides (KTX2 policy), capped at max_px
        pw = lambda n: min(max_px, 1 << max(2, round(math.log2(max(n, 4)))))
        if im.size != (pw(im.size[0]), pw(im.size[1])):
            im = im.resize((pw(im.size[0]), pw(im.size[1])), Image.LANCZOS)
        p = out / f"img_{i:03d}.png"
        im.save(p)
        cs = img.colorspace_settings.name
        if img.packed_file:
            img.unpack(method="REMOVE")
        img.filepath = str(p)
        img.source = "FILE"
        img.reload()
        img.colorspace_settings.name = cs


def _uses_alpha(m) -> bool:
    if not m.use_nodes:
        return False
    for n in m.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED" and n.inputs["Alpha"].is_linked:
            return True
    return False


def _bake_atlas(obj, work: Path, name: str, cfg: dict) -> dict:
    """Bake every source material's base colour into one atlas on a fresh smart-UV layout and
    replace all materials with a single PBR material (one draw call). Normals/roughness are not
    baked: roughness is a constant, which suits a distant/mid-range building."""
    import time
    px = cfg.get("px", 4096)
    t0 = time.time()
    me = obj.data
    src_uv = me.uv_layers.active.name if me.uv_layers else None
    if len(me.uv_layers) >= 8:
        me.uv_layers.remove(me.uv_layers[-1])
    uv = me.uv_layers.new(name="bake")
    me.uv_layers.active = uv
    if src_uv:
        me.uv_layers[src_uv].active_render = True
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(cfg.get("angle_deg", 66)), island_margin=cfg.get("island_margin", 0.003), area_weight=0.0, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")
    log.info("bake: smart UV done (%.0fs)", time.time() - t0)
    img = bpy.data.images.new(f"{name}_atlas", px, px, alpha=False)
    targets = []
    for m in me.materials:
        if not m or not m.use_nodes:
            continue
        n = m.node_tree.nodes.new("ShaderNodeTexImage")
        n.image = img
        m.node_tree.nodes.active = n
        targets.append((m, n))
    scn = bpy.context.scene
    scn.render.engine = "CYCLES"
    scn.cycles.device = "CPU"
    scn.cycles.samples = cfg.get("samples", 4)
    scn.render.bake.use_pass_direct = False
    scn.render.bake.use_pass_indirect = False
    scn.render.bake.use_pass_color = True
    scn.render.bake.margin = cfg.get("margin", 4)
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, use_clear=True, margin=cfg.get("margin", 4))
    log.info("bake: diffuse colour %dpx (%.0fs)", px, time.time() - t0)
    out = work / "textures" / f"{name}_atlas.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    img.filepath_raw = str(out)
    img.file_format = "PNG"
    img.save()
    # single material on the bake UV
    for m, n in targets:
        m.node_tree.nodes.remove(n)
    if src_uv:
        me.uv_layers.remove(me.uv_layers[src_uv])
    for extra in [l for l in me.uv_layers if l.name != "bake"]:
        me.uv_layers.remove(extra)
    me.uv_layers["bake"].active = True
    me.uv_layers["bake"].active_render = True
    mat = bl.make_material(bl.MatSpec(f"{name.rsplit('_LOD', 1)[0]}_atlas", color=(1, 1, 1, 1), rough=cfg.get("roughness", 0.75),
                                      tex={"base": out}))
    me.materials.clear()
    me.materials.append(mat)
    for poly in me.polygons:
        poly.material_index = 0
    return {"bake": {"px": px, "seconds": round(time.time() - t0, 1), "atlas": out.name}}


def _plain_pbr() -> None:
    """Reset IOR / specular to glTF defaults so the exporter adds no KHR_materials_ior/specular
    (the City Engine runtime check allows core PBR + basisu + meshopt only)."""
    for m in bpy.data.materials:
        if not m.use_nodes:
            continue
        for n in m.node_tree.nodes:
            if n.type == "BSDF_PRINCIPLED":
                for key, val in (("IOR", 1.5), ("Specular IOR Level", 0.5), ("Specular Tint", (1, 1, 1, 1))):
                    sock = n.inputs.get(key)
                    if sock is not None:
                        for l in list(sock.links):
                            m.node_tree.links.remove(l)
                        sock.default_value = val


def _join(objs, name):
    meshes = [o for o in objs if o.type == "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.make_single_user(object=True, obdata=True)
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    for o in [o for o in bpy.data.objects if o.type != "MESH"]:
        bpy.data.objects.remove(o)
    obj.name = obj.data.name = name
    return obj


def _base_centre(obj):
    co = np.empty(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    lo, hi = co.min(0), co.max(0)
    shift = Vector((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]))
    obj.data.transform(Matrix.Translation(shift))
    return hi - lo


def build_model(params: dict, lod: int, name: str, work: Path):
    src = source_dir(params)
    objs = _import_model(src, params.get("model_glob", "*.gltf"))
    sel = (params.get("select") or {}).get(str(lod)) or params.get("select_all")
    names = sorted(o.name for o in objs if o.type == "MESH")
    if sel:
        keep = [o for o in objs if o.type == "MESH" and re.search(sel, o.name, re.I)]
        if not keep:
            raise SystemExit(f"select /{sel}/ matched none of {names}")
    else:
        keep = [o for o in objs if o.type == "MESH"]
    for o in objs:
        if o not in keep and o.type == "MESH":
            bpy.data.objects.remove(o)
    if params.get("drop_alpha_objects"):
        # arch-viz landscaping: cut-out foliage cards would bake to opaque blobs; our own
        # vegetation replaces them
        rx = re.compile(params.get("drop_regex", r"leaf|leaves|plant|tree|grass|bush|foliage|flower|palm|shrub|hedge|ivy|branch"), re.I)
        cut = [o for o in keep if rx.search(o.name) or any(m and rx.search(m.name) for m in o.data.materials)]
        for o in cut:
            keep.remove(o)
            bpy.data.objects.remove(o)
        log.info("dropped %d objects matching /%s/", len(cut), rx.pattern)
    if params.get("drop_small_m"):
        # interior clutter / tiny parts: drop meshes whose largest side is below the threshold
        small = [o for o in keep if max(o.dimensions) * max(o.matrix_world.to_scale()) < params["drop_small_m"]]
        for o in small:
            keep.remove(o)
            bpy.data.objects.remove(o)
        log.info("dropped %d small objects (< %.2f m)", len(small), params["drop_small_m"])
    empties = [o for o in bpy.data.objects if o.type != "MESH"]
    obj = _join(keep + empties, name)
    if not params.get("keep_vertex_colors"):
        # Megascans plants store wind/AO masks in vertex colours; three.js would multiply them
        # into base colour and alpha (red tint, cut stems), so drop them
        for ca in list(obj.data.color_attributes):
            obj.data.color_attributes.remove(ca)
    if params.get("rotate_x_deg"):   # e.g. stand a flat Megascans surface plane up as a wall swatch
        obj.data.transform(Matrix.Rotation(math.radians(params["rotate_x_deg"]), 4, "X"))
    if params.get("rotate_z_deg"):
        obj.data.transform(Matrix.Rotation(math.radians(params["rotate_z_deg"]), 4, "Z"))
    dims = _base_centre(obj)
    if params.get("scale_to_height_m"):
        k = params["scale_to_height_m"] / max(dims[2], 1e-6)
        obj.data.transform(Matrix.Scale(k, 4))
    if params.get("weld_m"):
        bl.merge_by_distance(obj, params["weld_m"])
    ratio = (params.get("decimate") or {}).get(str(lod))
    if ratio and ratio < 1.0:
        mod = obj.modifiers.new("decimate", "DECIMATE")
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    if ratio and ratio < 1.0:
        _base_centre(obj)   # decimation can move the lowest point: re-seat the pivot
    if params.get("bake"):
        info = _bake_atlas(obj, work, name, params["bake"])
        return [obj], {"source_meshes": len(names), "selected": sel, "decimate": ratio, **info}
    if params.get("materials"):
        # per-material rebuild from explicit maps: {"<source material regex>": {"base": rel, "opacity": rel, ...}}
        done = {}
        for i, slot in enumerate(obj.data.materials):
            for rx, spec in params["materials"].items():
                if slot and re.search(rx, slot.name, re.I):
                    maps = {k: fab_paths.source_file(src, v, FAB, f"materials map {k}") for k, v in spec.items() if k in MAPS}
                    tag = re.sub(r"\W+", "_", rx).strip("_").lower()
                    tx = prepare_textures(maps, work / "textures", f"{name.rsplit('_LOD', 1)[0]}_{tag}", params.get("texture_px", 2048), spec.get("normal_flip_green", False))
                    alpha = spec.get("alpha_clip", tx.get("alpha", False))
                    if not alpha and tx.get("alpha"):   # alpha channel is not coverage: drop it
                        from PIL import Image
                        Image.open(tx["base"]).convert("RGB").save(tx["base"])
                    obj.data.materials[i] = bl.make_material(bl.MatSpec(f"{name.rsplit('_LOD', 1)[0]}_{tag}", color=(1, 1, 1, 1), rough=spec.get("rough", 0.8),
                                                  tex={k: tx[k] for k in ("base", "orm", "normal") if k in tx},
                                                  alpha_clip=alpha, double_sided=spec.get("double_sided", alpha)))
                    done[slot.name] = tx["files"]
                    break
        return [obj], {"source_meshes": names, "selected": sel, "materials": done, "decimate": ratio}
    if params.get("material", "rebuild") == "source":
        _images_to_png(work / "textures" / "src", params.get("texture_px", 2048))
        _plain_pbr()
        # keep the download's own glTF PBR materials (new Megascans glTF exports are clean:
        # base(+opacity), packed ORM/ORT, normal, alphaMode MASK); only trim unused slots
        used = {obj.data.materials[p.material_index].name for p in obj.data.polygons if obj.data.materials}
        info = {"source_meshes": names, "selected": sel, "materials": sorted(used), "decimate": ratio}
        return [obj], info
    # one rebuilt material for the whole asset (one draw call per instance)
    maps = find_maps(src)
    tx = prepare_textures(maps, work / "textures", name.rsplit("_LOD", 1)[0], params.get("texture_px", 2048), params.get("normal_flip_green", False))
    alpha = params.get("alpha_clip", tx.get("alpha", False))
    mat = bl.make_material(bl.MatSpec(f"{name.rsplit('_LOD', 1)[0]}_mat", color=(1, 1, 1, 1), rough=0.8,
                                      tex={k: tx[k] for k in ("base", "orm", "normal") if k in tx},
                                      alpha_clip=alpha, double_sided=params.get("double_sided", alpha)))
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.material_index = 0
    info = {"source_meshes": names, "selected": sel, "maps": tx["files"], "decimate": ratio}
    return [obj], info


def build_surface(params: dict, name: str, work: Path):
    src = source_dir(params)
    maps = find_maps(src)
    tx = prepare_textures(maps, work / "textures", name.rsplit("_LOD", 1)[0], params.get("texture_px", 2048), params.get("normal_flip_green", False))
    s = params.get("tile_m", 1.0)
    me = bpy.data.meshes.new(name)
    # vertical swatch facing glTF +Z (Blender -Y), base on the ground: a wall sample
    me.from_pydata([(-s / 2, 0, 0), (s / 2, 0, 0), (s / 2, 0, s), (-s / 2, 0, s)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap")
    for li, (u, v) in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv.data[li].uv = (u, v)
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    mat = bl.make_material(bl.MatSpec(f"{name.rsplit('_LOD', 1)[0]}_mat", color=(1, 1, 1, 1),
                                      tex={k: tx[k] for k in ("base", "orm", "normal") if k in tx}))
    me.materials.append(mat)
    return [obj], {"maps": tx["files"], "tile_m": s}


def _inch_fix(src: Path, meshes) -> float:
    """Some Megascans glTF exports (e.g. the granite curbs) store inches under the 0.01 root scale,
    so they come in 2.54x too small. Compare the largest piece extent with the listing metadata
    (<id>.json meta length/width/height) and scale up by 2.54 only when that is the mismatch."""
    import json
    dims = []
    for j in fab_paths.source_glob(src, "*.json", FAB, "kit metadata", recursive=False):
        try:
            meta = json.loads(j.read_text()).get("meta", [])
        except Exception:
            continue
        for m in meta if isinstance(meta, list) else []:
            if m.get("key") in ("length", "width", "height"):
                mt = re.match(r"([\d.]+)\s*m", str(m.get("value", "")))
                if mt:
                    dims.append(float(mt.group(1)))
    if not dims:
        return 1.0
    ext = 0.0
    for o in meshes:
        co = np.empty(len(o.data.vertices) * 3)
        o.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        ext = max(ext, float((co.max(0) - co.min(0)).max()))
    if ext <= 0:
        return 1.0
    ratio = max(dims) / ext
    if 2.3 < ratio < 2.8:
        for o in meshes:
            o.data.transform(Matrix.Scale(2.54, 4))
        return 2.54
    return 1.0


def build_kit(params: dict, lod: int, name: str, work: Path):
    """Modular kit (Megascans building / street kits): every source mesh stays a separate piece
    (one glTF node + mesh per piece, named <stem>_pNN). piece_pivot "authored" keeps the kit's
    own snapping origin (grid corner, metres); "base_centre" re-seats each piece like a prop.
    Pieces are laid out in a row along +X with `gap_m` between them so the GLB can be inspected;
    the engine takes each node's mesh and places it itself (node translation = preview layout only)."""
    src = source_dir(params)
    objs = _import_model(src, params.get("model_glob", "*.gltf"))
    meshes = sorted([o for o in objs if o.type == "MESH"], key=lambda o: o.name)
    sel = params.get("select_all")
    if sel:
        meshes = [o for o in meshes if re.search(sel, o.name, re.I)]
    for o in [o for o in bpy.data.objects if o.type == "MESH" and o not in meshes]:
        bpy.data.objects.remove(o)
    pivot = params.get("piece_pivot", "authored")
    gap = params.get("gap_m", 0.5)
    pieces, info_pieces, x = [], [], 0.0
    # bake every transform into the mesh data, then detach from the import hierarchy
    for o in meshes:
        mw = o.matrix_world.copy()
        o.parent = None
        o.data = o.data.copy()
        o.data.transform(mw)
        o.matrix_world = Matrix.Identity(4)
    for o in [o for o in bpy.data.objects if o.type != "MESH"]:
        bpy.data.objects.remove(o)
    unit_fix = _inch_fix(src, meshes) if params.get("unit_check", True) else 1.0
    ratio = (params.get("decimate") or {}).get(str(lod))
    if ratio and ratio < 1.0:   # far LODs: collapse-decimate every piece, snapping origin unchanged
        def _ext(me):
            # extent of the vertices of non-degenerate faces (weld/prune drop collapsed slivers later)
            co = np.empty(len(me.vertices) * 3)
            me.vertices.foreach_get("co", co)
            co = co.reshape(-1, 3)
            area = np.empty(len(me.polygons))
            me.polygons.foreach_get("area", area)
            used = sorted({v for p, a in zip(me.polygons, area) if a > 1e-6 for v in p.vertices})
            co = co[used] if used else co
            return co.max(0) - co.min(0)
        for o in meshes:
            if len(o.data.polygons) < 24:
                continue
            orig, ext0 = o.data.copy(), _ext(o.data)
            # collapse can eat thin parts (railings, trims) and shrink the piece: back off if the
            # piece's extent moves more than 15 % on any axis (validator lod.same_extent allows 20 %)
            for r in (ratio, min(1.0, ratio * 3), 1.0):
                if r >= 1.0:
                    o.data = orig
                    break
                o.data = orig.copy()
                mod = o.modifiers.new("decimate", "DECIMATE")
                mod.ratio = r
                mod.use_collapse_triangulate = True
                bpy.context.view_layer.objects.active = o
                bpy.ops.object.modifier_apply(modifier=mod.name)
                if float((np.abs(_ext(o.data) - ext0) / np.maximum(ext0, 0.01)).max()) <= 0.15:   # per axis, like the validator
                    break
    for i, o in enumerate(meshes):
        if not params.get("keep_vertex_colors"):
            for ca in list(o.data.color_attributes):
                o.data.color_attributes.remove(ca)
        if pivot == "base_centre":
            _base_centre(o)
        co = np.empty(len(o.data.vertices) * 3)
        o.data.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        lo, hi = co.min(0), co.max(0)
        o.location = Vector((x - lo[0], 0, 0))
        # glTF node extras: the preview offset to subtract to get the piece at its snapping origin
        o["kit_piece"] = i
        o["kit_layout_offset_m"] = [round(float(x - lo[0]), 4), 0.0, 0.0]
        info_layout = round(float(x - lo[0]), 4)
        x += (hi[0] - lo[0]) + gap
        o.name = o.data.name = f"{name}_p{i:02d}"
        info_pieces.append({"node": o.name, "source": None, "size_m": [round(float(v), 3) for v in (hi - lo)],
                            "min_m": [round(float(v), 3) for v in lo], "layout_offset_x_m": info_layout})
        pieces.append(o)
    _images_to_png(work / "textures" / "src", params.get("texture_px", 2048))
    _plain_pbr()
    return pieces, {"kit": True, "piece_pivot": pivot, "unit_fix": unit_fix, "decimate": ratio, "pieces": info_pieces}


def _provenance(params: dict) -> dict:
    """What was actually read: canonical source folder (+ model file), recorded in build.json info."""
    src = source_dir(params)
    out = {"source_dir": fab_paths.source_identity(src, FAB)}
    if params.get("kind") != "surface":
        files = fab_paths.source_glob(src, params.get("model_glob", "*.gltf"), FAB)
        if files:
            out["model_file"] = _rel(files[0])
    return out


def build(params: dict, tex: dict, lod: int, seed: int):
    work = Path(params["_work"])
    prov = _provenance(params)
    if params.get("kind") == "kit":
        objs, info = build_kit(params, lod, params["name"], work)
        return objs, {**info, "fab_source": prov}
    if params.get("kind") == "surface":
        objs, info = build_surface(params, params["name"], work)
    else:
        objs, info = build_model(params, lod, params["name"], work)
    return objs, {**info, "fab_source": prov}
