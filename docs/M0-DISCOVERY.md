# M0 — Discovery (2026-12-09)

Verified facts are marked **[V]**, assumptions **[A]**, proposals **[P]**.

## 1. Existing capabilities

### This repository
- **[V]** Empty at the start of M0: no commits, branches, PRs or issues. Nothing to reuse here; no earlier avatar or model experiments exist in it.
- **[V]** The repository is **public**. Anything committed (scripts, source assets, licences) is published.

### Build environment (cloud container used for this work)
- **[V]** Blender is available as the Python module `bpy` **5.3.1** (PyPI wheel for CPython 3.13), with the bundled glTF exporter (`io_scene_gltf2`). No standalone `blender` binary; the same scripts run under `blender -b --python` on a workstation.
- **[V]** Cycles CPU rendering works headless (preview renders). EEVEE did not render headless (no GPU).
- **[V]** Node 22 / npm 10, Python 3.13, numpy, Pillow, git-lfs. 4 CPUs, 15 GB RAM, no GPU.
- **[V]** Network: npm registry and PyPI reachable. **Poly Haven, ambientCG, download.blender.org and GitHub raw downloads are blocked** by the environment's network policy, so no external licensed assets or scanned textures can be fetched from here.

### VYRACTO main repo (read-only inspection, `main` @ e6ecb97)
- **[V]** City Engine `apps/city`: three.js **0.187**, WebGL2 only, Vite, ACES Filmic tone mapping (exposure 1.3), sRGB output, per-material env map (glass/metal only), shadows on high/medium tiers.
- **[V]** Loader `src/assets/assetManager.ts`: `GLTFLoader` + `MeshoptDecoder` + `KTX2Loader` (self-hosted Basis transcoder at `decoders/basis/`). Reads `assets/manifest.json` = `{ assets: [{ id, kind: 'glb'|'ktx2', url, bytes, temporary, replacement? }] }`. Failed assets are replaced by a red stand-in box.
- **[V]** Asset ids in use: `prop.tree`, `prop.lamp`, `prop.bench`, `avatar.default`, `tex.paving`, `tex.stone`. All are **code-generated placeholders** (`tools/build-assets.mjs`) marked `temporary: true`.
- **[V]** Props are placed at ground y = 0 with a Y rotation and **instanced per sub-mesh** (`InstancedMesh(src.geometry, src.material)` with the node's world matrix baked in). Consequences: pivot at base centre, static meshes only, few sub-meshes per asset = few draw calls.
- **[V]** Buildings are **not** loaded from GLB today: they are generated in code from scene JSON (`citygen/`). There is no LOD support in the engine (no `THREE.LOD`).
- **[V]** ADR-0024 (Accepted): GLB + Meshopt, KTX2 (ETC1S provisional default, UASTC for detail only proposed), tools glTF-Transform 4.5.1 + meshoptimizer 1.3.0 + `ktx2-encoder` 0.6.0. Q-35 (LODs, validation, size budgets) still open.
- **[V]** `docs/city/ASSET_PRODUCTION_GUIDE.md` (proposal [R]): metres, +Y up, facade fronts face +Z, props pivot at base centre, naming `rd_<category>_<family>_<name>_<variant>_LOD<n>`, sockets `SOCKET_*` / `ANCHOR_entrance`, LOD0/1/2, budgets (tree ≤ 8k / 2k / cross-plane, ≤ 2 MB; prop ≤ 1.5k; hero building ≤ 150k). Not approved targets (CB-24).
- **[V]** Blender is already used there for design renders only (`docs/city/vertical-quarter-01/tools/blockout_render.py`), not for runtime assets.
- **[A]** "District 02" in the main repo is the *Independent Urban Neighbourhood* (revision 4, approved 2026-12-08). The coastal direction in the factory brief is taken as the art direction for its assets.

## 2. Reusable tools
- The Node optimisation stack already chosen by ADR-0024 (same pinned versions) → reuse, don't reinvent.
- The manifest shape and loader behaviour above → the factory emits entries in exactly that shape.
- Blender's glTF exporter and Cycles for previews.
- Khronos `gltf-validator` (npm) for file integrity.

## 3. Missing capabilities
Everything in the factory itself: source/licence registry, Blender processing, procedural generators, materials and textures, LODs, optimisation step, validation, catalog, packaging. On the engine side (not ours to change): LOD switching, alpha-tested foliage settings, loading buildings from GLB.

## 4. Recommended architecture [P]
```
sources/registry.json        licence + provenance for every external input (empty: all procedural so far)
factory/                     Python, runs inside Blender (bpy module or blender -b)
  common/                    scene reset, materials, textures, mesh stats, logging, determinism
  generators/                one module per asset recipe (building, tree, props, ground)
  run.py                     CLI: build <asset-id> → work/<id>/<id>.glb + stats.json + preview.png
tools/ (Node)                optimise.mjs (Meshopt + KTX2), validate.mjs (validator + budgets), package.mjs (catalog + runtime manifest)
assets/<id>/asset.json       recipe parameters, category, budgets, licence
work/  (git-ignored)         intermediate files
dist/runtime/                City-Engine-ready package: assets/*.glb, *.ktx2, manifest.json (engine shape) + catalog.json (full metadata)
```
Every build is deterministic (fixed seeds, recorded parameters, tool versions in the catalog).

## 5. First vertical slice
- `bld.d02.coastal_a` — 3–4 storey contemporary coastal mixed-use building (ground-floor shopfronts, recessed glazing with real depth, cantilevered balconies with glass balustrades, white render + travertine + timber accents, terracotta/stucco touches as Mediterranean accents, roof terrace pergola). LOD0 + LOD1.
- `veg.tree.d02_a` — broadleaf street tree (Mediterranean/coastal, e.g. olive/oak-like silhouette) grown procedurally (space-colonisation style branching), alpha-tested leaf cards with a generated leaf atlas, 2+ seeded variants. LOD0, LOD1, LOD2 cross-plane.
- `env.d02.street_demo` — the two assets plus bench, lamp, planter, paving and curb, assembled in Blender and rendered; also a GLB scene for a browser test page.

## 6. Risks and blockers
- **Network blocks external CC0 libraries** (Poly Haven, ambientCG). Without them all textures are procedural, which limits realism (scanned stone/timber look better). Needs an allow-list change by the owner.
- **No LOD support in the engine** — factory ships LODs as separate nodes/files; using them needs an engine integration task.
- **Engine instancing per sub-mesh** → assets must keep material count low (atlas/trim approach).
- Engine Node ≥ 24 vs container Node 22 → factory tools target Node 22+.
- No GPU → previews are Cycles CPU (slower, but fine for a few views).
- **Licensing of scripts**: Python that imports `bpy` is GPL-linked when distributed; assets produced by Blender are not affected. The repo has no licence file yet.
- ETC1S vs UASTC quality policy is still open in VYRACTO (ADR-0024); the factory will produce comparison data rather than decide it.
- Artistic quality cannot be validated automatically; previews need the owner's eye.

## 7. Cost
Zero so far: Blender, glTF-Transform, meshoptimizer, ktx2-encoder, gltf-validator are free/open source. No AI image API is used yet; if one is proposed (texture generation), its cost goes to the owner first.

## 8. First implementation tasks (M1)
1. Scaffold, pinned toolchain, `run.py` runner with logs and stats.
2. Material library + procedural PBR texture generator (base colour, normal, roughness) baked to PNG.
3. Building generator → GLB LOD0/LOD1.
4. Tree generator → GLB LOD0/1/2.
5. Optimise (Meshopt + KTX2), validate (validator + budgets + pivot/scale), catalog and runtime manifest.
6. Preview renders and a street demo render.
