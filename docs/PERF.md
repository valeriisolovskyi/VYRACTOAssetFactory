# Performance budget for kit-built streets (average laptop)

Val, 2026-12-11: an average laptop (integrated GPU, e.g. Intel Iris Xe / AMD Vega 7, 1080p) must run the
world without lag. Kit buildings are scanned Megascans modules, so they need care.

## What the factory provides

- Every building kit has three LODs: LOD0 (scan, 1K textures), LOD1 (~30 % triangles, 512 px),
  LOD2 (~8 %, 256 px). Street kits: LOD0 (1K) and LOD1 (~25 %, 256 px). Recipes:
  `decimate` + `lod_texture_max_px` (tools/fab_kits.py). Textures are KTX2 (BC7/ASTC on GPU, ~1 byte/px).
- Pieces keep one material per kit, so a building composed of N kits merges into N meshes.

## How the engine should assemble a street (as tools/kit-demo.mjs `optimize` does)

1. Merge each building's pieces per material and per LOD into one mesh; wrap the LODs in a
   `THREE.LOD` (distances 0 / 25 / 80 m; low tier starts at LOD1).
2. Props and curbs: `InstancedMesh` per kit, grouped in 32 m street chunks; chunk LOD = LOD0 /
   LOD1 (from 25 m) / hidden (from 90 m).
3. Plain volumes (interiors, party walls, roofs) merged per colour.
4. Purchasable slots stay separate meshes (runtime swap, docs/SLOTS.md) but are hidden beyond 60 m;
   slot content textures at most 1024 px long side (512 on the low tier).
5. Ground surfaces 1K, KTX2 in the engine.
6. Low tier: shadow map 2048, only buildings and curbs cast shadows.

## Measured on the 130 m demo street (33 buildings, 34 shops, ~880 kit pieces)

Numbers from `node tools/kit-demo.mjs compose` (draw calls and triangles include the shadow pass).

| setup | draw calls (street-level view) | triangles drawn | GPU texture memory |
|---|---|---|---|
| naive: one mesh per piece, 2K textures | ~1900-2100 | 4.8-5.2 M | ~880 MB |
| merged + instanced, 2K | ~370-410 | 5.1 M | ~880 MB |
| high tier (LOD0 near, 1K) | ~250-330 | 1.3-2.0 M | ~405 MB |
| **low tier (integrated GPU)** | **~220-310** | **0.5-0.65 M** | **~128 MB** |

Budget target for the low tier per view: <= 400 draw calls, <= 1 M triangles incl. shadows,
<= 256 MB textures for a district block. Not yet measured: real fps on a laptop GPU (the container
renders with software GL).

## Next

- Merge slot frames per building; consider one atlas per building for slot placeholders.
- Optional impostor (single textured box) for buildings beyond ~150 m.
- Align tiers with the district demo (apps/district-demo).
