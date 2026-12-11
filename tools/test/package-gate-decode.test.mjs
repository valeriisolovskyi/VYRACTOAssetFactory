// Integration note: PR #8/#11 packaging decode-gate tests (originally package-gate.test.mjs on those
// branches), kept alongside PR #9's package-gate.test.mjs and run against the merged tools/package.mjs.
// Packaging release gate (tools/package.mjs): nothing is packaged unless KTX2 payload decoding was
// checked and passed, and the exact bytes being packaged decode again at packaging time.
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateAsset } from '../validate.mjs';
import { GateError, packageAsset, releaseGate } from '../package.mjs';
import { POLICY_ID, PINNED_VALIDATOR_VERSION } from '../lib/validator-policy.mjs';
import { boxGlb, corruptBasisPayload, fixture, realKtx2 } from './fixtures.mjs';

const FILE = 'prop_test_box_LOD0.glb';

/** A validated fixture with the build/optimize records package.mjs reads, plus a temp dist folder. */
async function packagedFixture(glbOpts = {}) {
  const fx = await fixture({ name: 'Test box', category: 'prop', version: '0.0.1' }, glbOpts);
  await writeFile(join(fx.root, 'work', fx.id, 'build.json'), JSON.stringify({ generator: 'test', seed: 1, params: {}, lods: { 0: { triangles: 12 } }, previews: [] }));
  await writeFile(join(fx.root, 'work', fx.id, 'optimize.json'), JSON.stringify({ policy: {}, files: [{ output: `work/${fx.id}/opt/${FILE}`, textures: [] }] }));
  const dist = await mkdtemp(join(tmpdir(), 'vyr-dist-'));
  return { ...fx, dist };
}

async function withPackaged(glbOpts, fn) {
  const fx = await packagedFixture(glbOpts);
  try {
    await fn(fx);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
    await rm(fx.dist, { recursive: true, force: true });
  }
}

test('P1 a validated asset whose KTX2 decodes is packaged, and the catalog records the decode result', () =>
  withPackaged({}, async ({ root, dist, id }) => {
    const v = await validateAsset(id, { root });
    assert.equal(v.status, 'pass');
    const { catalog } = await packageAsset(id, { root, dist });
    assert.deepEqual([catalog.validation.status, catalog.validation.ktx2_decode.status, catalog.validation.ktx2_decode.images], ['pass', 'pass', 1]);
    assert.equal(catalog.art_review.status, 'pending');
  }));

test('P2 decoder failure: a sound container with a corrupted Basis payload fails validation and is not packaged', async () => {
  const bad = corruptBasisPayload(await realKtx2(), 'levels');
  await withPackaged({ image: { mime: 'image/ktx2', bytes: bad } }, async ({ root, dist, id }) => {
    const v = await validateAsset(id, { root });
    assert.equal(v.status, 'fail');
    await assert.rejects(packageAsset(id, { root, dist }), (e) => e instanceof GateError && /validation fail/.test(e.message));
    await assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });
  });
});

test('P3 missing decode validation: a passing record without textures.ktx2_decode is refused', () =>
  withPackaged({}, async ({ root, dist, id }) => {
    await validateAsset(id, { root });
    const p = join(root, 'work', id, 'validation.json');
    const val = JSON.parse(await readFile(p, 'utf8'));
    val.checks = val.checks.filter((c) => c.check !== 'textures.ktx2_decode'); // e.g. a record from the old validator
    await writeFile(p, JSON.stringify(val));
    await assert.rejects(packageAsset(id, { root, dist }), (e) => e instanceof GateError && /LOD0 \(prop_test_box_LOD0\.glb\) has no textures\.ktx2_decode result/.test(e.message));
    await assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });
  }));

test('P4 stale record: the GLB was swapped for one with an undecodable texture after validation; packaging re-decodes and refuses', async () => {
  const bad = corruptBasisPayload(await realKtx2(), 'global');
  await withPackaged({}, async ({ root, dist, id }) => {
    assert.equal((await validateAsset(id, { root })).status, 'pass');
    await writeFile(join(root, 'work', id, 'opt', FILE), await boxGlb({ image: { mime: 'image/ktx2', bytes: bad } }));
    // the integrity gate sees the swap first (sha256 differs from the validated bytes)
    await assert.rejects(packageAsset(id, { root, dist }), (e) => e instanceof GateError && /prop_test_box_LOD0\.glb changed after validation/.test(e.message));
    await assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });
    // and if the record's hash were forged to match, the decode gate on the exact bytes still refuses
    const vpath = join(root, 'work', id, 'validation.json');
    const v = JSON.parse(await readFile(vpath, 'utf8'));
    v.lods[0].sha256 = createHash('sha256').update(await readFile(join(root, 'work', id, 'opt', FILE))).digest('hex');
    await writeFile(vpath, JSON.stringify(v));
    await assert.rejects(packageAsset(id, { root, dist }),
      (e) => e instanceof GateError && /prop_test_box_LOD0\.glb: KTX2 decode failed for images\[0\].*startTranscoding\(\) failed/.test(e.message));
    await assert.rejects(stat(join(dist, 'assets', id)), { code: 'ENOENT' });
  });
});

test('P5 releaseGate names asset, LOD and detail for a failed decode check', () => {
  // integration: the record also carries the PR #9 policy stamp the merged releaseGate requires
  const val = { asset_id: 'prop.x', status: 'pass', errors: 0, validator: { policy: POLICY_ID, gltf_validator: PINNED_VALIDATOR_VERSION }, lods: [{ lod: 1, file: 'x_LOD1.glb' }], checks: [
    { lod: 1, check: 'textures.ktx2_container', status: 'pass', detail: 'ok' },
    { lod: 1, check: 'textures.ktx2_decode', status: 'error', detail: 'images[2] "base": transcodeImage failed at mip 0 layer 0 face 0' }] };
  assert.throws(() => releaseGate('prop.x', val), /prop\.x: LOD1 \(x_LOD1\.glb\) textures\.ktx2_decode error: images\[2\] "base": transcodeImage failed/);
});
