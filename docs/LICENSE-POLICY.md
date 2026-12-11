# Licence and distribution policy (enforced in code)

Policy id: `license-distribution/v1`. Code: `tools/lib/license-policy.mjs` (packaging gates),
`factory/provenance.py` (build-time metadata check), `factory/fab_paths.py` (source path safety).
Tests: `tools/test/license-policy.test.mjs`, `tests/test_provenance.py`, `tests/test_fab_paths.py`.
Background on the Fab licence: `docs/FAB.md`. This file records engineering rules, not legal advice.

## Licence classes

| spdx in recipe (`license.spdx`, `license.third_party[].license`) | class |
|---|---|
| `LicenseRef-VYRACTO-Proprietary` | own (made in this repository) |
| `CC0-1.0` | permissive |
| `CC-BY-4.0`, `CC-BY-3.0` | attribution (credit text required) |
| `LicenseRef-Fab-Standard` | restricted (no standalone redistribution) |
| anything else, missing, empty, misspelt (CC-BY-SA, CC-BY-NC, GPL, UE-Only, ...) | **unknown: rejected for every target** |

A recipe's licence is the set of its own spdx and every third-party entry; the most restrictive one
decides. A procedural building with a Megascans scan texture baked in is therefore restricted.

## Package targets

| target | meaning | own / CC0 / CC-BY | Fab Standard |
|---|---|---|---|
| `internal` | preview on the owner's machine or the private project folder; never published | allow | allow |
| `game` | `tools/package.mjs` runtime package for the VYRACTO game build (default) | allow | **blocked: Q1** |
| `public` | public repo, public demo bundles, public artifacts, standalone GLB bundles | allow (not if `source.redistributable` is false) | reject |

## Fail-closed rules

1. Unknown licence: rejected for every target.
2. Incomplete metadata: a recipe built from third-party sources (generator `fab_import`,
   `params.source_dir`, any `texture_params.<set>.scan`, `source.type` mentioning fab/scan, or
   `source.redistributable: false`) that declares no third-party licence is rejected by the packager,
   and `factory/run.py` refuses to build it. The declaration must be explicit: at least one
   `license.third_party` entry with a third-party licence (CC0, CC-BY or Fab Standard). The recipe's
   own `license.spdx` is never a declaration of its sources, whatever its value, and a third-party
   entry may not be `LicenseRef-VYRACTO-Proprietary`. Any metadata problem is a `reject`, never only
   `blocked`.
3. Every third-party entry needs a `url` (source identity) and an `id` or `name`.
4. CC-BY needs attribution text (`license.attribution` or the entry's own `attribution`). The
   packagers copy it into the catalog (`license_policy.attribution`) and into `ATTRIBUTION.md` next
   to the package.
5. A dist folder holds one target only (`catalog.json` `license_target`); adding assets of another
   target to it is an error.
6. The district demo (PR #14) packs with `apps/district-demo/tools/pack.sh`, which delegates every
   decision to `apps/district-demo/tools/pack.mjs`; that script imports this same module (there is one copy,
   `tools/lib/license-policy.mjs`; test K12 checks that the packer has no rules of its own), requires an explicit `--target`
   (`internal` for the private demo, `public` rejects Fab Standard, `game` is refused), and checks
   every asset that `src/kits.ts` uses (list in `apps/district-demo/demo-assets.json`).
7. Summary of the enforceable rule: Fab Standard -> `internal` only; `game` blocked pending Q1;
   `public` rejected. Tests: `tools/test/license-policy.test.mjs` (matrix), package-integrity /
   package-gate tests (packaging), `apps/district-demo/tools/test/pack.test.mjs` (demo).

## Unresolved questions (the affected path is blocked until decided)

- **Q1. Fab Standard in a web game build.** A browser game downloads every GLB as a separate file
  that any player can save. The Fab Standard License allows incorporating content into a product but
  forbids standalone redistribution. Whether per-file delivery to browsers counts as incorporated or
  as standalone redistribution is not settled here. Until the owner (with legal advice if needed)
  decides, `--target game` rejects Fab Standard content. If the decision is "allowed with
  conditions" (e.g. packed/encrypted bundles), change `MATRIX.restricted.game` and add those
  conditions as checks.
- **Q2. Fab "Personal" tier listings** (revenue cap at acquisition) are recorded with `tier` but not
  treated differently from Professional. Needed before any commercial release.
- **Q3. CC-BY assets recorded `redistributable: false`.** Several CC-BY Fab downloads were recorded
  as not redistributable (conservative choice when imported). They are rejected for `public` until
  someone checks each listing and changes the recipe.
