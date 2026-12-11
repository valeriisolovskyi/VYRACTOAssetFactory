// Release integrity (tools/package.mjs integrityGate) and atomic publication (publishRelease).
// Every case exercises the failure: tampered bytes, missing / malformed hashes, malformed or escaping
// LOD paths, mismatched LOD entries, and failures in the middle of a multi-asset release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateAsset } from '../validate.mjs';
import { GateError, integrityGate, packageAsset, publishRelease } from '../package.mjs';
import { boxGlb, fixture } from './fixtures.mjs';

const BASE = 'prop.test.box';
const FILE = 'prop_test_box_LOD0.glb';
const sha = (b) => createHash('sha256').update(b).digest('hex');

/** A factory root with validated assets `ids` (copies of the box fixture) and a temp dist parent. */
async function factory(ids = [BASE]) {
  const fx = await fixture({ name: 'Test box', category: 'prop' });
  for (const id of ids) {
    if (id !== BASE) {
      await cp(join(fx.root, 'work', BASE), join(fx.root, 'work', id), { recursive: true });
      await cp(join(fx.root, 'assets', BASE), join(fx.root, 'assets', id), { recursive: true });
      const r = JSON.parse(await readFile(join(fx.root, 'assets', id, 'asset.json'), 'utf8'));
      await writeFile(join(fx.root, 'assets', id, 'asset.json'), JSON.stringify({ ...r, id }));
    }
    await writeFile(join(fx.root, 'work', id, 'build.json'), JSON.stringify({ generator: 'test', seed: 1, params: {}, lods: { 0: { triangles: 12 } }, previews: [] }));
    await writeFile(join(fx.root, 'work', id, 'optimize.json'), JSON.stringify({ policy: {}, files: [{ output: `work/${id}/opt/${FILE}`, textures: [] }] }));
    assert.equal((await validateAsset(id, { root: fx.root })).status, 'pass', id);
  }
  if (!ids.includes(BASE)) await rm(join(fx.root, 'work', BASE), { recursive: true });
  const out = await mkdtemp(join(tmpdir(), 'vyr-rel-'));
  return { root: fx.root, out, dist: join(out, 'runtime') };
}

async function withFactory(ids, fn) {
  const f = await factory(ids);
  try {
    await fn(f);
  } finally {
    await rm(f.root, { recursive: true, force: true });
    await rm(f.out, { recursive: true, force: true });
  }
}

const valPath = (root, id = BASE) => join(root, 'work', id, 'validation.json');
async function editRecord(root, fn, id = BASE) {
  const v = JSON.parse(await readFile(valPath(root, id), 'utf8'));
  fn(v);
  await writeFile(valPath(root, id), JSON.stringify(v));
}
const refused = (re) => (e) => e instanceof GateError && re.test(e.message);
const noOutput = async (dist, id = BASE) => assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });

/** sha256 of every file under dir (relative path -> hash), for byte-for-byte comparisons. */
async function tree(dir) {
  const out = {};
  const walk = async (d, rel) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(d, e.name), `${rel}${e.name}/`);
      else out[`${rel}${e.name}`] = sha(await readFile(join(d, e.name)));
    }
  };
  await walk(dir, '');
  return out;
}

test('R1 a GLB modified after validation is refused and nothing is written', () =>
  withFactory([BASE], async ({ root, dist }) => {
    await writeFile(join(root, 'work', BASE, 'opt', FILE), await boxGlb({ size: [0.6, 0.8, 0.5] }));
    await assert.rejects(packageAsset(BASE, { root, dist }), refused(/changed after validation/));
    await noOutput(dist);
  }));

test('R2 missing and malformed hashes are refused', () =>
  withFactory([BASE], async ({ root, dist }) => {
    await editRecord(root, (v) => delete v.lods[0].sha256);
    await assert.rejects(packageAsset(BASE, { root, dist }), refused(/no sha256 recorded/));
    for (const bad of ['', 'abc', 'G'.repeat(64), 'A'.repeat(64), 42, null]) {
      await editRecord(root, (v) => (v.lods[0].sha256 = bad));
      await assert.rejects(packageAsset(BASE, { root, dist }), refused(/sha256/), JSON.stringify(bad));
    }
    await noOutput(dist);
  }));

test('R3 malformed LOD file names and paths escaping work/<id>/opt are refused', () =>
  withFactory([BASE], async ({ root, dist }) => {
    for (const file of ['../prop_test_box_LOD0.glb', 'sub/prop_test_box_LOD0.glb', '/etc/prop_test_box_LOD0.glb', '..\\x_LOD0.glb', 'prop_test_box.glb', 'x_LOD00.glb', '', null]) {
      await editRecord(root, (v) => (v.lods[0].file = file));
      await assert.rejects(packageAsset(BASE, { root, dist }), refused(/is not a plain \*_LOD<n>\.glb name/), JSON.stringify(file));
    }
    await noOutput(dist);
  }));

