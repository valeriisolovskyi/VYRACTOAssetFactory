# Vegetation quality spike

Branch `spike/vegetation-quality` (based on `main` after PR #16). Question: can VYRACTO's existing
three.js stack (0.187, WebGL2, GLTFLoader + Meshopt + KTX2, ACES, PCF shadows) show realistic,
animated vegetation in a contemporary urban courtyard, at a cost that scales to a city?

This is a quality-validation spike, not a production rollout. Nothing here changes the City Engine
contract, the production species set, `tools/package.mjs` or `dist/runtime/`.

**Status: technical gate passed with the conditions listed below. Visual approval: PENDING (human
art review). Recommendation: conditional GO (see the end).**

## 1. What was built

| piece | where | reuses |
|---|---|---|
| Two spike trees (hero London plane, flowering jacaranda) | `spikes/vegetation-quality/species/*.json` | Vegetation Factory (`factory/veg.py`, `branching` archetype, atlas painter, LODs, optimise, validate) |
| Spike species directory switch | `factory/vegetation/species.py` (`VYR_SPECIES_DIRS`, default empty: production set unchanged) | |
| Hero tree budget class `veg_tree_hero` (90k / 32k / 8k triangles, 6 MiB) | `tools/budgets.json` (added, nothing changed) | validator budgets |
| Isolated runtime package | `spikes/vegetation-quality/package-spike.mjs` -> `dist/vegetation-spike/` | `tools/validate.mjs`, catalog record shape of `tools/package.mjs`, `tools/lib/recipe.mjs` |
| Vegetation showroom page | `apps/model-showroom/vegetation.html`, `src/vegetation/*` | showroom `AssetLoader` (Meshopt + KTX2 + texture-failure detection), `dispose`, Vite runtime plugin (`SHOWROOM_RUNTIME_DIR`) |
| GPU wind + leaf translucency | `src/vegetation/wind.ts` | `MeshStandardMaterial.onBeforeCompile` (no new material type) |
| Instanced planting with LOD + culling | `src/vegetation/planting.ts` | one `InstancedMesh` per sub-mesh, as the City Engine draws props |
| Courtyard | `src/vegetation/courtyard.ts` | |
| Screenshots, wind check, benchmark, compression A/B | `spikes/vegetation-quality/tools/*.mjs` | Playwright set-up of `tools/browser-check.mjs` |
| Tests | `apps/model-showroom/test/vegetation.test.ts`, `tests/test_spike_species.py` | Vitest, unittest |

How to run: [spikes/vegetation-quality/README.md](../spikes/vegetation-quality/README.md).

## 2. Asset set, provenance and licences

| brief role | asset id | source | licence | LOD0 tris / file | LODs |
|---|---|---|---|---|---|
| 1. Hero deciduous tree | `veg.tree.spike_hero_plane.v01` (London plane, 18.5 m) | original, procedural (this repo) | VYRACTO proprietary | 73.5k / 4.19 MB | 3 (73.5k / 29.8k / 7.2k) |
| 2. Flowering ornamental tree | `veg.tree.spike_jacaranda.v01` (9.2 m, in bloom) | original, procedural (this repo) | VYRACTO proprietary | 54.3k / 4.45 MB | 3 (54.3k / 22.7k / 5.4k) |
| 3. Ornamental shrub | `veg.plant.ms_hydrangea_a` | Megascans "Bigleaf hydrangea" (fab.com listing b8220edc) | Fab Standard License, internal only | 11.6k / 1.92 MB | 1 |
| 4. Decorative grass cluster | `veg.plant.ms_fountain_grass_a` x 5 tufts per clump | Megascans "Red fountain grass" (b8248574) | Fab Standard, internal only | 8.0k / 1.54 MB | 1 |
| 5. Flower bed composition | `ms_gazania_thcp_vara`, `ms_sea_thrift_a`, `ms_chamomile_ujcn_vara`, `ms_rosemary_a` (edge), `ms_nasturtium_rijw_vara` (ground cover) | Megascans (d911074e, c14a3c67, 60c8edcc, 4d913162, 1db49d17) | Fab Standard, internal only | 0.7k-5.9k / 0.8-1.6 MB | 1 |
| Lighting | Poly Haven HDRIs `san_giuseppe_bridge` (2k), `venice_sunset` (1k), `blouberg_sunrise_2` (1k) via the three.js repository mirror, sha256-pinned in `package-spike.mjs` | Poly Haven | CC0 | | |

Attribution: none required (CC0, Fab Standard, own work). Restrictions: the Megascans GLBs are
derived Fab content. They are read from the private project folder, packaged only into the
git-ignored `dist/vegetation-spike/` (catalog `target: internal`, `vegetation.spike.internal_only`)
and must not be committed, put in a public demo bundle or shipped in the game build until the open
licence question Q1 in `docs/LICENSE-POLICY.md` is decided. Screenshots that show them stay in the
private project folder; only screenshots of the original trees are committed.

**Licensing limitation (not silently substituted):** the brief's preferred tree sources were CC0
scans. Poly Haven's `jacaranda_tree`, `tree_small_02` and `island_tree_0x` (CC0, 0.3-4.7 M source
triangles) were found and the download was approved on 2026-12-09, but the cloud container and the
workstation VM cannot reach Poly Haven and the connection to the workstation's browser dropped before
the files were saved. Megascans has no full-size deciduous or flowering street tree in the imported
set (its "black locust" and "elderberry" are 1-1.5 m saplings). Both trees are therefore original
procedural assets, which is the brief's first preferred source but is visibly below scan quality
(section 8).

