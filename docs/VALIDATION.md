# Asset validation: policy and quality gate

One validator, one policy. `tools/validate.mjs` runs the checks; the only rule that may excuse a
Khronos glTF-Validator diagnostic lives in `tools/lib/validator-policy.mjs`.

## Three separate approvals

| Kind | How | Where |
| --- | --- | --- |
| Technical validation | automated | `tools/validate.mjs` → `work/<id>/validation.json`; CI runs its regression suite |
| Runtime compatibility | automated browser check | `tools/browser-check.mjs` (three.js, needs a browser; not in the basic CI) |
| Artistic approval | explicit human review | `art_review.status` in the catalog; `tools/package.mjs` always writes `pending` |

No automated step sets `art_review` to approved. `tools/test/art-review-policy.test.mjs` fails the build
if any pipeline source writes another status.

## KTX2 exception (policy `ktx2-compat-notices/v1`)

`gltf-validator` **2.0.0-dev.3.10** (pinned exactly in `package.json` and the lockfile) predates
`KHR_texture_basisu`. For every embedded KTX2 image it emits two compatibility warnings. A diagnostic
is excused only when **all** of these hold:

1. The report's `validatorVersion` is exactly `2.0.0-dev.3.10`.
2. The code is exactly `VALUE_NOT_IN_LIST` or `IMAGE_UNRECOGNIZED_FORMAT`.
3. The severity is exactly `1` (warning).
4. The pointer is exactly `/images/N/mimeType` (for `VALUE_NOT_IN_LIST`) or `/images/N` (for
   `IMAGE_UNRECOGNIZED_FORMAT`), with `N` a canonical integer (no leading zeros or signs).
5. The message is exactly, character for character:
   - `Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png').`
   - `Image format not recognized.`
6. `images[N]` exists in the GLB, and its payload can be located inside the BIN chunk.
7. `images[N].mimeType` is `image/ktx2`.
8. The payload starts with the complete 12-byte KTX2 identifier.
9. The KTX2 container is structurally sound, and every level, layer and face decodes with the runtime
   Basis transcoder (three 0.187).

Everything else is kept and counted: codes matched alone, regexes, other severities, altered or
extended messages, wrong MIME types, corrupt or truncated KTX2, PNG/JPEG errors, and out-of-range
image references. Counts (`errors`, `warnings`, `infos`, `hints`, plus unknown severities) are
recomputed from the kept list. Excused notices are listed separately, and the input report is
never mutated.

When the validator is upgraded, run `node tools/test/capture-validator-output.mjs`, review the diff
in `tools/test/validator-output/`, and update the policy. Until you do, the version test fails and
nothing is excused.

## No false PASS

A missing or unreadable input is a failed check that names the asset and the reason. It is never
a crash, and it is never a pass. The checks are:

- `files.recipe`: the recipe is missing or not JSON.
- `recipe.schema`: the id doesn't match the folder, the version is missing, or the LODs aren't a non-empty set of integers that includes 0.
- `budget_class.known`: the budget class is unknown, which includes prototype keys.
- `files.optimised_glb`, `files.lod_names`, `files.lod_unique`, `lod.present`: there are no GLBs, a GLB isn't named `_LOD<n>`, two files share one LOD, or the LOD set doesn't exactly match the recipe.
- `files.glb_container`: the GLB has a bad magic number, version, length, or chunk, or invalid JSON.
- `structure.*`, `geometry.position.*`: there's no scene, no primitives, no triangles, or a primitive has no POSITION.
- `images.payload`, `textures.ktx2_container`, `textures.ktx2_decode`, `textures.ktx2_only`, `textures.ktx2_pow2_max`, `textures.image_data`: an image or its payload is invalid.
- `runtime.meshopt`, `runtime.extensions`: Meshopt is missing, or an extension is unsupported.
- `budget.triangles`: a LOD has no triangle budget defined, which fails rather than being skipped.
- `budget.file_size`, `lod.fewer_triangles`, `lod.same_extent`: file size and LOD consistency checks.
- `license.*`, `source.recorded`: the licence or provenance is missing or a placeholder.

The CLI exits with 2 when no asset ids are given.

`tools/package.mjs` packages only a `validation.json` that meets all of these conditions:

- It passed with zero errors.
- It was made under the current policy and the pinned validator.
- It covers exactly the recipe's LODs.
- Its recorded `sha256` matches every LOD file on disk.

## Tests and CI

```
npm ci
npm test
```

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main` and the M1 integration
branch. It uses Node from `.nvmrc`, runs `npm ci`, syntax checks, a validator pin check, `npm test`,
and the validator suites with a JUnit report. On failure it uploads the logs.

It doesn't run Blender, Cycles, or browser rendering.
