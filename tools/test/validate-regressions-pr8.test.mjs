// Integration note: PR #8/#11 end-to-end regressions (originally validate-regressions.test.mjs on
// those branches), kept alongside PR #9's file of the same name and run against the merged validator.
// Regression tests for the PR #8 review findings on tools/validate.mjs, written against the public
// validateAsset() only, so they can be run unchanged against the old implementation (they fail there):
//   A. KTX2 diagnostics: only the installed validator's known compatibility notices for a sound KTX2
//      image may be excused; every other image diagnostic must still count and fail the asset.
//   B. validateAsset(id, { root }): every file is read from and written under the supplied root, and a
//      missing input is an explicit failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import validator from 'gltf-validator';
import { validateAsset } from '../validate.mjs';
import { corruptBasisPayload, fixture, realKtx2, skinnedFixture, skinnedGlb } from './fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const check = (r, name) => r.checks.find((c) => c.check === name);
const errorsOf = (r) => r.checks.filter((c) => c.status === 'error').map((c) => c.check);
const validatorDetail = (r) => r.checks.filter((c) => c.check.startsWith('gltf_validator.')).map((c) => c.detail).join(' | ');

/** Runs fn with a fixture root and always removes the root, also when an assertion throws. */
async function withFixture(make, fn) {
  const fx = await make();
  try {
    await fn(fx);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- A. KTX2 diagnostics

test('A1 valid KTX2 image: passes, no image diagnostics left, counts are clean', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'pass', errorsOf(r).join(', '));
    assert.match(check(r, 'gltf_validator.errors').detail, /^0 errors, 0 warnings/);
    assert.equal(check(r, 'gltf_validator.warnings'), undefined);
    assert.equal(check(r, 'images.validator_diagnostics').status, 'pass');
    assert.equal(check(r, 'textures.ktx2_container').status, 'pass');
    assert.equal(check(r, 'textures.ktx2_decode').status, 'pass');
    assert.match(check(r, 'textures.ktx2_decode').detail, /images\[0\].*ETC1S 16x16, 5 level/);
  }));

test('A2 expected legacy-validator KTX2 notices: exactly these are emitted for a sound KTX2 and excused', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    const glb = await readFile(join(root, 'work', id, 'opt', 'prop_test_box_LOD0.glb'));
    const raw = (await validator.validateBytes(new Uint8Array(glb), { maxIssues: 0 })).issues.messages;
    const img = raw.filter((m) => m.pointer?.startsWith('/images/') && m.severity <= 1).map((m) => `${m.code}@${m.pointer}#${m.severity}`).sort();
    // pinned to gltf-validator 2.0.0-dev.3.10; if this changes, revisit isKtx2Notice()
    assert.deepEqual(img, ['IMAGE_UNRECOGNIZED_FORMAT@/images/0#1', 'VALUE_NOT_IN_LIST@/images/0/mimeType#1']);
    // the allow-list compares whole messages, so pin them exactly as this validator emits them
    assert.equal(raw.find((m) => m.code === 'VALUE_NOT_IN_LIST').message, "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png').");
    assert.equal(raw.find((m) => m.code === 'IMAGE_UNRECOGNIZED_FORMAT').message, 'Image format not recognized.');
    const r = await validateAsset(id, { root });
    assert.doesNotMatch(validatorDetail(r), /IMAGE_UNRECOGNIZED_FORMAT|VALUE_NOT_IN_LIST/);
  }));

test('A3 malformed KTX2 payload (valid magic, mip level outside the file): diagnostic kept, asset fails', async () => {
  const bad = await realKtx2();
  const dv = new DataView(bad.buffer, bad.byteOffset, bad.byteLength);
  dv.setBigUint64(88, BigInt(bad.byteLength * 4), true); // level 0 byteLength runs past the end
  await withFixture(() => fixture({}, { image: { mime: 'image/ktx2', bytes: bad } }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.equal(check(r, 'images.validator_diagnostics').status, 'error');
    assert.match(check(r, 'images.validator_diagnostics').detail, /IMAGE_UNRECOGNIZED_FORMAT \/images\/0/);
    assert.match(validatorDetail(r), /IMAGE_UNRECOGNIZED_FORMAT/);
    assert.match(check(r, 'textures.ktx2_pow2_max').detail, /mip level 0 out of range/);
  });
});

