# Showroom → Avatar Studio: architecture preparation (Phase 0)

Status: proposal for Product Owner review, 2026-12-10. Documentation and gap analysis only; no
code, asset format or pipeline behaviour is changed by this document.

Primary architecture: [AVATAR_STUDIO_ARCHITECTURE.md](AVATAR_STUDIO_ARCHITECTURE.md). This file is its
evidence and gap analysis.

Related: [ADR-0001 Avatar = configuration over catalog assets on one canonical skeleton](adr/ADR-0001-avatar-configuration-and-canonical-skeleton.md),
[`docs/WARDROBE.md`](../WARDROBE.md) (wardrobe v0), [`docs/NPC.md`](../NPC.md),
[`apps/model-showroom/README.md`](../../apps/model-showroom/README.md).

## 0. Scope and evidence

What was inspected (branch `claude/project-thread-4xiu1v` @ `eab828b`, which contains the showroom
from PR #4/#6/#7 plus the NPC, avatar and wardrobe v0 work):

| Area | Files |
|---|---|
| Showroom runtime | `apps/model-showroom/src/**` (3.5k lines TS), `tools/runtime-plugin.ts`, `tools/build-demo.mjs`, `tools/browser-smoke.mjs` |
| Catalog contract | `tools/package.mjs` (writes `vyracto.asset-catalog/0.1`), `apps/model-showroom/src/catalog/{types,parse}.ts` |
| Avatar pipeline | `factory/generators/{avatar,human,human_anim,wardrobe,accessories}.py`, `factory/retarget.py`, `factory/bl.py` (glTF export), `tools/optimize.mjs`, `tools/budgets.json` |
| Avatar recipes | `assets/avatar.*`, `assets/body.man.{a,b,c}`, `assets/item.*`, `assets/npc.*` |
| Built GLBs | the six packaged NPC LOD0 GLBs (`npc.{man,woman}.casual_{a,b,c}`) and the GNM head pilot GLB from the project files. Body/item/avatar GLBs are not committed and were **not** rebuilt for this analysis (≈2.5 min each in Blender and they need the Quaternius clips that live outside the container); statements about them come from the generator source. |

Not inspected: the VYRACTO repository (read-only by project rule; only the City Engine contract
recorded in `docs/M0-DISCOVERY.md` is used), MetaHuman exports (kept outside the public repo).

PR #4, #6 and #7 were merged into `main` by the PO on 2026-12-10 (17:37 UTC) while this document
was written. The avatar branch predates the last PR #4 fix (`5e34db4`, `?catalog=` restricted to
the page origin), so Phase 2 code must start from `main` (or merge `main` first).

---

## 1. Current architecture

### 1.1 Asset pipeline (factory)

```
assets/<id>/asset.json  ──►  factory/run.py (Blender bpy)  ──►  work/<id>/*.glb + build.json
                                     │ generators/avatar.py, human.py, wardrobe.py, retarget.py
                                     ▼
tools/optimize.mjs (dedup, prune, weld, KTX2, meshopt)  ──►  tools/validate.mjs (gltf-validator + budgets)
                                     ▼
tools/package.mjs  ──►  dist/runtime/catalog.json (vyracto.asset-catalog/0.1)
                        dist/runtime/manifest.json (City Engine contract)
                        dist/runtime/assets/<id>/*.glb (content-hashed)
```

Avatar-relevant facts:

* **Roles** exist only inside recipes: `params.role` = `avatar` (complete preset), `body`, `item`;
  NPCs have no role. Wardrobe v0 metadata (`vyr_item`, `vyr_zones`, `_ZONE` vertex attribute) is
  written into **GLB node extras / attributes**, not into the catalog. The catalog carries the
  recipe params only as build provenance (`generator.params`), which is not a contract.
* **Items are built per body** (`item.top.tee_basic.man_a` fits `body.man.a`), because each body
  has baked proportions. 3 bodies × 4 items = 12 item assets today.
* **Body shape is baked**: MakeHuman macros/targets are applied to the mesh in Blender; no morph
  targets are exported (none in the inspected NPC GLBs; the avatar generators create no shape keys).
* **Animations** are baked into each body GLB (`idle`, `walk`; UAL clips retargeted in
  `factory/retarget.py`, or procedural clips in `human_anim.py`). `extras.vyr_clips` stores walk
  speed.
* **Items and bodies are LOD0 only** and items have not been through `optimize.mjs` yet
  (`docs/WARDROBE.md`, known gaps).