## 3. Rendering configuration

- three.js 0.187, WebGL2, `antialias: true` (MSAA), sRGB output, ACES filmic (engine default; AgX and
  Khronos neutral selectable for comparison), pixel ratio <= 2.
- Sun: one `DirectionalLight`, 4096 px PCF shadow map fitted to the view's focus area (radius 28 m in
  the courtyard), `normalBias 0.04`; PCF radius 3 (neutral), 4 (warm), 16 (overcast).
- Environment: HDRI as `scene.environment` (PMREM by three.js) and background; sun direction taken
  from the HDRI's brightest texel so sky, reflections and shadows agree.

| preset | HDRI | sun elevation / azimuth | sun | env intensity | exposure |
|---|---|---|---|---|---|
| Neutral daylight | san_giuseppe_bridge | 34 / 54 deg | 2.8, #fff3e3 | 0.7 | 0.95 |
| Warm afternoon | venice_sunset | 16 / 54 deg | 2.6, #ffbf85 | 0.85 | 1.0 |
| Overcast daylight | blouberg_sunrise_2 (hazy cloud) | 55 / 250 deg | 0.45 | 1.5 | 1.05 |

There is no true overcast HDRI among the reachable CC0 files; "overcast" is a cloudy sky with the
direct sun almost removed and very soft shadows.
- Ambient occlusion: optional GTAO (`GTAOPass`, 4x MSAA composer targets). Off by default; measured.

## 4. Material strategy

- glTF PBR as exported: base colour (+ alpha), ORM (roughness, factory bark AO), normal maps
  (factory bark and foliage atlas; Megascans plants), KTX2 (ETC1S colour/data, UASTC normals).
- Foliage = alpha MASK (cutoff 0.5). Factory foliage is two-sided in geometry with outward bent
  normals (existing factory decision); Megascans foliage is `doubleSided` (three.js flips the normal
  on back faces, which is correct for single leaves).
- Plastic look: foliage `envMapIntensity` 0.75 (less sky sheen), factory foliage roughness ~0.85,
  Megascans roughness maps as scanned.
