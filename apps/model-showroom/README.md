# VYRACTO Model Showroom

A standalone three.js app for looking at what the Asset Factory has packaged. Each asset sits on its
own podium in a dark studio, next to its catalog record. The app is for inspection and
presentation only. It does not build, validate or approve assets, and it does not depend on the
City Engine.

![Single asset](docs/screenshots/01-single-building.jpg)

## Commands

From the repository root (Node 22+):

```bash
npm run showroom:install     # npm ci inside apps/model-showroom
npm run showroom             # dev server on http://localhost:5180 (reads dist/runtime/)
npm run showroom:build       # type check + production build into apps/model-showroom/dist/
npm run showroom:test        # unit tests (Vitest)
```

The same scripts are available inside `apps/model-showroom` as `npm run dev | build | preview | typecheck | test`.

There's also an optional browser smoke test. It needs Playwright with Chromium and a running dev or
preview server:

```bash
node tools/browser-smoke.mjs --url http://localhost:5180/ --out smoke-shots \
     [--local-glb path/to/animated.glb] [--broken-catalog runtime/catalog-broken.json]
```

## Static demo bundle

`tools/build-demo.mjs` makes a folder you can run on any machine with a static web server (no
Node install needed to view it). It holds the production build and a copy of a runtime package,
plus, optionally, GLBs that haven't been packaged yet:

```bash
# from the repo root
npm run showroom:demo -- --out ../showroom-demo --runtime /path/to/runtime \
  --extra npc.man.casual_a=/path/to/npc_man_casual_a_LOD0.glb   # repeat --extra per GLB
cd ../showroom-demo && python -m http.server 8000                # open http://localhost:8000
```

An extra entry copies only what the asset's recipe (`assets/<id>/asset.json`, if it exists) and
the GLB itself record: name, category, licence, triangles, textures, animation clips and file
size. It has **no validation and no art review record**, so the showroom shows both as "not
recorded". It's a viewing aid. The real catalog entry still comes from `tools/package.mjs`. Don't
commit the generated folder.

Safety rules (checked before Vite empties anything; the run stops with the reason otherwise):

- Relative paths resolve from the folder you ran npm in.
- `--out` can't be the filesystem root, the repository, the app folder, a folder that contains
  either, or overlap the source runtime package, `assets/` recipes or an extra GLB and its files.
  Symlinks are resolved first.
- Inside the repository, `--out` must be a git-ignored path such as `dist/showroom-demo`.
- An existing non-empty folder is only reused if an earlier run marked it with
  `.vyracto-showroom-demo`.
- An extra GLB that references external files (`images[].uri`, `buffers[].uri`) gets them copied
  beside it under the same relative path. Absolute paths, URLs, `..` traversal (also
  percent-encoded or through a symlink) and missing files stop the run, naming the asset and the
  reference. Embedded data, `data:` URIs and Meshopt fallback buffers need nothing.
- Triangles count by glTF primitive mode (triangles, strips and fans; points and lines count 0),
  from the index count or, for non-indexed primitives, the vertex count.

## How it finds assets

The showroom has no list of assets of its own. It reads the catalog that the factory already writes:

```
tools/package.mjs  ->  dist/runtime/catalog.json      (schema vyracto.asset-catalog/0.x)
                       dist/runtime/assets/<id>/*.glb  (content-hashed, Meshopt + KTX2)
                       dist/runtime/assets/<id>/preview/*.jpg
```

- In development, the Vite plugin in `tools/runtime-plugin.ts` serves the runtime package at
  `/runtime/`. Set `SHOWROOM_RUNTIME_DIR=/path/to/runtime` to point it at another package, such as
  an unzipped `vyracto_runtime_package_*.zip`. A missing file returns 404, so missing assets are
  reported as missing.
- The page loads `runtime/catalog.json` relative to itself. You can override that with
  `?catalog=<url>` or with `VITE_SHOWROOM_CATALOG` at build time. `?catalog=` must point at the
  page's own origin; a link to another site (or a `data:`/`javascript:` URL) is refused and shown
  as a catalog error. Use `VITE_SHOWROOM_CATALOG` for a catalog on another host.
- `npm run showroom:build` copies the Basis transcoder into the build. It doesn't copy the runtime
  package unless you set `SHOWROOM_BUNDLE_RUNTIME=1`. Without it, deploy `dist/` next to a
  `runtime/` folder. `npm run preview` serves the runtime package the same way the dev server does.

### Adding a newly generated asset

1. Produce and package it with the factory as usual:
   `python factory/run.py build <id>` → `node tools/optimize.mjs <id>` → `node tools/validate.mjs <id>` →
   `node tools/package.mjs <id>`.
2. Reload the showroom. The asset appears in the list. No code or config changes are needed.

`package.mjs` only packages assets that passed validation. If something isn't in the catalog yet,
you can still look at it with **Open local GLB** in the header. It's shown as a local file with no
validation or art review record.