* Recipe flags `showroom: false` (body, items, rejected `avatar.man.concept_a`) are **not read by
  any tool**; packaging such an asset would show it in the showroom.
* 22 avatar/body/item recipes copy `engine.suggested_id: "npc.man.casual_a"` from the NPC recipe;
  `package.mjs` turns that into `suggestedEngineId` in `manifest.json`, so packaging them would
  produce colliding engine ids.

### 1.2 Model Showroom (`apps/model-showroom`)

Plain TypeScript + three.js 0.187 + Vite, no UI framework.

| Module | Responsibility | Coupling |
|---|---|---|
| `catalog/types.ts`, `parse.ts`, `load.ts`, `filter.ts` | Read + normalise `catalog.json`, reject bad paths, report issues, 404 = empty | Pure, no three.js; unit-tested |
| `loaders/AssetLoader.ts` | GLTFLoader + MeshoptDecoder + KTX2Loader (engine set-up), typed `AssetLoadError`, every declared texture must resolve, orphan-texture disposal, abort support | three.js only; tested |
| `viewer/Studio.ts` | Renderer, camera, OrbitControls, PMREM environment, lights, fog floor, CSS2D labels, render loop, `renderer.info` readout | three.js; tightly bound to "exhibits" |
| `viewer/Exhibit.ts`, `Podium.ts`, `ContactShadow.ts`, `framing.ts` | One model on a podium, presentation wrapper (never touches model nodes), contact shadow, framing maths | Inspection presentation |
| `viewer/AnimationController.ts` | One `AnimationMixer` per model, clip ordering (idle/walk/run first), crossfade, speed, full uncache on dispose | Generic |
| `viewer/dispose.ts` | De-duplicated disposal of geometries, materials, textures, skeletons | Generic; tested |
| `components/*` | Gallery, DetailsPanel (validation/art status, stats), ViewerControls (studio, animation, compare) | Internal-tool UI |
| `app/App.ts` | State, single/compare modes, load generation counter + `AbortController`, local GLB, debug `compose()` that places `SkeletonUtils.clone` copies | Internal-tool orchestration |
| `tools/*` | Vite runtime plugin (serves a runtime package), static demo builder, Playwright smoke test | Dev tooling |

What the showroom does **not** do today: load more than one GLB into one character, rebind
skinned meshes to another skeleton, apply the wardrobe zone mask, change material colours, apply
morph targets, share an animation library across models, or know about roles/slots/compatibility.
The wardrobe dress-test viewer that proved the zone mask was a throw-away page outside the repo.

### 1.3 Skeleton and animation findings (verified on built GLBs)

* All six NPC GLBs have **one skin with the same 53 joints in the same order** (MakeHuman
  `game_engine` rig, UE-mannequin-style names: `Root, pelvis, spine_01..03, clavicle/upperarm/
  lowerarm/hand_l|r` + 15 finger bones per hand, `neck_01, head, thigh/calf/foot/ball_l|r`).
  Joint-name hash identical for men and women. Avatars, bodies and items are built by the same
  `human.py` rig code, so the same names are expected there (not re-verified on built files).
* **Rest proportions differ per body** (e.g. `calf_l` offset 0.447 m man_a vs 0.382 m woman_a;
  `upperarm_l` 0.170 vs 0.129). Same names ≠ interchangeable binds.
* **Clips are body-specific**: the Blender exporter writes `translation`, `rotation` *and* `scale`
  channels for all 53 bones. Playing man_a's `walk` on woman_a would force man_a's bone offsets
  onto her skeleton (stretched limbs). A shared animation library needs rotation-only tracks
  (plus a root/pelvis translation scaled by hip height).
* No morph targets and no facial joints (nothing below `head`), so no expressions or face sliders.
* Other face/body sources in evaluation use **different skeletons**:

| Source | Skeleton | Face deformation | Licence notes for Studio use |
|---|---|---|---|
| Factory (MakeHuman CC0) | 53-bone `game_engine` | none (baked) | Clean (CC0 + own work). Faces frozen by PO (quality). |
| MetaHuman (16 types exported) | UE5 MetaHuman body: same base names but `spine_01..05`, twist/corrective bones, ~800 face joints | 669 blendshapes on head LOD0, RigLogic | UE EULA: other engines OK, but §4(c) forbids end users incorporating into their own projects (no avatar export/UGC on MH base); no AI training; web GLB vs "inseparable object code" unclear → legal check before launch. Sources must stay out of the public repo. |
| Google GNM head v3 | head only, 4 joints (neck, head, eyes) | 253 identity + 383 expression components (pilot GLB: 14 morph targets) | Apache-2.0. Head only: needs neck seam to a body. |
| Microsoft Rocketbox | 81-bone 3ds Max `Bip01` biped | 175 blendshapes (ARKit-like) | MIT. Different naming and hierarchy. |

