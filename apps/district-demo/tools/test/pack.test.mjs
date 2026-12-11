// District demo packer (tools/pack.mjs): required/optional assets, validator + licence gates, report.
//   node --test tools/test/pack.test.mjs      (from apps/district-demo; no browser, no npm install needed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pack, parseArgs, validatorProblems, PINNED_VALIDATOR_VERSION, VALIDATOR_POLICY_ID } from '../pack.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACK = join(APP, 'tools', 'pack.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');

const OWN = { spdx: 'LicenseRef-VYRACTO-Proprietary', attribution: null, third_party: [] };
const FAB = { spdx: 'LicenseRef-Fab-Standard', attribution: null, third_party: [{ id: 'l1', name: 'Fab plant', url: 'https://www.fab.com/listings/l1', license: 'LicenseRef-Fab-Standard' }] };
// A CC-BY Fab import declares its source in license.third_party (the top-level spdx alone is not a
// declaration: tools/test/license-policy.test.mjs L13).
const CCBY = { spdx: 'CC-BY-4.0', attribution: '"Palm" by A (Fab), CC-BY 4.0', third_party: [{ id: 'p1', name: 'Palm', url: 'https://x', license: 'CC-BY-4.0' }] };

/**
 * Factory-shaped asset dir: <root>/work/<id>/opt/<stem>_LOD0.glb + <root>/work/<id>/validation.json,
 * recipes in <root>/assets/<id>/asset.json (found via <dir>/../assets).
 */
async function world(spec) {
  const root = await mkdtemp(join(tmpdir(), 'dd-pack-'));
  const work = join(root, 'work');
  for (const [id, o] of Object.entries(spec)) {
    if (o.absent) continue;
    const stem = id.replaceAll('.', '_');
    const bytes = Buffer.from(`glTF-fake-${id}`);
    await mkdir(join(work, id, 'opt'), { recursive: true });
    await writeFile(join(work, id, 'opt', `${stem}_LOD0.glb`), bytes);
    if (o.validation !== null) {
      const v = { status: 'pass', errors: 0, validator: { policy: VALIDATOR_POLICY_ID, gltf_validator: PINNED_VALIDATOR_VERSION }, lods: [{ lod: 0, file: `${stem}_LOD0.glb`, sha256: sha(bytes) }], ...(o.validation ?? {}) };
      await writeFile(join(work, id, 'validation.json'), JSON.stringify(v));
    }
    if (o.license !== null) {
      await mkdir(join(root, 'assets', id), { recursive: true });
      await writeFile(join(root, 'assets', id, 'asset.json'), JSON.stringify({ id, generator: o.generator ?? 'building', source: o.source ?? { type: 'procedural', origin: 'test' }, license: o.license ?? OWN }));
    }
  }
  const assets = join(root, 'demo-assets.json');
  await writeFile(assets, JSON.stringify({ required: ['bld.a', 'prop.b'], optional: ['veg.c', 'veg.d'] }));
  return { root, work, assets, out: join(root, 'out'), last: join(root, 'out.pack-report.json') };
}

async function snapshot(dir) {
  const o = {};
  for (const f of (await readdir(dir)).sort()) o[f] = sha(await readFile(join(dir, f)));
  return o;
}

const run = (w, target, extra = []) => spawnSync(process.execPath, [PACK, '--target', target, '--assets', w.assets, '--out', w.out, ...extra, w.work], { encoding: 'utf8' });

async function withWorld(spec, fn) {
  const w = await world(spec);
  try {
    await fn(w);
  } finally {
    await rm(w.root, { recursive: true, force: true });
  }
}

test('K1 all required (and optional) assets present: exit 0, everything included and reported', () =>
  withWorld({ 'bld.a': {}, 'prop.b': {}, 'veg.c': { license: CCBY, generator: 'fab_import', source: { type: 'fab', origin: 'https://x' } }, 'veg.d': {} }, async (w) => {
    const p = run(w, 'public');
    assert.equal(p.status, 0, p.stdout + p.stderr);
    const r = JSON.parse(await readFile(join(w.out, 'pack-report.json'), 'utf8'));
    assert.deepEqual(r.included.map((i) => i.id), ['bld.a', 'prop.b', 'veg.c', 'veg.d']);
    assert.deepEqual([r.skipped, r.rejected, r.errors, r.warnings], [[], [], [], []]);
    assert.ok((await stat(join(w.out, 'bld.a.glb'))).isFile());
    assert.match(await readFile(join(w.out, 'ATTRIBUTION.md'), 'utf8'), /"Palm" by A/);
    assert.match(p.stdout, /4 included, 0 skipped, 0 rejected/);
  }));