## What is shown, and where it comes from

| Shown | Source |
|---|---|
| Name, category, district, version, description | catalog (`description` only if the recipe has one) |
| Thumbnail | first catalog `previews` image (Cycles render), otherwise a capture of the viewer made after you open the asset in this session (labelled "Viewer capture"), otherwise "No preview in package" |
| Dimensions, triangles, draw calls, materials, LODs, textures, file size | catalog (`dimensions_m`, `lods[]`) |
| Technical validation | catalog `validation.status` (`pass` → Passed, `fail` → Failed, `pending`), with error/warning counts |
| Artistic approval | catalog `art_review.status` (`approved` / `pending` / `rejected`). It's read separately and never derived from validation. |
| Animations | catalog `animations` (written by `package.mjs` from the GLB), and the clips found in the loaded file |
| Measured in viewer | bounds, meshes, triangles, skinning, texture images and how many are GPU-compressed, load time, glTF extensions of the loaded file |

If the catalog doesn't record a field, the panel says "not recorded". Entries without an id or a
usable LOD0 path, and paths that are absolute or contain `..`, are skipped and listed under
"catalog notes" in the sidebar.

## Architecture

```
src/
  catalog/      types.ts, parse.ts (checks and normalises catalog.json), load.ts (fetch, 404 = empty), filter.ts
  loaders/      AssetLoader.ts: GLTFLoader + MeshoptDecoder + KTX2Loader (engine set-up), typed load errors
  viewer/       Studio.ts (renderer, camera, OrbitControls, environment, lights, floor, render loop)
                Exhibit.ts (podium + contact shadow + presentation wrapper around one loaded model)
                Podium.ts, ContactShadow.ts, AnimationController.ts, framing.ts (pure maths), dispose.ts
  components/   Gallery, DetailsPanel, ViewerControls, status badges, dom helpers (plain DOM, no framework)
  app/          App.ts (state and wiring), log.ts
tools/          runtime-plugin.ts (Vite plugin), browser-smoke.mjs
test/           Vitest unit tests
```

- **Presentation transforms only.** The loaded glTF scene goes inside a wrapper group. The viewer
  centres the wrapper on X/Z, puts the bounding-box base on the podium top and, in comparison
  "normalised" mode, scales it. The model's own nodes are never changed. The bounding box is
  measured with `Box3.setFromObject(model, true)`.
- **One set of models in GPU memory.** When you switch assets, the viewer cancels any load still in
  progress and disposes the current model (geometries, materials, textures, skeletons, mixer)
  before it loads the next one. The comparison set is loaded one model at a time and reuses models
  that are already loaded. The bottom-right readout shows `renderer.info.memory`.
- **No fake successes.** A 404, a non-GLB response, a parse error or any texture that fails to load
  or decode fails the whole load and shows an error with a Retry button. GLTFLoader normally only
  logs failed textures and carries on, so the loader checks every declared texture itself.
- **Animations.** The viewer creates an `AnimationMixer` only when the file has clips. `idle`, `walk`
  and `run` are listed first when present. You can play/pause, pick a clip and change the speed.
  Actions are stopped and clips and the root uncached when the model is removed.
- **Comparison.** Up to 4 assets on identical podiums in a row, framed from the front, with HTML
  labels. Scale is either true (metres) or normalised to the same height. OrbitControls are shared.
- **Studio.** RoomEnvironment PMREM lighting, a key light with soft shadow maps, fill and rim lights,
  a contact shadow on each podium, and a fogged floor. Background, lighting preset, key,
  environment and exposure can be changed in the **Studio** panel, and both kinds of shadow can be
  turned off. Tone mapping is ACES Filmic with sRGB output, as in the engine.
- **Sunny street lighting.** The `Sunny street (sky, low sun, AO)` lighting preset is shared by all
  districts. It uses three's physical `Sky` (baked once into a PMREM environment) as the background
  and image-based light, a late-afternoon sun (24° elevation) with soft shadow maps, warm sky/ground
  bounce, distant aerial haze and GTAO ambient occlusion (toggle **AO (street)**). The key,
  environment and exposure sliders still apply, scaled for an exterior balance. Review scripts can
  switch it with `window.__showroom.studio({ lighting: 'street' })`.

Keyboard: `F` resets the camera.

## Known limitations

- It shows LOD0 only. Other LODs are listed but can't be switched in the viewer.
- Thumbnails for assets without a factory preview are only captured after you open the asset, and
  they're kept for the current session only.
- Comparison mode doesn't show animation controls. Animated assets play their first clip.
- The tablet layout (≤1180 px) moves the details panel under the viewport. Phones aren't a target.
- The production bundle is about 800 KB (three.js + addons, ~213 KB gzip). Vite also bundles the
  Basis transcoder that KTX2Loader references by default. The app uses the copy in `basis/`.
