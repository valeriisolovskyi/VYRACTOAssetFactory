// Licence / distribution policy (tools/lib/license-policy.mjs) and its enforcement in tools/package.mjs.
// Allowed and disallowed licence x target combinations; unknown and incomplete metadata fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateLicense, licenseGate, LicenseGateError, attributionText, LICENSES, TARGETS } from '../lib/license-policy.mjs';
import { validateAsset } from '../validate.mjs';
import { packageAsset, parseArgs } from '../package.mjs';
import { fixture } from './fixtures.mjs';

const FAB = { id: '86df4da9', name: 'Ribwort Plantain', url: 'https://www.fab.com/listings/86df4da9', license: 'LicenseRef-Fab-Standard', tier: 'professional' };
const own = { id: 'x.own', generator: 'building', source: { type: 'procedural' }, license: { spdx: 'LicenseRef-VYRACTO-Proprietary', attribution: null, third_party: [] } };
const cc0 = { id: 'x.cc0', source: { type: 'procedural' }, license: { spdx: 'CC0-1.0', third_party: [] } };
const ccby = { id: 'x.ccby', generator: 'fab_import', source: { type: 'fab', origin: 'https://www.fab.com/listings/1' }, license: { spdx: 'CC-BY-4.0', attribution: '"Palm" by Someone (Fab), CC-BY 4.0', third_party: [] } };
const fabModel = { id: 'x.fab', generator: 'fab_import', source: { type: 'fab', redistributable: false }, license: { spdx: 'LicenseRef-Fab-Standard', attribution: null, third_party: [FAB] } };
// our procedural building with a Megascans scan texture baked in (bld.*_ms)
const fabScan = { id: 'x.scan', generator: 'midrise', source: { type: 'procedural+scan' }, license: { spdx: 'LicenseRef-VYRACTO-Proprietary', attribution: null, third_party: [FAB] } };

const decide = (r, t) => evaluateLicense(r, t).decision;

test('L1 matrix: own / CC0 / CC-BY allowed everywhere', () => {
  for (const r of [own, cc0, ccby]) for (const t of Object.keys(TARGETS)) assert.equal(decide(r, t), 'allow', `${r.id} ${t}`);
});

test('L2 Fab Standard: internal allow, game blocked (open question), public reject; also via a baked scan texture', () => {
  for (const r of [fabModel, fabScan]) {
    assert.equal(decide(r, 'internal'), 'allow');
    assert.equal(decide(r, 'game'), 'blocked');
    assert.match(evaluateLicense(r, 'game').reasons.join(), /pending a decision/);
    assert.equal(decide(r, 'public'), 'reject');
    assert.equal(evaluateLicense(r, 'internal').restricted, true);
  }
});

test('L3 unknown licences fail closed for every target (never treated as permissive)', () => {
  const variants = [
    { ...cc0, license: { spdx: 'CC-BY-SA-4.0', third_party: [] } },
    { ...cc0, license: { spdx: 'GPL-3.0-only', third_party: [] } },
    { ...cc0, license: { spdx: 'cc0', third_party: [] } },
    { ...cc0, license: { spdx: '', third_party: [] } },
    { ...cc0, license: { third_party: [] } },
    { ...cc0, license: null },
    { ...cc0, license: undefined },
    { ...own, license: { ...own.license, third_party: [{ ...FAB, license: 'LicenseRef-UE-Only' }] } },
    { ...own, license: { ...own.license, third_party: [{ ...FAB, license: undefined }] } },
  ];
  for (const r of variants) for (const t of Object.keys(TARGETS)) assert.equal(decide(r, t), 'reject', `${JSON.stringify(r.license)} ${t}`);
});

test('L4 incomplete: third-party sources without a declared third-party licence are rejected', () => {
  const lying = [
    { ...own, generator: 'fab_import' },
    { ...own, source: { type: 'procedural+scan' } },
    { ...own, source: { type: 'procedural', redistributable: false } },
    { ...own, texture_params: { lime_render: { scan: 'stucco_wall_x' } } },
  ];
  for (const r of lying) for (const t of Object.keys(TARGETS)) assert.equal(decide(r, t), 'reject', `${JSON.stringify(r)} ${t}`);
  // third-party entry without url (source identity lost)
  assert.equal(decide({ ...fabScan, license: { ...fabScan.license, third_party: [{ ...FAB, url: '' }] } }, 'internal'), 'reject');
});

test('L5 CC-BY needs recorded attribution, which is carried in the decision', () => {
  assert.equal(decide({ ...ccby, license: { ...ccby.license, attribution: null } }, 'internal'), 'reject');
  assert.equal(decide({ ...ccby, license: { ...ccby.license, attribution: '  ' } }, 'game'), 'reject');
  assert.deepEqual(evaluateLicense(ccby, 'public').attribution, [ccby.license.attribution]);
  // CC-BY third-party component inside our own recipe: needs its own (or the recipe's) attribution
  const mixed = { ...own, license: { ...own.license, third_party: [{ id: 'm', url: 'https://x', license: 'CC-BY-4.0' }] } };
  assert.equal(decide(mixed, 'game'), 'reject');
  const credited = { ...own, license: { ...own.license, third_party: [{ id: 'm', url: 'https://x', license: 'CC-BY-4.0', attribution: 'm by A, CC BY 4.0' }] } };
  assert.equal(decide(credited, 'public'), 'allow');
  assert.deepEqual(evaluateLicense(credited, 'public').attribution, ['m by A, CC BY 4.0']);
});