Conclusion: **arbitrary GLBs are not interchangeable**, and even our own bodies are only
name-compatible, not bind-compatible.

---

## 2. Reusable components and gaps

### 2.1 Reuse as-is (move into a shared module in Phase 2)

| Component | Reuse for |
|---|---|
| `AssetLoader` (Meshopt/KTX2, strict textures, abort, typed errors) | Loading bodies, items, hair, animation GLBs |
| `dispose.ts` + `disposeOrphanTextures` | Base of runtime resource disposal (needs ref-counting on top, see 6.3) |
| `AnimationController` | Animation preview (needs a "shared clip on several skinned meshes" variant) |
| `catalog/parse.ts` pattern (strict parsing, issues instead of made-up values, path checks) | Avatar config parsing and catalog v0.2 parsing |
| `Studio` lighting/tone-mapping/environment settings | Avatar preview lighting (ACES + sRGB as engine) |
| OrbitControls set-up, `framing.ts` maths | Avatar camera presets (full body, face, feet) |
| Load generation counter + `AbortController` pattern in `App` | Fast item switching without races |
| `tools/browser-smoke.mjs`, Vitest set-up | Studio smoke/unit tests |

### 2.2 Keep internal (inspection only, never in user-facing Studio)

Gallery/DetailsPanel validation and art-review badges, "Open local GLB", `?catalog=` override,
compare mode, podium/contact-shadow exhibit presentation, GPU/`renderer.info` readout, build-demo
tool, debug `window` handle.

### 2.3 Architectural gaps

| # | Gap | Where | Needed by |
|---|---|---|---|
| G1 | Catalog has no `role`, `slot`, `fits`, `skeleton`, `zones`, `tint zones`, `morph parameters`; wardrobe data only in GLB extras | `package.mjs`, `catalog/types.ts` | Compatibility without downloading every GLB |
| G2 | No canonical skeleton id/version; nothing checks joint names, order, hierarchy, bind pose, max influences | `validate.mjs` | Phase 1 validation |
| G3 | Clips baked per body with translation+scale tracks | `bl.py` export, `retarget.py` | Shared animation sets |
| G4 | Body shape baked, no morph targets; faces frozen (MakeHuman) | `human.py` | Face Studio, body appearance |
| G5 | Items per body variant, no logical item id above the variants | recipes, catalog | Config independent of body choice |
| G6 | Single `tint` per item (`multiply`), no per-zone colour masks | `vyr_item.tint` | Material/colour zones |
| G7 | No runtime assembler (rebind by name, hide mask, layering) in the repo | showroom | Avatar preview |
| G8 | No ref-counted resource cache; disposal assumes one model owns its resources | `dispose.ts`, `App` | Swapping items while body stays |
| G9 | Items/bodies LOD0 only, items not optimised; unknown whether `_ZONE` survives `meshopt()` quantisation | `optimize.mjs` | Production packaging |
| G10 | `showroom:false` ignored; duplicated `engine.suggested_id` | recipes, `package.mjs` | Packaging avatar assets at all |
| G11 | No hair as a separate asset (hair is part of body/avatar) | `avatar.py` | Hair Studio |
| G12 | No avatar configuration contract, no migration, no deprecation fields in catalog | — | Persistence |
| G13 | City Engine has no skinned-mesh, LOD or avatar support (`M0-DISCOVERY.md`) | VYRACTO (read-only) | Phase 5 |
| G14 | `?catalog=` origin fix (`5e34db4`, now on `main`) not on avatar branch | branch hygiene | Security |

---

## 3. Target architecture

### 3.1 Layers

