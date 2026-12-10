# M1 / first vertical slice report (2026-12-09)

Everything below was produced by `factory/run.py` → `tools/optimize.mjs` → `tools/validate.mjs` →
`tools/package.mjs` → `tools/browser-check.mjs` from the recipes in `assets/`. All sources are procedural
(this repository); no external assets, no paid services, no AI APIs (cost: 0).

## Approval status

- **Artistic review: pending.** No asset is visually approved. Every catalog entry carries
  `art_review: { status: "pending" }`. Passing technical validation or the browser check does not mean
  an asset meets the District 02 visual direction; that needs the Product Owner's review of the previews.
- **Budgets are proposals.** `tools/budgets.json` takes its numbers from VYRACTO's
  `ASSET_PRODUCTION_GUIDE.md` §3, which is a proposal [R]. They are not approved production targets
  (CB-24 in VYRACTO).

## Assets (optimised runtime files)

t = triangles, dc = primitives (draw calls per instance), sizes include embedded KTX2 textures.

| Asset | Size (m) x · y · z | LODs | Validation |
|---|---|---|---|
| bld.d02.coastal_a | 20.0 × 15.0 × 16.1 | LOD0 4,660 t / 12 dc / 3.00 MB · LOD1 1,650 t / 10 dc / 2.42 MB | pass (6 warnings) |
| bld.d02.coastal_b | 16.0 × 18.4 × 14.7 | LOD0 4,580 t / 12 dc / 2.97 MB · LOD1 1,620 t / 10 dc / 2.39 MB | pass (6 warnings) |
| veg.tree.d02_broadleaf_a | 7.8 × 8.6 × 7.7 | LOD0 6,338 t / 2 dc / 1.10 MB · LOD1 1,216 t · LOD2 impostor 4 t | pass (2 warnings) |
| env.d02.street_section_a | 36.2 × 0.16 × 17.7 | LOD0 568 t / 8 dc / 2.80 MB | pass (1 warning) |
| prop.d02.bench_a | 2.0 × 0.9 × 0.58 | LOD0 168 t / 3 dc / 0.58 MB · LOD1 108 t | pass |
| prop.d02.lamp_a | 0.34 × 5.2 × 1.57 | LOD0 204 t / 2 dc / 5 KB · LOD1 108 t | pass |
| prop.d02.bollard_a | 0.2 × 0.88 × 0.2 | LOD0 124 t / 2 dc / 4 KB · LOD1 44 t | pass |
| prop.d02.bin_a | 0.56 × 0.92 × 0.56 | LOD0 196 t / 3 dc / 0.38 MB · LOD1 116 t | pass |
| prop.d02.planter_a | 1.3 × 1.5 × 1.2 | LOD0 56 t / 3 dc / 0.32 MB · LOD1 40 t | pass |

Warnings are known and accepted for now: alpha-BLEND glass (shop glass, balustrades) and
`MESH_PRIMITIVE_GENERATED_TANGENT_SPACE` (three.js derives tangents in the shader).

Optimisation example (building A LOD0): 16.0 MB Blender export → 3.0 MB (Meshopt geometry; KTX2 ETC1S colour/data
at 1024 px, UASTC+Zstd normals at 512 px, 2048 px baked AO).

## Runtime check (three.js 0.187, the engine's loader set-up)

Headless Chromium, WebGL 2 via SwiftShader (CPU): proves decoding and rendering, not device speed.
All 18 files decode (Meshopt + KTX2 → BC7) with 0 console errors. Street demo scene (`scenes/d02_street_demo.json`,
26 placements, no instancing in the check page): ~150 draw calls, ~62k triangles per view.
The engine itself instances props per sub-mesh, so it would draw fewer calls.

## Previews

`docs/previews/street_demo_cycles_*.jpg` (Cycles reference) and `street_demo_threejs_*.jpg` (browser).

## Known gaps / next steps

1. Textures are embedded per GLB, so props repeat the same cedar/concrete maps. Next: a shared material
   library (external KTX2 files referenced by several GLBs) to cut download size.
2. Procedural surfaces still read cleaner than scanned ones; swap in CC0 scans (Poly Haven / ambientCG)
   once a session can reach them; keep the procedural sets as fallback.
3. Building generator: more facade families (arched Mediterranean loggia, corner building), signage blanks,
   wall lights, rain staining below sills (vertex-colour grime).
4. Engine integration (VYRACTO task, not factory): LOD switching, loading buildings from GLB, aoMap on UV1.
5. Vegetation (palms, shrubs, species system) continues in the vegetation factory thread.