test('R4 a LOD file that is a symlink out of work/<id>/opt is refused, even with a matching hash', () =>
  withFactory([BASE], async ({ root, dist }) => {
    const outside = join(root, 'elsewhere.glb');
    const opt = join(root, 'work', BASE, 'opt');
    await cp(join(opt, FILE), outside);
    await rm(join(opt, FILE));
    await symlink(outside, join(opt, FILE));
    await assert.rejects(packageAsset(BASE, { root, dist }), refused(/resolves outside work\/prop\.test\.box\/opt/));
    await noOutput(dist);
  }));

test('R5 mismatched LOD entries are refused (lod number vs file, duplicates, recipe LOD set)', () =>
  withFactory([BASE], async ({ root, dist }) => {
    await editRecord(root, (v) => (v.lods[0].lod = 1));
    await assert.rejects(packageAsset(BASE, { root, dist }), refused(/LOD1|lod 1 does not match file/));
    // the integrity gate itself (independent of the KTX2 release gate)
    const work = join(root, 'work', BASE);
    const good = JSON.parse(await readFile(valPath(root), 'utf8'));
    const h = good.lods[0].sha256;
    await assert.rejects(integrityGate(BASE, { lods: [0] }, { lods: [{ lod: 1, file: FILE, sha256: h }] }, work), refused(/lod 1 does not match file prop_test_box_LOD0\.glb/));
    await assert.rejects(integrityGate(BASE, { lods: [0] }, { lods: [{ lod: '0', file: FILE, sha256: h }] }, work), refused(/does not match file/));
    await assert.rejects(integrityGate(BASE, { lods: [0] }, { lods: 'x' }, work), refused(/lists no LODs/));
    assert.equal((await integrityGate(BASE, { lods: [0] }, { lods: [{ lod: 0, file: FILE, sha256: h }] }, work)).size, 1);
    await editRecord(root, (v) => { v.lods[0].lod = 0; v.lods.push({ ...v.lods[0] }); });
    await assert.rejects(packageAsset(BASE, { root, dist }), refused(/LOD 0 listed twice/));
    await editRecord(root, (v) => (v.lods = v.lods.slice(0, 1)));
    const r = JSON.parse(await readFile(join(root, 'assets', BASE, 'asset.json'), 'utf8'));
    await writeFile(join(root, 'assets', BASE, 'asset.json'), JSON.stringify({ ...r, lods: [0, 1] }));
    await assert.rejects(packageAsset(BASE, { root, dist }), refused(/covers LOD 0 but the recipe lists LOD 0, 1/));
    await editRecord(root, (v) => (v.lods = []));
    await assert.rejects(packageAsset(BASE, { root, dist }), (e) => e instanceof GateError);
    await noOutput(dist);
  }));

test('R6 atomic: a bad asset in a multi-asset release leaves the previous release unchanged, no staging left', () =>
  withFactory(['prop.test.a', 'prop.test.b', 'prop.test.c'], async ({ root, dist, out }) => {
    await publishRelease(['prop.test.a'], { root, dist });
    const before = await tree(dist);
    assert.ok(before['catalog.json'] && before['manifest.json'] && before['ATTRIBUTION.md']);
    await writeFile(join(root, 'work', 'prop.test.c', 'opt', FILE), await boxGlb({ size: [0.7, 0.8, 0.5] }));   // tamper c
    await assert.rejects(publishRelease(['prop.test.b', 'prop.test.c'], { root, dist }), refused(/prop\.test\.c: .*changed after validation/));
    assert.deepEqual(await tree(dist), before, 'previous release must be byte-identical');
    assert.deepEqual((await readdir(out)).sort(), ['runtime'], 'no staging or old folders left behind');
  }));

test('R7 failure injection right before the swap: release unchanged, staging removed', () =>
  withFactory(['prop.test.a', 'prop.test.b'], async ({ root, dist, out }) => {
    await publishRelease(['prop.test.a'], { root, dist });
    const before = await tree(dist);
    let staged = null;
    await assert.rejects(publishRelease(['prop.test.b'], { root, dist, hooks: { beforeSwap: async (s) => { staged = await tree(s); throw new Error('injected'); } } }), /injected/);
    assert.ok(staged['catalog.json'] && Object.keys(staged).some((k) => k.startsWith('assets/prop.test.b/')), 'b was fully staged');
    assert.deepEqual(await tree(dist), before);
    assert.deepEqual(await readdir(out), ['runtime']);
  }));

