"""Asset Factory runner (Blender stage).

    python factory/run.py build <asset-id> [--no-preview]
    blender --background --factory-startup --python factory/run.py -- build <asset-id>

Reads assets/<asset-id>/asset.json, generates the textures the recipe needs, builds every LOD in
Blender, exports uncompressed GLBs and a build record to work/<asset-id>/, and renders previews.
The Node stage (tools/optimize.mjs, validate.mjs, package.mjs) turns that into the runtime package.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import math
import platform
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import bpy  # noqa: E402
import numpy as np  # noqa: E402

from factory import bl, provenance, textures  # noqa: E402
from factory.generators import building, tree, street, human, midrise, fab_import, avatar  # noqa: E402

GENERATORS = {
    "building": {"module": building, "textures": ["travertine", "lime_render", "cedar", "limestone_paving", "leaf_atlas", "shop_interior", "canvas"]},
    "midrise": {"module": midrise, "textures": ["brick", "limestone_panel", "bronze_panel", "granite_base", "window_atlas", "shop_interior", "lime_render", "limestone_paving", "leaf_atlas"]},
    "tree": {"module": tree, "textures": ["bark", "leaf_atlas"]},
    "human": {"module": human, "textures": [], "animations": True},
    "fab_import": {"module": fab_import, "textures": []},
    "avatar": {"module": avatar, "textures": [], "animations": True},
    "street": {"module": street, "textures": ["bronze_panel", "limestone_panel", "lime_render", "cedar", "limestone_paving", "leaf_atlas", "asphalt", "concrete_sidewalk", "cobble_fan", "granite_curb"]},
}

log = logging.getLogger("factory")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_recipe(asset_id: str) -> dict:
    p = ROOT / "assets" / asset_id / "asset.json"
    if not p.exists():
        raise SystemExit(f"no recipe at {p}")
    return json.loads(p.read_text(encoding="utf-8"))


def make_textures(names, work: Path, overrides: dict) -> tuple[dict, dict]:
    paths, record = {}, {}
    for name in names:
        kw = overrides.get(name, {})
        t0 = time.time()
        if "scan" in kw:   # recipe swaps a procedural set for a scanned Megascans surface
            ts = textures.scan(kw["scan"], name, **{k: v for k, v in kw.items() if k != "scan"})
        else:
            ts = textures.LIBRARY[name](**kw)
        paths[name] = ts.save(work / "textures")
        record[name] = {"generator": "factory/textures.py:scan" if "scan" in kw else f"factory/textures.py:{textures.LIBRARY[name].__name__}", "params": {**ts.params, **kw},
                        "tile_m": ts.size_m, "size_px": int(ts.base.shape[0]),
                        "files": {k: str(v.relative_to(ROOT)) for k, v in paths[name].items()},
                        "seconds": round(time.time() - t0, 2)}
        log.info("texture %s (%.1fs)", name, time.time() - t0)
    return paths, record


def stem_for(recipe: dict) -> str:
    return recipe.get("file_stem", recipe["id"].replace(".", "_"))


def render_impostor(objs, out_png: Path, size_px=512) -> tuple[float, float]:
    st = bl.mesh_stats(objs)
    w = max(st["dimensions_m"]["width_x"], st["dimensions_m"]["depth_z"])
    h = st["dimensions_m"]["height_y"]
    side = max(w, h) * 1.02
    scn = bpy.context.scene
    world = bpy.data.worlds.new("imp")
    scn.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.9, 0.93, 1.0, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.9
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3.0
    scn.collection.objects.link(sun)
    sun.rotation_euler = (math.radians(50), 0, math.radians(200))
    cam = bl.camera((0, -50, side / 2), (0, 0, side / 2), ortho_scale=side)
    bl.render(out_png, size_px, size_px, samples=32, transparent=True)
    bpy.data.objects.remove(cam)
    return side, side


def bake_ao(objs, out_png: Path, px: int, samples: int, distance: float) -> Path:
    """Bake ambient occlusion into a second UV set ("AO" -> TEXCOORD_1). The optimiser attaches it
    as occlusionTexture (texCoord 1) to opaque materials; three.js applies it to indirect light."""
    scn = bpy.context.scene
    scn.render.engine = "CYCLES"
    scn.cycles.device = "CPU"
    scn.cycles.samples = samples
    if not scn.world:
        scn.world = bpy.data.worlds.new("bake")
    scn.world.light_settings.distance = distance
    gm = bpy.data.meshes.new("bake_ground")
    gm.from_pydata([(-200, -200, 0), (200, -200, 0), (200, 200, 0), (-200, 200, 0)], [], [(0, 1, 2, 3)])
    ground = bpy.data.objects.new("bake_ground", gm)
    scn.collection.objects.link(ground)
    img = bpy.data.images.new(out_png.stem, px, px, alpha=False)
    added = []
    vl = bpy.context.view_layer
    for o in objs:
        me = o.data
        uv = me.uv_layers.new(name="AO")
        me.uv_layers.active = uv
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True)
        vl.objects.active = o
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.004, scale_to_bounds=False)
        bpy.ops.object.mode_set(mode="OBJECT")
        for m in me.materials:
            node = m.node_tree.nodes.new("ShaderNodeTexImage")
            node.image = img
            m.node_tree.nodes.active = node
            added.append((m, node))
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.ops.object.bake(type="AO", margin=8, use_clear=True)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    img.filepath_raw = str(out_png)
    img.file_format = "PNG"
    img.save()
    for m, node in added:
        m.node_tree.nodes.remove(node)
    for o in objs:
        o.data.uv_layers.active = o.data.uv_layers["UVMap"]
        o.data.uv_layers["UVMap"].active_render = True
    bpy.data.objects.remove(ground)
    return out_png


def preview(recipe: dict, objs, out: Path) -> list[str]:
    cat = recipe["category"]
    bl.setup_world(**recipe.get("preview", {}).get("sun", {}))
    ground = bpy.data.objects.new("ground", bpy.data.meshes.new("ground"))
    g = 60
    ground.data.from_pydata([(-g, -g, 0), (g, -g, 0), (g, g, 0), (-g, g, 0)], [], [(0, 1, 2, 3)])
    gm = bl.MatSpec("preview_ground", color=(0.55, 0.53, 0.5, 1), rough=0.9)
    ground.data.materials.append(bl.make_material(gm))
    bpy.context.scene.collection.objects.link(ground)
    shots = recipe.get("preview", {}).get("shots") or {
        "building": [{"name": "hero", "loc": [-17, -30, 3.0], "target": [0, 0, 6.5], "lens": 26}],
        "tree": [{"name": "hero", "loc": [0, -16, 2.0], "target": [0, 0, 4.0], "lens": 32}],
        "character": [{"name": "hero", "loc": [1.1, -3.6, 1.25], "target": [0, 0, 0.95], "lens": 50, "w": 900, "h": 1200},
                      {"name": "face", "loc": [0.25, -1.0, 1.62], "target": [0, 0, 1.55], "lens": 85, "w": 900, "h": 900},
                      {"name": "back", "loc": [-1.2, 3.6, 1.3], "target": [0, 0, 0.95], "lens": 50, "w": 900, "h": 1200}],
    }.get(cat.split("/")[0], [{"name": "hero", "loc": [-20, -30, 8], "target": [0, 0, 4], "lens": 30}])
    if cat.startswith("character"):   # scale shot heights to the character's height (recipes assume 1.75 m)
        hgt = bl.mesh_stats(objs)["dimensions_m"]["height_y"]
        k = hgt / 1.75
        shots = [{**s, "loc": [s["loc"][0], s["loc"][1], s["loc"][2] * k], "target": [s["target"][0], s["target"][1], s["target"][2] * k]} for s in shots]
    files = []
    for s in shots:
        bl.camera(s["loc"], s["target"], lens=s.get("lens", 30))
        p = out / f"{s['name']}.png"
        t0 = time.time()
        bl.render(p, s.get("w", 1280), s.get("h", 800), samples=s.get("samples", 48), exposure=s.get("exposure", 0.0))
        log.info("preview %s (%.0fs)", p.name, time.time() - t0)
        jpg = p.with_suffix(".jpg")
        from PIL import Image
        Image.open(p).convert("RGB").save(jpg, quality=88, optimize=True)
        files.append(str(jpg.relative_to(ROOT)))
    return files


def build(asset_id: str, do_preview: bool) -> dict:
    recipe = load_recipe(asset_id)
    provenance.check(recipe)   # third-party sources must carry licence + source identity (fails closed)
    gen = GENERATORS[recipe["generator"]]
    work = ROOT / "work" / asset_id
    work.mkdir(parents=True, exist_ok=True)
    fh = logging.FileHandler(work / "build.log", mode="w")
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(fh)
    log.info("build %s v%s (generator %s, seed %s)", asset_id, recipe["version"], recipe["generator"], recipe.get("seed"))
    t_start = time.time()
    tex, tex_record = make_textures(gen["textures"], work, recipe.get("texture_params", {}))
    stem = stem_for(recipe)
    lods = {}
    extra = {}
    lod_list = recipe.get("lods", [0])
    for lod in lod_list:
        bl.reset_scene()
        t0 = time.time()
        if recipe["generator"] == "tree" and lod == 2:
            imp_png = work / "textures" / f"{stem}_impostor.png"
            side, _ = extra["impostor_size"]
            objs = tree.impostor_mesh(imp_png, side, side, name=f"{stem}_LOD2")
        else:
            res = gen["module"].build({**recipe.get("params", {}), "name": f"{stem}_LOD{lod}", "_work": str(work)}, tex, lod, recipe.get("seed", 0))
            objs, info = res if isinstance(res, tuple) else (res, {})
            if info:
                extra[f"lod{lod}_info"] = info
        path = work / f"{stem}_LOD{lod}.glb"
        ao_cfg = recipe.get("bake_ao")
        ao_path = None
        if ao_cfg and lod < len(ao_cfg["px"]):
            t_ao = time.time()
            ao_path = bake_ao(objs, work / "textures" / f"{stem}_LOD{lod}_ao.png", ao_cfg["px"][lod], ao_cfg.get("samples", 64), ao_cfg.get("distance_m", 1.5))
            log.info("LOD%d AO baked (%dpx, %.0fs)", lod, ao_cfg["px"][lod], time.time() - t_ao)
        st = bl.mesh_stats(objs)
        bl.export_glb(objs, path, animations=gen.get("animations", False))
        lods[lod] = {"file": str(path.relative_to(ROOT)), "bytes": path.stat().st_size, "sha256": sha256(path),
                     "seconds": round(time.time() - t0, 2), **st,
                     **({"ao": str(ao_path.relative_to(ROOT))} if ao_path else {})}
        log.info("LOD%d: %d tris, %d materials, %s", lod, st["triangles"], len(st["materials"]), st["dimensions_m"])
        if recipe["generator"] == "tree" and lod == 0 and 2 in lod_list:
            extra["impostor_size"] = render_impostor(objs, work / "textures" / f"{stem}_impostor.png")
        if lod == 0 and do_preview:
            extra["previews"] = preview(recipe, objs, work / "preview")
    record = {
        "asset_id": asset_id, "version": recipe["version"], "recipe": f"assets/{asset_id}/asset.json",
        "recipe_sha256": sha256(ROOT / "assets" / asset_id / "asset.json"),
        "generator": f"factory/generators/{recipe['generator']}.py", "seed": recipe.get("seed"),
        "params": recipe.get("params", {}), "textures": tex_record, "lods": lods,
        "source": recipe.get("source"), "license": recipe.get("license"),
        "previews": extra.get("previews", []), "info": {k: v for k, v in extra.items() if k.endswith("_info")},
        "tools": {"blender": bpy.app.version_string, "python": platform.python_version(), "numpy": np.__version__},
        "built_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "seconds": round(time.time() - t_start, 1),
    }
    bl.write_json(work / "build.json", record)
    log.info("done in %.1fs", time.time() - t_start)
    log.removeHandler(fh)
    return record


def render_scene(scene_path: Path, samples: int, views: list | None) -> list[str]:
    """Assemble a scene from built assets (work/<id>/<stem>_LOD0.glb) and render its views in
    Cycles. Placements and cameras are in glTF/three.js coordinates, like the browser check."""
    from mathutils import Vector
    scene = json.loads(scene_path.read_text(encoding="utf-8"))
    bl.reset_scene()
    lib = {}
    for p in scene["place"]:
        aid = p["asset"]
        if aid in lib:
            continue
        recipe = load_recipe(aid)
        glb = ROOT / "work" / aid / f"{stem_for(recipe)}_LOD0.glb"
        col = bpy.data.collections.new(aid)
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(glb))
        for o in set(bpy.data.objects) - before:
            for c in list(o.users_collection):
                c.objects.unlink(o)
            col.objects.link(o)
        lib[aid] = col
    for i, p in enumerate(scene["place"]):
        x, y, z = p["at"]
        inst = bpy.data.objects.new(f"{p['asset']}#{i}", None)
        inst.instance_type = "COLLECTION"
        inst.instance_collection = lib[p["asset"]]
        inst.location = (x, -z, y)
        inst.rotation_euler = (0, 0, math.radians(p.get("rotY", 0)))
        bpy.context.scene.collection.objects.link(inst)
    sx, sy, sz = scene.get("sun", [-0.5, 0.5, 0.7])
    sun_b = Vector((sx, -sz, sy)).normalized()
    bl.setup_world(sun_elev_deg=math.degrees(math.asin(sun_b.z)), sun_azim_deg=math.degrees(math.atan2(sun_b.y, sun_b.x)) + 90)
    ground = bpy.data.objects.new("far_ground", bpy.data.meshes.new("far_ground"))
    ground.data.from_pydata([(-300, -300, -0.01), (300, -300, -0.01), (300, 300, -0.01), (-300, 300, -0.01)], [], [(0, 1, 2, 3)])
    ground.data.materials.append(bl.make_material(bl.MatSpec("far_ground", color=(0.32, 0.31, 0.29, 1), rough=0.9)))
    bpy.context.scene.collection.objects.link(ground)
    out = ROOT / "work" / "scenes" / scene["name"]
    files = []
    for v in scene["views"]:
        if views and v["name"] not in views:
            continue
        px, py, pz = v["pos"]
        tx, ty, tz = v["target"]
        cam = bl.camera((px, -pz, py), (tx, -tz, ty))
        cam.data.sensor_fit = "VERTICAL"
        cam.data.angle = math.radians(v.get("fov", 50))
        t0 = time.time()
        p = out / f"{v['name']}.png"
        bl.render(p, v.get("w", 1600), v.get("h", 900), samples=samples)
        from PIL import Image
        Image.open(p).convert("RGB").save(p.with_suffix(".jpg"), quality=88, optimize=True)
        log.info("scene view %s (%.0fs)", v["name"], time.time() - t0)
        files.append(str(p.with_suffix(".jpg").relative_to(ROOT)))
    return files


def main(argv=None):
    if argv is None:
        argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(prog="factory/run.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("asset_ids", nargs="+")
    b.add_argument("--no-preview", action="store_true")
    sc = sub.add_parser("scene")
    sc.add_argument("scene_json")
    sc.add_argument("--samples", type=int, default=64)
    sc.add_argument("--views", nargs="*")
    args = ap.parse_args(argv)
    if args.cmd == "scene":
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
        render_scene(Path(args.scene_json).resolve(), args.samples, args.views)
        return
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    failed = []
    for aid in args.asset_ids:
        try:
            build(aid, not args.no_preview)
        except Exception as e:  # report and continue with the batch
            log.exception("build %s failed: %s", aid, e)
            failed.append(aid)
    if failed:
        raise SystemExit(f"failed: {', '.join(failed)}")


if __name__ == "__main__":
    main()