```
┌──────────────────────────────┐   ┌──────────────────────────────┐
│ apps/model-showroom          │   │ apps/avatar-studio (future)  │
│ internal inspection UI       │   │ user-facing UI only          │
│ + "Avatar inspector" mode    │   │ (no validation badges,       │
│   (compat report, zones,     │   │  no local GLB, no ?catalog=) │
│    skeleton diff)            │   │                              │
└──────────────┬───────────────┘   └──────────────┬───────────────┘
               │                                  │
        ┌──────▼──────────────────────────────────▼──────┐
        │ avatar-runtime (three.js)                      │
        │ AvatarAssembler · ResourceCache (ref-counted)  │
        │ ZoneMaskMaterial · TintZoneMaterial            │
        │ MorphApplier · SharedAnimationPlayer           │
        │ AvatarPreviewStage (camera presets, lighting)  │
        └──────────────────────┬─────────────────────────┘
                               │
        ┌──────────────────────▼─────────────────────────┐
        │ avatar-core (pure TS, no three.js, no DOM)     │
        │ AvatarConfig schema · parse/validate · migrate │
        │ catalog v0.2 types · compatibility resolver    │
        │ variant resolution (logical item → per body)   │
        └──────────────────────┬─────────────────────────┘
                               │ reads
        ┌──────────────────────▼─────────────────────────┐
        │ dist/runtime/catalog.json  (vyracto.asset-     │
        │ catalog/0.2, additive) + content-hashed GLBs   │
        └────────────────────────────────────────────────┘
                               ▲ writes
        factory (Blender) → optimize → validate (+ avatar rules) → package
```

* **avatar-core** is the piece that must later run identically in the Studio, the Social World
  client and a backend validator, so it has no three.js or DOM dependency.
* **avatar-runtime** is the piece the VYRACTO City Engine would eventually consume (Phase 5).
* Location: start as `apps/model-showroom/src/avatar/{core,runtime}` folders in Phase 2 to avoid
  churning the showroom structure; promote to `packages/avatar-core` and
  `packages/avatar-runtime` (npm workspaces) when a second consumer (Studio app) appears. No new dependencies are
  needed for either (three.js and Vitest already exist).

### 3.2 Component boundaries

| Component | Owns | Must not |
|---|---|---|
| Factory | Geometry, skin weights, zones, hide masks, tint masks, morph targets, retargeted clips, metadata | Know about users or configs |
| Validator | Skeleton conformance, item ↔ body bind match, influences, zone attribute integrity, budgets | Make art judgements |
| Packager | Catalog v0.2 avatar fields (copied from GLB extras/recipe, never invented) | Mutate GLBs |
| avatar-core | Config schema, validation, migration, compatibility, variant resolution | Load files or render |
| avatar-runtime | Loading, assembly, masks, colours, morphs, animation, disposal | Trust a config it did not validate; fetch URLs not in the catalog |
| Showroom | Inspect any packaged asset + avatar inspector | Save user configs |
| Avatar Studio | Editing UX, undo, preview | Validate assets or read GLB extras directly |
| Backend (Phase 4, VYRACTO) | Store configs, re-validate on write, entitlement | Store GLBs per user |

---

## 4. Avatar configuration contract (proposal v1)

Design rules: the config only **references** catalog assets by **logical id**; the runtime
resolves the concrete per-body variant; nothing in a config is a URL, a file or code; every
value has a declared range; unknown fields are rejected (not ignored) at version 1.

```json
{
  "schema": "vyracto.avatar-config",
  "schemaVersion": 1,
  "catalogMin": "vyracto.asset-catalog/0.2",
  "body": { "asset": "body.man.a" },
  "face": { "asset": "face.factory.default", "params": { "jaw_width": 0.2, "nose_length": -0.1 } },
  "hair": { "asset": "hair.fade_short", "color": "#1a1410" },
  "appearance": { "skinTone": "#8a5a3c", "eyeColor": "#3b2a1c", "params": { "shoulder_width": 0.1 } },
  "outfit": {
    "top":    { "item": "item.top.tee_basic", "colors": { "primary": "#dcdcd6" } },
    "bottom": { "item": "item.bottom.jeans", "colors": { "primary": "#2b3a55", "stitch": "#c08a3e" } },
    "feet":   { "item": "item.feet.sneakers", "colors": { "upper": "#f2f2f2", "sole": "#202020" } }
  },
  "accessories": [
    { "item": "acc.eyes.sunglasses_round", "colors": { "frame": "#c9a24a" } }
  ],
  "animationSet": "anim.humanoid.default"
}
```

Notes on the differences from the illustrative contract in the brief:

* `body`, `face`, `hair` are objects so they can carry parameters/colours without new top-level
  keys; `outfit` is keyed by **slot** (the wardrobe v0 slots `feet`, `bottom`, `top`, `outer`,
  `head`); accessories are a list because several can coexist (chain + earrings + glasses), each
  with an accessory sub-slot that the resolver checks for conflicts.
