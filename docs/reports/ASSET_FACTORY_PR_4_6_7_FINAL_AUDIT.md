# Asset Factory: final pre-merge audit of PR #4, #6, #7

> Sections 2 to 8 describe round 1 (heads `5e34db4` / `01e9b2b` / `2920789`). Section 9 is round 2 after the fixes; section 1 gives the current verdict.

Audit date: 2026-12-10 (UTC). Auditor: Claude (independent thread; earlier "mergeable" claims from other threads were not relied on, everything below was re-run).
Scope: PR #4 (model showroom), PR #6 (security and rendering fixes), PR #7 (static demo bundle builder).
Nothing was merged, closed, force-pushed or rewritten. This report lives on its own branch
`claude/project-thread-s52rwh`, branched from PR #7's head `2920789`; the three PR branches were not touched.

## 1. Executive summary

**Status after round 2 (2026-12-10 ~17:45 UTC): all three PRs READY, to be merged in the order #1 → #4 → #6 → #7.**

| PR | Head (round 2) | Verdict | Notes |
|----|----------------|---------|-------|
| #4 Model showroom | `5e34db4` (unchanged) | **READY** (into its base, the PR #1 branch) | Functional scope verified; tests, strict typecheck, build, browser smoke 30/30. |
| #6 Security + rendering | `fe56372` | **READY** | F-1 (dev server followed symlinks) and F-2 (control characters / edge whitespace in catalog paths) fixed with 14 regression tests. |
| #7 Demo builder | `7efe86e` | **READY** | #6 merged forward (`a59ca78`); F-3 (symlinks copied into the demo) and F-4 (`--extra` replacing a validated entry) fixed with 3 regression tests. |

Round 1 (same day, heads `5e34db4` / `01e9b2b` / `2920789`) found #6 and #7 NOT READY; the findings are kept below for the record.
Val approved applying the minimal fixes; see section 9 for what changed and the re-run evidence.

Important for merge order: **PR #4 does not target `main`.** Its base is `claude/project-thread-7x4x4n` (the PR #1 branch).
The chain into `main` is therefore **#1 → #4 → #6 → #7**; #4/#6/#7 cannot reach `main` without #1.

Remaining non-blocking items: F-5 (cosmetic file name), F-6 (render flags on model meshes, informational),
F-7 (dot-only path segments, Windows untested), sibling-PR conflicts after #4 lands (#9 `tools/package.mjs`, #2 `README.md`).

## 2. Repository and PR state (checked 2026-12-10 ~17:20 UTC)

- `main` = `229e6ce6f3e3b7ba452fe393d51702d4359810bf` (initial commit). Repository default branch is still `claude/project-thread-7x4x4n`.
- Merge methods allowed: merge commit, squash, rebase. `delete_branch_on_merge` = false.

| PR | State | Base branch @ SHA | Head branch @ SHA | Commits | Files | +/- | GitHub mergeable |
|----|-------|-------------------|-------------------|---------|-------|-----|------------------|
| #1 | open | `main` @ `229e6ce` | `claude/project-thread-7x4x4n` @ `8ac56e4` | 4 | 41 | +4454/-0 | clean |
| #4 | open | `claude/project-thread-7x4x4n` @ `8ac56e4` | `claude/project-thread-uvv3vg` @ `5e34db44872f6f116d7d8b8320636386caf95a20` | 4 | 49 | +6097/-2 | clean |
| #6 | open | `claude/project-thread-uvv3vg` @ `5e34db4` | `claude/showroom-fixes-1796809707` @ `01e9b2bd8771c62d1c135111ebee5febf3ae9239` | 4 | 4 | +106/-14 | clean |
| #7 | open | `claude/showroom-fixes-1796809707` @ `01e9b2b` | `claude/showroom-demo-bundle-1796812992` @ `29207899cb556be7e4a06a9e4af4b86a6586bb6e` | 7 | 6 | +771/-2 | clean |
| #8 (downstream) | open, draft | `claude/showroom-demo-bundle-1796812992` | `claude/project-thread-ln1mwf` @ `3043a0a` | | | | clean |