test('A3b truncated KTX2 (header only): diagnostic kept, asset fails', async () => {
  const cut = (await realKtx2()).slice(0, 60);
  await withFixture(() => fixture({}, { image: { mime: 'image/ktx2', bytes: cut } }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.equal(check(r, 'images.validator_diagnostics').status, 'error');
  });
});

test('A4 unsupported/invalid image format (image/ktx2 declared over non-KTX2 bytes): kept, fails', () =>
  withFixture(() => fixture({}, { image: { mime: 'image/ktx2', bytes: new Uint8Array(64).fill(7) } }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.match(check(r, 'images.validator_diagnostics').detail, /IMAGE_UNRECOGNIZED_FORMAT \/images\/0/);
    assert.match(check(r, 'textures.ktx2_pow2_max').detail, /bytes are not KTX2|missing or incomplete KTX2 identifier/); // PR #9 wording
  }));

test('A5 unrelated IMAGE_UNRECOGNIZED_FORMAT (PNG-declared image with unreadable bytes): kept, fails', () =>
  withFixture(() => fixture({}, { image: { mime: 'image/png', bytes: new Uint8Array(64).fill(7) } }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.equal(check(r, 'images.validator_diagnostics').status, 'error');
    assert.match(check(r, 'gltf_validator.warnings').detail, /IMAGE_UNRECOGNIZED_FORMAT/);
    assert.match(check(r, 'gltf_validator.errors').detail, /^0 errors, 1 warnings/); // recounted, not dropped
  }));

test('A5b unrelated image error (truncated PNG, IMAGE_UNEXPECTED_EOS): kept as an error', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(40).fill(0)]);
  await withFixture(() => fixture({}, { image: { mime: 'image/png', bytes: png } }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.match(check(r, 'gltf_validator.errors').detail, /^1 errors.*IMAGE_UNEXPECTED_EOS \/images\/0/);
  });
});

test('A6 several diagnostics in one report: only the sound KTX2 image is excused, the rest are counted', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(40).fill(0)]);
  const images = ['ktx2', { mime: 'image/png', bytes: new Uint8Array(64).fill(7) }, 'ktx2', { mime: 'image/png', bytes: png }];
  await withFixture(() => fixture({}, { images }), async ({ root, id }) => {
    const glb = await readFile(join(root, 'work', id, 'opt', 'prop_test_box_LOD0.glb'));
    const raw = (await validator.validateBytes(new Uint8Array(glb), { maxIssues: 0 })).issues.messages;
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    const readable = check(r, 'images.validator_diagnostics').detail;
    // images 1 (garbage PNG) and 3 (truncated PNG) stay; 0 and 2 (sound KTX2) are excused
    assert.match(readable, /IMAGE_UNRECOGNIZED_FORMAT \/images\/1/);
    assert.match(readable, /IMAGE_UNEXPECTED_EOS \/images\/3/);
    assert.doesNotMatch(readable, /\/images\/0|\/images\/2/);
    // recount: raw warnings minus exactly the 4 excused notices (2 per KTX2 image); errors untouched
    const rawErr = raw.filter((m) => m.severity === 0).length, rawWarn = raw.filter((m) => m.severity === 1).length;
    assert.match(check(r, 'gltf_validator.errors').detail, new RegExp(`^${rawErr} errors, ${rawWarn - 4} warnings`));
  });
});