- Translucency (back-lit leaves): a shader term added to every light *after* three.js applied its
  shadow, so shaded leaves do not glow: `albedo x tint(1.05, 1.2, 0.55) x (0.55 back + 0.9 back x
  toward + 0.2 toward)`, where `back` = light on the far side of the leaf and `toward` = looking
  into the light. No `KHR_materials_transmission`/`volume` and no subsurface: those need a
  transmission render pass per frame. Measured cost: none within noise (table 7).
- Shadows: a `MeshDepthMaterial` per foliage material with the same alpha map and the same wind
  chunk, so cut-out leaf shadows move with the leaves.
- Alpha to coverage: toggle in the page (needs MSAA); smooths leaf edges, but not used for the
  measurements.

## 5. Wind

GPU only (`wind.ts`, vertex shader). The CPU advances one shared time uniform per frame; no per-leaf
or per-plant CPU animation.

- Bend: displacement = wind direction x sway(t) x `bendTop` x (height above the plant base / plant
  height)^2. The base never moves, the trunk bends smoothly, the top moves most. A second, smaller
  cross-wind term and a length correction (the top drops slightly as it leans) avoid a sheared look.
  `bendTop` = `bend` x (0.6 % of the plant height + 2.5 cm): about 14 cm at the top of an 18 m tree.
- Gusts: two slow sines modulate the sway; per plant phase from its world position, so neighbours
  never move in sync.
- Leaf flutter: alpha-tested materials only, along the normal, about 1 cm, two higher frequencies,
  weighted by height.
- Quantised geometry: Meshopt files keep positions quantised with a dequantisation matrix on the
  node. The shader works in plant space via `uVegLocal` / `uVegLocalInv` so bark and leaves of one
  plant share one phase and one bend (otherwise their dequantisation offsets would split them).
- Weights come from height, not from vertex data: Megascans wind masks are dropped by `fab_import`
  and factory `COLOR_0` holds baked AO. A future per-vertex mask could replace the height weight.
- Check (`tools/shots.mjs`, courtyard eye view): 6.57 % of pixels change between t = 1.0 s and
  t = 2.5 s with wind on, 0.00 % with wind off. Subtlety and absence of artefacts in motion are art
  review items.

Controls: wind on/off, strength 0-3 (and `__veg.setWind`). Uniform names match the model
showroom's planned wind preview (`uTime`, `uWindSpeed`, `uWindIntensity`, `uWindEnabled`).

## 6. LOD, instancing and culling

- One `InstancedMesh` per (asset, LOD, primitive), capacity 512. Each frame every plant is tested
  against the camera frustum (bounding sphere + 2 m so off-screen plants still cast shadows in) and
  put in a LOD bucket by distance (factory `lod_switch_m`: trees 0 / 30 / 80 m).
- Per-kind cull distance: trees 400 m, plants taller than 0.6 m 90 m, smaller plants 60 m.
- Draw calls do not grow with plant count: 40 calls at 400 planted / 168 drawn, shadows included.
- LOD switches are hard (no cross-fade or dithering); the LOD1/LOD2 silhouettes stay inside LOD0
  (factory rule). The Megascans plants have only LOD0 here: their LOD1 source files are not in this
  environment (validator: `lod.present`, the only error on those assets).
- Shadow cost is the biggest single cost (shadow pass doubles triangles and draw calls).

## 7. Measurements

**Environment (all numbers below):** cloud container, 4 vCPU Intel Xeon 2.1 GHz, 17 GB RAM, Linux;
headless Chromium 158 (Playwright), WebGL2 through ANGLE on **SwiftShader (CPU rasteriser)**,
1600 x 900 canvas, `tools/bench.mjs --frames 10`, 2026-12-12. Frame times are CPU software rendering
and say nothing about GPU frame rates; they are listed only to show relative costs. Draw calls,
triangles, instance counts and memory are exact for any GPU. The workstation GPU run could not be
done: the link to the workstation was offline (re-run: README step 4 with `--gpu`).