* `materialColors` moved next to the item it colours (`colors` keyed by **tint-zone name** that the
  item declares). A colour for an undeclared zone is a validation error.
* Item ids are **logical** (`item.top.tee_basic`), not body variants (`...man_a`). Changing the
  body keeps the outfit if every item has a variant for the new body; otherwise the resolver
  reports which slots fall back.
* Colours are `#rrggbb` sRGB strings. Items may restrict a zone to a palette (`palette` in the
  catalog); then any other colour is rejected.
* No asset version in the config. Version compatibility is handled by the catalog (section 7).
  An optional `pins` map can be added later for event/limited items if needed.

Machine contract for v1 (summary; a JSON Schema file comes with Phase 1):

| Field | Rule |
|---|---|
| ids | `^[a-z0-9]+(\.[a-z0-9_]+){1,5}$`, ≤ 96 chars, must exist in catalog with the expected role |
| colours | `^#[0-9a-f]{6}$` (lower-case after normalisation) |
| params | keys must be declared by the referenced asset; values finite, clamped to declared `[min,max]` |
| accessories | ≤ 8 entries, no duplicate sub-slot |
| whole document | ≤ 16 KB UTF-8, no keys `__proto__` / `constructor` / `prototype`, depth ≤ 6 |

---

## 5. Asset metadata requirements (catalog v0.2, additive)

`package.mjs` adds an `avatar` block for avatar-family assets. All values are **copied** from
recipe or GLB extras; a missing value fails packaging (consistent with "no fake successes").
Existing fields stay; schema becomes `vyracto.asset-catalog/0.2`, which the showroom already
accepts (prefix `0.`).

```json
{
  "id": "item.top.tee_basic.man_a",
  "avatar": {
    "role": "item",
    "logicalId": "item.top.tee_basic",
    "slot": "top",
    "layer": 3,
    "skeleton": { "id": "vyr.humanoid", "version": 1, "jointsHash": "2fa258ad…" },
    "fits": ["body.man.a"],
    "hides": { "zonesBands": 6, "zones": { "spine_02": [0,1,2,3,4,5], "upperarm_l": [0,1] } },
    "tintZones": [ { "name": "primary", "default": "#dcdcd6", "channel": "r", "mode": "multiply" } ],
    "params": [],
    "lods": [0],
    "deprecated": false,
    "replacedBy": null,
    "entitlement": "free"
  }
}
```

| Role | Required fields |
|---|---|
| `body` | `skeleton`, `zones` table hash, `params` (declared morph parameters, may be empty), `bodyFamily` (`man_m`, `woman_f`…), `hipHeight_m` (animation scaling), `faceAttachment` (`integrated` or socket bone) |
| `face` | `source` (`factory`, `gnm`, `metahuman`, `rocketbox`), `fits` body families, `params` (morph name, min, max, default), `expressions` (morph names) |
| `hair` | `fits` body families or `head` socket, `tintZones`, `hides` (hair-card culling under caps), `capCompatible` |
| `item` (clothing/footwear) | `slot`, `layer`, `fits`, `hides`, `tintZones`, `skeleton` |
| `accessory` | `subSlot` (`eyes`, `ears`, `neck`, `head`, `wrist`), `attach` (`skinned` or `{bone, offset}`), `fits`, `tintZones`, `conflictsWith` |
| `animationSet` | `skeleton`, `clips[]` (name, duration, loop, `rootMotion`), `trackPolicy: "rotation+rootTranslation"` |

Every avatar-family asset also keeps the existing `license.third_party` record; the Studio must be
able to filter out assets whose licence forbids end-user use (MetaHuman §4(c) means MetaHuman-based
assets are `entitlement: "internal"` until legal review).

---

## 6. Rig and skeleton compatibility strategy

### 6.1 Canonical skeleton `vyr.humanoid/1`

* Definition: the current 53-joint `game_engine` set, names and parent hierarchy as in the NPC
  GLBs (UE-mannequin naming), A-pose rest, metres, +Y up, front +Z, `Root` at floor origin.
* Stored as a checked-in descriptor (`tools/skeletons/vyr.humanoid.1.json`: ordered joint names,
  parents, rest-pose class) plus `jointsHash` (hash of the ordered names+parents) in the catalog.