test('R8 first release failing leaves no dist at all; success publishes everything with no orphans', () =>
  withFactory(['prop.test.a', 'prop.test.b'], async ({ root, dist, out }) => {
    await editRecord(root, (v) => delete v.lods[0].sha256, 'prop.test.b');
    await assert.rejects(publishRelease(['prop.test.a', 'prop.test.b'], { root, dist }), GateError);
    assert.deepEqual(await readdir(out), []);
    assert.equal((await validateAsset('prop.test.b', { root })).status, 'pass');
    await publishRelease(['prop.test.a', 'prop.test.b'], { root, dist });
    const cat = JSON.parse(await readFile(join(dist, 'catalog.json'), 'utf8'));
    assert.deepEqual(cat.assets.map((a) => a.id), ['prop.test.a', 'prop.test.b']);
    assert.deepEqual((await readdir(join(dist, 'assets'))).sort(), ['prop.test.a', 'prop.test.b']);
    const man = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8'));
    for (const m of man.assets) assert.ok((await stat(join(dist, m.url))).isFile(), m.url);
  }));

test('R9 licence gate still applies inside a release: Fab Standard for target game aborts the whole release', () =>
  withFactory(['prop.test.a', 'prop.test.b'], async ({ root, dist, out }) => {
    const p = join(root, 'assets', 'prop.test.b', 'asset.json');
    const r = JSON.parse(await readFile(p, 'utf8'));
    await writeFile(p, JSON.stringify({ ...r, license: { spdx: 'LicenseRef-Fab-Standard', third_party: [{ id: 'l', url: 'https://www.fab.com/listings/l', license: 'LicenseRef-Fab-Standard' }] } }));
    await assert.rejects(publishRelease(['prop.test.a', 'prop.test.b'], { root, dist, target: 'game' }), /licence policy blocked/);
    assert.deepEqual(await readdir(out), []);
  }));

// ---- previous-release recovery: only a genuinely missing catalog/manifest starts an empty release ----
async function damaged(fn, expect) {
  await withFactory(['prop.test.a', 'prop.test.b'], async ({ root, dist, out }) => {
    await publishRelease(['prop.test.a'], { root, dist });
    await fn(dist);
    const before = await tree(dist).catch(() => null);
    await assert.rejects(publishRelease(['prop.test.b'], { root, dist }), (e) => e instanceof GateError && expect.test(e.message), String(expect));
    assert.deepEqual(await tree(dist).catch(() => null), before, 'previous release byte-for-byte unchanged');
    assert.deepEqual(await readdir(out), ['runtime'], 'staging cleaned up');
    assert.ok((await stat(join(dist, 'assets', 'prop.test.a'))).isDirectory(), 'existing asset not removed as an orphan');
  });
}

test('R10 malformed catalog.json refuses publication (not treated as empty)', () =>
  damaged((d) => writeFile(join(d, 'catalog.json'), '{"assets": [ {"id": "prop.test.a"'), /catalog .* malformed JSON/));

test('R11 malformed manifest.json refuses publication', () =>
  damaged((d) => writeFile(join(d, 'manifest.json'), 'not json'), /manifest .* malformed JSON/));

test('R12 catalog with the wrong shape refuses publication', () =>
  damaged((d) => writeFile(join(d, 'catalog.json'), JSON.stringify({ assets: 'x' })), /no "assets" list/));

test('R13 catalog missing while manifest and asset folders exist refuses publication', () =>
  damaged((d) => rm(join(d, 'catalog.json')), /manifest\.json but no catalog\.json/));

test('R14 catalog and manifest both missing but asset folders present refuses publication', () =>
  damaged(async (d) => { await rm(join(d, 'catalog.json')); await rm(join(d, 'manifest.json')); }, /asset folders .* but no catalog\.json/));

test('R15 unreadable catalog (I/O error, here EISDIR) refuses publication', () =>
  damaged(async (d) => { await rm(join(d, 'catalog.json')); await mkdir(join(d, 'catalog.json')); }, /cannot read existing catalog .*EISDIR/));

test('R16 genuinely missing catalog and manifest (new release folder) starts an empty release', () =>
  withFactory(['prop.test.a'], async ({ root, dist, out }) => {
    await mkdir(dist, { recursive: true });
    await publishRelease(['prop.test.a'], { root, dist });
    const cat = JSON.parse(await readFile(join(dist, 'catalog.json'), 'utf8'));
    assert.deepEqual(cat.assets.map((a) => a.id), ['prop.test.a']);
    assert.deepEqual(await readdir(out), ['runtime']);
  }));