test('K2 required asset missing: non-zero exit, report names it, nothing published, last good output kept', () =>
  withWorld({ 'bld.a': {}, 'prop.b': {}, 'veg.c': {}, 'veg.d': {} }, async (w) => {
    assert.equal(run(w, 'internal').status, 0);
    const good = await snapshot(w.out);
    await rm(join(w.work, 'bld.a'), { recursive: true });
    const p = run(w, 'internal');
    assert.equal(p.status, 1, p.stdout);
    assert.match(p.stdout, /ERROR required asset missing: bld\.a/);
    const r = JSON.parse(await readFile(w.last, 'utf8'));
    assert.equal(r.ok, false);
    assert.deepEqual(r.skipped, [{ id: 'bld.a', kind: 'required', reason: 'not found in any asset dir' }]);
    assert.deepEqual(await snapshot(w.out), good, 'previous valid output is unchanged');
    assert.deepEqual((await readdir(w.root)).filter((f) => f.includes('staging') || f.includes('.old-')), [], 'no staging left');
  }));

test('K2b first pack with a required asset missing publishes nothing at all', () =>
  withWorld({ 'bld.a': { absent: true }, 'prop.b': {}, 'veg.c': {}, 'veg.d': {} }, async (w) => {
    assert.equal(run(w, 'internal').status, 1);
    await assert.rejects(stat(w.out), { code: 'ENOENT' });
  }));

test('K2c failure injected right before publishing: last good output kept, staging removed', () =>
  withWorld({ 'bld.a': {}, 'prop.b': {}, 'veg.c': {}, 'veg.d': {} }, async (w) => {
    assert.equal(run(w, 'internal').status, 0);
    const good = await snapshot(w.out);
    const o = parseArgs(['--target', 'public', '--assets', w.assets, '--out', w.out, w.work]);
    await assert.rejects(pack({ ...o, hooks: { beforeSwap: () => { throw new Error('injected'); } } }), /injected/);
    assert.deepEqual(await snapshot(w.out), good);
    assert.deepEqual((await readdir(w.root)).filter((f) => f.includes('staging')), []);
  }));

test('K3 optional asset missing: exit 0 with a warning', () =>
  withWorld({ 'bld.a': {}, 'prop.b': {}, 'veg.c': {}, 'veg.d': { absent: true } }, async (w) => {
    const p = run(w, 'internal');
    assert.equal(p.status, 0, p.stdout);
    assert.match(p.stdout, /WARNING optional asset missing: veg\.d/);
    const r = JSON.parse(await readFile(join(w.out, 'pack-report.json'), 'utf8'));
    assert.deepEqual([r.included.length, r.skipped.length, r.warnings.length], [3, 1, 1]);
  }));

test('K4 restricted (Fab Standard) asset: rejected for public, allowed + flagged for internal', () =>
  withWorld({ 'bld.a': { license: FAB, source: { type: 'procedural+scan', origin: 'x' } }, 'prop.b': {}, 'veg.c': { license: FAB, generator: 'fab_import' }, 'veg.d': {} }, async (w) => {
    const pub = run(w, 'public');
    assert.equal(pub.status, 1, 'required Fab building cannot go public');
    const r = JSON.parse(await readFile(w.last, 'utf8'));
    assert.deepEqual(r.rejected.map((x) => [x.id, x.kind]), [['bld.a', 'required'], ['veg.c', 'optional']]);
    assert.match(r.rejected[0].problems.join(), /licence gate \(reject\)/);
    await assert.rejects(stat(w.out), { code: 'ENOENT' }, 'nothing published for public');
    const int = run(w, 'internal');
    assert.equal(int.status, 0, int.stdout);
    const ri = JSON.parse(await readFile(join(w.out, 'pack-report.json'), 'utf8'));
    assert.deepEqual(ri.restricted_included, ['bld.a', 'veg.c']);
    assert.ok((await stat(join(w.out, 'INTERNAL-ONLY.txt'))).isFile());
  }));