* **Bodies** must contain all 53 canonical joints. They **may** contain extra joints (twist,
  corrective, face, extra spine) only as leaves or as children of canonical joints that do not
  change any canonical parent link; extras are listed in the catalog.
* **Items, hair, accessories** may weight only to canonical joints (≤ 4 influences, weights sum 1
  ± 1e-3), and their inverse bind matrices must equal the fitted body's within 1e-4.
* **Animation sets** may only animate canonical joints.

### 6.2 Source adapters (factory time, never at runtime)

| Source | Adapter |
|---|---|
| Factory MakeHuman bodies | Native. |
| MetaHuman body | Rename/collapse in Blender: `spine_04/05` merged into `spine_03` weights (as `WARDROBE.md` proposes) **or** a separate skeleton family `vyr.humanoid-mh/1` with its own item variants. Decision pending (D3). Face joints stay as extras; face expressions baked to morph targets (plan in metahuman notes). |
| GNM head | Head-only asset (`face` role, `faceAttachment` to `head`/`neck_01`); identity/expression components baked to morph targets; neck seam matched to body family. |
| Rocketbox | `Bip01` → canonical name map + retarget rest pose; 81→53 joints, finger/twist weights folded. Only if PO keeps Rocketbox. |
| Animations (Quaternius UAL, future) | `factory/retarget.py` → canonical skeleton, exported as **separate** `anim.*` GLBs with rotation tracks only + `Root`/`pelvis` translation normalised by hip height. |

### 6.3 Runtime assembly (Phase 2)

1. Load body; index bones by name; check `jointsHash` against the catalog.
2. For each item: load (or take from the ref-counted cache), re-parent skinned meshes under the
   body, rebind by name (`new Skeleton(names.map(n => bodyBones[n]), item.boneInverses)`) as in
   `WARDROBE.md`; a missing bone fails that item only.
3. Hide masks: union of `hides` of all items → body zone mask; per item, union of higher layers →
   item mask (existing wardrobe v0 shader patch with `flat` varyings).
4. One `AnimationMixer` on the body root; shared clips apply to every rebound mesh because they
   share bones. Pelvis translation scaled by `hipHeight_m / clip.hipHeight_m`.
5. Draw calls: body (1–2) + one per item material. Budget: ≤ 8 draw calls, ≤ 18k triangles LOD0
   per avatar (current `character` budget). Merging into one mesh is a Phase 5 optimisation.

### 6.4 Validation of incompatible assets

| Level | Check | Result |
|---|---|---|
| Factory (`validate.mjs` avatar rules) | joints/parents vs descriptor, influences, weight sums, IBM match to fitted body, `_ZONE` present and integral after optimisation, tint mask present for each declared zone | Fail build |
| Packaging | `avatar` block complete, `fits` targets exist, no duplicate `logicalId`+body pair, no shared `suggestedEngineId` | Fail package |
| Runtime (avatar-core) | role/slot match, `fits` includes chosen body, sub-slot conflicts, params in range, deprecated/missing assets | Report + fallback (section 8) |
| Showroom "Avatar inspector" | skeleton diff, bind-pose diff, zone/hide visualisation, tint-zone preview | Human inspection |

---

## 7. Material customization strategy

Goal: several independently coloured regions per item without duplicating geometry or materials.

**Recommendation: one material per item + a tint-mask texture + per-zone colour uniforms.**

* The factory bakes a `tintMask` texture in the item's UV layout: R, G, B, A = weight of up to
  four tint zones (`primary`, `secondary`, `trim`, `detail`). Base colour texture is authored
  near-neutral (luminance + detail) for tintable zones.
* Shader patch (same `onBeforeCompile` mechanism as the zone mask):
  `albedo = mix(base, base * zoneColor[i], mask[i])` per channel, mode per zone (`multiply` for
  fabrics, `overlay` for leather/metal later).
* Colours are uniforms: changing a colour costs no texture upload and no new material.
* Mask encoding: KTX2 **UASTC** (not ETC1S, which bleeds between channels), 512 px is enough for
  most items; or pack the mask into the unused alpha/AO channel later to save a texture.
* Skin tone, eye colour and hair colour use the same mechanism on body/hair materials (skin needs
  a neutral albedo + melanin-style tone curve; current bodies bake skin colour, see risk R5).
* Rejected alternatives: separate material per zone (more draw calls, split geometry);
  vertex-colour zones (no soft edges, breaks with decimation); generating textures per user
  (storage per user, contradicts "config, not GLB").

