# District demo (three.js)

One walkable city block around a four-way intersection, dressed with factory assets, with the
avatar from the avatar editor and a few pedestrians. Two district kits share one layout:

| `?district=` | Buildings | Street trees | Planting | Paving |
|---|---|---|---|---|
| `ne` (default) Boston / New York | `bld.ne.midrise_a_ms`, `_b_ms` (Megascans brick + limestone) | 12 NE species from the vegetation factory (plane, honey locust, red / Norway maple, linden, pin oak) | Megascans boxwood, hydrangea, ribbon grass | concrete sidewalk, granite curb |
| `coastal` District 02 | `bld.d02.coastal_a_ms`, `_b_ms` | Fab palms | Megascans rosemary, bird of paradise, yucca, aloe, grasses, fan / lady palm, dracaena... | limestone paving |

Ground textures come from the shared material library (`factory/textures.py`, baked by
`tools/district/bake_ground.py`). Kits are in `src/kits.ts`, the layout in `src/layout.ts`.

Controls: WASD / arrows walk, Shift run, drag to orbit the camera, wheel to zoom, Q/E turn the camera.
URL options: `npcs=<0..32>` (default 14), `dpr=<max pixel ratio>` (default 1.5), `wardrobe=<url>`.

## Sun, time and weather
- Sun position is computed for the district's real place (`src/sun.ts`, NOAA low-precision formulas): NE = Boston (42.36° N), coastal = Miami (25.76° N), with US daylight saving.
- Default = the real current local time there, updated live (so night in Boston is dark, with lit street lamps and shop windows). The slider / `?time=HH:MM` / `?date=YYYY-MM-DD` override it; "Сейчас" returns to live time.
- Default weather = current observation from the US National Weather Service (`api.weather.gov`, free, no key, public domain; stations KBOS / KMIA, refreshed every 10 min) mapped to cloud / rain / snow / fog / wind (`src/weather.ts`). The picker / `?weather=clear|partly|overcast|rain|snow|fog|windy` override it. The provider is one function (`fetchWeather`), so another source (e.g. MET Norway for non-US districts) can replace it.
- Effects (`src/atmosphere.ts`): sun / moon light and shadows, sky, cloud dome, fog, wet ground, rain and snow particles, wind sway of foliage, night lamps (8 nearest point lights) and glowing shop windows.

## Performance budget (Val: an average laptop must not lag)
Target: mid-range laptop with integrated graphics, 60 fps, never below 30. Tiers (`src/quality.ts`), picked from the GPU name
(throwaway WebGL probe before the renderer is created), then lowered automatically if the average stays under 45 fps; `?quality=low|medium|high` overrides.

| tier | for | render scale | MSAA | shadows | pedestrians | budget per frame (incl. shadow pass) |
|---|---|---|---|---|---|---|
| low | Intel UHD / HD, software | 0.75 | off | 1024, 26 m | 4 | ≤ 0.7 M tris, ≤ 250 draw calls |
| medium | Iris Xe, Radeon Vega / 680M, Apple M base | 1.0 | on | 2048, 36 m | 8 | ≤ 1.2 M tris, ≤ 300 draw calls |
| high | discrete RTX / RX | 1.5 | on | 4096, 48 m | 14 | ≤ 2.5 M tris |

How: per-instance frustum + distance culling every frame, runtime far LODs (foliage card thinning, meshopt sloppy simplification of bark and
far facades: no extra downloads), shadows only from near LOD0, point lights only at night, far pedestrians not skinned.
Measured 2026-12-11 on Intel UHD Graphics (Raptor Lake iGPU, Claude desktop browser pane 1024x768): low 11-13 ms/frame by day
(~80 fps), 16-24 ms at night, medium 18-21 ms (~50 fps), high 36 ms (~28 fps). Boston block LOD0 total is 4.6 M triangles.

## Avatar
The avatar runtime is imported from `../avatar-editor/src` (no copy). Wardrobe data is read from
`../editor/wardrobe/` (the editor demo served next to this one) or `wardrobe/`. When both demos are
served from one origin (e.g. `localhost:8000/editor/` and `/district/`), the look saved in the editor
(`localStorage` key `vyracto.avatar-editor.config.v1`) is the player's avatar. Pedestrians get random
looks from the same wardrobe (anyone wears anything).

## Build
```
npm ci                                   # also: npm --prefix ../avatar-editor ci (shared avatar runtime)
python3 ../../tools/district/bake_ground.py public/ground
tools/pack.sh --target internal <factory work dir>... [--recipes <assets dir>]   # Val's machine only
node tools/smoke.mjs <root with district/ (= dist) and editor/> --npcs 4
```

