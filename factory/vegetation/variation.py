"""Variation engine: species variation profile + seed -> concrete knob values.

Knobs are sampled in a fixed (sorted) order from one numpy Generator, so a variant is fully
reproducible from (species definition, base seed, variant index). Values are clamped to each
knob's clamp range and, for height and crown width, to the species' botanical dimension ranges,
so variation cannot leave the species' identity.
"""
from __future__ import annotations

import numpy as np

# knob -> (default, description). Archetypes read knobs through `knob(recipe, name)`.
KNOBS = {
    "height_m": (None, "overall height; geometry is normalised to it"),
    "crown_width_m": (None, "crown / clump diameter; XY normalised to it (within +-20 % of the generated shape)"),
    "yaw_deg": (0.0, "rotation about the vertical axis, baked into the mesh"),
    "scale": (1.0, "extra uniform scale after normalisation (use sparingly)"),
    "leaf_density": (1.0, "multiplier on foliage card / blade counts"),
    "leaf_hue_shift": (0.0, "hue shift of the foliage palette (fraction of the colour wheel)"),
    "leaf_value": (1.0, "brightness multiplier of the foliage palette"),
    "leaf_saturation": (1.0, "saturation multiplier of the foliage palette"),
    "flower_density": (1.0, "multiplier on flower cards / stalks"),
    "flower_hue_shift": (0.0, "hue shift of the flower palette"),
    "flower_value": (1.0, "brightness multiplier of the flower palette (flowering intensity)"),
    "branch_density": (1.0, "multiplier on attractor points (branching complexity)"),
    "crown_shape": (1.0, "crown height / width ratio multiplier"),
    "trunk_lean_deg": (0.0, "trunk lean from vertical"),
    "trunk_sinuosity": (1.0, "multiplier on trunk curvature"),
    "stem_count": (None, "number of stems / fronds / blades base count multiplier"),
}


def check_dist(d: dict) -> None:
    kind = d["dist"]
    need = {"fixed": ["value"], "uniform": ["min", "max"], "normal": ["mean", "sd"], "choice": ["options"]}[kind]
    for k in need:
        if k not in d:
            raise ValueError(f"dist '{kind}' needs '{k}'")
    if kind == "uniform" and d["min"] > d["max"]:
        raise ValueError("min > max")
    if kind == "choice" and "weights" in d and len(d["weights"]) != len(d["options"]):
        raise ValueError("weights and options differ in length")


def _draw(d: dict, rng: np.random.Generator):
    kind = d["dist"]
    if kind == "fixed":
        v = d["value"]
    elif kind == "uniform":
        v = float(rng.uniform(d["min"], d["max"]))
    elif kind == "normal":
        v = float(rng.normal(d["mean"], d["sd"]))
    else:
        w = np.asarray(d.get("weights", [1] * len(d["options"])), float)
        v = d["options"][int(rng.choice(len(d["options"]), p=w / w.sum()))]
    if "clamp" in d and isinstance(v, (int, float)):
        v = float(np.clip(v, *d["clamp"]))
    return v


def sample(spec: dict, seed: int, overrides: dict | None = None) -> dict:
    rng = np.random.default_rng(seed)
    out = {}
    for k in sorted(spec["variation"]):
        out[k] = _draw(spec["variation"][k], rng)  # always draw, so overrides do not shift other knobs
    out.update(overrides or {})
    dims = spec["dimensions"]
    for k in ("height_m", "crown_width_m"):
        if k in out and k in dims:
            out[k] = float(np.clip(out[k], *dims[k]))
    for k, (default, _) in KNOBS.items():
        if k not in out and default is not None:
            out[k] = default
    return {k: (round(v, 4) if isinstance(v, float) else v) for k, v in sorted(out.items())}
