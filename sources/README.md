# External sources (licensed models, scans, AI outputs)

Every external input the factory uses is registered in `registry.json` before any species may
reference it. Species validation (`python factory/veg.py species check`) refuses a species whose
`strategy.source_id` is missing here or lacks licence, URL or files.

```json
"sources": {
  "polyhaven_shrub_04": {
    "title": "Shrub 04", "author": "…", "url": "https://polyhaven.com/a/…",
    "license": "CC0-1.0", "retrieved": "2026-12-09",
    "files": [{ "path": "polyhaven_shrub_04/shrub_04_1k.gltf", "sha256": "…" }],
    "material_map": { "leaf|foliage": "foliage", "bark|trunk|branch": "bark" },
    "import_rotation_deg": [0, 0, 0], "unit_scale": 1.0,
    "ai": null
  }
}
```

- `files[].path` is relative to this folder; the checksum makes a changed download fail loudly.
- Large files are not committed: keep them under `sources/<id>/` locally (git-ignored) and record
  where they come from; a fresh checkout re-downloads them.
- `material_map` maps source material names (regex) to factory slots. Mapped slots get factory
  materials (procedural atlas/bark with the species' variation); unmapped ones keep the source's own.
- AI-generated meshes (`strategy.type = "ai_assisted"`) need an `ai` block: tool, model/version,
  inputs (prompt / reference images and their licences), terms of use, cost. They are processed
  exactly like licensed sources. Paid tools need Val's approval first.
- Licences accepted without asking: CC0, CC-BY (with attribution recorded). Anything else, or
  anything unclear: ask first.

Status 2026-12-09: Poly Haven and ambientCG are blocked by the network policy of both the cloud
container and the connected workstation VM, so no external source is registered yet. The source
and hybrid strategies are exercised by `tests/test_blender_pipeline.py` with a generated fixture.
