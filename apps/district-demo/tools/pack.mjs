#!/usr/bin/env node
// District demo asset packer: copies the kit's LOD0 GLBs into public/models/ (served as models/<id>.glb)
// with three gates per asset, then writes a machine-readable report next to them.
//
//   node tools/pack.mjs --target internal|public [--out public/models] [--recipes <dir>]... <asset dir>...
//
// Asset list: demo-assets.json (required vs optional; tools/test/pack.test.mjs keeps it equal to src/kits.ts).
// For each id the first asset dir that has <id>/opt/*_LOD0.glb (or <id>/*_LOD0*.glb) is used, and:
//   1. validator gate (PR #9 unified validator): <id>/validation.json next to the GLB must say
//      status "pass", come from the pinned gltf-validator + KTX2 policy, and its LOD0 sha256 must equal
//      the GLB being copied. No record, a failed record, an old record or changed bytes -> rejected.
//   2. licence gate (tools/lib/license-policy.mjs, docs/LICENSE-POLICY.md): the recipe
//      (<id>/asset.json | <id>/recipe.json | <dir>/../assets/<id>/asset.json | --recipes <dir>/<id>/asset.json)
//      must allow the target. Unknown / incomplete metadata and Fab Standard for "public" are rejected.
//   3. source gate: GLBs under a third_party/ directory (licensed sources, not factory output) are rejected.
// Result per id: included | skipped (not found) | rejected (gate failed).
// Exit code: 1 if any REQUIRED asset is skipped or rejected. Optional skips/rejections are warnings.
// 2 = usage error.
// Staging: every run builds a fresh staging folder next to <out> (never reusing <out>, so no stale GLB
// from an earlier run survives) and swaps it in only when the pack succeeded. A failed run removes its
// staging folder and leaves the last good <out> untouched.
// Output (on success): <out>/<id>.glb, <out>/pack-report.json (sorted, no timestamps: identical inputs
// give byte-identical output), <out>/ATTRIBUTION.md, and for target internal <out>/INTERNAL-ONLY.txt.
// Every run (pass or fail) also writes <out>.pack-report.json next to <out> (the last attempt).
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluateLicense, attributionText, LICENSE_POLICY_ID, TARGETS } from '../../../tools/lib/license-policy.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPORT_SCHEMA = 'vyracto.district-demo.pack/1';
// Must match tools/lib/validator-policy.mjs of PR #9 (POLICY_ID, PINNED_VALIDATOR_VERSION).
// When #9 is merged, import them from there instead of repeating them.
export const VALIDATOR_POLICY_ID = 'ktx2-compat-notices/v1';
export const PINNED_VALIDATOR_VERSION = '2.0.0-dev.3.10';

const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const exists = async (p) => !!(await stat(p).catch(() => null));
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

export class UsageError extends Error {}

export function parseArgs(argv) {
  const o = { target: null, out: join(APP, 'public', 'models'), recipes: [], dirs: [], assets: join(APP, 'demo-assets.json') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`${a} needs a value`);
      return v;
    };
    if (a === '--target') o.target = val();
    else if (a === '--out') o.out = resolve(val());
    else if (a === '--recipes') o.recipes.push(resolve(val()));
    else if (a === '--assets') o.assets = resolve(val());
    else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else o.dirs.push(resolve(a));
  }
  if (!o.target) throw new UsageError('--target is required (internal: Val\'s machine only; public: anything published)');
  if (!(o.target in TARGETS)) throw new UsageError(`unknown --target ${o.target}; use internal or public`);
  if (o.target === 'game') throw new UsageError('the district demo is not a game build; use internal or public');
  if (!o.dirs.length) throw new UsageError('give at least one asset dir');
  return o;
}

async function findGlb(dir, id) {
  const base = join(dir, id);
  for (const sub of ['opt', '']) {
    const d = join(base, sub);
    const files = (await readdir(d).catch(() => [])).filter((f) => sub === 'opt' ? /_LOD0\.glb$/.test(f) : /_LOD0.*\.glb$/.test(f)).sort();
    if (files.length) return join(d, files[0]);
  }
  return null;
}

