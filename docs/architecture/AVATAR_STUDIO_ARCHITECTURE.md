# Avatar Studio architecture (proposal for review)

Status: proposal, 2026-12-10. No implementation. Covers the PO brief "Post-Merge Cleanup & Avatar
Studio Architecture".

**How this relates to the other documents**

* This file is the **primary architecture**: what the Avatar Studio is, its modules, data model,
  lifecycle, boundaries, rules and milestones.
* [`SHOWROOM_TO_AVATAR_STUDIO.md`](SHOWROOM_TO_AVATAR_STUDIO.md) is the **evidence and gap
  analysis** behind it (what the showroom code does today, gaps G1–G14, catalog 0.2 field list,
  tint-mask details, security checklist, decisions D1–D9). Sections here link there instead of
  repeating it.
* [`adr/ADR-0001`](adr/ADR-0001-avatar-configuration-and-canonical-skeleton.md) records the one
  decision everything depends on (config over assets, one canonical skeleton). Status: Proposed.

Baseline: `main` @ `d81d78a` (PR #1, #4, #6, #7 merged); avatar/wardrobe work on
`claude/project-thread-4xiu1v` @ `eab828b` (not merged, no PR).

---

## 1. Architecture overview

An avatar is **data, not a file**: a versioned configuration document that references packaged,
validated catalog assets. The Studio edits that document; a shared runtime turns it into a
three.js character. Source GLBs are never modified, re-exported or stored per user.

```
            ┌──────────── authoring (this repo) ────────────┐     ┌──── product (VYRACTO) ────┐
 sources →  │ factory adapters → optimize → validate → package │ →  │ CDN: catalog + GLBs       │
            └──────────────────────────────────────────────────┘     │ backend: configs, designs,│
                                                                      │ moderation, entitlement   │
 clients:  Model Showroom (internal)  ·  Avatar Studio (users)  ·  Social World (users)            │
           └──────────── all use avatar-core + avatar-runtime ─────────┘                          │
```

Ten requirements from the brief and where they are met:

| # | Requirement | Where |
|---|---|---|
| 1 | Preserve factory pipeline and runtime catalog | §3: additive catalog 0.2, existing steps unchanged |
| 2 | Separate inspection from customization | §2: showroom app vs studio app over shared packages |
| 3 | Never modify source GLBs | §5: runtime clones materials/uniforms only; configs never contain geometry |
| 4 | Skeletal rig + skinned meshes for deformable parts | §6.1 canonical skeleton; garments, hair, body skinned |
| 5 | Modular garments + attachment points | §4.2 slots/layers, §6.2 sockets |
| 6 | Versioned avatar schema | §4.1 |
| 7 | Presets map to compatible assets | §4.4 |
| 8 | Rendering independent from persistence | §7 ports |
| 9 | Social World integration | §2.3, milestone M6 |
| 10 | UGC clothing + moderation | §8 |

## 2. Component diagram

```mermaid
flowchart TB
  subgraph Apps
    SR["apps/model-showroom<br/>internal inspection"]
    AS["apps/avatar-studio<br/>user-facing editor"]
    SW["VYRACTO Social World<br/>other repo"]
  end
  subgraph Shared["packages (start as folders, see §2.2)"]
    CORE["avatar-core<br/>pure TS: schema, parse, migrate,<br/>validate, resolve, presets"]
    RT["avatar-runtime<br/>three.js: assembler, cache,<br/>materials, morphs, animation, sockets"]
    VIEW["viewer-kit<br/>AssetLoader, dispose, studio lighting,<br/>camera, AnimationController"]
  end
  subgraph Ports["ports (interfaces, no backend here)"]
    CP[CatalogPort]
    AR[AvatarRepository]
    DP[DesignRepository]
    EP[EntitlementPort]
    MP[ModerationPort]
  end
  CAT[("runtime catalog.json<br/>+ content-hashed GLBs")]
  SR --> RT & VIEW & CORE
  AS --> RT & VIEW & CORE
  SW --> RT & CORE
  RT --> VIEW
  RT --> CORE
  CORE --> CP --> CAT
  AS --> AR & DP & EP & MP
```

### 2.1 Module responsibilities

| Module | Contains | Depends on | Never |
|---|---|---|---|
| `avatar-core` | `AvatarConfig` types, parser (strict, like `catalog/parse.ts`), migrations, validator, resolver (logical id → per-body variant), preset expansion, design (personal garment) schema | nothing (no three.js, no DOM) | fetch, render, store |
| `avatar-runtime` | `AvatarAssembler`, `ResourceCache` (ref-counted), `ZoneMaskPatch`, `TintZonePatch`, `MorphApplier`, `SocketAttacher`, `AvatarAnimator` (shared clip sets, idle/walk/run) | three.js, viewer-kit, avatar-core | trust unvalidated configs; fetch URLs not in the catalog |
| `viewer-kit` | Extracted from today's showroom: `AssetLoader`, `dispose.ts`, studio lighting/tone mapping, `framing.ts`, `AnimationController` | three.js | know about catalogs' UI |
| `apps/model-showroom` | Today's app unchanged + later an "Avatar inspector" mode (skeleton diff, zone and socket view, compatibility report) | all three | save user data |
| `apps/avatar-studio` | Editor UI: base avatar, face, skin, body, hair, clothing, designer, animation preview, save/load, world preview | all three + ports | validate assets, read GLB extras directly |

Reusable showroom parts and what stays internal-only:
[SHOWROOM_TO_AVATAR_STUDIO.md §2](SHOWROOM_TO_AVATAR_STUDIO.md#2-reusable-components-and-gaps).

### 2.2 Code location (no new infrastructure)

* M2 starts as folders under `apps/model-showroom/src/{avatar-core,avatar-runtime,viewer-kit}`
  with Vitest tests; the existing showroom modules are moved behind re-exports so its behaviour
  and tests stay identical.
* They become npm workspaces (`packages/*`) only when `apps/avatar-studio` is created (M4); npm
  workspaces need no new tool.
* No UI framework, state library, JSON-Schema library or backend is added. Validation is
  hand-written like the catalog parser (smaller, no dependency, same code path in browser and
  server). A JSON Schema file is still published for other consumers.

### 2.3 Social World boundary

The World loads `avatar-core` + `avatar-runtime` (or a port of the runtime) and gets
configs from the VYRACTO backend. It needs skinned-mesh, LOD and crowd-budget support that the
City Engine does not have today (G13). Nothing in this repo touches VYRACTO.

---

## 3. Asset pipeline

```
 sources                         adapters (Blender, factory)            shared steps (unchanged)
 ───────                         ───────────────────────────            ───────────────────────
 MakeHuman CC0 bodies  ───┐      rename/fold to canonical skeleton
 MetaHuman (16 types)  ───┼──►   bake face morphs, split hair,    ──►   optimize.mjs → validate.mjs
 Rocketbox (13 people) ───┤      zones + tint masks + sockets,          (+ avatar rules) → package.mjs
 GNM heads             ───┤      per-body garment fitting,              → catalog 0.2 + GLBs
 Quaternius UAL anims  ───┤      rotation-only animation sets
 factory garments/hair ───┘
 approved UGC garments ───► (M7) server-side copy of the same adapters + validator
```

Asset families and current state (verified on built GLBs where available):

| Family | Skeleton today | Face | Clothing | Animations | Usable as |
|---|---|---|---|---|---|
| Factory MakeHuman (`npc.*`, `avatar.*`, `body.*`, `item.*`) | 53 joints, UE-mannequin names (`pelvis`, `spine_01..03`…), identical order | no morphs (faces rejected by PO) | wardrobe v0: separate skinned items per body, zones | idle, walk baked per body | wardrobe/rig foundation |
| Rocketbox (13 in laptop showroom) | 80–81 joints `Bip01 …` incl. ~40 face joints; one variant differs (81) | 52 ARKit-style morphs | **baked into the body mesh** (1 mesh, 2–3 materials) | idle, look_around, walk baked per character | preset NPCs; body/face source only after clothing removal |
| MetaHuman (16 being exported) | UE5 MetaHuman body (`spine_01..05`, twist/corrective) + ~800 face joints | 669 blendshapes (head LOD0) | base underwear only | none exported | face/body source, licence-limited |
| GNM head | 4 joints | 253 identity + 383 expression comps | — | — | face source, head only |

All four use **different skeletons or proportions**. Every clip in every built GLB carries
translation + rotation + scale tracks on all bones, so clips are bound to one body. Hence the
adapter stage and ADR-0001.

Pipeline changes required (all additive):

1. Skeleton descriptor + validator avatar rules (joints, parents, influences, bind match).
2. Catalog `avatar` block (role, logicalId, slot, layer, fits, skeleton, zones, tint zones,
   sockets, params, deprecation, entitlement) — fields in
   [SHOWROOM_TO_AVATAR_STUDIO.md §5](SHOWROOM_TO_AVATAR_STUDIO.md#5-asset-metadata-requirements-catalog-v02-additive).
3. Separate animation-set GLBs (`anim.humanoid.default`: idle, walk, **run**; UAL has run clips)
   with rotation tracks + root translation.
4. Hair as separate skinned assets; tint masks; socket nodes.
5. Fix packaging blockers: `showroom:false` honoured, unique `engine.suggested_id`.
6. Verify `_ZONE` survives `meshopt()` quantisation.

---

## 4. Avatar data model

### 4.1 `AvatarConfig` v1

Extends the proposal in
[SHOWROOM_TO_AVATAR_STUDIO.md §4](SHOWROOM_TO_AVATAR_STUDIO.md#4-avatar-configuration-contract-proposal-v1)
with hair variations, body proportions, designs and sockets.

```json
{
  "schema": "vyracto.avatar-config",
  "schemaVersion": 1,
  "basePreset": "preset.urban_01",
  "body": { "asset": "body.f.a", "params": { "height": 0.1, "shoulders": -0.2, "weight": 0.0 } },
  "face": { "asset": "face.mh.type_07", "params": { "jaw_width": 0.2 } },
  "skin": { "tone": "#8a5a3c", "variation": "freckles_light" },
  "eyes": { "color": "#3b2a1c" },
  "hair": { "asset": "hair.curls_medium", "color": "#1a1410", "highlight": "#5a3a22", "variation": "parted_left" },
  "outfit": {
    "top":    { "item": "item.top.tee_basic", "colors": { "primary": "#dcdcd6" } },
    "outer":  { "item": "item.outer.denim_jacket", "colors": { "primary": "#3a4b6b" } },
    "bottom": { "item": "item.bottom.jeans", "colors": { "primary": "#2b3a55" } },
    "feet":   { "item": "item.feet.sneakers", "design": "design.u_7f3a.sneaker_01" }
  },
  "accessories": [
    { "item": "acc.eyes.sunglasses_round", "socket": "eyes", "colors": { "frame": "#c9a24a" } },
    { "item": "acc.neck.chain_gold", "socket": "neck" }
  ],
  "animationSet": "anim.humanoid.default"
}
```

| Part | Model | Notes |
|---|---|---|
| `basePreset` | optional provenance | "Reset to preset" and analytics; not needed to render |
| `body.params` | declared morph parameters, clamped | Only parameters the body declares. Garments must support them (§6.3) |
| `face` | face asset + declared params | Source-agnostic (`face.source` in catalog) |
| `skin`, `eyes`, `hair.color` | colours + named variations | Variations are catalog-declared enums |
| `outfit` | map slot → item + colours **or** a `design` | Slots: `feet, bottom, top, outer, head` (+ `full` later for dresses/overalls, which hides `top`+`bottom`) |
| `accessories` | list, socket per entry | Socket must be declared by the item and present on the body |
| `animationSet` | logical id | Must match the body skeleton family |

Rules (ids, colours, sizes, prototype keys, depth) as in the earlier doc §4 table.

### 4.2 Slots and layers

`layer` (feet 1, bottom 2, top 3, outer 4, head 5) drives hide masks: each layer hides body zones
and the zones of lower layers it covers (wardrobe v0 mechanism). One item per slot; `full`
occupies `top` and `bottom`; `outer` requires a `top` that declares `outerCompatible`.

### 4.3 Personal clothing designer: `GarmentDesign`

A design never contains geometry. It is a separate, versioned, moderated document:

```json
{
  "schema": "vyracto.garment-design",
  "schemaVersion": 1,
  "id": "design.u_7f3a.sneaker_01",
  "owner": "user:7f3a",
  "template": "item.feet.sneakers",
  "zones": { "upper": "#f2f2f2", "sole": "#202020", "laces": "#d23b2b" },
  "patterns": [ { "zone": "upper", "pattern": "pattern.stripes_02", "color": "#111111", "scale": 1.0 } ],
  "decals": [ { "zone": "upper", "image": "img.u_7f3a.4c1e", "anchor": "outer_left", "size": 0.4 } ],
  "status": "approved"
}
```

* `template` must be a catalog item that declares `designable: true`, its tint zones, pattern
  slots and decal anchors (UV rects).
* `patterns` come from a curated catalog library; `decals` reference user images held by the
  backend and only rendered when `status: approved` (§8).
* Runtime: same `TintZonePatch` + a decal atlas texture per design (generated client-side from
  approved images, cached by design hash). Source GLBs untouched.

### 4.4 Presets

A preset is a catalog asset of role `preset` whose payload is an `AvatarConfig` (without user
data). `package.mjs` validates each preset with avatar-core against the same catalog it ships
in; a preset whose items are missing or incompatible **fails packaging**. The current factory
`avatar.*` presets (one baked GLB each) become preset configs once bodies, hair and items are
modular; Rocketbox/MetaHuman people become presets that reference their own body + face assets.

---

## 5. Customization lifecycle

```
open ─► load config (repo or preset) ─► parse ─► migrate ─► validate ─► resolve ─► assemble ─► preview
                                                                                    ▲            │
                                     edit (draft, undo stack) ─► validate change ───┘            │
save ◄─ serialize (canonical JSON, current schemaVersion) ◄─ final validate ◄────────────────────┘
```

1. **Resolve**: logical ids → concrete per-body variants from the catalog; deprecated →
   `replacedBy`; missing / not entitled / incompatible → slot default with a warning list.
2. **Assemble** (`avatar-runtime`): load body; rebind skinned items/hair by bone name; attach
   rigid accessories to sockets; apply hide masks, tint uniforms, morph weights; one mixer per
   avatar playing the shared animation set.
3. **Edit**: each UI action is a small patch on the draft config (`{op, path, value}`), validated
   by avatar-core before the runtime applies it **incrementally** (colour change = uniform
   update; item change = load + swap that slot only; body change = re-resolve all variants).
   Undo/redo = patch history. Loads are generation-guarded (existing showroom pattern).
4. **Preview**: camera presets (full, face, upper, feet), animation preview idle/walk/run,
   optional "world" backdrop using the street demo scene.
5. **Save**: through `AvatarRepository`; server re-validates; the client never decides
   entitlement or moderation outcomes.
6. **Dispose**: ref-counted release; switching items never leaks textures (acceptance check via
   `renderer.info.memory`, as the showroom smoke test does today).

---

## 6. Compatibility and validation rules

### 6.1 Skeleton

Canonical skeleton `vyr.humanoid/1` = the 53 UE-mannequin-named joints already used by the
factory rig (ADR-0001). MetaHuman maps nearly 1:1 (same naming family, extra spine joints
folded); Rocketbox needs a rename + rest-pose adapter (`Bip01 L Thigh` → `thigh_l`, face joints
kept as extras or replaced by morphs). Bodies may carry extra joints only as non-structural
children; garments, hair and animation sets use canonical joints only.

### 6.2 Attachment points (sockets)

Sockets are named empty nodes parented to canonical joints, with per-body local offsets, declared
in the skeleton descriptor and listed per body in the catalog:

| Socket | Parent joint | Used by |
|---|---|---|
| `head_top` | `head` | hats, helmets (rigid) |
| `eyes` | `head` | glasses |
| `ear_l`, `ear_r` | `head` | earrings |
| `neck` | `neck_01` | chains (or skinned if draped) |
| `wrist_l`, `wrist_r` | `hand_l/r` | watches, bracelets |
| `hand_r`, `hand_l` | `hand_r/l` | held props (phone, cup) |
| `back` | `spine_03` | backpacks |

Rule: **deformable** items (garments, hair, draped chains) are skinned to the body skeleton;
**rigid** items attach to one socket. An accessory declares `attach: skinned | {socket}`.

### 6.3 Rule table

| Rule | Checked by | Failure |
|---|---|---|
| Body joints/parents match `vyr.humanoid/1` (+ declared extras) | validate.mjs | build fails |
| Skinned item: canonical joints only, ≤ 4 influences, weights sum 1 ± 1e-3, inverse bind matrices = fitted body ± 1e-4 | validate.mjs | build fails |
| Item `fits` lists existing bodies; one variant per (logicalId, body) | package.mjs | package fails |
| Item supports every body param range of the bodies it fits (morph-matched or tested at min/max) | validate.mjs (sampled poses) | build fails |
| Socket item: socket exists on every fitted body | package.mjs | package fails |
| Animation set skeleton = body skeleton family; contains idle, walk, run | package.mjs | package fails |
| Config: ids exist with expected role; slot/sub-slot conflicts; colours/params in range; design approved and owned/entitled | avatar-core (client + server) | client: fallback + warning; server: reject write |
| Per-avatar budget: ≤ 18k tris LOD0, ≤ 8 draw calls, texture bytes cap | avatar-core resolver | reject variant / pick LOD |
| Preset configs valid against their catalog | package.mjs | package fails |

---

## 7. API and persistence boundaries

Rendering and customization depend only on these interfaces; implementations live outside the
runtime. This repo ships in-memory/local implementations for development and tests only.

```ts
interface CatalogPort       { load(): Promise<CatalogV02> }                          // static file today
interface AvatarRepository  { load(userId): Promise<AvatarDocument | null>;
                              save(userId, cfg: AvatarConfig, ifMatch?: string): Promise<SaveResult> }
interface DesignRepository  { get(id): Promise<GarmentDesign>; submit(d): Promise<DesignStatus> }
interface EntitlementPort   { owns(userId, logicalIds): Promise<Set<string>> }
interface ModerationPort    { status(designOrImageId): Promise<'pending'|'approved'|'rejected'|'revoked'> }
```

* `AvatarDocument` = `{ config, etag (sha-256 of canonical JSON), updatedAt }`; optimistic
  concurrency via `ifMatch`.
* Dev implementations: `LocalStorageAvatarRepository`, file import/export of a config JSON.
* The backend (Phase 4, VYRACTO) implements the same ports and runs avatar-core validation on
  every write. Migration on read, save always writes the current version.
* Versioning and missing/deprecated asset policy:
  [SHOWROOM_TO_AVATAR_STUDIO.md §8](SHOWROOM_TO_AVATAR_STUDIO.md#8-persistence-and-versioning-strategy).

---

## 8. User-generated clothing and moderation

Two levels, introduced in this order:

| Level | What the user makes | Risk | Pipeline |
|---|---|---|---|
| UGC-1: designs (M5) | Colours, curated patterns, uploaded **images as decals** on approved templates | Images: nudity, hate, trademarks/IP, real-person likeness | Image upload → automated checks (format, size, strip metadata, re-encode, content classifier) → human review queue → approved images usable in designs |
| UGC-2: garments (M7) | New garment **geometry** | Malformed/heavy GLBs, exploits in parsers, IP copies, offensive shapes | Upload → quarantine → server-side re-import through the factory adapters (never serve the uploaded file) → validator (skeleton, budgets, no external URIs, extension allow-list, KTX2 transcode check) → auto-fit/variant build per body → render previews → human review → publish as catalog item with owner + licence declaration |

Moderation state machine (designs, images and garments):
`draft → submitted → auto_checked → in_review → approved → published` with
`rejected` and `revoked` (takedown). Configs referencing a revoked design or item fall back to the
template defaults at the next resolve; the user is notified by the product, not by the runtime.

Hard rules: users never upload into the public catalog directly; nothing user-supplied is executed
or fetched by URL; MetaHuman-derived templates are not offered for UGC (EULA §4(c)); every
published UGC asset records owner, licence declaration and moderation decision.

---

## 9. Milestones and acceptance criteria

| M | Scope | Acceptance criteria |
|---|---|---|
| **M1 Avatar-ready pipeline** (next) | PO decisions D1–D3; skeleton descriptor; validator avatar rules; catalog 0.2 `avatar` block; separate animation set idle/walk/run; `showroom:false` + suggested_id fixes; `_ZONE` optimisation test | `validate.mjs` passes 3 bodies + 12 items + anim set and **fails** on a fixture with a renamed bone, 5 influences, or wrong bind; catalog 0.2 lists them; existing showroom tests and smoke unchanged and green; existing assets byte-identical |
| M2 Avatar runtime | viewer-kit extraction (no behaviour change), avatar-core (parse/migrate/validate/resolve), avatar-runtime (assembler, cache, masks, tint, sockets, animator) | Unit tests for every rule in §6.3; any body + items assembled from a JSON config; idle/walk/run on all bodies without stretching; 100 item swaps leave `renderer.info.memory` flat; showroom smoke 100 % green |
| M3 Showroom Avatar inspector | Internal mode: assemble from config, skeleton/bind diff, zone/socket view, compatibility report | Rocketbox and factory bodies show their adapter status; incompatible pair shows the exact failing rule |
| M4 Avatar Studio MVP | New app: base avatar (presets), skin tone, hair style+colour, clothing per slot + colour zones, accessories, animation preview, local save/load, export/import JSON | Config round-trips byte-identical; invalid/hostile config fixtures rejected; 60 fps on the gaming laptop and ≥ 30 fps on the ZenBook at full-body view |
| M5 Faces, body, designer | Face params (source per D2), body sliders (per D4), hair variations, personal designer with curated patterns + local decals (no upload yet) | Designs render identically after reload; body params never break garment fit in the sampled-pose test |
| M6 Persistence + World preview | Ports implemented by VYRACTO backend; migrations live; avatar loaded in a world scene | Save/load across schema versions via fixtures; world shows N avatars within budget |
| M7 UGC | Image upload + moderation (UGC-1), then garment upload pipeline (UGC-2) | Every state transition tested; revoked asset falls back on next load; no uploaded file is ever served unprocessed |

**Recommended next milestone: M1**, starting with decisions D1–D3, because every later milestone
depends on one skeleton and one metadata contract, and the showroom now mixes three incompatible
skeleton families (factory, Rocketbox, soon MetaHuman).

---

## 10. Risks and unresolved decisions

Decisions D1–D9 and risks R1–R8 are listed in
[SHOWROOM_TO_AVATAR_STUDIO.md §12](SHOWROOM_TO_AVATAR_STUDIO.md#12-risks-and-unresolved-decisions).
New since that document:

| # | Item | Recommendation |
|---|---|---|
| D10 | Base body family for v1 users: factory MakeHuman (modular, faces weak), Rocketbox (good faces/textures, clothing baked, 2015-era bodies, own skeleton), MetaHuman (best, licence-limited) | Keep the canonical skeleton source-neutral; pick the first shipping family after MetaHuman legal check and a side-by-side in the inspector |
| D11 | Personal designer scope for first release: colours + patterns only, or also image decals (requires moderation operations) | Colours + patterns first; decals only when moderation staffing exists |
| D12 | UGC garment geometry at all | Not before M7; requires backend, review staff and legal terms |
| R9 | Rocketbox clothing is part of the body mesh, so those people cannot wear modular clothes without re-modelling the body | Treat Rocketbox as presets/NPCs until a clean body is extracted |
| R10 | Body sliders multiply garment fitting work (every item must follow every body morph) | Garments carry the same body morph targets (transferred in the factory) or sliders stay limited |
| R11 | Moderation is an operational cost, not just code | Product decision before M5 decals / M7 |
| R12 | Run cycle and other locomotion must be retargeted for every body family | Single shared rotation-only set + hip-height scaling (M1) |
