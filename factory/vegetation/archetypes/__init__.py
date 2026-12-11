"""Procedural geometry archetypes. Each module exposes
    build(recipe, tex, lod_cfg, rng_seed) -> (MeshBuilder, info)
in Blender space (Z up, metres, base at the origin). Normalisation, pivot, yaw, material creation
and export happen in factory/vegetation/build.py, identically for every archetype and strategy.
"""
from . import branching, clump, palm

ARCHETYPES = {"branching": branching, "palm": palm, "clump": clump}