Frame time = n frames rendered back to back with a 1-pixel `readPixels` after each (forces the whole
frame to finish), including LOD/culling CPU work. Calls and triangles include the shadow pass.

| density (planted) | camera | config | plants drawn | draw calls | triangles | SwiftShader avg / p95 ms | textures MB | geometry MB |
|---|---|---|---|---|---|---|---|---|
| small (8) | street | default | 8 | 22 | 0.17 M | 879 / 2699 | 60.6 | 5.3 |
| small (8) | street | LOD0, no culling | 8 | 22 | 0.32 M | 1069 / 2706 | 68.6 | 9.4 |
| small (8) | street | no shadows | 8 | 12 | 0.09 M | 551 / 1558 | 60.6 | 5.3 |
| small (8) | street | no translucency | 8 | 22 | 0.17 M | 867 / 2085 | 60.6 | 5.3 |
| small (8) | street | no wind | 8 | 22 | 0.17 M | 874 / 2199 | 60.6 | 5.3 |
| small (8) | street | + GTAO | 8 | 49 | 0.35 M | 2334 / 5870 | 60.6 | 5.3 |
| medium (80) | street | default | 66 | 32 | 1.29 M | 3939 / 9494 | 86.0 | 11.9 |
| medium (80) | street | LOD0, no culling | 80 | 24 | 2.05 M | 4975 / 12518 | 72.6 | 9.5 |
| medium (80) | street | no shadows | 66 | 17 | 0.64 M | 2351 / 5738 | 86.0 | 11.9 |
| medium (80) | street | no translucency | 66 | 32 | 1.29 M | 4034 / 9836 | 86.0 | 11.9 |
| medium (80) | street | no wind | 66 | 32 | 1.29 M | 4342 / 10419 | 86.0 | 11.9 |
| medium (80) | street | + GTAO | 66 | 69 | 2.57 M | 6435 / 15463 | 86.0 | 11.9 |
| medium (80) | aerial | default | 22 | 24 | 0.43 M | 1971 / 4736 | 50.0 | 5.2 |
| medium (80) | aerial | LOD0, no culling | 80 | 24 | 2.05 M | 3918 / 9625 | 72.6 | 9.5 |
| large (400) | street | default | 168 | 40 | 3.76 M | 9502 / 24615 | 87.3 | 12.4 |
| large (400) | street | LOD0, no culling | 400 | 24 | 9.78 M | 15411 / 37543 | 72.6 | 9.5 |
| large (400) | street | no shadows | 168 | 21 | 1.88 M | 4583 / 11766 | 87.3 | 12.4 |
| large (400) | street | no translucency | 168 | 40 | 3.76 M | 8931 / 23265 | 87.3 | 12.4 |
| large (400) | street | no wind | 168 | 40 | 3.76 M | 8670 / 21168 | 87.3 | 12.4 |
| large (400) | street | + GTAO | 168 | 85 | 7.53 M | 13451 / 33236 | 87.3 | 12.4 |
| large (400) | aerial | default | 105 | 24 | 1.97 M | 6847 / 14727 | 50.0 | 5.2 |
| large (400) | aerial | LOD0, no culling | 400 | 24 | 9.78 M | 14416 / 35902 | 72.6 | 9.5 |

LOD buckets at large / street (LOD0 / LOD1 / LOD2): plane 3 / 16 / 1, jacaranda 2 / 13 / 7; aerial:
plane 0 / 9 / 16, jacaranda 0 / 4 / 23.

Memory notes: "textures MB" is the GPU estimate of every texture used by drawn materials (transcoded
KTX2 mip data) plus the 2k half-float HDRI (16 MB); PMREM maps and the 64 MB 4096 px shadow map
are extra. "Geometry MB" includes instance matrix buffers; Meshopt-quantised attributes stay
quantised on the GPU, so the whole 9-asset set is under 10 MB of geometry.

