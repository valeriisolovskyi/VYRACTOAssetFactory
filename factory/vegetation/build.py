"""Blender stage for vegetation assets (all strategies).

    resolve -> textures -> per LOD: geometry (archetype or source) -> materials -> scale
    normalisation -> pivot correction -> yaw -> inspection -> GLB export -> stats -> previews

Writes work/<asset-id>/{recipe.json, build.json, build.log, *.glb, textures/, preview/}. The
Node stages (tools/optimize|validate|package.mjs) read recipe.json and build.json from there.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import platform
import time
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

from .. import bl
from . import materials as vmat
from . import species as vspecies
from .species import _rel
from .archetypes import ARCHETYPES

ROOT = Path(__file__).resolve().parents[2]
log = logging.getLogger("factory.vegetation")
log.setLevel(logging.INFO)


class JsonLines(logging.Formatter):
    """Structured log: one JSON object per line (work/<id>/build.log.jsonl)."""
    def format(self, r):
        return json.dumps({"t": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(r.created)) + f".{int(r.msecs):03d}Z",
                           "level": r.levelname, "logger": r.name, "msg": r.getMessage()})


def sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def write_recipe(asset_id: str) -> dict:
    sid, idx = vspecies.parse_asset_id(asset_id)
    recipe = vspecies.resolve(sid, idx)
    work = ROOT / "work" / asset_id
    work.mkdir(parents=True, exist_ok=True)
    (work / "recipe.json").write_text(json.dumps(recipe, indent=2) + "\n", encoding="utf-8")
    return recipe


def _bbox(obj):
    co = np.empty(len(obj.data.vertices) * 3)
    obj.data.vertices.foreach_get("co", co)
    return co.reshape(-1, 3)


def normalise(obj, recipe: dict, factors: dict | None) -> dict:
    """Scale normalisation (height / crown width from the variation knobs, within the species'
    dimension ranges), pivot correction (base centroid -> origin, lowest point -> z = 0), yaw.
    LOD0 computes the factors; other LODs reuse them so all LODs share one transform."""
    knobs = recipe["vegetation"]["variation"]
    co = _bbox(obj)
    if factors is None:
        zmin, zmax = co[:, 2].min(), co[:, 2].max()
        h = zmax - zmin
        if pivot_mode(recipe) == "trunk_base":   # single trunk: the trunk foot is the placement point
            base = co[co[:, 2] < zmin + max(0.05, 0.03 * h)]
            pivot = np.array([base[:, 0].mean(), base[:, 1].mean(), zmin])
        else:                                    # clumps, multi-stem shrubs: footprint centre
            pivot = np.array([(co[:, 0].min() + co[:, 0].max()) / 2, (co[:, 1].min() + co[:, 1].max()) / 2, zmin])
        target_h = knobs.get("height_m") or h
        s = target_h / h
        wx = co[:, 0].max() - co[:, 0].min()
        wy = co[:, 1].max() - co[:, 1].min()
        w = max(wx, wy)
        sxy = s
        if knobs.get("crown_width_m"):
            sxy = float(np.clip(knobs["crown_width_m"] / w, s * 0.8, s * 1.2))
        s *= knobs.get("scale", 1.0)
        sxy *= knobs.get("scale", 1.0)
        factors = {"pivot_mode": pivot_mode(recipe), "pivot": pivot.tolist(), "scale_z": float(s), "scale_xy": float(sxy), "yaw_deg": float(knobs.get("yaw_deg", 0.0)),
                   "source_height_m": float(h), "source_width_m": float(w)}
    M = (Matrix.Rotation(math.radians(factors["yaw_deg"]), 4, "Z")
         @ Matrix.Diagonal((factors["scale_xy"], factors["scale_xy"], factors["scale_z"], 1.0))
         @ Matrix.Translation([-x for x in factors["pivot"]]))
    obj.data.transform(M)
    # ground clamp: nothing below the base plane (enlarged LOD cards, drooping blades)
    co = _bbox(obj)
    if co[:, 2].min() < 0:
        co[:, 2] = np.maximum(co[:, 2], 0.0)
        obj.data.vertices.foreach_set("co", co.ravel())
    obj.data.update()
    return factors


def pivot_mode(recipe: dict) -> str:
    return recipe["vegetation"]["pivot_mode"]


def geometry(recipe: dict, tex: dict, mats: dict, lod_cfg: dict):
    st = recipe["vegetation"]["strategy"]
    seed = recipe["seed"]
    name = f"{recipe['file_stem']}_LOD{lod_cfg['lod']}"
    if st["type"] == "procedural":
        from .archetypes import common
        common.TWO_SIDED["duplicate"] = lod_cfg.get("two_sided", "duplicate") == "duplicate"
        mod = ARCHETYPES[st["archetype"]]
        mb, info = mod.build(recipe, tex, lod_cfg, seed)
        mb.mats = {k: v for k, v in mats.items()}
        used = {m for m in mb.face_mat}
        blm = {k: bl.make_material(v) for k, v in mats.items() if k in used}
        vmat.tag_materials(blm, lod_cfg)
        obj = mb.build(name, blm)
        return [obj], info
    from . import source
    blmats = {k: bl.make_material(v) for k, v in mats.items()}
    objs, info = source.build(recipe, blmats, lod_cfg, seed + lod_cfg["lod"])
    objs[0].name = name
    return objs, info


def preview_shots(st: dict, recipe: dict):
    """Standardised cameras from the LOD0 bounding box: eye-level 3/4 hero + elevated overview."""
    d = st["dimensions_m"]
    H = d["height_y"]
    W = max(d["width_x"], d["depth_z"])
    size = max(H, W * 0.9)
    shots = recipe.get("preview", {}).get("shots")
    if shots:
        return shots
    dist = size * 2.1 + 0.6
    eye = min(1.6, H * 0.6) if H > 2.5 else H * 0.7
    return [
        {"name": "hero", "loc": [-dist * 0.5, -dist * 0.87, eye], "target": [0, 0, H * 0.48], "lens": 35, "w": 900, "h": 1000, "samples": 28},
        {"name": "overview", "loc": [dist * 0.62, -dist * 0.62, H * 0.5 + dist * 0.55], "target": [0, 0, H * 0.4], "lens": 35, "w": 900, "h": 1000, "samples": 20},
    ]


def render_previews(recipe: dict, objs, st: dict, out: Path) -> list[str]:
    from PIL import Image
    bl.setup_world(sun_elev_deg=42, sun_azim_deg=210, strength=0.8)
    ground = bpy.data.objects.new("ground", bpy.data.meshes.new("ground"))
    g = 400
    ground.data.from_pydata([(-g, -g, 0), (g, -g, 0), (g, g, 0), (-g, g, 0)], [], [(0, 1, 2, 3)])
    ground.data.materials.append(bl.make_material(bl.MatSpec("preview_ground", color=(0.24, 0.23, 0.21, 1), rough=0.95)))
    bpy.context.scene.collection.objects.link(ground)
    bpy.context.scene.cycles.transparent_max_bounces = 256
    files = []
    for s in preview_shots(st, recipe):
        bl.camera(s["loc"], s["target"], lens=s.get("lens", 35))
        p = out / f"{s['name']}.png"
        t0 = time.time()
        bl.render(p, s.get("w", 900), s.get("h", 1000), samples=s.get("samples", 24), exposure=s.get("exposure", -0.35))
        jpg = p.with_suffix(".jpg")
        Image.open(p).convert("RGB").save(jpg, quality=86, optimize=True)
        p.unlink()
        files.append(_rel(jpg))
        log.info("preview %s (%.0fs)", jpg.name, time.time() - t0)
    return files


def build_asset(asset_id: str, do_preview: bool = True, out_dir: Path | None = None) -> dict:
    recipe = write_recipe(asset_id)
    work = out_dir or (ROOT / "work" / asset_id)
    work.mkdir(parents=True, exist_ok=True)
    if out_dir is not None:
        (work / "recipe.json").write_text(json.dumps(recipe, indent=2) + "\n", encoding="utf-8")
    fh = logging.FileHandler(work / "build.log", mode="w")
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    jh = logging.FileHandler(work / "build.log.jsonl", mode="w")
    jh.setFormatter(JsonLines())
    log.addHandler(fh)
    log.addHandler(jh)
    try:
        t_start = time.time()
        veg = recipe["vegetation"]
        log.info("build %s: species %s variant %d seed %d strategy %s/%s", asset_id, veg["species_id"], veg["variant"], recipe["seed"],
                 veg["strategy"]["type"], veg["strategy"].get("archetype"))
        log.info("variation %s", json.dumps(veg["variation"]))
        tex = vmat.make_textures(recipe, work / "textures", log)
        lods, factors, infos, previews = {}, None, {}, []
        for lod_cfg in veg["lod_profile"]["lods"]:
            lod = lod_cfg["lod"]
            bl.reset_scene()
            t0 = time.time()
            mats = vmat.specs_for_lod(recipe, tex, lod_cfg)
            objs, info = geometry(recipe, tex, mats, lod_cfg)
            factors = normalise(objs[0], recipe, factors)
            from .source import inspect
            info["inspection"] = inspect(objs[0])
            st = bl.mesh_stats(objs)
            path = work / f"{recipe['file_stem']}_LOD{lod}.glb"
            bl.export_glb(objs, path)
            lods[lod] = {"file": _rel(path), "bytes": path.stat().st_size, "sha256": sha256(path),
                         "seconds": round(time.time() - t0, 2), **st}
            infos[f"lod{lod}_info"] = info
            log.info("LOD%d: %d tris, %d materials, %s (%.1fs)", lod, st["triangles"], len(st["materials"]), st["dimensions_m"], time.time() - t0)
            if lod == 0 and do_preview:
                # Cycles: coincident front/back cards self-shadow, so previews use the
                # double-sided-material variant of the same LOD0 (identical shape and textures)
                bl.reset_scene()
                pcfg = {**lod_cfg, "two_sided": "flag"}
                pobjs, _ = geometry(recipe, tex, vmat.specs_for_lod(recipe, tex, pcfg), pcfg)
                normalise(pobjs[0], recipe, factors)
                previews = render_previews(recipe, pobjs, st, work / "preview")
        record = {
            "asset_id": asset_id, "version": recipe["version"], "recipe": _rel(work / "recipe.json"),
            "recipe_sha256": sha256(work / "recipe.json"), "species_sha256": veg["species_sha256"],
            "generator": f"factory/vegetation ({veg['strategy']['type']}/{veg['strategy'].get('archetype')})",
            "seed": recipe["seed"], "params": recipe["params"], "variation": veg["variation"], "normalisation": factors,
            "textures": {k: v["record"] for k, v in tex.items()}, "lods": lods, "previews": previews, "info": infos,
            "tools": {"blender": bpy.app.version_string, "python": platform.python_version(), "numpy": np.__version__},
            "built_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "seconds": round(time.time() - t_start, 1),
        }
        bl.write_json(work / "build.json", record)
        log.info("done in %.1fs", time.time() - t_start)
        return record
    finally:
        log.removeHandler(fh)
        log.removeHandler(jh)
