# Real-asset validation, PR #16 (2026-12-11)

Technical rebuild and validation of the real assets against the unified validator on
`integration/full-repository-consolidation`. Art approval is not part of this and stays pending.
Built GLBs and Fab sources are not committed (Fab Standard: internal target only).

Machine-readable results:

* [`kit-validation.json`](kit-validation.json): one entry per manifest kit (263). It holds the
  source zip (size and sha256), the licence, the expected and generated LODs, pipeline status,
  validation status, failed and warning rules, and per-LOD bytes, triangles, size and sha256. It
  also records the packaged catalog and manifest check and the reproducibility result.
* [`avatar-validation.json`](avatar-validation.json): `avatar.man.preset_a`, before and after.

Environment: cloud container, 4 CPUs. bpy 5.3.1 (Python 3.13), Node 22, gltf-validator
2.0.0-dev.3.10, policy `ktx2-compat-notices/v1`. Source zips were copied from the owner's laptop
(Downloads, Fab library), 263/263, all sizes equal to `factory/data/megascans_kits_manifest.json`.

## Kits: 263/263 pass

| | result |
|---|---|
| manifest kits / recipes | 263 / 263 (107 building, 156 street) |
| recipe regeneration (`tools/fab_kits.py`) | `git diff assets/` empty: licence metadata unchanged |
| pipeline build → optimize → validate | 263 EXIT 0, none skipped, none partial |
| LOD files validated | 633 (buildings LOD0/1/2, street LOD0/1), 458 MB |
| validation | 263 pass, 0 errors |
| warnings | `MESH_PRIMITIVE_GENERATED_TANGENT_SPACE` (gltf-validator notice, all kits). `pivot.base_at_y0` on 41 kits (99 LOD files): kit pivot below grade is a warning by design |
| sha256 on disk = validation report | 633/633 |
| packaged `--target internal` (atomic publishRelease) | 263 kits + avatar. Every catalog LOD hash equals the validated hash, and every manifest URL is present |
| licence gate | `--target game`: blocked (Q1). `--target public`: rejected. The previous release stays byte-identical after a refused publish |
| three.js browser check (headless Chromium, SwiftShader) | 633/633 kit LOD files load and render, KTX2 → BC7 |
| reproducibility | 23 kits rebuilt (every 13th kit by id, plus 2 pilot kits). 23/23 byte-identical on every LOD. The other 240 are `not_checked` |

## Avatar `avatar.man.preset_a`: pass

The laptop GLB failed: 54,634 triangles against a limit of 18,000, plus `KHR_materials_specular`.
It was built on 2026-12-10 at 12:20 UTC, from the recipe as it stood before commit 2e8929b. That
commit moved the avatars to the 18k character budget and stopped setting Specular IOR Level. A
rebuild from this branch, with no change to code, recipe, budget or validator, gives:

* 14,279 triangles (limit 18,000) and 6 primitives.
* 3.05 MiB (limit 4 MiB).
* Extensions: meshopt, quantization, basisu and texture_transform only.
* 5 skins with 53 joints (limit 64), at most 4 influences per vertex.
* 10 clips.
* Pivot at y = 0.

Compatibility with the previous build:

* The joint names, the 6 material zones, the 5 meshes and the 10 clips are all the same as in the
  laptop build.
* The joint set is identical to the wardrobe item GLBs.

## Browser smoke (headless Chromium with SwiftShader WebGL2; no GPU, no laptop)

The smoke ran `apps/avatar-editor` (vite build) with the real factory wardrobe: 529 GLBs, meshopt
and KTX2, from `tools/wardrobe/publish.py`.

* `tools/editor-smoke.mjs`: 21/21 pass. It covers:
  * click to pick hair, top, bottom and feet;
  * swapping item types, with no GPU memory growth;
  * keeping the avatar when a change fails;
  * colour and size;
  * switching body while keeping the outfit;
  * height and build sliders;
  * save and load;
  * skin tone;
  * all 9 animations;
  * a skirt and heels on the woman body;
  * accessories;
  * figure bodies.

  It reported no console errors.
* Network and console capture: a separate Playwright run loaded the editor and made 8 random looks.
  It made 42 requests, all to the local server, with 0 failed and 0 HTTP errors. There were 0
  console errors. There were 2 kinds of console warning: the `THREE.Clock` deprecation (three.js
  0.187) and SwiftShader "GPU stall due to ReadPixels".
* `tools/fit-matrix.mjs`: 774/774 combinations of item and body pass skeleton compatibility and
  rest-pose fit, across 18 bodies.
* The editor dresses factory bodies (`body.*`), not presets. The preset was therefore checked
  separately, with `tools/browser-check.mjs`: it passes.

## Commands

```bash
python3 tools/kits/build_all.py <staged zip dir> 4 --loop           # recipes + unzip + pipeline.sh per kit
tools/kits/repro.sh <out.json> <kit ids...>                         # rebuild + sha256 compare
node tools/package.mjs --target internal <263 kit ids> avatar.man.preset_a
node tools/kits/kit_report.mjs --zips <dir> --repro <repro.json> --out docs/reports/kit-validation.json
NODE_PATH=/opt/node-tools/node_modules node tools/browser-check.mjs <ids, chunks of 25>
python3 factory/run.py build avatar.man.preset_a --no-preview && node tools/optimize.mjs avatar.man.preset_a && node tools/validate.mjs avatar.man.preset_a
(cd apps/avatar-editor && npm run build && cp -r <wardrobe glb_opt> dist/wardrobe && node tools/editor-smoke.mjs dist && node tools/fit-matrix.mjs dist)
```

## Not covered

* Real GPU and frame-time numbers: the browser runs here used SwiftShader on the CPU.
* Reproducibility of 240 kits: not checked.
* The other six avatar presets: not rebuilt in this pass.
* Art review: pending.