async function findRecipe(dir, id, recipeDirs) {
  for (const p of [join(dir, id, 'asset.json'), join(dir, id, 'recipe.json'), join(dir, '..', 'assets', id, 'asset.json'), ...recipeDirs.map((r) => join(r, id, 'asset.json'))]) {
    if (await exists(p)) return p;
  }
  return null;
}

/** Validator gate on a PR #9 validation record. Returns a list of problems (empty = pass). */
export function validatorProblems(val, glbBytes, glbName) {
  if (!val) return ['no validation.json next to the GLB: run the unified validator (tools/validate.mjs, PR #9) on this asset'];
  const p = [];
  if (val.status !== 'pass') p.push(`validation status ${JSON.stringify(val.status)} (errors ${val.errors ?? '?'})`);
  if (val.validator?.policy !== VALIDATOR_POLICY_ID || val.validator?.gltf_validator !== PINNED_VALIDATOR_VERSION) {
    p.push(`validation.json is not from the unified validator (policy ${JSON.stringify(val.validator?.policy ?? null)}, gltf-validator ${JSON.stringify(val.validator?.gltf_validator ?? null)}; need ${VALIDATOR_POLICY_ID} / ${PINNED_VALIDATOR_VERSION})`);
  }
  const lod0 = (val.lods ?? []).find((l) => l.lod === 0);
  if (!lod0) p.push('validation.json has no LOD0 entry');
  else if (lod0.sha256 !== sha256(glbBytes)) p.push(`${glbName} differs from the validated LOD0 (sha256 ${sha256(glbBytes).slice(0, 12)} != ${String(lod0.sha256).slice(0, 12)})`);
  return p;
}