The existing `vyr_item.tint` (single multiply colour) maps to one `primary` zone, so wardrobe v0
items stay valid with `tintZones: [primary]` and an all-white mask.

---

## 8. Persistence and versioning strategy

* **Config versioning**: integer `schemaVersion`; avatar-core ships an ordered list of pure
  migration functions `vN → vN+1`. Load = parse → migrate to current → validate → resolve. Saving
  always writes the current version. Migrations are unit-tested with frozen fixtures of every
  past version.
* **Asset versioning**: the config never names a GLB or a version. The catalog maps logical id →
  current variant per body; content-hashed GLB URLs give cache-safe updates. Breaking asset
  changes (new skeleton version, different zones) get a new logical id and the old one gets
  `deprecated: true, replacedBy: <id>`.
* **Missing or deprecated assets** (resolution policy, never fail the whole avatar):
  1. deprecated with `replacedBy` → substitute, mark config dirty;
  2. missing / not entitled / no variant for this body → slot default from the body (`outfit`
     defaults) or empty slot for accessories; warning listed in the resolve report;
  3. body missing → platform default avatar; original config kept untouched for later repair.
* **Integrity**: canonical JSON (sorted keys) + SHA-256 for change detection and caching of
  assembled avatars.
* **Storage**: out of scope here. The Phase 4 backend (VYRACTO side) stores the JSON document per
  user and re-runs avatar-core validation on every write. No database work in this repository.

---

## 9. Runtime responsibilities

| Concern | Owner | Notes |
|---|---|---|
| Avatar preview | `AvatarPreviewStage` (from `Studio` without podium/compare) | Camera presets: full body, face, upper body, feet; turntable |
| Asset loading/unloading | `AssetLoader` + new `ResourceCache` | Ref-counted by asset URL; body stays loaded while items swap; LRU for recently removed items (≤ N MB) |
| Animation playback | `SharedAnimationPlayer` (extends `AnimationController`) | One mixer per avatar; clips from `anim.*` sets; idle/walk/emotes preview |
| Camera controls | OrbitControls + `framing.ts` | Limits for user mode (no under-floor, zoom range) |
| Compatibility inspection | avatar-core resolver + showroom Avatar inspector | User UI only shows "not available for this body"; diagnostics stay internal |
| Material configuration | `TintZoneMaterial` + `ZoneMaskMaterial` patches | One patch path; shader cache keyed by feature set, not per item |
| Resource disposal | `dispose.ts` + cache release | Dispose when ref-count hits zero; skeletons created by rebind disposed with the item |
| Race safety | generation counter + `AbortController` (existing pattern) | Rapid item clicking must never show a stale item |

---

## 10. Security considerations

User configurations are untrusted input, even from our own client.

* **No URLs, paths or code in configs.** Every asset reference is resolved through the catalog
  allow-list; the runtime only fetches catalog URLs from the configured origin (carry over the
  `5e34db4` same-origin rule; the user-facing Studio does not support `?catalog=` at all).
* **Strict parsing**: size cap, depth cap, unknown-key rejection, prototype-pollution keys
  rejected, numbers finite and clamped, colours by regex, list lengths capped (section 4).
* **Same validator everywhere**: avatar-core runs in client, Social World and backend; the
  backend's result is authoritative.
* **Resource exhaustion**: per-avatar budgets (triangles, draw calls, texture bytes) are enforced
  from catalog numbers before loading; a crowd-level budget in the Social World picks LODs.
* **Entitlement**: catalog `entitlement` (free, owned, internal) checked server-side in Phase 4;
  client checks are cosmetic.
* **User-provided assets (UGC GLBs) are out of scope** for v1. If ever added: upload to a
  quarantine, server-side re-export through the factory validator (skeleton, budgets, no external
  URIs, no scripts/extensions outside an allow-list, KTX2 transcode check), human moderation,
  licence declaration. MetaHuman-based content can never be exported to users (§4(c)).
* **Privacy**: an avatar config can encode appearance and ethnicity choices; treat it as personal
  data in the backend (access control, deletion with the account).
* **Licences**: the repository is public; third-party sources (MetaHuman DNA/FBX, scans) stay out
  of git; only built GLBs with a recorded licence are packaged.

---

## 11. Phased roadmap

Each phase is a separate PR series with its own approval. Estimates are rough engineering effort.

### Phase 0 — Architecture preparation (this document)
Exit: PO decisions D1–D9 answered.