Findings:
- LOD + culling: 2.6x fewer triangles at street level (9.78 M -> 3.76 M at 400 planted) and 5x from
  the air. Without LODs a 400-plant street is ~10 M triangles including shadows: LOD switching in the
  engine is required, as the vegetation factory report already found.
- Shadows double triangles and draw calls and are the largest cost; cast-shadow distance or a
  cascaded/cached shadow map is the next lever.
- Wind and translucency: no measurable cost (differences are within run-to-run noise in both
  directions). They are vertex/fragment ALU only.
- GTAO roughly doubles draw calls (normal/depth pre-pass) and was 1.4-2.7x slower here; on a GPU it
  is a full-screen pass. Visual benefit under trees is small next to the sun shadow; keep it optional.
- Aerial view culls small plants beyond 60-90 m (e.g. gazania, sea thrift): right for performance,
  but the cull distances need tuning per kind in review.

Compression (`tools/compression-ab.mjs`, raw factory GLB with PNG textures vs Meshopt + KTX2,
same view): plane full view PSNR 33.7 dB (0.56 % of pixels differ noticeably), plane close-up
28.2 dB (1.17 %), jacaranda full 27.7 dB (3.01 %), jacaranda close-up 25.1 dB (4.24 %). Side by
side the differences are thin alpha-tested leaflets whose coverage shifts with the ETC1S mips;
no visible blocking or colour shift. File size: 11.6 MB -> 4.2 MB (plane), 13.8 MB -> 4.5 MB (jacaranda).

## 8. Quality gates

### Technical gate

| check | result | evidence |
|---|---|---|
| Assets load correctly | pass | 9/9 GLBs load through the showroom loader (`texture` load errors would fail the load) |
| No missing textures | pass | loader check + `tools/validate.mjs` |
| No console errors | pass | 0 errors in `bench.mjs` (whole run) and `shots.mjs`; only Chromium "GPU stall due to ReadPixels" warnings caused by the screenshots |
| No resource leaks on repeated load/unload | pass | 3 full dispose + reload cycles: geometries 156 -> 156, textures 64 -> 64, programs 39 -> 29 |
| Shader compilation | pass | all configs render; unit test checks the translucency patch hooks every `RE_Direct` of the installed three.js |
| LOD transitions work | pass, hard switch | LOD counts above; LOD0/1/2 screenshots |
| Compression does not visibly damage assets | pass (technical) | A/B above; final say is art review |
| Measurements reproducible | pass for counts/memory; frame times need a GPU | `bench.mjs` (scripted, seeded layouts) |
| Validator | trees pass (0 errors); Megascans plants fail only `lod.present` (LOD1 file not available here) | `dist/vegetation-spike/catalog.json` |

### Visual gate (PENDING human review)

Self-assessment, not approval:

| criterion | spike observation |
|---|---|
| Convincing close-up foliage | Megascans hydrangea, gazania, sea thrift, rosemary: yes, scan quality. Procedural trees: readable leaf shapes but painted, flat-looking cards close up; not at the GTA-street bar. |
| Natural silhouettes | Jacaranda umbrella crown and plane canopy read correctly at 10-40 m; plane crown is too regular (ball-shaped). |
| Correct material response | Foliage no longer shows the grey sky sheen; back-lit leaves glow under the warm preset; bark is procedural and soft. |
| No flat-card appearance | Megascans: no. Procedural trees: cards visible inside the canopy at under 3 m. |
| Natural wind | Needs a moving review (page, wind on/off, strength slider). |
| Consistent under lighting presets | Neutral and warm consistent; overcast reads slightly flat (no true overcast HDRI). |
| Integration with architecture | Courtyard reads as a contemporary plaza; architecture is placeholder boxes. |

Screenshots: committed (original trees only) in
[docs/previews/vegetation-spike/](previews/vegetation-spike/); the full set including the
courtyard and Megascans plants is in the private project folder `vegetation-spike/screens/`.

