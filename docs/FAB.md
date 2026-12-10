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
