"""Vegetation Factory: data-driven production of browser-ready vegetation assets.

species definition (vegetation/species/*.json)
  -> variation engine (seeded variant recipe, work/<asset>/recipe.json)
  -> strategy (procedural archetype | licensed source | hybrid | ai-assisted source)
  -> Blender processing (materials, scale/pivot normalisation, LODs, GLB export, previews)
  -> Node stages shared with the rest of the factory (Meshopt + KTX2, validation, catalog).

Modules that import bpy: build.py, archetypes/*, source.py. The rest is plain Python and testable
without Blender.
"""
