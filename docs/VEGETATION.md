# Vegetation Factory

A data-driven production line for browser-ready vegetation: a developer writes a species
definition (and, where needed, registers source material), runs one command, and receives a
validated, optimised, versioned GLB package with LODs, a catalog entry and previews.
It reuses the asset factory's Blender helpers and Node stages (Meshopt + KTX2, glTF-Validator,
packaging, three.js browser check); vegetation adds species, variation, archetypes, a material
factory, LOD profiles and vegetation QA on top.

The factory produces assets. Placement, LOD switching and rendering stay in the VYRACTO City
Engine; nothing here is a second runtime.

## Pipeline

```
vegetation/species/<id>.json          species definition (schema: vegetation/schema/species.schema.json)
  │  factory/veg.py species check      schema + semantic validation (knobs, LOD profile, budget, licences, sources)
  │  factory/veg.py resolve            variation engine: species + base seed + variant index -> work/<asset>/recipe.json
  │  factory/veg.py textures           material factory: foliage/flower/blade atlas + bark set (procedural, seeded)
  │  factory/veg.py build              Blender: geometry (strategy) -> materials -> scale/pivot/yaw normalisation
  │                                    -> inspection -> LOD0..2 -> GLB export -> stats -> Cycles previews
  │  factory/veg.py optimize           tools/optimize.mjs: Meshopt geometry, KTX2 (ETC1S colour, UASTC normals), per-LOD texture caps
  │  factory/veg.py validate           tools/validate.mjs: technical QA (below), exit 1 on errors
  │  factory/veg.py repro              rebuild in a temp dir, compare GLB bytes per LOD (export reproducibility)
  │  factory/veg.py package            tools/package.mjs: content-hashed files, engine manifest + catalog
  └  factory/veg.py run [--browser]    all of the above for a batch; --browser loads every file in three.js 0.187
     factory/veg.py report             dist/runtime/vegetation-report.{md,json}
     node tools/veg-bench.mjs          density / performance bench (see "Performance")
```

Targets are species ids (all variants), asset ids (`veg.<group>.<species>.vNN`) or
`--batch <name>` (`vegetation/batches/*.json`). Every stage can run on its own; each writes its
record into `work/<asset>/` (`recipe.json`, `build.json`, `build.log` + `build.log.jsonl`,
`optimize.json`, `validation.json`, `repro.json`). `work/` and `dist/` are rebuildable and not
committed. Same species file + same seed = byte-identical GLBs.

Install: `pip install -r requirements.txt` (Blender 5.3 as `bpy`, numpy, Pillow, jsonschema),
`npm ci`. Or run under Blender: `blender -b --factory-startup --python factory/veg.py -- run --batch demo`.
Tests: `python -m unittest discover -s tests -v`.

## Adding a species

1. Copy the closest file in `vegetation/species/` (tree, palm, shrub, perennial, grass) to `<new_id>.json`.
2. Fill in botany and **dimensions** (mature ranges: variation is clamped to them and validation checks them).
3. Pick a **strategy** and tune its params (below). Pick a material profile: bark style and colour,
   atlas cells (painters and palettes).
4. Write the **variation** profile (knobs + distributions) and the number of variants.
5. `python factory/veg.py species check <new_id>` then `python factory/veg.py run <new_id> --browser`.
6. Look at `work/<asset>/preview/*.jpg` and `dist/runtime/browser-check/<asset>.png`, adjust, rerun.

No Python changes are needed unless the plant needs a new archetype or a new sprite painter.

## Geometry strategies

