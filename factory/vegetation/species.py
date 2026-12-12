"""Species definitions: loading, schema validation, and variant resolution into recipes.

A recipe (work/<asset-id>/recipe.json) has the same shape as assets/<id>/asset.json used by the
rest of the factory, so tools/optimize|validate|package.mjs process vegetation unchanged.
"""
from __future__ import annotations

import hashlib
import os
import json
from pathlib import Path

from . import variation

ROOT = Path(__file__).resolve().parents[2]
# Overridable for tests / private libraries: VYR_VEGETATION_DIR (species, batches, lod profiles),
# VYR_SOURCES_DIR (registry.json + source files).
VEG = Path(os.environ.get("VYR_VEGETATION_DIR", ROOT / "vegetation"))
SOURCES = Path(os.environ.get("VYR_SOURCES_DIR", ROOT / "sources"))
SCHEMA = VEG / "schema" / "species.schema.json"

GROUP = {
    "deciduous_tree": "tree", "evergreen_tree": "tree", "mediterranean_tree": "tree", "tropical_tree": "tree",
    "flowering_tree": "tree", "palm": "palm", "shrub": "shrub", "bush": "shrub", "flower": "flower",
    "ornamental_grass": "grass", "ground_cover": "groundcover", "climber": "climber", "composition": "planting",
}


class SpeciesError(ValueError):
    pass


def species_dirs() -> list[Path]:
    """vegetation/species plus any extra directories in VYR_SPECIES_DIRS (os.pathsep-separated).
    Used by isolated experiments (spikes/) so their definitions stay out of the production set."""
    import os
    extra = [Path(d) if Path(d).is_absolute() else ROOT / d for d in os.environ.get("VYR_SPECIES_DIRS", "").split(os.pathsep) if d]
    return [VEG / "species", *extra]


def species_path(species_id: str) -> Path:
    for d in species_dirs():
        p = d / f"{species_id}.json"
        if p.exists():
            return p
    return VEG / "species" / f"{species_id}.json"


def list_species() -> list[str]:
    return sorted({p.stem for d in species_dirs() for p in d.glob("*.json")})


def load_json(p: Path) -> dict:
    return json.loads(p.read_text(encoding="utf-8"))


def lod_profiles() -> dict:
    return load_json(VEG / "lod_profiles.json")["profiles"]


def validate_species(spec: dict) -> list[str]:
    """Schema + semantic checks. Returns a list of problems (empty = valid)."""
    import jsonschema
    problems = []
    v = jsonschema.Draft202012Validator(load_json(SCHEMA))
    for e in sorted(v.iter_errors(spec), key=lambda e: list(e.path)):
        problems.append(f"{'/'.join(map(str, e.path)) or '<root>'}: {e.message}")
    if problems:
        return problems
    if spec["lod_profile"] not in lod_profiles():
        problems.append(f"lod_profile '{spec['lod_profile']}' not in vegetation/lod_profiles.json")
    budgets = load_json(ROOT / "tools" / "budgets.json")["classes"]
    if spec["budget_class"] not in budgets:
        problems.append(f"budget_class '{spec['budget_class']}' not in tools/budgets.json")
    for k in ("height_m", "crown_width_m", "trunk_diameter_m"):
        r = spec["dimensions"].get(k)
        if r and r[0] > r[1]:
            problems.append(f"dimensions.{k}: min > max")
    for knob, d in spec["variation"].items():
        if knob not in variation.KNOBS:
            problems.append(f"variation.{knob}: unknown knob (known: {', '.join(sorted(variation.KNOBS))})")
        try:
            variation.check_dist(d)
        except ValueError as e:
            problems.append(f"variation.{knob}: {e}")
    if spec["strategy"]["type"] in ("source", "hybrid", "ai_assisted"):
        reg = load_json(SOURCES / "registry.json")["sources"]
        src = reg.get(spec["strategy"]["source_id"])
        if not src:
            problems.append(f"strategy.source_id '{spec['strategy']['source_id']}' not in sources/registry.json")
        else:
            for k in ("license", "url", "files"):
                if not src.get(k):
                    problems.append(f"sources/registry.json:{spec['strategy']['source_id']}.{k} missing (licence/provenance required)")
            if spec["strategy"]["type"] == "ai_assisted" and not src.get("ai"):
                problems.append("ai_assisted source must record tool, model, prompt/inputs and terms under 'ai'")
    lic = spec["license"]
    if spec["strategy"]["type"] != "procedural" and lic["spdx"].startswith("LicenseRef-VYRACTO") and not lic.get("third_party"):
        problems.append("non-procedural species must list third_party licences")
    return problems


