# Art quality review and improvement pass (v0.2)

Date: 2026-12-09. Reviewer: Claude (independent review requested by Val). All screenshots come from
the running Model Showroom (Vite dev server, three.js 0.187, Chromium/SwiftShader WebGL2) loading the
real Meshopt + KTX2 GLBs. Before/after pairs come from one review package built with
`tools/compare-package.mjs` (v0.1 entries are `before.<id>`).

**Screenshots are committed** under [`art-review/v0.2/`](../art-review/v0.2/INDEX.md) (121 PNGs, with an
index listing asset, camera, before/after pair, known defects and art status). The remediation round
on 2026-12-09 also fixed the KTX2 validator filter, `validateAsset({ root })`, `chamfer_box(skip_bottom)`,
the planter shrub crown hole and a twist in swept tubes (lamp arm); see the PR description.

**Nothing here is art-approved.** Every catalog entry keeps `art_review: pending`. Passing validation
is not artistic approval.

**Direction change:** earlier briefs asked for District 02 contemporary coastal (California, Málaga,
Florida). This brief asks for premium contemporary Manhattan. The two coastal buildings are left as
they were (as the "before") and two new Manhattan mid-rises are added. Realism benchmark: GTA V
street screenshots, for quality level only. All designs are original.

## 1. What was visually unacceptable in v0.1, and why

| Asset | Verdict | Root cause |
|---|---|---|
| Coastal buildings A/B | Unacceptable for the new direction | **Direction**: a 4-storey Mediterranean villa block, not Manhattan. **Geometry**: 4.6k tris for a hero building, flat walls, no pier/cornice hierarchy. **Materials**: glass is metallic near-black, so windows read as black holes. |
| Street lamp | Unacceptable | **Geometry**: a straight cylinder with a box on a stick (204 tris). No base casting, arm or luminaire form. |
| Bollard | Unacceptable | **Geometry and material**: a plain cylinder with an emissive white band that reads as a toy. |
| Litter bin | Weak | **Geometry**: a cylinder of flat cedar cards with sharp edges. Primitive at close range. |
| Bench | Weak | **Geometry**: sharp boxes (168 tris), no frames or slat profiles. |
| Planter | Unacceptable | **Source and geometry**: a sharp concrete box with about 10 large crossed leaf cards. Cartoon vegetation. |
| NPC hair | Unacceptable | **Geometry**: hair is a thin shell over the skull, so it reads as a swim cap. The ponytail is a smooth cone. |
| NPC clothes and faces | Unacceptable, not fixed | **Source and pipeline**: garments are offset copies of the body, so hems break into shards (shoulders, tank-top straps, tee backs). Faces are bare MakeHuman base with painted features: no eye wetness, lashes, real lips or skin response. They look like mannequins. |
| Broadleaf tree | Weak | Left to the vegetation spike thread so the work isn't duplicated. |
| Street section | Weak | A flat strip of textured planes (568 tris). Redone in this pass as a Manhattan section (see section 2). |

## 2. What changed

- **Buildings**: new generator `factory/generators/midrise.py` with two recipes.
  - `bld.d02.midrise_a`: brick, 14 storeys, 24.5k tris.
  - `bld.d02.midrise_b`: limestone, 12 storeys, 18.1k tris.
  - Each has a two-storey limestone and granite base, double-height bronze storefronts with lit shop rooms, a recessed lobby with doors and a canopy, a masonry shaft with projecting piers, 0.26 m reveals, fluted bronze spandrels and slim frames, a stepped cornice, a set-back curtain-wall crown with a terrace, and a louvred bulkhead. One side is a lot-line wall.
  - AO is baked at 2048 px.
  - New tileable PBR sets: brick, limestone panel, bronze panel, granite, and a window atlas (daylight room impressions behind non-metallic low-roughness glass).
- **Props**: `factory/generators/kit.py` adds chamfered boxes, lathe profiles with smooth normals, profile extrusion with grain-aligned UVs, swept tubes and a clipped shrub.
  - Lamp: turned base, tapered pole, swept arm, LED head (762 tris).
  - Bollard: footed, tapered, stainless band (500 tris).
  - Bin: flat-bar cage, hoops, domed lid (790 tris).
  - Bench: cast frames, rounded slats, armrests (716 tris).
  - Planter: chamfered precast with a dense clipped shrub (528 tris).
  - All are within the 1,500-tri street_prop budget.