test('K5 unknown / missing licence metadata fails closed', () =>
  withWorld({ 'bld.a': {}, 'prop.b': { license: { spdx: 'CC-BY-SA-4.0', third_party: [] } }, 'veg.c': { license: null }, 'veg.d': {} }, async (w) => {
    const p = run(w, 'internal');
    assert.equal(p.status, 1);
    const r = JSON.parse(await readFile(w.last, 'utf8'));
    assert.deepEqual(r.rejected.map((x) => x.id), ['prop.b', 'veg.c']);
    assert.match(r.rejected[1].problems.join(), /no recipe .* fails closed/);
  }));

test('K6 invalid asset rejected by the validator gate (failed, missing, stale policy, changed bytes)', () =>
  withWorld({
    'bld.a': { validation: { status: 'fail', errors: 3 } },
    'prop.b': { validation: null },
    'veg.c': { validation: { validator: { policy: 'old', gltf_validator: PINNED_VALIDATOR_VERSION } } },
    'veg.d': { validation: { lods: [{ lod: 0, sha256: 'deadbeef' }] } },
  }, async (w) => {
    const p = run(w, 'internal');
    assert.equal(p.status, 1);
    const r = JSON.parse(await readFile(w.last, 'utf8'));
    const why = Object.fromEntries(r.rejected.map((x) => [x.id, x.problems.join()]));
    assert.match(why['bld.a'], /validation status "fail"/);
    assert.match(why['prop.b'], /no validation\.json/);
    assert.match(why['veg.c'], /not from the unified validator/);
    assert.match(why['veg.d'], /differs from the validated LOD0/);
  }));

test('K7 reproducible: same inputs give byte-identical packages; stale files from an earlier run are removed', () =>
  withWorld({ 'bld.a': {}, 'prop.b': {}, 'veg.c': {}, 'veg.d': { license: FAB, generator: 'fab_import' } }, async (w) => {
    assert.equal(run(w, 'internal').status, 0);
    const snap = async () => {
      const out = {};
      for (const f of (await readdir(w.out)).sort()) out[f] = sha(await readFile(join(w.out, f)));
      return out;
    };
    const a = await snap();
    await writeFile(join(w.out, 'stale.glb'), 'old');
    assert.equal(run(w, 'internal').status, 0);
    assert.deepEqual(await snap(), a);
    // switching to public drops the internal-only Fab GLB and the internal marker
    assert.equal(run(w, 'public').status, 0);
    const pub = await snap();
    assert.equal(pub['veg.d.glb'], undefined);
    assert.equal(pub['INTERNAL-ONLY.txt'], undefined);
  }));

test('K8 source gate: a GLB that lives under third_party/ is rejected', async () => {
  const w = await world({ 'bld.a': {}, 'prop.b': {}, 'veg.c': {}, 'veg.d': {} });
  try {
    const tp = join(w.root, 'third_party', 'fab');
    await mkdir(tp, { recursive: true });
    const { cpSync } = await import('node:fs');
    cpSync(join(w.work, 'veg.c'), join(tp, 'veg.c'), { recursive: true });
    await rm(join(w.work, 'veg.c'), { recursive: true });
    const p = spawnSync(process.execPath, [PACK, '--target', 'internal', '--assets', w.assets, '--out', w.out, '--recipes', join(w.root, 'assets'), tp, w.work], { encoding: 'utf8' });
    const r = JSON.parse(await readFile(w.last, 'utf8'));
    assert.match(r.rejected.find((x) => x.id === 'veg.c').problems.join(), /source gate/);
    assert.equal(p.status, 0, 'veg.c is optional');
  } finally {
    await rm(w.root, { recursive: true, force: true });
  }
});

test('K9 usage errors: --target required, game refused, exit 2', () => {
  assert.throws(() => parseArgs(['dir']), /--target is required/);
  assert.throws(() => parseArgs(['--target', 'game', 'dir']), /not a game build/);
  assert.throws(() => parseArgs(['--target', 'internal']), /at least one asset dir/);
  assert.equal(spawnSync(process.execPath, [PACK, 'x'], { encoding: 'utf8' }).status, 2);
  assert.deepEqual(validatorProblems(null, Buffer.from('x'), 'x').length, 1);
});