def load_species(species_id: str) -> dict:
    p = species_path(species_id)
    if not p.exists():
        raise SpeciesError(f"no species definition {_rel(p)}")
    spec = load_json(p)
    problems = validate_species(spec)
    if problems:
        raise SpeciesError(f"{_rel(p)} is invalid:\n  " + "\n  ".join(problems))
    if spec["id"] != species_id:
        raise SpeciesError(f"{p.name}: id '{spec['id']}' does not match the file name")
    return spec


def _rel(p: Path) -> str:
    try:
        return str(p.relative_to(ROOT))
    except ValueError:
        return str(p)


def variant_seed(species_id: str, base_seed: int, index: int) -> int:
    h = hashlib.sha256(f"{species_id}:{base_seed}:{index}".encode()).digest()
    return int.from_bytes(h[:4], "little") & 0x7FFFFFFF


def asset_id(spec: dict, index: int) -> str:
    return f"veg.{GROUP[spec['category']]}.{spec['id']}.v{index:02d}"


def parse_asset_id(aid: str) -> tuple[str, int]:
    parts = aid.split(".")
    if len(parts) != 4 or parts[0] != "veg" or not parts[3].startswith("v"):
        raise SpeciesError(f"not a vegetation asset id: {aid} (expected veg.<group>.<species>.vNN)")
    return parts[2], int(parts[3][1:])


def resolve(species_id: str, index: int) -> dict:
    """Species + variant index -> full recipe (deterministic)."""
    spec = load_species(species_id)
    if not 1 <= index <= spec["variants"]["count"]:
        raise SpeciesError(f"{species_id}: variant {index} outside 1..{spec['variants']['count']}")
    seed = variant_seed(spec["id"], spec["variants"]["base_seed"], index)
    knobs = variation.sample(spec, seed, spec["variants"].get("overrides", {}).get(str(index), {}))
    lodp = lod_profiles()[spec["lod_profile"]]
    aid = asset_id(spec, index)
    tex_px = {"foliage": 1024, "bark": 1024, **spec.get("texture_px", {})}
    return {
        "id": aid,
        "name": f"{spec['display_name']} ({spec['botanical_name']}) v{index:02d}",
        "category": f"vegetation/{spec['category']}",
        "version": spec.get("version", "0.1.0"),
        "generator": "vegetation",
        "seed": seed,
        "file_stem": aid.replace(".", "_"),
        "lods": [l["lod"] for l in lodp["lods"]],
        "params": spec["strategy"].get("params", {}),
        "budget_class": spec["budget_class"],
        "pivot": "base_centre",
        "front": "+Z",
        "source": {**spec["source"], "strategy": spec["strategy"]["type"], "archetype": spec["strategy"].get("archetype")},
        "license": spec["license"],
        "engine": spec.get("engine", {"suggested_id": f"veg.{spec['id']}"}),
        "texture_max_px": max(tex_px.values()),
        "normal_max_px": max(tex_px.values()) // 2,  # foliage normal at half the atlas size
        "lod_texture_max_px": [l.get("texture_px", 1024) for l in lodp["lods"]],
        "alpha_materials": ["foliage"],
        "vegetation": {
            "species_id": spec["id"],
            "species_file": _rel(species_path(spec["id"])),
            "species_sha256": hashlib.sha256(species_path(spec["id"]).read_bytes()).hexdigest(),
            "variant": index,
            "category": spec["category"],
            "pivot_mode": pivot_mode(spec["strategy"]),
            "botanical_name": spec["botanical_name"],
            "districts": spec["districts"],
            "dimensions_expected": spec["dimensions"],
            "variation": knobs,
            "strategy": spec["strategy"],
            "materials": spec["materials"],
            "texture_px": tex_px,
            "lod_profile": {"name": spec["lod_profile"], **lodp},
        },
        "preview": spec.get("preview", {}),
        "tags": {"biome": "+".join(spec["districts"]), "districts": spec["districts"]},
    }


def pivot_mode(strategy: dict) -> str:
    """trunk_base for single-trunk trees and palms (placement point = trunk foot, crown may be
    asymmetric); footprint_centre for clumps, multi-stem shrubs and sources without a trunk."""
    arch = strategy.get("archetype")
    if strategy.get("pivot"):
        return strategy["pivot"]
    if arch == "palm" or (arch == "branching" and strategy.get("params", {}).get("trunk", {}).get("stems", 1) == 1):
        return "trunk_base"
    return "footprint_centre"


def expand_batch(batch: dict) -> list[str]:
    """Batch file -> asset ids. Entries: "species_id" (all variants) or {"species": id, "variants": [1, 3]}."""
    ids = []
    for e in batch["species"]:
        sid, which = (e, None) if isinstance(e, str) else (e["species"], e.get("variants"))
        spec = load_species(sid)
        for i in which or range(1, spec["variants"]["count"] + 1):
            ids.append(asset_id(spec, i))
    return ids
