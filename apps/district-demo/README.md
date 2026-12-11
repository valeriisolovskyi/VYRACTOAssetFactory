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

## Avatar
The avatar runtime is imported from `../avatar-editor/src` (no copy). Wardrobe data is read from
`../editor/wardrobe/` (the editor demo served next to this one) or `wardrobe/`. When both demos are
served from one origin (e.g. `localhost:8000/editor/` and `/district/`), the look saved in the editor
(`localStorage` key `vyracto.avatar-editor.config.v1`) is the player's avatar. Pedestrians get random
looks from the same wardrobe (anyone wears anything).

## Build
```
npm ci
python3 ../../tools/district/bake_ground.py public/ground
tools/pack.sh <dir with <id>/ asset folders>...   # e.g. the showroom fab_update batch + factory work/
node tools/smoke.mjs <root with district/ (= dist) and editor/>
```
`public/models/` (Fab / Megascans GLBs) is git-ignored: internal use only, never commit it.
