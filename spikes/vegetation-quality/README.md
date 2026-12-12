# Vegetation quality spike (isolated)

Everything specific to the vegetation quality spike lives here or in
`apps/model-showroom/src/vegetation/` (+ `vegetation.html`). Report and decision:
[docs/vegetation-quality-spike.md](../../docs/vegetation-quality-spike.md).

| file | what |
|---|---|
| `species/spike_*.json` | spike tree species (factory `branching` archetype, finer foliage). Only visible to the factory with `VYR_SPECIES_DIRS=spikes/vegetation-quality/species`; the production species set is unchanged. |
| `assets.json` | the spike asset set: role -> catalog id, origin (factory / fab), wind profile; HDRI list. |
| `package-spike.mjs` | builds the isolated runtime package `dist/vegetation-spike/` (catalog + GLBs + HDRIs), validating every asset with `tools/validate.mjs`. Does not touch `dist/runtime/`. |
| `tools/shots.mjs` | screenshots of every view + the wind pixel check (Playwright). |
| `tools/bench.mjs` | densities x cameras x render configs, frame times, draw calls, triangles, memory, reload leak check. |

```bash
# 1. trees (about 2 min each without Cycles previews)
VYR_SPECIES_DIRS=spikes/vegetation-quality/species python factory/veg.py run spike_hero_plane spike_jacaranda --no-preview
# 2. package (Megascans GLBs from the private project folder; internal use only, never commit)
node spikes/vegetation-quality/package-spike.mjs --fab-dir /mnt/project-files/showroom/fab_update
# 3. showroom page
cd apps/model-showroom && SHOWROOM_RUNTIME_DIR=../../dist/vegetation-spike npx vite --port 5190
#    open http://localhost:5190/vegetation.html
# 4. screenshots / benchmark (another terminal, repo root)
node spikes/vegetation-quality/tools/shots.mjs --out dist/vegetation-spike-shots
node spikes/vegetation-quality/tools/bench.mjs --frames 60 --gpu --out dist/vegetation-spike-bench-gpu.json
```

On a Windows workstation: same commands; for step 2 point `--fab-dir` at the folder that holds
`<asset id>/<file_stem>_LOD0.glb` (for example the unzipped `fab_update` folder).