| strategy | what it does | status |
|---|---|---|
| `procedural` | archetype generator (below) | used by all demo species |
| `source` | licensed model from `sources/registry.json`: import (glb/gltf/obj/fbx/blend), cleanup (join, merge, loose/degenerate removal), inspection, material slot remap, scale/pivot normalisation, vegetation-aware LODs (foliage islands pruned + enlarged, opaque parts decimated) | implemented, tested with a generated fixture; no external source yet (CC0 hosts blocked) |
| `hybrid` | `source` + procedural materials/variation (mapped slots get the species' atlas and bark) | same code path as `source` |
| `ai_assisted` | an AI-generated mesh registered like a source plus an `ai` provenance block | gated: text/image-to-3D output for foliage is not reliable today (solid blobs instead of cards); intended for trunks or hero bases inside `hybrid`, with Val's approval for paid tools |

Archetypes (`factory/vegetation/archetypes/`):

- **branching**: trees, shrubs, bushes, climbers. Space colonisation (Runions et al.) into a crown
  envelope (`ellipsoid`, `umbrella`, `vase`, `dome`, `column`, `cone`, `wall`), single trunk, low
  split into leaders, or many basal stems; pipe-model radii, root flare, bulges, fluted
  (gnarled) cross-sections; clear stem below the crown; cluster cards near branch tips with flower
  cards biased to the sunlit shell; baked crown occlusion and per-card tint in vertex colour.
- **palm**: curved trunk with base swell and leaf-base bark, spiral (137.5 deg) crown of keeled
  fronds following gravity-bent rachises, optional dead-frond skirt.
- **clump**: grasses, strap-leaved and flowering perennials, sub-shrubs, ground cover: arching
  blade ribbons, card mounds and flower stalks (`on_stalk` heads or `full_card` sprites).

## Materials (three.js / WebGL2 reality)

- One foliage material (alpha MASK, cutoff 0.5) + one bark material per asset: 2 draw calls per
  instanced species in the engine.
- Atlases are painted procedurally per species (twig, rosette, bipinnate, needles, panicle, umbel,
  spike, plume, blade, palm pinnae) with colour bleeding into transparent texels (no dark mip fringes).
- **Foliage is two-sided in geometry, single-sided in the material.** three.js flips the normal of
  back faces of `doubleSided` materials, so the far side of every card is lit from inside the crown
  and renders grey-blue. The factory emits explicit back faces that keep the outward bent normals
  (`extras.vyr_two_sided = "duplicated"`; optimize and validate honour it). Cost: 2 extra triangles per card.
- Foliage roughness ~0.85: lower values give a grey sky sheen on cards under the engine's lighting.
- No transmission extensions: back-light is approximated by bent normals and a small baked
  `translucency_lift`. No foliage ORM map: occlusion lives in `COLOR_0`.
- Validated in the engine set-up (three 0.187, ACES 1.3, PCF soft shadows, sky environment) by
  `tools/browser-check.mjs`; Cycles previews are for art review only.

## LODs and budgets

`vegetation/lod_profiles.json` (tree_large, palm, shrub, perennial). Every LOD is real 3D geometry,
no billboard impostors: LOD1/LOD2 keep the skeleton's main limbs and use fewer, larger cards pulled
inward so the silhouette stays inside the LOD0 extent; LOD2 drops normal maps and uses 512 px (or
smaller) textures. `switch_m` are suggested switch distances for the engine. Budgets (`tools/budgets.json`,
classes `veg_*`) are proposals pending VYRACTO CB-24; numbers below are measured.

## Technical QA (`tools/validate.mjs`)

glTF-Validator; runtime extensions only; Meshopt present; normals and UVs on textured primitives;
missing textures; KTX2, power-of-two, max size; alpha mode + cutoff on foliage; material
extensions the engine cannot render; triangles and file size per LOD vs budget class; pivot at
y = 0 and centred (trunk-foot pivot tolerance for single-trunk trees); species height and crown
width ranges; LOD presence, decreasing triangles, reduction ratios, same extent, same materials;
vertex colours on foliage; licence/source metadata; export reproducibility. Visual approval is a
separate human step (`art_review: pending` in the catalog).

## Catalog

`dist/runtime/catalog.json` per asset: id, species, botanical name, category, version, variant,
strategy, variation values, source + licence, dimensions, triangles, materials, textures per LOD,
LOD files with sizes and hashes, optimisation policy, validation result, reproducibility,
previews, suggested engine id and LOD switch distances. `dist/runtime/manifest.json` uses the City
Engine's `ManifestEntry` shape (LODs as `<id>.lod1`, `<id>.lod2`).