test('A7 structurally valid KTX2 container with a corrupted Basis payload: not excused, decode check fails, asset fails', async () => {
  for (const part of ['levels', 'global']) {
    const bad = corruptBasisPayload(await realKtx2(), part);
    await withFixture(() => fixture({}, { image: { mime: 'image/ktx2', bytes: bad } }), async ({ root, id }) => {
      const r = await validateAsset(id, { root });
      assert.equal(r.status, 'fail', part);
      assert.equal(check(r, 'textures.ktx2_container').status, 'pass', `${part}: container is sound`);
      assert.equal(check(r, 'textures.ktx2_decode').status, 'error', part);
      assert.match(check(r, 'textures.ktx2_decode').detail, /^images\[0\]( "[^"]*")?: (transcodeImage|startTranscoding)/);
      // the validator's IMAGE_UNRECOGNIZED_FORMAT is no longer excused for this image
      assert.match(check(r, 'images.validator_diagnostics').detail, /IMAGE_UNRECOGNIZED_FORMAT \/images\/0 \(severity 1\)/);
    });
  }
});

test('A8 a corrupted payload in one of several images is reported with its image index', async () => {
  const images = ['ktx2', { mime: 'image/ktx2', bytes: corruptBasisPayload(await realKtx2(), 'levels') }, 'ktx2'];
  await withFixture(() => fixture({}, { images }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    const d = check(r, 'textures.ktx2_decode').detail;
    assert.match(d, /^images\[1\]/);
    assert.doesNotMatch(d, /images\[0\]|images\[2\]/);
    assert.doesNotMatch(check(r, 'images.validator_diagnostics').detail, /\/images\/0 |\/images\/2 /);
  });
});

// ---------------------------------------------------------------- B. custom root

test('B1 custom root: skinned asset that exists only under the temp root validates from the temp source GLB', () =>
  withFixture(() => skinnedFixture({ withSource: true }), async ({ root, id }) => {
    assert.notEqual(root, ROOT);
    await assert.rejects(stat(join(ROOT, 'assets', id)), { code: 'ENOENT' });
    await assert.rejects(stat(join(ROOT, 'work', id)), { code: 'ENOENT' });
    // make the temp source distinguishable from the optimised file: 1.7 m tall in bind pose
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'pass', errorsOf(r).join(', '));
    assert.deepEqual(r.lods[0].size_m.map((v) => +v.toFixed(2)), [0.4, 1.7, 0]); // measured on the temp source
    assert.equal(check(r, 'files.bind_pose_source'), undefined);
    const written = JSON.parse(await readFile(join(root, 'work', id, 'validation.json'), 'utf8'));
    assert.equal(written.asset_id, id);
    await assert.rejects(stat(join(ROOT, 'work', id)), { code: 'ENOENT' }); // nothing leaked into the repo
  }));

test('B1b the source GLB really is read from the temp root (a different source changes the result)', () =>
  withFixture(() => skinnedFixture({ withSource: true }), async ({ root, id }) => {
    // replace the temp source with a taller one; only a read of this exact file can see 2.4 m
    await writeFile(join(root, 'work', id, 'npc_test_missing_LOD0.glb'), await skinnedGlb({ compress: false, height: 2.4 }));
    const r = await validateAsset(id, { root });
    assert.equal(+r.lods[0].size_m[1].toFixed(2), 2.4);
  }));

test('B2 missing source GLB under a custom root: explicit failure naming the temp path, no fallback', () =>
  withFixture(() => skinnedFixture({ withSource: false }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    const c = check(r, 'files.bind_pose_source');
    assert.equal(c?.status, 'error');
    assert.ok(c.detail.includes(join(root, 'work', id, 'npc_test_missing_LOD0.glb')), c.detail);
    assert.ok(c.detail.includes('ENOENT'), c.detail);
  }));

test('B3 plain prop under a custom root: report written there, repository untouched', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await assert.rejects(stat(join(ROOT, 'assets', id)), { code: 'ENOENT' });
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'pass');
    assert.ok((await stat(join(root, 'work', id, 'validation.json'))).isFile());
    await assert.rejects(stat(join(ROOT, 'work', id)), { code: 'ENOENT' });
  }));

test('B4 missing optimised GLBs: explicit failure', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await rm(join(root, 'work', id, 'opt'), { recursive: true });
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.equal(check(r, 'files.optimised_glb').status, 'error');
  }));

test('B5 missing recipe: explicit failure, not a crash', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await rm(join(root, 'assets', id), { recursive: true });
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    assert.equal(check(r, 'files.recipe').status, 'error');
  }));

test('B6 default root unchanged: omitting root validates a real repository asset when it is built', async (t) => {
  const id = 'prop.d02.bollard_a';
  try {
    await stat(join(ROOT, 'work', id, 'opt'));
  } catch {
    t.skip('work/ not built in this checkout (git-ignored); run the factory first');
    return;
  }
  const r = await validateAsset(id);
  assert.equal(r.asset_id, id);
  assert.equal(check(r, 'files.recipe').status, 'pass');
});