/** Pack. Returns the report; never exits. */
export async function pack(opts) {
  const list = await readJson(opts.assets);
  const required = new Set(list.required ?? []);
  const ids = [...new Set([...(list.required ?? []), ...(list.optional ?? [])])].sort();
  const report = { schema: REPORT_SCHEMA, target: opts.target, license_policy: LICENSE_POLICY_ID, validator_policy: VALIDATOR_POLICY_ID,
    ok: true, included: [], skipped: [], rejected: [], warnings: [], errors: [] };
  const out = resolve(opts.out);
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stage = join(dirname(out), `.${basename(out)}.staging-${tag}`);
  await mkdir(stage, { recursive: true });
  try {
    return await packInto(opts, list, required, ids, report, out, stage, tag);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function packInto(opts, list, required, ids, report, out, stage, tag) {
  const decisions = [];
  for (const id of ids) {
    const kind = required.has(id) ? 'required' : 'optional';
    let glb = null, from = null;
    for (const d of opts.dirs) {
      glb = await findGlb(d, id);
      if (glb) { from = d; break; }
    }
    if (!glb) {
      report.skipped.push({ id, kind, reason: 'not found in any asset dir' });
      continue;
    }
    const problems = [];
    const real = await realpath(glb);
    if (real.split(sep).includes('third_party')) problems.push(`source gate: ${real} is under third_party/ (licensed source, not factory output)`);
    const bytes = await readFile(real);
    const valPath = join(dirname(glb).replace(/[\\/]opt$/, ''), 'validation.json');
    const val = await readJson(valPath).catch(() => null);
    problems.push(...validatorProblems(val, bytes, glb.split(sep).pop()).map((x) => `validator gate: ${x}`));
    const recipePath = await findRecipe(from, id, opts.recipes);
    let licence = null;
    if (!recipePath) problems.push('licence gate: no recipe (asset.json / recipe.json) found, licence unknown: fails closed');
    else {
      const recipe = await readJson(recipePath).catch((e) => ({ __error: e.message }));
      if (recipe.__error) problems.push(`licence gate: recipe unreadable (${recipe.__error})`);
      else {
        licence = evaluateLicense({ ...recipe, id }, opts.target);
        if (!licence.allowed) problems.push(...licence.reasons.map((r) => `licence gate (${licence.decision}): ${r}`));
      }
    }
    if (problems.length) {
      report.rejected.push({ id, kind, glb: glb, problems });
      continue;
    }
    await copyFile(real, join(stage, `${id}.glb`));
    decisions.push(licence);
    report.included.push({ id, kind, file: `${id}.glb`, bytes: bytes.byteLength, sha256: sha256(bytes),
      license: { decision: licence.decision, restricted: licence.restricted, spdx: [...new Set(licence.components.map((c) => c.license))].sort(), attribution: licence.attribution } });
  }
  for (const s of report.skipped) (s.kind === 'required' ? report.errors : report.warnings).push(`${s.kind} asset missing: ${s.id}`);
  for (const r of report.rejected) (r.kind === 'required' ? report.errors : report.warnings).push(`${r.kind} asset rejected: ${r.id}: ${r.problems.join(' | ')}`);
  const reqBad = [...report.skipped, ...report.rejected].filter((x) => x.kind === 'required').map((x) => x.id);
  if (reqBad.length) report.errors.unshift(`${reqBad.length} required asset(s) missing or rejected: ${reqBad.join(', ')}`);
  report.ok = report.errors.length === 0;
  report.restricted_included = report.included.filter((i) => i.license.restricted).map((i) => i.id);
  if (opts.target === 'public' && report.restricted_included.length) { // defence in depth; the licence gate already rejects these
    report.ok = false;
    report.errors.push(`restricted assets in a public package: ${report.restricted_included.join(', ')}`);
  }
  const text = JSON.stringify(report, null, 2) + '\n';
  await writeFile(`${out}.pack-report.json`, text);   // last attempt, pass or fail
  if (!report.ok) return report;                       // staging is removed; the last good <out> stays
  await writeFile(join(stage, 'pack-report.json'), text);
  await writeFile(join(stage, 'ATTRIBUTION.md'), attributionText(decisions, { title: `District demo asset attribution (target: ${opts.target})` }));
  if (opts.target === 'internal') {
    await writeFile(join(stage, 'INTERNAL-ONLY.txt'), 'Internal preview package. Contains Fab Standard License content that may not be redistributed.\nDo not publish, upload or share this folder or any build made from it (docs/LICENSE-POLICY.md).\n');
  }
  await opts.hooks?.beforeSwap?.(stage);
  const old = join(dirname(out), `.${basename(out)}.old-${tag}`);
  const had = !!(await stat(out).catch(() => null));
  if (had) await rename(out, old);
  try {
    await rename(stage, out);
  } catch (e) {
    if (had) await rename(old, out);
    throw e;
  }
  if (had) await rm(old, { recursive: true, force: true });
  return report;
}

export function summary(r) {
  const lines = [`district-demo pack (${r.target}): ${r.included.length} included, ${r.skipped.length} skipped, ${r.rejected.length} rejected`];
  for (const i of r.included) lines.push(`  included ${i.kind.padEnd(8)} ${i.id}${i.license.restricted ? '  [Fab Standard: internal only]' : ''}`);
  for (const s of r.skipped) lines.push(`  skipped  ${s.kind.padEnd(8)} ${s.id}: ${s.reason}`);
  for (const x of r.rejected) lines.push(`  rejected ${x.kind.padEnd(8)} ${x.id}: ${x.problems.join(' | ')}`);
  for (const w of r.warnings) lines.push(`WARNING ${w}`);
  for (const e of r.errors) lines.push(`ERROR ${e}`);
  lines.push(r.ok ? 'pack OK' : `pack FAILED: ${r.errors.length} error(s)`);
  return lines.join('\n');
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\nusage: node tools/pack.mjs --target internal|public [--out dir] [--recipes dir]... <asset dir>...`);
    process.exit(2);
  }
  const r = await pack(opts);
  console.log(summary(r));
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