- **Street section** `env.d02.street_section_a` (v0.2.0, `street_section_manhattan` in `factory/generators/street.py`): limestone frontage strip, 1.5 m concrete flags, tree pits with granite edging and low steel guards, a granite curb, gutter with storm-drain inlets, asphalt with parking lanes, double yellow centre line, a bar crosswalk with curb ramps and detectable-warning plates, a manhole cover, and a far sidewalk. 1,568 tris at LOD0, 450 at LOD1. It is shown in the street compositions of the evidence set (`art-review/v0.2/street/`); there are no single-asset close-ups of it.
- **Fixes found during the evidence pass**: the planter's shrub dome had an open crown (the card sampler never covered the top 18°); it now uses an even spiral that includes the crown, and the before/after is in `art-review/v0.2/props/` (`pr8-cd3a5df.*` vs current). Swept tubes twisted where a path bends from vertical to horizontal (visible on the lamp arm); tubes now use rotation-minimising frames. `chamfer_box(skip_bottom=True)` left holes at the bottom corners; it now produces a clean open-bottomed shell. Each fix has a geometry test in `tests/test_kit.py`.
- **NPCs**: strand-lock geometry over the hair shell (`_add_hair_locks`). The ponytails are wrapped in 40 strand ribbons. Locks reuse the painted hair UVs and are excluded from atlas painting. LOD0 goes from 16k to 17.5k tris (budget 18k). Applied to 5 of 6 NPCs; man B keeps the buzz cut.
- **Showroom** (new branch only, PRs #4/#6/#7 untouched): `Studio.lookAt` and debug handles `lookAt`, `frame` and `compose` (review-only: places real GLBs at true scale without podiums), for repeatable close-up and street views.

## 3. Quality gate

| Asset | Silhouette | Materials | Geometry | Readability | Direction | Ready for human art review? |
|---|---|---|---|---|---|---|
| midrise_a / midrise_b | Good | Fair (bronze slightly rusty, glass has little reflection in the studio) | Good | Good | On target | **Yes** |
| lamp, bollard, bin, bench | Good | Fair (single-tone metal, no wear) | Good | Good | On target | **Yes** |
| planter | Good | Fair | Good (crown coverage hole found and fixed in this pass; a few leaf cards read edge-on on the silhouette at shrub height) | Good | On target | **Yes, with notes** |
| NPCs (all 6) | Better hair, rest unchanged | Poor | Poor (garment hems) | Fair at 10 m, poor up close | Off (mannequin look) | **No** |
| coastal_a/b | Off direction | | | | | Keep only as before reference |
| street section | Good | Fair (clean asphalt: no patching, tyre wear or utility cuts) | Good | Good | On target | **Yes** (seen only in the street compositions) |
| tree | Not changed in this pass | | | | | No (vegetation branch) |

## 4. Remaining weaknesses and recommendations

- **NPCs can't reach the target with the current procedural MakeHuman pipeline.** The hair improved, but faces and clothing need real assets. Recommended options:
  - CC0 MakeHuman community clothes, hair and eyebrow/eyelash proxies (downloadable through Val's laptop), plus a skin shader pass.
  - Or a character artist, or a licensed realistic character base. Both need Val's approval for cost and licence.
- **Buildings**: every floor repeats the same window. Add variation per floor (blinds, open windows, AC units), balconies, signage, a weathering pass, and a street-level storefront set for each tenant. Roof bulkhead and crown are simple boxes. Glass reflection depends on the engine's environment map.
- **Props**: metal is one flat finish with no wear. Add edge wear and grime (ORM) and decals.
- **Street section**: rebuilt for Manhattan in this pass. Still missing: asphalt patching, tyre wear, utility cuts and paint wear; single-asset close-ups for review.
- **Tree**: belongs to the vegetation spike.

## 5. Tests and build

Test and build results are recorded per commit in the PR description, with exact commands and exit codes; they are not repeated here so this document cannot go stale against the branch. Passing technical validation (including the KTX2 container and decode checks) is not artistic approval.
