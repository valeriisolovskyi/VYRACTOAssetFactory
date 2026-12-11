"""Material factory: species material profile -> texture sets on disk -> Blender materials per LOD.

Slots (one material each, so one draw call each per instance in the City Engine):
  foliage  leaves, flowers, grass blades, palm pinnae: one alpha-tested (MASK), double-sided atlas
  bark     trunks, branches, stalks of woody plants (opaque, tiling along the stem)
WebGL notes (three.js 0.187, MeshStandardMaterial from GLTFLoader):
  * alphaMode MASK (cutoff 0.5) + doubleSided: no sorting, works with shadows and instancing.
  * No foliage transmission: back-light is approximated by bent normals on cards and a small
    `translucency_lift` baked into base colour. KHR_materials_transmission/volume are not used.
  * Vertex colour COLOR_0 carries baked crown occlusion and per-card tint; three multiplies it in.
  * LODs with material "base_only" drop the normal and ORM maps (fewer texture fetches far away).
"""
from __future__ import annotations

import time
from pathlib import Path

from .. import bl
from . import textures as vt


def _palette(cfg: dict, key: str, hue=0.0, sat=1.0, val=1.0):
    pal = cfg.get(key)
    return vt.shift_palette([tuple(c) for c in pal], hue, sat, val) if pal else None


def make_textures(recipe: dict, out_dir: Path, log=None) -> dict:
    """Generate every texture set the species needs. Returns {slot: {"paths", "atlas", "record"}}."""
    veg = recipe["vegetation"]
    mats = veg["materials"]
    knobs = veg["variation"]
    px = veg["texture_px"]
    seed = recipe["seed"]
    out = {}
    if "foliage" in mats:
        t0 = time.time()
        a = mats["foliage"]["atlas"]
        leaf_pal = _palette(a, "palette", knobs.get("leaf_hue_shift", 0), knobs.get("leaf_saturation", 1), knobs.get("leaf_value", 1))
        flower_pal = _palette(a, "flower_palette", knobs.get("flower_hue_shift", 0), 1.0, knobs.get("flower_value", 1))
        cells = []
        for c in a["cells"]:
            cell = {k: v for k, v in a.items() if k not in ("cells", "grid", "size", "palette", "flower_palette", "roughness", "translucency_lift", "normal_strength")}
            cell.update(c)
            if "palette" in c:
                cell["palette"] = _palette(c, "palette", knobs.get("leaf_hue_shift", 0), knobs.get("leaf_saturation", 1), knobs.get("leaf_value", 1))
            else:
                cell["palette"] = leaf_pal
            if "flower_palette" in c:
                cell["flower_palette"] = _palette(c, "flower_palette", knobs.get("flower_hue_shift", 0), 1.0, knobs.get("flower_value", 1))
            else:
                cell["flower_palette"] = flower_pal
            cells.append(cell)
        cols, rows = a.get("grid", [2, 2])
        w, h = a.get("size", [px["foliage"], px["foliage"]])
        atlas = vt.build_atlas(f"{recipe['file_stem']}_foliage", cells, cols, rows, w, h, seed,
                               rough=tuple(a.get("roughness", (0.5, 0.45))), normal_strength=a.get("normal_strength", 2.0),
                               translucency_lift=a.get("translucency_lift", 0.0))
        paths = atlas.tex.save(out_dir)
        out["foliage"] = {"paths": paths, "atlas": atlas, "record": {
            "generator": "factory/vegetation/textures.py:build_atlas", "size_px": [w, h], "grid": [cols, rows],
            "sprites": atlas.sprites, "seed": seed, "seconds": round(time.time() - t0, 2),
            "files": {k: str(v) for k, v in paths.items()}}}
        if log:
            log.info("foliage atlas %dx%d (%.1fs)", w, h, time.time() - t0)
    if "bark" in mats:
        t0 = time.time()
        b = mats["bark"]
        ts = vt.bark(b.get("style", "fissured"), px.get("bark", 1024), seed + 7, tuple(b.get("color", (0.42, 0.36, 0.3))),
                     b.get("contrast", 1.0), b.get("lichen", 0.0), tuple(b.get("tile_m", (0.5, 1.0))))
        ts.name = f"{recipe['file_stem']}_bark"
        paths = ts.save(out_dir)
        out["bark"] = {"paths": paths, "tile_m": tuple(b.get("tile_m", (0.5, 1.0))), "record": {
            "generator": "factory/vegetation/textures.py:bark", **ts.params, "size_px": px.get("bark", 1024),
            "seconds": round(time.time() - t0, 2), "files": {k: str(v) for k, v in paths.items()}}}
        if log:
            log.info("bark %s (%.1fs)", b.get("style"), time.time() - t0)
    return out


def tag_materials(blender_materials: dict, lod_cfg: dict) -> None:
    """glTF extras read by the Node stages: foliage two-siding is in the geometry, keep it single-sided."""
    f = blender_materials.get("foliage")
    if f is not None and lod_cfg.get("two_sided", "duplicate") == "duplicate":
        f["vyr_two_sided"] = "duplicated"


def specs_for_lod(recipe: dict, tex: dict, lod_cfg: dict) -> dict:
    """MatSpecs for one LOD. Names are stable across LODs (catalog + engine material sharing)."""
    sid = recipe["vegetation"]["species_id"]
    full = lod_cfg.get("material", "full") == "full"
    mats = recipe["vegetation"]["materials"]
    out = {}
    if "foliage" in tex:
        p = tex["foliage"]["paths"]
        ftex = {"base": p["base"]}
        if full:
            ftex["normal"] = p["normal"]
            if mats["foliage"].get("orm", False):  # roughness/AO map: off by default (AO is in COLOR_0)
                ftex["orm"] = p["orm"]
        out["foliage"] = bl.MatSpec(f"vyr_{sid}_foliage", tex=ftex,
                                    rough=mats["foliage"].get("rough", 0.55), alpha_clip=True,
                                    double_sided=lod_cfg.get("two_sided", "duplicate") != "duplicate", vertex_color=True,
                                    normal_strength=mats["foliage"].get("normal_map_strength", 0.6))
    if "bark" in tex:
        p = tex["bark"]["paths"]
        out["bark"] = bl.MatSpec(f"vyr_{sid}_bark", tex=({"base": p["base"], "orm": p["orm"], "normal": p["normal"]} if full else {"base": p["base"]}),
                                 rough=0.9, vertex_color=True, normal_strength=mats["bark"].get("normal_map_strength", 1.0))
    return out
