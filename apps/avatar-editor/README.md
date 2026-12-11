# Avatar editor (prototype)

Click a part of the avatar and the **organizer** opens for it:

| click on | opens | options |
|---|---|---|
| hair / head | Волосы (hair) | style (when hair items exist), colour |
| tee, hoodie, arms, torso | Верх (top) | type, colour, size S–XL |
| jeans, legs | Низ (bottom) | type, colour, size |
| shoes, feet | Обувь (feet) | type or none, colour, size |

Tabs in the organizer switch slots without clicking the model. Top bar: body, random look, reset,
export/import of the `vyracto.avatar-config` v1 JSON (also kept in `localStorage`).

This is the click-to-customize flow from `docs/architecture/AVATAR_STUDIO_ARCHITECTURE.md`
(raycast pick → slot → panel). It is a separate app from `apps/model-showroom`, which stays the
asset-inspection tool. Code that should move into `avatar-core` / `avatar-runtime` later:

* `src/core/wardrobe.ts`: index + config parsing, options, variants, hide masks (pure, unit tested).
* `src/runtime/Avatar.ts`: body + garment assembly (checked rebind, see below), hide masks, tint,
  size, picking and highlight. `src/runtime/rig.ts`: skeleton compatibility, rest-pose fit, resource
  ownership (pure three.js, unit tested without a browser). `src/runtime/patch.ts`: the one material patch (uniform-only updates).
* `src/ui/Organizer.ts`: the panel.

## Rules

* **Anyone can wear anything** (Val, 2026-12-10): every item is offered on every body. Items are
  built per body by the factory; when the current body has no variant, the nearest variant is
  re-fitted at runtime by binding it to this body's bones (same bone names). Those options show `≈`.
* **Colour** keeps the authored shading: the shader keeps texture luminance and replaces hue
  (`uTint * lum / baseLum`). Real tint masks (catalog `tint zones`) replace this later.
* **Size** S/M/L/XL inflates the garment along its skinned normal (−3, 0, +6, +13 mm).
* Body zones under garments are discarded with the wardrobe v0 `_zone` attribute + `vyr_item.hide`
  (flat varying), and outer layers hide inner layers.

## Runtime guarantees (PR #13 review fixes)

* **Rigid meshes are kept.** An item may mix skinned and ordinary meshes. A rigid mesh that hangs
  from a bone is re-parented to the body bone of the same name (offset to the bone kept), so it
  follows the animation; rigid meshes outside any bone stay with the item root.
* **Transactional changes.** `apply()`, `setItem()` and `setBody()` run one at a time. A change
  loads and checks everything new off-scene; only if all of it succeeds is it swapped in. On any
  failure (load error, unknown item, incompatible rig, misfit) the staged objects are disposed, the
  avatar keeps its previous body, items, colours and sizes, and the error lists every failure. The
  editor UI restores its config as well, so the panel never shows a look the avatar does not wear.
* **Skeleton compatibility is more than bone names.** Every skin bone must exist on the body, have
  the same parent bone, and the rest-pose bone-to-parent segment lengths must agree within ±35 %;
  skin indices must point at bones of the skin and weights must sum to 1. Otherwise the item is
  refused.
* **Garment fit** is measured on the body's rest pose: the share of garment vertices more than 1 cm
  inside the body surface, the share more than 4 cm off it, and how far the garment extends past the
  body's box, against per-slot limits (`FIT_LIMITS` in `rig.ts`). In the editor a misfit is refused
  (`fit: 'report'` only records it). `node tools/fit-matrix.mjs dist` checks every logical item on
  every body, figure variants included (2026-12-11, factory wardrobe: 774/774 pass);
  `--cross A B` puts body A's items on body B as is, to see what the checks refuse.
* **Disposal.** Each instance owns its cloned materials and its skeletons; they are disposed when the
  item or body is replaced. Geometries and textures stay shared with the cached template and are
  released only by `Avatar.dispose()`.

### Limits (what these checks do not prove)

* Passing the structural and fit checks is **not** a visual quality approval. They catch gross
  misfit (wrong rig proportions, detached, scaled or collapsed garments). Subtle clipping during
  animation, cloth that looks wrong, colour and texture quality need a visual/art review.
* Fit is checked in the rest pose only; poses from animation clips and the heel pose are not.
* Penetration is counted before the zone hide mask, so the limits are loose (tight trousers on their
  own body already show ~13 % of vertices under the skin, which the mask hides).
* The limits were calibrated so the current factory wardrobe passes on its own bodies. A new
  wardrobe needs the fit matrix re-run; failures there need a decision, not a looser limit.
* Size inflation (S–XL) and the build slider move vertices in the shader and are not part of the
  fit check.

## Data

`public/wardrobe/index.json` + `public/wardrobe/glb/*.glb` (git-ignored), made from factory GLBs:

```bash
node tools/make-index.mjs <folder with body.* and item.* GLBs>
npm install && npm run dev            # http://localhost:5190/
npm test && npm run typecheck         # unit + runtime regression tests (no browser, no data)
npm run build && npm run smoke        # Playwright smoke + screenshots in smoke-out/ (needs data)
node tools/fit-matrix.mjs dist        # every item x body through the rig + fit checks (needs data)
```

CI (`.github/workflows/avatar-editor.yml`) runs install, typecheck, tests and build. The browser
smoke and the fit matrix need the wardrobe GLBs, which are not in the repository, so they run
locally only.

`index.json` URLs must be relative `.glb` paths (no scheme, no `..`); the editor never fetches anything else.
