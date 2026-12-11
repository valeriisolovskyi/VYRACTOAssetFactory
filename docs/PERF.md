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

## Tiers (same names and budgets as apps/district-demo/src/quality.ts)

| tier | GPU | budget per frame (incl. shadows) | render | kit LODs | shadows |
|---|---|---|---|---|---|
| low | laptop iGPU (Intel UHD/HD), 60 fps | <= 0.7 M tris, <= 250 calls | scale 0.75, no MSAA | start at LOD1 (25/80 m) | 1024 px over 26 m around the view, buildings only |
| medium | Iris Xe / Vega / 680M | <= 1.2 M tris, <= 300 calls | scale 1, MSAA | LOD0 to 10 m, LOD1 to 32 m | 2048 px over 60 m |
| high | discrete GPU | <= 2.5 M tris | scale 1, MSAA | LOD0 to 25 m, LOD1 to 80 m | 4096 px, whole street |

`tools/kit_street_demo.py` takes `KIT_TIER=low|medium|high`; kit-demo opens the page with `?tier=`.

## Measured on the 130 m demo street (33 buildings, 34 shops, ~880 kit pieces)

Draw calls and triangles per view include the shadow pass (software GL in the container; the
district demo measured ~11 ms/frame for ~0.5 M tris and 176 calls on the laptop's Intel UHD).

| setup | draw calls | triangles | GPU textures |
|---|---|---|---|
| naive: one mesh per piece, 2K textures | ~1900-2100 | 4.8-5.2 M | ~880 MB |
| **low** | **110-182** | **0.33-0.49 M** | ~128 MB |
| medium | 169-247 | 0.58-0.95 M | ~400 MB |
| high | 194-268 | 1.25-1.99 M | ~400 MB |

## Next

- Consider one atlas per building for slot placeholders (frames are already merged).
- Optional impostor (single textured box) for buildings beyond ~150 m.
- Align tiers with the district demo (apps/district-demo).
