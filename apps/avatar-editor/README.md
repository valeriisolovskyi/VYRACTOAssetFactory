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
* `src/runtime/Avatar.ts`: body + garment assembly (rebind by bone name), hide masks, tint, size,
  picking and highlight. `src/runtime/patch.ts`: the one material patch (uniform-only updates).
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

## Data

`public/wardrobe/index.json` + `public/wardrobe/glb/*.glb` (git-ignored), made from factory GLBs:

```bash
node tools/make-index.mjs <folder with body.* and item.* GLBs>
npm install && npm run dev            # http://localhost:5190/
npm run build && npm run smoke        # Playwright smoke + screenshots in smoke-out/
```

`index.json` URLs must be relative `.glb` paths (no scheme, no `..`); the editor never fetches anything else.
