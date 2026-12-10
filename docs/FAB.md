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
  copy these GLBs into any public place (repo, showroom demo bundle, public artifact). They go only
  into the VYRACTO game build.
- Every recipe records the Fab listing URL, listing id and licence in `source` and
  `license.third_party`.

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

Downloaded, not yet imported: "Contemporary Villa with Landscaping" (4.1M tris, 122 materials) and
"Modern Contemporary Luxury Villa" (457k tris, 95 materials), both Fab Standard Personal tier
(only that tier is free: valid while revenue < USD 100k at acquisition), and "modern house"
(CC-BY, 1.2M tris, 53 materials). Arch-viz models: they need decimation plus a texture bake into
one or two atlases before they fit the building budget.

Import notes: Megascans plants carry wind/AO masks in vertex colours; fab_import drops them
(three.js would tint and cut the leaves). The Node optimiser decodes PNG only, so `material:
source` rewrites every image as power-of-two PNG first and resets IOR/specular to glTF defaults.
