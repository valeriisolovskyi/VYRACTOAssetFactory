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
// A CC-BY Fab import declares its source explicitly in license.third_party (PR #16 audit: the top-level
// spdx alone is not a declaration; L13 checks that the undeclared shape is rejected).
const ccby = { id: 'x.ccby', generator: 'fab_import', source: { type: 'fab', origin: 'https://www.fab.com/listings/1' }, license: { spdx: 'CC-BY-4.0', attribution: '"Palm" by Someone (Fab), CC-BY 4.0', third_party: [{ id: '1', name: 'Palm', url: 'https://www.fab.com/listings/1', license: 'CC-BY-4.0' }] } };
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
  await packaged({ source: { type: 'fab', origin: 'https://www.fab.com/listings/1' }, license: { spdx: 'CC-BY-4.0', attribution: '"Box" by A (Fab), CC-BY 4.0', third_party: [{ id: '1', name: 'Box', url: 'https://www.fab.com/listings/1', license: 'CC-BY-4.0' }] } }, async ({ root, dist, id }) => {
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

// ---- Explicit third-party declarations (consolidation audit, PR #16) ------------------------------
// A recipe's own license.spdx is the recipe's licence. It is NOT a declaration of the third-party
// sources the recipe is built from: those must be listed in license.third_party, each with a
// third-party licence class (permissive / attribution / restricted), a url and an id or name.
// Before this fix, a top-level CC0 / CC-BY / Fab spdx counted as such a declaration, so a Fab or scan
// source with no license.third_party entry could be packaged (CC0/CC-BY: even for public).
const TP_SIGNALS = {
  'generator fab_import': { generator: 'fab_import', source: { type: 'procedural', origin: 'test' } },
  'source.type fab': { source: { type: 'fab', origin: 'https://www.fab.com/listings/1' } },
  'source.type scan': { source: { type: 'procedural+scan', origin: 'test' } },
  'texture_params scan': { source: { type: 'procedural', origin: 'test' }, texture_params: { lime_render: { scan: 'stucco_wall_x' } } },
  'params.source_dir': { source: { type: 'procedural', origin: 'test' }, params: { source_dir: 'fab/x' } },
  'source.redistributable false': { source: { type: 'procedural', origin: 'test', redistributable: false } },
};
const TOP = {
  'CC0-1.0': { spdx: 'CC0-1.0' },
  'CC-BY-4.0': { spdx: 'CC-BY-4.0', attribution: '"X" by A, CC BY 4.0' },
  'LicenseRef-Fab-Standard': { spdx: 'LicenseRef-Fab-Standard' },
  'LicenseRef-VYRACTO-Proprietary': { spdx: 'LicenseRef-VYRACTO-Proprietary' },
};

test('L13 third-party source without license.third_party (absent or empty) fails closed for every target, whatever the top-level spdx', () => {
  for (const [sig, patch] of Object.entries(TP_SIGNALS)) for (const [spdx, top] of Object.entries(TOP)) for (const tp of [undefined, []]) {
    const r = { id: 'x.tp', ...patch, license: { ...top, ...(tp ? { third_party: tp } : {}) } };
    for (const t of Object.keys(TARGETS)) {
      const d = evaluateLicense(r, t);
      assert.equal(d.decision, 'reject', `${sig} / ${spdx} / third_party=${JSON.stringify(tp)} / ${t}`);
      assert.match(d.reasons.join(), /declares no third-party licence/, `${sig} / ${spdx} / ${t}`);
    }
  }
});

test('L14 a third-party entry must carry a third-party licence: VYRACTO-Proprietary, unknown or malformed entries are not a declaration', () => {
  const base = { id: 'x.tp', generator: 'fab_import', source: { type: 'fab', origin: FAB.url }, license: { spdx: 'LicenseRef-VYRACTO-Proprietary' } };
  const entries = [
    { ...FAB, license: 'LicenseRef-VYRACTO-Proprietary' },
    { ...FAB, license: 'CC-BY-SA-4.0' },
    { ...FAB, license: undefined },
    { ...FAB, license: 42 },
    null,
    'LicenseRef-Fab-Standard',
    {},
  ];
  for (const e of entries) for (const t of Object.keys(TARGETS)) assert.equal(evaluateLicense({ ...base, license: { ...base.license, third_party: [e] } }, t).decision, 'reject', `${JSON.stringify(e)} ${t}`);
  // third_party present but not a list
  for (const tp of [null, {}, 'x', FAB]) for (const t of Object.keys(TARGETS)) assert.equal(evaluateLicense({ ...base, license: { ...base.license, third_party: tp } }, t).decision, 'reject', `${JSON.stringify(tp)} ${t}`);
  // a non-third-party recipe may still list nothing, or list a proper third-party component
  assert.equal(decide({ ...own, license: { ...own.license, third_party: [{ id: 'm', url: 'https://x', license: 'LicenseRef-VYRACTO-Proprietary' }] } }, 'internal'), 'reject');
});

test('L15 complete declarations keep the policy matrix: Fab internal allow / game blocked / public reject; CC0 and credited CC-BY allowed', () => {
  for (const [sig, patch] of Object.entries(TP_SIGNALS)) {
    const fab = { id: 'x.fab', ...patch, license: { spdx: 'LicenseRef-VYRACTO-Proprietary', third_party: [FAB] } };
    assert.deepEqual(['internal', 'game', 'public'].map((t) => decide(fab, t)), ['allow', 'blocked', 'reject'], sig);
    const cc0src = { id: 'x.cc0', ...patch, license: { spdx: 'CC0-1.0', third_party: [{ id: 'c', url: 'https://x', license: 'CC0-1.0' }] } };
    const exp = patch.source?.redistributable === false ? ['allow', 'allow', 'reject'] : ['allow', 'allow', 'allow'];
    assert.deepEqual(['internal', 'game', 'public'].map((t) => decide(cc0src, t)), exp, sig);
  }
  // own procedural recipe without third-party sources: unchanged
  for (const t of Object.keys(TARGETS)) { assert.equal(decide(own, t), 'allow'); assert.equal(decide({ ...own, license: { ...own.license, third_party: [] } }, t), 'allow'); }
});

test('L16 several third-party components with mixed classes: the most restrictive decides, each needs its own fields', () => {
  const cc0c = { id: 'c', url: 'https://c', license: 'CC0-1.0' };
  const ccbyc = { id: 'b', url: 'https://b', license: 'CC-BY-4.0', attribution: 'b by B, CC BY 4.0' };
  const r = (tp) => ({ id: 'x.mix', generator: 'fab_import', source: { type: 'fab', origin: FAB.url }, license: { spdx: 'LicenseRef-VYRACTO-Proprietary', third_party: tp } });
  assert.deepEqual(['internal', 'game', 'public'].map((t) => decide(r([cc0c, ccbyc]), t)), ['allow', 'allow', 'allow']);
  assert.deepEqual(evaluateLicense(r([cc0c, ccbyc]), 'public').attribution, ['b by B, CC BY 4.0']);
  assert.deepEqual(['internal', 'game', 'public'].map((t) => decide(r([cc0c, ccbyc, FAB]), t)), ['allow', 'blocked', 'reject']);
  // one bad component poisons the whole recipe
  for (const bad of [{ ...ccbyc, attribution: undefined }, { ...cc0c, url: '' }, { ...cc0c, id: undefined }, { ...FAB, license: 'LicenseRef-UE-Only' }, { ...cc0c, license: 'LicenseRef-VYRACTO-Proprietary' }]) {
    for (const t of Object.keys(TARGETS)) assert.equal(decide(r([cc0c, FAB, bad]), t), 'reject', `${JSON.stringify(bad)} ${t}`);
  }
});

test('L17 public path: package.mjs refuses an undeclared Fab/scan source for every target and writes nothing', async () => {
  const cases = [
    { generator: 'fab_import', source: { type: 'fab', origin: FAB.url }, license: { spdx: 'CC0-1.0' } },
    { source: { type: 'fab', origin: FAB.url }, license: { spdx: 'CC-BY-4.0', attribution: '"Box" by A (Fab), CC-BY 4.0', third_party: [] } },
    { source: { type: 'procedural', origin: 'test' }, texture_params: { lime_render: { scan: 'stucco_wall_x' } }, license: { spdx: 'LicenseRef-Fab-Standard', third_party: [] } },
  ];
  for (const patch of cases) await packaged(patch, async ({ root, dist, id }) => {
    for (const target of Object.keys(TARGETS)) {
      await assert.rejects(packageAsset(id, { root, dist, target }), (e) => e instanceof LicenseGateError && /declares no third-party licence/.test(e.message), `${JSON.stringify(patch.license)} ${target}`);
      await assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });
    }
  });
  // the same source with a complete declaration packages per the matrix
  await packaged({ generator: 'fab_import', source: { type: 'fab', origin: FAB.url }, license: { spdx: 'LicenseRef-Fab-Standard', third_party: [FAB] } }, async ({ root, dist, id }) => {
    await assert.rejects(packageAsset(id, { root, dist, target: 'public' }), LicenseGateError);
    await assert.rejects(packageAsset(id, { root, dist, target: 'game' }), LicenseGateError);
    assert.equal((await packageAsset(id, { root, dist, target: 'internal' })).catalog.license_policy.decision, 'allow');
  });
});