test('L6 redistributable:false blocks public even for a CC-BY source', () => {
  assert.equal(decide({ ...ccby, source: { ...ccby.source, redistributable: false } }, 'public'), 'reject');
  assert.equal(decide({ ...ccby, source: { ...ccby.source, redistributable: false } }, 'game'), 'allow');
});

test('L7 unknown target and the throwing gate', () => {
  assert.equal(decide(cc0, 'release'), 'reject');
  assert.throws(() => licenseGate(fabModel, 'public'), LicenseGateError);
  assert.doesNotThrow(() => licenseGate(fabModel, 'internal'));
  assert.ok(Object.keys(LICENSES).every((k) => typeof k === 'string'));
});

test('L8 attribution text lists CC-BY credits and Fab notices', () => {
  const t = attributionText([evaluateLicense(ccby, 'internal'), evaluateLicense(fabScan, 'internal')]);
  assert.match(t, /"Palm" by Someone/);
  assert.match(t, /x\.scan.*fab\.com\/listings\/86df4da9/);
});

test('L9 every recipe in assets/ has complete, known licence metadata (internal target)', async () => {
  const ids = await readdir(new URL('../../assets/', import.meta.url));
  const bad = [];
  for (const id of ids) {
    const r = JSON.parse(await readFile(new URL(`../../assets/${id}/asset.json`, import.meta.url), 'utf8'));
    const d = evaluateLicense({ ...r, id }, 'internal');
    if (!d.allowed) bad.push(`${id}: ${d.reasons.join('; ')}`);
    // nothing built from a Fab source may ever be public
    if (d.restricted) assert.equal(evaluateLicense({ ...r, id }, 'public').allowed, false, id);
  }
  assert.deepEqual(bad, []);
});

// ---- package.mjs enforcement on a real validated fixture ------------------------------------------
async function packaged(recipePatch, fn) {
  const fx = await fixture({ name: 'Test box', category: 'prop', ...recipePatch });
  await writeFile(join(fx.root, 'work', fx.id, 'build.json'), JSON.stringify({ generator: 'test', seed: 1, params: {}, lods: { 0: { triangles: 12 } }, previews: [] }));
  await writeFile(join(fx.root, 'work', fx.id, 'optimize.json'), JSON.stringify({ policy: {}, files: [{ output: `work/${fx.id}/opt/prop_test_box_LOD0.glb`, textures: [] }] }));
  const dist = await mkdtemp(join(tmpdir(), 'vyr-dist-'));
  try {
    assert.equal((await validateAsset(fx.id, { root: fx.root })).status, 'pass');
    await fn({ ...fx, dist });
  } finally {
    await rm(fx.root, { recursive: true, force: true });
    await rm(dist, { recursive: true, force: true });
  }
}

test('L10 package.mjs refuses a Fab Standard asset for game and public, writes nothing', () =>
  packaged({ generator: 'fab_import', source: { type: 'fab', origin: FAB.url, redistributable: false }, license: { spdx: 'LicenseRef-Fab-Standard', third_party: [FAB] } }, async ({ root, dist, id }) => {
    for (const target of ['game', 'public']) {
      await assert.rejects(packageAsset(id, { root, dist, target }), (e) => e instanceof LicenseGateError && /Not packaged/.test(e.message));
      await assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });
    }
    const { catalog } = await packageAsset(id, { root, dist, target: 'internal' });
    assert.deepEqual([catalog.license_policy.target, catalog.license_policy.restricted], ['internal', true]);
  }));

test('L11 package.mjs refuses unknown licence; CC-BY attribution reaches the catalog', async () => {
  await packaged({ source: { type: 'procedural', origin: 'test' }, license: { spdx: 'CC-BY-NC-4.0', third_party: [] } }, async ({ root, dist, id }) => {
    for (const target of Object.keys(TARGETS)) await assert.rejects(packageAsset(id, { root, dist, target }), LicenseGateError);
  });
  await packaged({ source: { type: 'fab', origin: 'https://www.fab.com/listings/1' }, license: { spdx: 'CC-BY-4.0', attribution: '"Box" by A (Fab), CC-BY 4.0', third_party: [] } }, async ({ root, dist, id }) => {
    const { catalog } = await packageAsset(id, { root, dist, target: 'public' });
    assert.deepEqual(catalog.license_policy.attribution, ['"Box" by A (Fab), CC-BY 4.0']);
    assert.equal(catalog.attribution, '"Box" by A (Fab), CC-BY 4.0');
  });
});

test('L12 CLI target parsing: default game, unknown target refused', () => {
  assert.deepEqual(parseArgs(['a', 'b']), { ids: ['a', 'b'], target: 'game' });
  assert.deepEqual(parseArgs(['--target', 'internal', 'a']), { ids: ['a'], target: 'internal' });
  assert.throws(() => parseArgs(['--target=release', 'a']));
});
