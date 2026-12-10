# ADR-0001: Avatar = configuration over catalog assets on one canonical skeleton

* Status: **Proposed** (needs Product Owner approval, decisions D1/D3 in
  [SHOWROOM_TO_AVATAR_STUDIO.md](../SHOWROOM_TO_AVATAR_STUDIO.md#12-risks-and-unresolved-decisions))
* Date: 2026-12-10

## Context

The Model Showroom will become the base of the user-facing Avatar Studio. Inspection of the
factory output showed:

* All packaged NPC GLBs share the same 53 joint names in the same order (MakeHuman `game_engine`
  rig), but rest proportions differ per body, and every clip carries translation and scale tracks
  for all bones, so clips and binds are body-specific.
* Wardrobe v0 already builds clothing as separate skinned GLBs rebound to the body by bone name,
  with body-hide zones defined as `(bone, band)`.
* Candidate face/body sources (MetaHuman, GNM, Rocketbox) use different skeletons
  (UE5 MetaHuman with extra spine/twist/face joints, a 4-joint head, and Rocketbox's 80–81-joint
  `Bip01` biped, verified on the 13 Rocketbox GLBs now in the laptop showroom).

Two questions need a stable answer before Phase 1 work starts: how a user's avatar is stored, and
which skeleton every avatar asset must conform to.

## Decision

1. A user's avatar is a **versioned JSON configuration** that references catalog assets by
   logical id (body, face, hair, items per slot, accessories, colours per declared tint zone,
   declared parameters, animation set). No per-user GLB is ever generated or stored.
2. All avatar-family assets (bodies, items, hair, accessories, animation sets) conform to one
   canonical skeleton, **`vyr.humanoid/1`** = the current 53-joint `game_engine` names and
   hierarchy. Bodies may add extra joints only as leaves/children that leave canonical parent
   links intact; items and animations may reference only canonical joints.
3. Other sources are adapted to `vyr.humanoid/1` **in the factory** (rename, weight folding,
   retarget), never at runtime.
4. Animation sets are separate assets with rotation tracks plus root/pelvis translation scaled
   by hip height, so one set plays on every body.

## Consequences

* Positive: one wardrobe for all bodies of a family; small configs; asset fixes reach every user
  through the catalog; one validator for client, world and backend.
* Negative: each new source needs a factory adapter; MetaHuman's extra spine joints are folded
  (possible deformation loss); per-body item variants multiply factory output until a fitting
  approach exists.
* Follow-ups: skeleton descriptor + validator rules, catalog `avatar` block, separate animation
  GLBs (Phase 1 in the architecture document).

## Alternatives considered

* **Per-user baked GLB**: simple runtime, but storage and rebuild per user and per asset update,
  and impossible to update items globally. Rejected (also contradicts the product brief).
* **Adopt the full MetaHuman/UE5 skeleton as canonical**: better facial rig, but ties every asset
  to a source whose licence restricts end-user use and adds ~800 joints to web avatars. Rejected
  for v1.
* **Runtime retargeting between arbitrary skeletons**: flexible, but costly per frame, hard to
  validate, and error-prone with different rest poses. Rejected.