Ancestry (`git merge-base --is-ancestor`): main ⊂ #1 head ⊂ #4 head ⊂ #6 head ⊂ #7 head: **all yes**.
Each PR's base tip is exactly the upstream PR's current head, so every downstream PR contains all upstream changes.
Simulated merges in order on a detached `main` (`git merge` #1, #4, #6, #7): all fast-forward, no conflicts, final tree identical to #7 head.

PR #8 (draft) does not yet contain #7's last commit `2920789` (it has `9f414d3`); not a problem for #4/#6/#7, but #8 needs a merge-forward later. Its branch was not touched.

Changed files (no unexpected modifications found):
- #4: `apps/model-showroom/**` (new app, tests, screenshots), `README.md` (+9), root `package.json` (showroom scripts), `tools/package.mjs` (writes `animations` + `description`; `art_review` stays hard-coded `pending`), new `tools/lib/glb-info.mjs` + test.
- #6: `src/catalog/parse.ts`, `src/viewer/ContactShadow.ts`, `test/catalog.test.ts`, `test/resources.test.ts`.
- #7: `tools/build-demo.mjs` + `tools/build-demo.test.mjs`, app/root `package.json` (demo script, test script runs the demo tests), README, one screenshot.

## 3. Individual PR findings

### PR #4: standalone three.js model showroom

Verified by reading the code and by tests/browser runs:
- **Catalog parsing/validation** (`src/catalog/parse.ts`): non-catalog documents throw; malformed entries are skipped with an issue (no invented values); duplicate ids rejected; unknown schema warned; every LOD/preview path is checked (`checkPackagePath`) and resolved with a containment check (`resolvePackageUrl`).
- **`?catalog=`** is restricted to same-origin http(s); build-time `VITE_SHOWROOM_CATALOG` is trusted. Browser smoke confirms the cross-origin case is refused with 0 requests.
- **GLB + KTX2 + Meshopt**: `GLTFLoader` + `MeshoptDecoder` + `KTX2Loader` (Basis transcoder copied to `basis/`). Any texture that resolves to `null` fails the whole load with a typed `texture` error (no silently untextured model). Smoke: every textured asset reports 100 % GPU-compressed textures.
- **AnimationMixer lifecycle**: one mixer per exhibit, created only when clips exist; `dispose()` stops all actions, uncaches every clip and the root. Clips hold no GPU resources.
- **GPU disposal on switch**: geometries/materials/textures/skeletons disposed once each (de-duplicated); orphan textures from the parser disposed on success and on every failure path. Smoke: geometry/texture counts identical after a second pass over all 11 assets.
- **Concurrent load cancellation**: `AbortController` + a generation counter; a load that finishes after being superseded is disposed and not shown; `aborted` errors are not reported as failures.
- **Comparison mode**: up to 4 models, shared podium, true or normalised scale; cached models reused, removed ones disposed.
- **Technical validation vs artistic approval**: separate fields and badges; `normalizeArtReviewStatus` never reads validation; `package.mjs` writes `art_review: pending`.
- **No mutation of original model nodes**: transforms are applied to a `presentation-wrapper` group only. Note (informational, F-6): the exhibit does set `castShadow`, `receiveShadow` and enables layer 1 on the model's meshes. These are render flags on the viewer's own loaded copy, not transforms; acceptable, but the claim "no mutation" is only true for transforms.

Findings: none blocking. F-1 (dev server symlinks) originates in #4's `tools/runtime-plugin.ts` but is in #6's security scope; F-6 informational.

### PR #6: security and rendering fixes

- **Contact shadow**: the blur plane was on the default layer and culled by the contact camera, so each blur pass only cleared the target. Fix puts it on `CONTACT_LAYER`; a unit test asserts it. Visually confirmed in the browser screenshot (soft shadow under the bench). There is no pixel-level automated assertion.
- **Catalog path checks** (browser side). Probed 33 inputs (section 5): encoded `..` (`%2e%2e`, `%2E%2E`, `.%2e`), double/triple encoding (`%252e`, `%25252e`), encoded separators (`%2f`, `%5c`), backslashes, NUL, absolute/root-relative/protocol-relative paths, schemes (`http:`, `file:`, `data:`, `javascript:`, `C:`), malformed `%E0%A4%A`: **all rejected**. 0 inputs resolved outside the package.
- **F-2 (low)**: `checkPackagePath` accepts control characters and edge whitespace. `"..\t/x.glb"`, `"..\n/x.glb"`, `" ../x.glb"` pass the check; the URL parser strips the tab/newline, so the path becomes `../x.glb`. It is stopped only by the second guard (`resolvePackageUrl` containment), and no test covers it. PR #7 already added exactly this rule to `dependencyRelPath`; the catalog side was not updated.
- **Dev/preview server** (`resolveInside`): decoding once, NUL refusal and lexical containment work (encoded `..`, `%2f`, `%5c`, malformed URI → 400; double-encoded stays a literal name → 404). Windows separators simulated with `path.win32`: `..\..\x`, `..%5c..%5cx`, `%2e%2e%5cx` → refused.
- **F-1 (medium, reproduced)**: symlinks are followed. With `SHOWROOM_RUNTIME_DIR` containing `leak.json -> /tmp/outside-secret.txt` and `tmpdir -> /tmp`, `GET /runtime/leak.json` and `GET /runtime/tmpdir/outside-secret.txt` both returned **200 with the outside file's content**. Validation does happen before filesystem access, but it is lexical only. Exposure is limited (dev/preview server on localhost; the runtime package is normally produced by the factory), but symlink escapes are explicitly in this PR's scope.
- **Validation before filesystem access**: yes, in all three places (`resolveInside` before `stat`; `dependencyRelPath` before `stat/readFile`; `checkOutDir` before `vite --emptyOutDir`).

### PR #7: static demo bundle builder

- **CLI parsing**: unknown flags rejected; `--extra` needs `id=file`; ids match `^[a-z0-9][a-z0-9._-]*$` (no `/`, cannot start with `.`). Minor: `--out --skip-build` would take the flag as the path (it then fails other checks); not a defect worth blocking.
- **Output directory validation** (`checkOutDir`): refuses filesystem root, the repository/app or folders containing them, the runtime package/recipes/input GLBs and their dependencies (symlink-resolved, case-folded on Windows/macOS), non-ignored repo paths, and non-empty folders without the demo marker. Covered by tests (24/24).
- **Runtime package handling**: copied whole with `fs.cp`. **F-3 (medium, reproduced)**: symlinks are copied as symlinks. A runtime dir with `leak.json -> /tmp/outside-secret.txt` produced a demo whose `runtime/leak.json` is a link to that outside file (served by any static server that follows links, and dangling or leaking when zipped). The source package itself was not modified (verified with `diff -r`).
- **NPC GLB inclusion**: works; NPC entries get recipe fields when a recipe exists, facts from the GLB, and **no** `validation`/`art_review` (shown as "Not recorded"). Browser smoke loads both NPCs with KTX2 textures GPU-compressed.
- **External dependency copying**: URIs checked before any `stat/read` (scheme, absolute, backslash, query/fragment, malformed/nested encoding, encoded separators, NUL, control characters, edge whitespace, `.`/`..`), then canonicalised (symlinks resolved) and checked to stay inside the GLB's folder; covered by tests incl. a symlink escape test.
- **Reproducibility**: two runs with identical inputs into `/tmp/demoA` and `/tmp/demoB`: **34/34 files byte-identical** (sha256).
- **Source assets**: not modified or deleted (runtime dir diff clean; `git status` clean after all runs).
- **Unvalidated assets**: only `--extra` GLBs are unvalidated and they are labelled. **F-4 (low, reproduced)**: `--extra prop.d02.bench_a=<npc.glb>` silently replaces the packaged, validated bench entry with an unvalidated one (exit 0). Should be refused.
- **F-5 (cosmetic)**: when the input GLB already has a hashed name, the output name doubles it (`npc_man_casual_a_LOD0.6915850e5c_LOD0.6915850e5c.glb`). Harmless.
- **F-7 (low, unverified on Windows)**: segments made only of dots (e.g. `.../x.png`) are accepted by both path checks. Harmless on POSIX and in browsers; Windows trims trailing dots in path components, which I could not test here. Suggest refusing dot-only segments and trailing dots as a hardening step.

## 4. Test execution evidence

Environment: Linux container, Node v22.23.5, Chromium (Playwright, SwiftShader). Fresh `git worktree` per head, `npm ci` at root and in `apps/model-showroom`.

| Head | Command | Exit | Result |
|------|---------|------|--------|
| #7 `2920789` | `npm test` (root) | 0 | 10/10 pass |
| #7 | `npm --prefix apps/model-showroom run typecheck` (`tsc --noEmit`, strict) | 0 | no errors |
| #7 | `npm --prefix apps/model-showroom test` (vitest + `node --test tools/build-demo.test.mjs`) | 0 | vitest 6 files, 104/104; node:test 24/24 |
| #7 | `npm --prefix apps/model-showroom run build` | 0 | built (index 799.6 kB, basis wasm 527 kB) |
| #7 | `npm run showroom:demo -- --out /tmp/demoA --runtime <M1 runtime> --extra npc.man.casual_a=… --extra npc.woman.casual_b=…` | 0 | 11 assets |
| #7 | same into `/tmp/demoB` | 0 | identical to demoA (34 files) |
| #7 | `node tools/browser-smoke.mjs --url http://127.0.0.1:8765/ --local-glb <npc>` against the **generated demo** served by `python3 -m http.server` | 0 | **34/34** (all 11 assets load, KTX2 transcoded, no GPU accumulation, compare mode, local animated GLB, cross-origin `?catalog=` refused) |
| #6 `01e9b2b` | root test / typecheck / showroom test / build | 0/0/0/0 | 10/10; ok; 104/104 (demo tests arrive in #7); built |
| #6 | browser smoke against `vite preview` (`SHOWROOM_RUNTIME_DIR=<M1 runtime>`) | 0 | 30/30 |
| #4 `5e34db4` | root test / typecheck / showroom test / build | 0/0/0/0 | 10/10; ok; 80/80; built |
| #4 | browser smoke against `vite preview` | 0 | 30/30 |
| all | `git status --short` after all runs | | empty in every worktree |

Runtime package used: the M1 runtime from `vyracto_showroom_demo.zip` (9 assets, all `validation: pass`, `art_review: pending`, packaged 2026-12-09 07:54 UTC). It was not rebuilt with Blender in this audit (factory build is ~30 min CPU and outside PR #4/#6/#7's code).
Not executed: CI (the repo has no GitHub Actions on these branches), Windows/macOS runs, real-GPU rendering.

Security probes (scratch scripts outside the repo, `/tmp/probe/`): 33 catalog paths × (`checkPackagePath`, `resolvePackageUrl`, `dependencyRelPath`), 12 `resolveInside` POSIX + 12 `path.win32` cases, and live `curl --path-as-is` against `vite` dev server for 11 traversal URLs (results in section 3 and 5).

## 5. Security assessment

| Area | Status |
|------|--------|
| Encoded traversal (`%2e%2e`, mixed case, `.%2e`) | Rejected (catalog, demo deps, dev server) |
| Double / nested percent-encoding | Rejected (catalog, demo deps); dev server decodes once and treats the rest as a literal name |
| Encoded separators `%2f` `%5c`, NUL | Rejected |
| Absolute paths, `//host`, URL schemes, drive letters | Rejected |
| Windows backslashes | Rejected (catalog, deps); dev server normalises and contains them (simulated with `path.win32`) |
| Malformed URI | Rejected (catalog, deps) / 400 (dev server) |
| Control characters / edge whitespace | Demo deps: rejected. **Catalog: accepted by the first check, contained only by `resolvePackageUrl` (F-2)** |
| Symlink escapes | Demo deps: rejected. Output dir: resolved. **Dev/preview server: followed (F-1). Demo runtime copy: copied verbatim (F-3)** |
| Validation before filesystem access | Yes everywhere |
| Regression coverage | Good for implemented rules; missing for F-1, F-2, F-3, F-4 |

Re-run with the proposed patch applied (then reverted; patch file in this folder):
- `"..\t/x.glb"`, `"..\n/x.glb"`, `" ../x.glb"`, `"..%20/x.glb"` → rejected by `checkPackagePath`.
- dev server: `/runtime/leak.json` and `/runtime/tmpdir/outside-secret.txt` → 403; `/runtime/catalog.json` → 200.
- demo builder with a symlinked runtime → exit 1 "runtime package contains symlinks"; `--extra prop.d02.bench_a=…` → exit 1 "would replace the packaged (validated) catalog entry".
- typecheck 0; showroom tests 104/104 + 24/24.
The patch does not yet add regression tests; each fix should get one (symlink fixture for the dev server and the demo copy, the four control-character paths in `catalog.test.ts`, an id collision in `build-demo.test.mjs`).

## 6. Dependency and merge order

Required order: **#1 → #4 → #6 → #7**, each into its current base:
1. #1 into `main` (out of scope of this audit; it is the base of #4 and of #2/#3/#5/#9).
2. #4 into `claude/project-thread-7x4x4n` (or merge #1 first, then retarget #4 to `main`).
3. #6 into `claude/project-thread-uvv3vg`, then #7 into `claude/showroom-fixes-1796809707`, or retarget each to `main` after its upstream merges.

Use **"Create a merge commit"**, not squash/rebase: the downstream branches contain the upstream commits by SHA; a squash would make #6/#7 show #4's changes again and can produce conflicts. Do not delete `claude/showroom-demo-bundle-1796812992`: PR #8 is based on it.

Merge conflicts: none inside the chain. Outside it (sibling PRs into the PR #1 branch), simulated on top of #7: PR #9 (`claude/project-thread-gbgolh`) conflicts in `tools/package.mjs`, PR #2 (`claude/project-thread-v0a3nz`) conflicts in `README.md`, PR #5 merges clean. These will need a merge-forward after #4 lands.

## 7. Outstanding risks

- F-1, F-2, F-3, F-4 (above) until the patch plus tests land.
- No CI on these branches: all evidence is from local runs in this audit. The PR #1 branch's `.github/workflows/ci.yml` lives on PR #9, not here.
- Browser coverage is Chromium with SwiftShader only; no Safari/Firefox/real GPU run.
- GLB-internal external URIs are not checked by the showroom (GLTFLoader resolves them next to the GLB). With `?catalog=` same-origin only, this is limited to files the package itself provides. Informational.
- F-5, F-6, F-7 are cosmetic/informational.

## 8. Round 1 merge recommendation (superseded by section 9)

- **PR #4: READY** to merge into its base after PR #1 (or once retargeted to `main` after #1 is merged).
- **PR #6: NOT READY.** Apply F-1 and F-2 from `ASSET_FACTORY_PR_4_6_7_PROPOSED_FIXES.patch` (≈16 lines in `tools/runtime-plugin.ts` and `src/catalog/parse.ts`) with regression tests, then merge #6 forward into #7.
- **PR #7: NOT READY.** Apply F-3 and F-4 (≈15 lines in `tools/build-demo.mjs`) with tests.
- Nothing was merged. The dependency chain was re-checked at the end of the audit: unchanged (`8ac56e4` → `5e34db4` → `01e9b2b` → `2920789`).

## 9. Round 2: fixes applied and re-verified

Val approved applying the minimal fixes with regression tests (normal commits, no force-push, no merge).

| Branch | New commit | Change |
|--------|-----------|--------|
| PR #6 `claude/showroom-fixes-1796809707` | `fe56372` | `tools/runtime-plugin.ts`: new `resolveServedFile()` = lexical `resolveInside()` + `realpath` containment; a symlink leading out of the package answers 403. `src/catalog/parse.ts`: `checkPackagePath` refuses control characters and edge whitespace. Tests: 13 path cases in `test/catalog.test.ts` (check + parser drops the asset), symlink fixture test in `test/resources.test.ts` (outside link, dir link, dangling, inside link still allowed, lexical escapes, missing). |
| PR #7 `claude/showroom-demo-bundle-1796812992` | `a59ca78` (merge of #6 @ `fe56372`), `7efe86e` | `tools/build-demo.mjs`: `findSymlinks()` refuses a runtime package that contains symlinks; `extraIdCollisions()` refuses an `--extra` id that is already packaged. Both run before `checkOutDir`/`vite`, so nothing is built or deleted. Tests: 3 new in `tools/build-demo.test.mjs` incl. a CLI test asserting exit 1 and no output folder. |

Negative control: with the implementation reverted and the new tests kept, 14 of 118 showroom tests fail on #6 and 3 of 27 demo tests fail on #7; with the fix all pass.

Re-run from fresh `git worktree` checkouts of the pushed heads (`npm ci` root + app), Node v22.23.5:

| Head | Command | Exit | Result |
|------|---------|------|--------|
| #6 `fe56372` | `npm test` (root) | 0 | 10/10 |
| #6 | `npm --prefix apps/model-showroom run typecheck` | 0 | no errors |
| #6 | `npm --prefix apps/model-showroom test` | 0 | vitest 118/118 |
| #6 | `npm --prefix apps/model-showroom run build` | 0 | built |
| #6 | browser smoke vs `vite preview` (M1 runtime, local NPC GLB) | 0 | 30/30 |
| #6 | live `vite` dev server, runtime with outside symlinks: `/runtime/catalog.json`, `/runtime/leak.json`, `/runtime/tmpdir/outside-secret.txt` | | 200, **403**, **403** |
| #7 `7efe86e` | `npm test` (root) | 0 | 10/10 |
| #7 | typecheck | 0 | no errors |
| #7 | `npm --prefix apps/model-showroom test` | 0 | vitest 118/118; node:test 27/27 |
| #7 | build | 0 | built |
| #7 | `npm run showroom:demo` ×2 (M1 runtime + 2 NPC `--extra`) | 0, 0 | 11 assets each; **34/34 files byte-identical** |
| #7 | demo with symlinked runtime | 1 | "contains symlinks"; no output folder created |
| #7 | demo with `--extra prop.d02.bench_a=<npc.glb>` | 1 | "would replace the packaged (validated) catalog entry"; no output folder |
| #7 | browser smoke vs the generated demo (`python3 -m http.server`) | 0 | **34/34** (11 assets incl. 2 NPCs, KTX2 transcoded, no GPU accumulation, compare, local GLB, cross-origin `?catalog=` refused) |
| all | `git status --short` after all runs; source runtime `diff -r` | | empty; unchanged |

Path probes re-run against the new code: 0 of 33 catalog inputs resolve outside the package, and `"..\t/x.glb"`, `"..\n/x.glb"`, `"a/..\t/..\t/x.glb"`, `" ../x.glb"`, `"..%20/x.glb"` are now rejected by `checkPackagePath` itself.

Dependency chain re-checked after the pushes: `main 229e6ce` ⊂ #1 `8ac56e4` ⊂ #4 `5e34db4` ⊂ #6 `fe56372` ⊂ #7 `7efe86e`; GitHub reports #4, #6, #7 (and #8) `mergeable_state: clean`; simulated merges onto `main` in order are all conflict-free and the result equals #7's tree.
PR #8 (draft, based on the #7 branch) now lags two more commits on #7 and will need a merge-forward; its branch was not touched.

### Final recommendation (round 2)

- **PR #4: READY** (merge into the PR #1 branch after/with #1, or retarget to `main` after #1 is merged).
- **PR #6: READY.**
- **PR #7: READY.**
- Use merge commits, in order #1 → #4 → #6 → #7. Do not delete the #7 branch while PR #8 is based on it.
- Nothing was merged or closed; no force-push; no history rewritten.