test('K10 demo-assets.json lists exactly the ids used in src/kits.ts, each once', async () => {
  const kits = await readFile(join(APP, 'src', 'kits.ts'), 'utf8');
  const used = [...new Set([...kits.matchAll(/'((?:bld|veg|prop)\.[a-z0-9_.]+)'/g)].map((m) => m[1]))].sort();
  const list = JSON.parse(await readFile(join(APP, 'demo-assets.json'), 'utf8'));
  const all = [...list.required, ...list.optional];
  assert.equal(new Set(all).size, all.length, 'an id is listed twice');
  assert.deepEqual([...all].sort(), used);
  for (const id of list.required) assert.match(id, /^(bld|prop)\./, `${id}: only buildings and street props are required`);
});

test('K11 public/models is git-ignored (packed GLBs can never be committed by accident)', () => {
  for (const f of ['public/models/x.glb', 'public/models/pack-report.json', 'dist/models/x.glb']) {
    const p = spawnSync('git', ['check-ignore', '-q', f], { cwd: APP, encoding: 'utf8' });
    assert.equal(p.status, 0, `${f} is not ignored ${p.stderr}`);
  }
});

test('K12 the licence policy is the one shared module tools/lib/license-policy.mjs (no second copy of the rules)', async () => {
  const mine = await readFile(join(APP, '..', '..', 'tools', 'lib', 'license-policy.mjs'));
  // pack.mjs must import that module, not carry its own matrix
  const src = await readFile(PACK, 'utf8');
  assert.match(src, /from '\.\.\/\.\.\/\.\.\/tools\/lib\/license-policy\.mjs'/);
  assert.doesNotMatch(src, /LicenseRef-Fab-Standard|MATRIX/);
  // After consolidation there is exactly one copy in the repository (tools/lib/license-policy.mjs),
  // so the old cross-branch byte comparison against the PR #11 branch is no longer needed. It can
  // still be run against any ref on demand: LICENSE_POLICY_REF=<ref> node --test ...
  const ref = process.env.LICENSE_POLICY_REF;
  if (!ref) return;
  const g = spawnSync('git', ['show', `${ref}:tools/lib/license-policy.mjs`], { cwd: APP, encoding: 'buffer' });
  assert.equal(g.status, 0, `cannot read ${ref}:tools/lib/license-policy.mjs (${g.stderr})`);
  assert.equal(sha(mine), sha(g.stdout), `tools/lib/license-policy.mjs differs from ${ref}: copy it, do not edit it here`);
});

test('K13 pack.sh stops before the Vite build when required assets are missing, naming all of them', async () => {
  const w = await world({ 'bld.a': { absent: true }, 'prop.b': { absent: true }, 'veg.c': {}, 'veg.d': {} });
  try {
    // copy the app's tools into a sandbox so pack.sh's relative paths work, with a fake npm on PATH
    const app = join(w.root, 'apps', 'district-demo');
    await mkdir(join(app, 'tools'), { recursive: true });
    for (const f of ['pack.sh', 'pack.mjs']) await writeFile(join(app, 'tools', f), await readFile(join(APP, 'tools', f)));
    await writeFile(join(app, 'demo-assets.json'), await readFile(w.assets));
    // pack.mjs imports ../../../tools/lib/license-policy.mjs relative to its own folder
    await mkdir(join(w.root, 'tools', 'lib'), { recursive: true });
    await writeFile(join(w.root, 'tools', 'lib', 'license-policy.mjs'), await readFile(join(APP, '..', '..', 'tools', 'lib', 'license-policy.mjs')));
    const bin = join(w.root, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'npm'), '#!/bin/sh\necho "$@" >> "$NPM_LOG"\n', { mode: 0o755 });
    const log = join(w.root, 'npm.log');
    const p = spawnSync('bash', [join(app, 'tools', 'pack.sh'), '--target', 'internal', w.work], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, NPM_LOG: log } });
    assert.equal(p.status, 1, p.stdout + p.stderr);
    assert.match(p.stdout, /2 required asset\(s\) missing or rejected: bld\.a, prop\.b/);
    await assert.rejects(stat(log), { code: 'ENOENT' }, 'npm (vite build) must not run');
  } finally {
    await rm(w.root, { recursive: true, force: true });
  }
});
