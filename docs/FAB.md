# Fab / Quixel Megascans sources

Research and decision: 2026-12-10 (project thread "Find free Fab assets usable in three.js").

## What may be used

| Source | Licence | three.js / web | Notes |
|---|---|---|---|
| Quixel Megascans on Fab (3D, plants, surfaces, decals) | Fab Standard License | yes | Free again since Nov 2026. Listing shows tier Personal/Professional, formats fbx + gltf, "Allows usage with AI: Yes". |
| Other free Fab listings under the Standard License | Fab Standard License | yes | Check each listing's licence field. |
| Fab listings under CC0 / CC-BY | the CC licence | yes | CC-BY: record attribution in `license.attribution`. |
| City Sample, City Sample Vehicles, Matrix and most Epic sample projects | "UE-Only Content: Licensed for use only with Unreal Engine-based products" | **no** | Not used. |
| MetaHuman | UE EULA | yes (export) | See the MetaHuman research (not this file). |

Fab Standard License summary (https://www.fab.com/eula): commercial and private use, modification,
"not limited to Unreal Engine", no credit required. Not allowed: reselling or redistributing an
asset on a standalone basis (paid or free), letting third parties incorporate it into their own
products (no UGC or level-editor reuse of these assets), combining with GPL / CC-BY-SA material.

## Rules for this repository (public)

- Sources go to `third_party/fab/<source_dir>/` on the build machine. `third_party/` is
  git-ignored. Never commit Fab files.
- Built GLBs from these recipes are derived content. `work/` and `dist/` are git-ignored; do not
  copy these GLBs into any public place (repo, showroom demo bundle, public artifact). Enforced
  package targets (docs/LICENSE-POLICY.md, tools/lib/license-policy.mjs): `internal` only (the
  owner's own machine / private project folder). `game` (the VYRACTO game build) is **blocked**
  until open question Q1 is decided; `public` is always rejected. Nothing here grants legal
  permission; the code only refuses.
- Every recipe records the Fab listing URL, listing id and licence in `source` and
  `license.third_party`.

## Enforcement in code (2026-12-11)

- Paths: every `source_dir`, `model_glob`, `materials` map path and `texture_params.*.scan` goes
  through `factory/fab_paths.py`: relative only, no absolute / Windows drive / UNC paths, no `..`,
  canonical path must stay inside the canonical `third_party/fab` root and equal the lexical path (no
  aliased folders), symlinks anywhere inside a source must resolve inside that same source (no
  borrowing files from a sibling listing; dangling links and loops fail), missing sources are errors.
  The root itself may be a symlink (data disk). build.json records the real source read
  (`info.lodN_info.fab_source`, texture `scan_source`). Tests: `tests/test_fab_paths.py`.
- Packaging: `tools/package.mjs` verifies the sha256 of every LOD against `validation.json` (plain
  `*_LOD<n>.glb` names inside `work/<id>/opt` only), and publishes a release atomically from a staging
  folder; a failure leaves the previous release unchanged. Tests: `tools/test/package-integrity.test.mjs`.
- Licences: `docs/LICENSE-POLICY.md` (Fab Standard only in the `internal` package target; unknown or
  incomplete licence metadata fails closed; CC-BY credits carried into the package).

## Import

Generator `fab_import` (factory/generators/fab_import.py):

- `kind: "model"`: imports the glTF download, keeps the meshes matching `select[<lod>]`, rebuilds
  one PBR material from the Megascans maps (BaseColor + Opacity -> RGBA, AO/Roughness/Metalness ->
  ORM, Normal), base-centre pivot, optional `decimate[<lod>]`.
- `kind: "surface"`: a 1 x 1 m (or `tile_m`) vertical swatch carrying base, ORM and normal
  textures; the engine can reuse the KTX2 textures for facades.

```bash
python factory/run.py build veg.plant.ms_tropical_palm
node tools/optimize.mjs veg.plant.ms_tropical_palm
node tools/validate.mjs veg.plant.ms_tropical_palm
```

## Imported so far (2026-12-10)

| Recipe | Source | Licence | LOD0 tris / size | three.js |
|---|---|---|---|---|
| veg.plant.ms_tropical_palm_a | Megascans Tropical Palm | Fab Standard | 2.4k / 1.1 MB | pass |
| veg.plant.ms_lady_palm_a | Megascans Broadleaf Lady Palm | Fab Standard | 1.2k / 1.2 MB | pass |
| veg.plant.ms_fan_palm_a | Megascans Fan Palm | Fab Standard | 0.7k / 1.3 MB | pass |
| mat.d02.ms_stucco_a / _b | Megascans Stucco Wall / Facade (2 x 2 m) | Fab Standard | swatch / 1.7, 1.1 MB | pass |
| prop.decor.ms_flower_pot_a | Megascans Flower Pot (14 cm) | Fab Standard | 2.3k / 0.3 MB | pass |
| prop.decor.ms_concrete_planter_s | Megascans Small Concrete Planter (15 cm) | Fab Standard | 2.6k / 0.3 MB | pass |
| veg.tree.fab_palm_upward_a | UPWARD "Plant Series - Palm Tree" | CC-BY 4.0 | 3.4k / 0.65 MB | pass |
| veg.tree.fab_palm_realistic_a | Next Spring "Realistic Palm Model" (decimated 4%) | CC-BY 4.0 | 7.5k / 0.76 MB | pass |
| veg.plant.fab_livistona_a | AllQuad "Livistona Chinensis" in planter | CC-BY 4.0 | 11k / 2.2 MB | pass |
| env.backdrop.real_miami_a | 3D SHOP "Real Miami in 3D" (whole district) | CC-BY 4.0 | 214k / 11.7 MB | pass |

Buildings (`bake` option of fab_import: decimate, smart-UV, Cycles bake of base colour into one
atlas, one material; KTX2 caps the atlas at 2048 px because the encoder refuses > 12 Mpix):

| Recipe | Source | Licence | LOD0 tris / size |
|---|---|---|---|
| bld.d02.fab_luxury_villa_a | Stratos "Modern Contemporary Luxury Villa" (cars, plants removed) | Fab Standard, Personal tier | 34k / 0.73 MB |
| bld.d02.fab_contemporary_villa_a | Stratos "Contemporary Villa with Landscaping" (4.1M tris source) | Fab Standard, Personal tier | 80k / 1.8 MB |
| bld.d02.fab_modern_house_a | "modern house" by qurbanova.irade | CC-BY 4.0 | 119k / 2.6 MB |

Verdict (three.js showroom shots, 2026-12-10): the free arch-viz villas do not reach the target
quality. One 2K atlas over a 30 m building is ~70 px/m, so facades read flat and blurry up close,
and their styles (suburban / classic) are not District 02 coastal-modern. Palms and Megascans
plants/surfaces hold up well.

Import notes: Megascans plants carry wind/AO masks in vertex colours; fab_import drops them
(three.js would tint and cut the leaves). The Node optimiser decodes PNG only, so `material:
source` rewrites every image as power-of-two PNG first and resets IOR/specular to glTF defaults.

## Megascans scans on our procedural buildings (2026-12-10)

`factory/textures.py:scan()` swaps a procedural texture set for a scanned Megascans surface
(`texture_params.<name> = {"scan": "<third_party/fab dir>", "tile_to_m": 4.0, ...}` in a recipe;
`tile_to_m` repeats the 2 m scan to fill the generator's fixed tile size).
Pilot: `bld.d02.coastal_a_ms`, `bld.d02.coastal_b_ms` (Megascans stucco on the render walls).
Both pass validate + three.js browser-check (LOD0 3.2 / 3.9 MB vs 3.0 MB procedural).
Verdict: the stucco scan adds a subtle real trowel texture; the visible gain is small because render
walls are a small share of these facades. Bigger wins expected from scanned stone base, travertine and
paving (not downloaded yet). Scan sources stay in git-ignored `third_party/`.

## Megascans modular building and street kits (2026-12-11)

Val asked for all free Megascans modular buildings and street pieces for the Boston/New York
districts ("Бери все"). 263 listings, all free under the Fab Standard License (professional tier),
were added to Val's Fab library and downloaded as glTF `*_ue_mid.zip` (2K textures).

- ~83 building kits: "Modular Building ..." and "Urban Modular Building ..." (scanned classical
  plaster and brick, Gothenburg): ground/1st..5th floors, foundations, pillars, trims, gables,
  roofs, doors, windows, corners.
- ~180 street items: curbs, medians, sidewalk corners, drains, manholes, hydrants, parking meters
  and blocks, bollards, signs, delineators, cones, electrical boxes, trash cans, benches, stairs,
  iron fences, planters.
- Not taken (UE-only or not glTF): Downtown West, PurePolygons Modular Building Set, UNIBLOCKS,
  City Street Props.

Recipes are generated: `python3 tools/fab_kits.py factory/data/megascans_kits_manifest.json`
writes `assets/kit.bld.ne.ms_<slug>_<x>` (budget `building_kit`) and
`assets/kit.street.ms_<slug>_<x>` (budget `street_kit`). Unzip each zip to
`third_party/fab/<zip name without _ue_mid.zip>/`, then build/optimize/validate as usual.

`fab_import` `kind: "kit"`:

- one glTF node per kit piece, named `<stem>_pNN`; node extras `kit_piece` and
  `kit_layout_offset_m`;
- `piece_pivot: "authored"` keeps the Megascans snapping origin (walls, floors, curbs: pieces
  snap edge to edge with no gap); `"base_centre"` for loose props;
- pieces are laid out in a row along X with `gap_m` for previews only. To place a piece, subtract
  `kit_layout_offset_m` from its node translation (after meshopt quantization the node matrix
  also carries the dequantization scale, so use the node's world matrix minus the offset);
- validator: `pivot: "kit"` makes `pivot.base_at_y0` a warning.

Kit families share the first letters of the Megascans id (for example all `vb3h*` kits form one
five-storey plaster building). Floor kits use 2/3/4/5 m bays plus 0.5 m pilaster pieces and
2.5-4 m storey heights. Windows have no interiors: put a dark volume behind the facade.

`tools/kit-demo.mjs` renders kits in three.js (same loaders as browser-check):
`sheet <out.png> <ids...>` and `compose <layout.json> <out-prefix>` (place pieces, boxes,
optional Megascans surfaces from `third_party/fab_surfaces/<name>/` tiled on boxes, views).
Surfaces used in the demo street: Asphalt Road (fc52e5d3), Concrete Sidewalk (c6ceb7d9),
Concrete Pavement (95544273), same licence.