## 9. Asset Factory / catalog integration

The existing catalog (`tools/package.mjs`, schema `vyracto.asset-catalog/0.1`) already carries what
vegetation needs: `category`, `dimensions_m`, `triangles`, `materials`, `lods[]` (url, triangles,
draw calls, size, textures with format/mode and pixel size), `vegetation.lod_switch_m`, species and
botanical name, `license` + `attribution` + `third_party`, `validation`, `art_review`. The spike
catalog reuses that shape unchanged and adds one optional block, `vegetation.spike`
(`role`, `origin`, `wind {profile, bend, flutter}`, `internal_only`).

Recommended for production (not done here, non-breaking, additive):
- `vegetation.wind = { profile, bend, flutter, weights: "height" }`, written by `package.mjs` from the
  species definition, so the engine can drive one shader for every plant.
- `vegetation.cull_m` per kind (small plants disappear first).
Nothing else is justified yet; `art_review` stays a separate, manual field.

No manifest change: the City Engine manifest is untouched; LOD files already appear as
`<id>.lod1`, `<id>.lod2`.

## 10. Known limitations

- Trees are procedural: below scan quality close up (section 8). CC0 tree scans (Poly Haven) are
  identified but not downloaded; no Megascans street tree exists in the imported set.
- GPU frame times not measured (workstation offline); SwiftShader numbers are relative only.
- Megascans plants: LOD0 only here; their LOD1 files exist only where the Fab sources are.
- LOD pop (no cross-fade); alpha-tested mip thinning on fine leaflets (jacaranda) at distance.
- Wind weights are height-based; no per-branch hierarchy (a branch does not swing independently).
- Translucency is an approximation (no thickness map); GTAO costs a pre-pass.
- Courtyard architecture is boxes with canvas textures, only to frame the plants.

## 11. Recommended production architecture

1. **Assets:** scanned or high-end sources for trees (Poly Haven CC0 trees decimated in Blender
   through the existing `source`/`hybrid` vegetation strategies, or licensed tree packs), Megascans
   for shrubs, grasses and flowers (already imported), procedural factory trees only for background
   variety and LOD2/far fields. 3 LODs for trees, 2 for shrubs, LOD0 + distance cull for flowers.
2. **Runtime (City Engine):** one `InstancedMesh` per sub-mesh and LOD, per-instance frustum + distance
   bucketing every frame (CPU cost negligible at 500 plants), the `wind.ts` material patch (wind +
   translucency + matching depth material) applied to every vegetation material at load, cull
   distances per kind, shadow casting limited by distance.
3. **Catalog:** add `vegetation.wind` and `vegetation.cull_m` (section 9); keep art review manual.
4. **Next measurements:** `bench.mjs --gpu` on an integrated-GPU laptop (project rule) and a mid-range
   phone; target 16.7 ms at medium density, with shadows/GTAO/cull distances as quality-tier knobs.

## 12. Decision

**Conditional GO** for the production vegetation pipeline (runtime instancing + LOD + culling,
GPU wind and translucency, catalog metadata, Megascans import for small plants). The stack renders
realistic small plants, animates everything on the GPU at no measurable cost, keeps draw calls flat
at 400 plants and passes the technical gate.

Conditions before production:
1. GPU frame times on target hardware meet the budget at medium density (`bench.mjs --gpu`). Project rule: an average laptop with an integrated GPU must run the world without lag, so the reference machine is an iGPU laptop, with the auto quality tiers (shadows, GTAO, cull distances) as the fallback.
2. Hero and flowering trees come from scanned sources; the procedural trees in this spike are not the
   quality target.
3. Human art review of the courtyard, close-ups, lighting presets and wind (still pending).

NO-GO would apply if condition 1 fails with LOD + culling enabled, or if no licensable scanned
trees can be obtained.