### Phase 1 — Avatar-ready asset pipeline (~1–2 weeks)
1. `tools/skeletons/vyr.humanoid.1.json` + validator avatar rules (G2).
2. Recipe/packager: read `role`, write catalog `avatar` block, honour `showroom:false`, fix
   duplicated `engine.suggested_id` (G1, G10).
3. Export clips as separate `anim.humanoid.default` GLB, rotation + root translation only (G3).
4. Run items through `optimize.mjs`; test that `_ZONE` and `vyr_*` extras survive (G9).
5. Tint-mask bake for wardrobe items (G6); hair split out of the body as `hair.*` assets (G11).
6. Women's body family + items (wardrobe v0 gap).
Exit: `validate.mjs` passes body + all items + anim set; catalog 0.2 contains them.

### Phase 2 — Avatar Preview (~1–2 weeks, from `main`, which now has PR #4/#6/#7)
1. Extract avatar-core (config parse/validate/migrate, resolver) with unit tests.
2. avatar-runtime: AvatarAssembler, ResourceCache, zone mask + tint patches, shared animation.
3. Showroom "Avatar inspector" mode (internal): assemble from a config JSON, skeleton/bind diff,
   zone visualisation. Existing single/compare modes untouched; smoke test extended.
Exit: any packaged body + items assembled from a JSON config, browser smoke green, no GPU leak
after 100 item swaps (`renderer.info.memory` stable).

### Phase 3 — Avatar Customization (~3–6 weeks, content-bound)
Studio app shell, outfit/colour UI, hair selection, face parameters (source per D2), body
appearance (per D4), undo/redo, presets as configs (the current `avatar.*` presets become configs).

### Phase 4 — User Avatar Persistence
Backend contract in VYRACTO (not this repo): save/load endpoints, server-side avatar-core
validation, entitlement, migrations on read.

### Phase 5 — Social World Integration
City Engine gains skinned-mesh support, LODs, avatar-runtime embedding, crowd budgets, optional
mesh merge per avatar. Requires VYRACTO-side work and its own approval.

---

## 12. Risks and unresolved decisions

### Decisions for the Product Owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Canonical skeleton = current 53-joint `game_engine` set (`vyr.humanoid/1`) | Yes; recorded as proposed in ADR-0001 |
| D2 | Face source for the user-facing Studio: MetaHuman (best quality, licence limits) vs GNM (Apache-2.0, head-only, needs skin work) vs Rocketbox (MIT, dated) | Architecture supports several (`face.source`); production choice after MetaHuman legal check |
| D3 | MetaHuman bodies: collapse to canonical skeleton vs separate skeleton family with own item variants | Collapse to canonical (keeps one wardrobe); separate family only if deformation quality suffers |
| D4 | Body customisation: discrete body presets (today) vs continuous sliders (needs morphs on body **and** every item, or runtime cloth fitting) | Discrete bodies + face parameters for v1; limited body sliders later |
| D5 | Item variants per body (cost grows bodies × items) | Accept for v1 (factory automates it); revisit with morph-driven fitting |
| D6 | Colours: free hex vs curated palettes per zone | Free hex by default, palette per item where brand requires |
| D7 | Where the Avatar Studio app lives (this repo vs VYRACTO repo) | Runtime + core here (shared package), Studio app wherever the product UI lives |
| D8 | UGC assets in scope ever? | No for v1 |
| D9 | MetaHuman assets for end users given EULA §4(c) and web-GLB question | Internal/preset-only until legal review |

### Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | Current avatar quality (faces rejected, tee armpit gaps) is not production-ready | Architecture is source-agnostic; content work continues separately |
| R2 | `meshopt()` attribute quantisation may alter `_ZONE` ids | Phase 1 test; fallback to `uint8` integer attribute or exclude from quantisation |
| R3 | Per-body animation tracks hide proportion problems until clips are shared | Phase 1 rotation-only export + visual check on all bodies |
| R4 | MetaHuman licence blocks some product features | D9; keep MetaHuman isolated behind `face.source` and `entitlement` |
| R5 | Skin tone is baked into body textures; tone sliders need neutral albedo | Phase 3 skin re-bake |
| R6 | Draw calls per avatar in crowds | Phase 5 merge/LOD; budget enforcement in resolver |
| R7 | Avatar/wardrobe branch (no PR) diverges from `main` that now holds the showroom | Merge `main` into avatar work before Phase 1/2 code; this PR adds docs only |
| R8 | City Engine has no avatar support | Phase 5 VYRACTO work, separate approval |