## Packaging (tools/pack.mjs, called by tools/pack.sh)
Inputs: `demo-assets.json` (which kit ids are **required**: buildings + street furniture; **optional**:
vegetation; a test keeps it equal to `src/kits.ts`) and one or more factory-shaped asset dirs
(`<dir>/<id>/opt/*_LOD0.glb` + `<dir>/<id>/validation.json`, recipe in `<dir>/<id>/recipe.json`,
`<dir>/../assets/<id>/asset.json` or `--recipes <dir>`). Per asset three gates:
1. **validator**: the unified validator's record (PR #9: policy `ktx2-compat-notices/v1`,
   gltf-validator 2.0.0-dev.3.10) must say pass and its LOD0 sha256 must equal the GLB;
2. **licence**: the shared `tools/lib/license-policy.mjs` (same file as PR #11, a test checks it is
   byte-identical) for the chosen `--target`: `internal` allows Fab Standard (never publish that
   build), `public` rejects it; unknown or incomplete metadata is rejected; `game` is refused here;
3. **source**: nothing under `third_party/` is packed.
Result per id: included / skipped / rejected, in `public/models/pack-report.json` and in
`public/models.pack-report.json` (last attempt, also when it failed). A missing or rejected
**required** asset exits 1. The run builds a fresh staging folder and swaps it in only on success, so
a failed run keeps the last good `public/models/` and no stale GLB survives a successful one.
The demo refuses to start (full-screen error, `window.__district.error`) without a pack report, with a
failed one, when a required asset is not in it, or when a required GLB fails to load or parse, and
when WebGL 2 is unavailable (`node tools/test-errors.mjs dist`).

## Tests
```
node --test tools/test/pack.test.mjs                     # packer: required/optional, gates, staging
node --experimental-strip-types tools/test-lod-select.ts # LOD selection + telemetry (multi-LOD, multi-material, culling)
node --experimental-strip-types tools/test-bench.ts      # bench statistics
node --experimental-strip-types tools/test-sun-weather.ts
node tools/test-errors.mjs dist                          # controlled failures in the built demo
node tools/make-fixture-wardrobe.mjs /tmp/w && node tools/test-avatar.mjs dist /tmp/w   # avatar integration
(cd ../avatar-editor && npm test)                        # avatar runtime (PR #13) regression tests
```
CI (`.github/workflows/district-demo.yml`) runs all of these plus typecheck and build on stand-in
assets from `tools/make-fixture-assets.mjs` and a stand-in wardrobe from
`tools/make-fixture-wardrobe.mjs` (tube shapes on a small rig: they test assembly, re-binding, fit
checks and animation, not looks). The real assets are Fab-licensed and never leave Val's machine. The browser smoke with real assets (`tools/smoke.mjs`) runs locally only.

## Telemetry
`window.__district.stats()`: `calls` / `rendered_triangles` are three.js `renderer.info` for the last
frame (actual, all passes incl. shadow maps). `frame_estimate` (src/lod-select.ts) is the instancing
layer's **estimate** for the main pass: instances per category and active LOD (visible / shadow-only),
culled count, triangles from the active LOD geometries, estimated draw calls (one per non-empty
asset x level x material part). `instancedMeshes` / `lod0TrianglesAllPlacements` are static load-time
totals, not per-frame numbers.

## Benchmark (schema vyracto.district-demo.bench/1)
Fixed route (street walk at eye height, then a rooftop orbit), real frames, one JSON report: avg fps,
1 % low fps (99th-percentile frame time), frame-time percentiles, CPU ms per frame (update + render
submission), GPU ms per frame (EXT_disjoint_timer_query_webgl2; `null` where the browser does not
expose it), actual draw calls and triangles (renderer.info), estimated main-pass draw calls/triangles,
GPU memory **estimate** (geometry buffers + textures + shadow map; browsers expose no VRAM figure),
visible / shadow-only / culled instances, visible instances per category and LOD.
`environment.software_renderer` and `evidence` mark SwiftShader / llvmpipe runs: those numbers are
**not** GPU performance.
- Automated (any machine, Playwright): `node tools/bench.mjs <root> --district ne --quality medium
  --seconds 20 [--gpu --headed]` -> `bench-out/bench-<district>-<quality>-<software|gpu>.json`.
- Manual on real hardware (the procedure for the laptop): serve the packed demo, open
  `.../district/?district=ne&quality=medium&bench=20` in Chrome or Edge with hardware acceleration on,
  keep the window focused and still for ~25 s, then click "скачать отчёт (JSON)" in the status line.
  Repeat for `quality=low|medium|high` and `district=coastal`; keep the JSON files.
