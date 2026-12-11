// End-to-end regressions through the public validateAsset() on GLBs built in a temporary factory root
// (no Blender). Covers the KTX2 policy as wired into the validator and every false-PASS path found in
// the consolidation review: a missing or unreadable required input must never produce PASS, and a
// malformed file must fail with the asset id and the reason instead of crashing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, unlink, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { validateAsset, main } from '../validate.mjs';
import { boxGlb, corruptBasisPayload, fixture, realKtx2, rewriteGlbJson, TRUNCATED_PNG, CORRUPT_JPEG, GARBAGE } from './fixtures.mjs';

const check = (r, name) => r.checks.find((c) => c.check === name);
const errorsOf = (r) => r.checks.filter((c) => c.status === 'error').map((c) => c.check);
const GLB = (root, id, lod = 0) => join(root, 'work', id, 'opt', `prop_test_box_LOD${lod}.glb`);

async function withFixture(make, fn) {
  const fx = await make();
  try { await fn(fx); } finally { await rm(fx.root, { recursive: true, force: true }); }
}
const failsWith = (r, name, re) => {
  assert.equal(r.status, 'fail', `expected FAIL; failing checks: ${errorsOf(r).join(', ')}`);
  const c = check(r, name);
  assert.ok(c, `check ${name} missing; have ${r.checks.map((x) => x.check).join(', ')}`);
  assert.equal(c.status, 'error', `${name}: ${c.detail}`);
  if (re) assert.match(c.detail, re);
};

// ------------------------------------------------------------------ KTX2 via validateAsset

test('valid KTX2 prop passes; validator notices excused and recorded; art review untouched', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'pass', errorsOf(r).join(', '));
    assert.match(check(r, 'gltf_validator.errors').detail, /^0 errors, 0 warnings, 3 infos, 0 hints; 2 KTX2 compatibility notice\(s\) excused/);
    assert.equal(check(r, 'textures.ktx2_decode').status, 'pass');
    assert.equal(check(r, 'gltf_validator.version').status, 'pass');
    assert.equal(r.validator.policy, 'ktx2-compat-notices/v1');
    assert.equal('art_review' in r, false);
    assert.match(r.note, /not|separate human review/);
  }));

for (const [name, image, re] of [
  ['corrupt Basis payload', async () => ({ mime: 'image/ktx2', bytes: corruptBasisPayload(await realKtx2(), 'levels') }), /transcodeImage failed/],
  ['truncated KTX2', async () => ({ mime: 'image/ktx2', bytes: (await realKtx2()).slice(0, 60) }), /truncated header/],
  ['bad KTX2 identifier', async () => { const k = await realKtx2(); k[11] = 0; return { mime: 'image/ktx2', bytes: k }; }, /identifier/],
  ['image/ktx2 over garbage', async () => ({ mime: 'image/ktx2', bytes: GARBAGE }), /identifier/],
  ['KTX2 bytes declared image/png', async () => ({ mime: 'image/png', bytes: await realKtx2() }), null],
  ['corrupt PNG', async () => ({ mime: 'image/png', bytes: TRUNCATED_PNG }), null],
  ['corrupt JPEG', async () => ({ mime: 'image/jpeg', bytes: CORRUPT_JPEG }), null],
]) {
  test(`${name}: image diagnostics stay visible and the asset fails`, async () => {
    const img = await image();
    await withFixture(() => fixture({}, { image: img }), async ({ root, id }) => {
      const r = await validateAsset(id, { root });
      failsWith(r, 'images.validator_diagnostics', /\/images\/0/);
      assert.match(check(r, 'gltf_validator.errors').detail, /0 KTX2 compatibility notice\(s\) excused/);
      if (img.mime === 'image/ktx2') assert.equal(check(r, 'textures.ktx2_decode').status, 'error');
      else assert.equal(check(r, 'textures.ktx2_only').status, 'error');
      if (re) assert.match(check(r, 'textures.ktx2_decode').detail, re);
    });
  });
}

test('several images, only the KTX2 one excused; the others fail the asset', () =>
  withFixture(() => fixture({}, { images: ['ktx2', { mime: 'image/png', bytes: GARBAGE }, 'ktx2', { mime: 'image/png', bytes: TRUNCATED_PNG }] }), async ({ root, id }) => {
    const r = await validateAsset(id, { root });
    const d = check(r, 'images.validator_diagnostics').detail;
    assert.match(d, /IMAGE_UNRECOGNIZED_FORMAT \/images\/1/);
    assert.match(d, /IMAGE_UNEXPECTED_EOS \/images\/3/);
    assert.doesNotMatch(d, /\/images\/0|\/images\/2/);
    assert.match(check(r, 'gltf_validator.errors').detail, /^1 errors.*4 KTX2 compatibility notice\(s\) excused.*IMAGE_UNEXPECTED_EOS \/images\/3/);
    assert.equal(r.status, 'fail');
  }));

test('a real validator error fails the asset next to excused KTX2 notices', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await writeFile(GLB(root, id), rewriteGlbJson(await readFile(GLB(root, id)), (j) => { j.scenes[0].nodes = [0, 7]; return j; }));
    const r = await validateAsset(id, { root });
    failsWith(r, 'gltf_validator.errors', /^1 errors.*2 KTX2 compatibility notice\(s\) excused.*UNRESOLVED_REFERENCE/);
  }));

// ------------------------------------------------------------------ missing / invalid inputs

test('missing recipe fails with the asset id and path', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await unlink(join(root, 'assets', id, 'asset.json'));
    const r = await validateAsset(id, { root });
    failsWith(r, 'files.recipe', new RegExp(`${id.replace(/\./g, '\\.')}: cannot read .*asset\\.json: ENOENT`));
  }));

test('recipe that is not JSON fails, not crashes', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await writeFile(join(root, 'assets', id, 'asset.json'), '{ not json');
    failsWith(await validateAsset(id, { root }), 'files.recipe', /cannot read/);
  }));

for (const [name, patch, re] of [
  ['id mismatch', { id: 'prop.other' }, /does not match folder/],
  ['lods missing', { lods: undefined }, /lods must be a non-empty array/],
  ['lods empty', { lods: [] }, /lods must be a non-empty array/],
  ['lods without 0', { lods: [1] }, /must include LOD 0/],
  ['lods duplicates', { lods: [0, 0] }, /duplicates/],
  ['lods not integers', { lods: [0, '1'] }, /non-negative integers/],
  ['version missing', { version: '' }, /version missing/],
]) {
  test(`invalid recipe (${name}) fails recipe.schema`, () =>
    withFixture(() => fixture(patch), async ({ root, id }) => failsWith(await validateAsset(id, { root }), 'recipe.schema', re)));
}

for (const budget_class of ['no_such_class', '__proto__', 'constructor', undefined]) {
  test(`unknown budget class ${budget_class} fails`, () =>
    withFixture(() => fixture({ budget_class }), async ({ root, id }) => failsWith(await validateAsset(id, { root }), 'budget_class.known')));
}

test('empty opt/ folder (no GLBs) fails', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await unlink(GLB(root, id));
    const r = await validateAsset(id, { root });
    failsWith(r, 'files.optimised_glb', /no \.glb/);
    failsWith(r, 'lod.present', /validated LOD none/);
  }));

test('missing opt/ folder fails', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await rm(join(root, 'work', id, 'opt'), { recursive: true });
    failsWith(await validateAsset(id, { root }), 'files.optimised_glb', /ENOENT/);
  }));

test('a LOD listed in the recipe but missing on disk fails (count alone is not enough)', () =>
  withFixture(() => fixture({ lods: [0, 1] }), async ({ root, id }) => {
    failsWith(await validateAsset(id, { root }), 'lod.present', /validated LOD 0; recipe lists 0, 1/);
    // same count, wrong set: LOD0 + LOD2 on disk, recipe lists 0, 1
    await writeFile(GLB(root, id, 2), await boxGlb({ size: [0.5, 0.8, 0.5] }));
    failsWith(await validateAsset(id, { root }), 'lod.present', /validated LOD 0, 2; recipe lists 0, 1/);
  }));

test('a GLB without _LOD<n> in its name, or two files for one LOD, fails', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await writeFile(join(root, 'work', id, 'opt', 'stray.glb'), await readFile(GLB(root, id)));
    await writeFile(join(root, 'work', id, 'opt', 'prop_test_box_copy_LOD0.glb'), await readFile(GLB(root, id)));
    const r = await validateAsset(id, { root });
    failsWith(r, 'files.lod_names', /stray\.glb/);
    failsWith(r, 'files.lod_unique', /LOD 0/);
  }));

test('a LOD with no triangle budget defined fails instead of passing unchecked', () =>
  withFixture(() => fixture({ lods: [0, 7] }), async ({ root, id }) => {
    await rename(GLB(root, id), GLB(root, id, 7));
    await writeFile(GLB(root, id, 0), await boxGlb({ size: [0.5, 0.8, 0.5] }));
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'fail');
    const c = r.checks.find((x) => x.check === 'budget.triangles' && x.lod === 7);
    assert.equal(c.status, 'error');
    assert.match(c.detail, /none defined for LOD7/);
  }));

// ------------------------------------------------------------------ malformed files

for (const [name, mutate, check_, re] of [
  ['empty file', () => new Uint8Array(0), 'files.glb_container', /too short/],
  ['not a GLB', () => GARBAGE, 'files.glb_container', /bad magic/],
  ['wrong GLB version', (b) => { const c = b.slice(); new DataView(c.buffer).setUint32(4, 1, true); return c; }, 'files.glb_container', /version 1/],
  ['header length mismatch', (b) => b.slice(0, b.length - 4), 'files.glb_container', /does not match file size/],
  ['chunk runs past end', (b) => { const c = b.slice(); new DataView(c.buffer).setUint32(12, 1 << 20, true); return c; }, 'files.glb_container', /runs past the end/],
  ['JSON chunk not JSON', (b) => { const c = b.slice(); c[20] = 0x7b; c[21] = 0x7b; return c; }, 'files.glb_container', /does not parse/],
]) {
  test(`malformed GLB (${name}) fails with the asset id, no crash`, () =>
    withFixture(() => fixture(), async ({ root, id }) => {
      await writeFile(GLB(root, id), mutate(new Uint8Array(await readFile(GLB(root, id)))));
      const r = await validateAsset(id, { root });
      failsWith(r, check_, re);
      assert.match(check(r, check_).detail, /prop\.test\.box prop_test_box_LOD0\.glb/);
      failsWith(r, 'lod.present');
    }));
}

test('missing POSITION attribute fails cleanly', () =>
  withFixture(() => fixture({}, { texture: false }), async ({ root, id }) => {
    await writeFile(GLB(root, id), rewriteGlbJson(await readFile(GLB(root, id)), (j) => { delete j.meshes[0].primitives[0].attributes.POSITION; return j; }));
    const r = await validateAsset(id, { root });
    failsWith(r, 'geometry.position.box', /prop\.test\.box .*primitive without POSITION/);
    failsWith(r, 'lod.present');
  }));

test('no scene / no meshes fails', () =>
  withFixture(() => fixture({}, { texture: false }), async ({ root, id }) => {
    await writeFile(GLB(root, id), rewriteGlbJson(await readFile(GLB(root, id)), (j) => { delete j.scenes; delete j.scene; delete j.nodes; delete j.meshes; return j; }));
    const r = await validateAsset(id, { root });
    failsWith(r, 'structure.scene', /no scene/);
    failsWith(r, 'structure.meshes', /no mesh primitives/);
    failsWith(r, 'lod.present');
  }));

test('image whose bufferView runs past the BIN chunk fails images.payload', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await writeFile(GLB(root, id), rewriteGlbJson(await readFile(GLB(root, id)), (j) => { const bv = j.bufferViews[j.images[0].bufferView]; bv.byteLength += 1 << 16; return j; }));
    const r = await validateAsset(id, { root });
    failsWith(r, 'images.payload', /runs past the BIN chunk/);
    failsWith(r, 'textures.ktx2_decode', /not decoded/);
  }));

test('KTX2 header with zero / NPOT / oversize dimensions fails', async () => {
  for (const [w, h, re] of [[0, 16, /pixelWidth is 0/], [16, 0, /pixelHeight is 0/]]) {
    const k = await realKtx2();
    const dv = new DataView(k.buffer, k.byteOffset, k.byteLength);
    dv.setUint32(20, w, true); dv.setUint32(24, h, true);
    await withFixture(() => fixture({}, { image: { mime: 'image/ktx2', bytes: k } }), async ({ root, id }) => {
      failsWith(await validateAsset(id, { root }), 'textures.ktx2_container', re);
    });
  }
  const k = await realKtx2(); // header says 32x32 but the payload decodes as 16x16 (or not at all)
  const dv = new DataView(k.buffer, k.byteOffset, k.byteLength);
  dv.setUint32(20, 32, true); dv.setUint32(24, 32, true);
  await withFixture(() => fixture({}, { image: { mime: 'image/ktx2', bytes: k } }), async ({ root, id }) => {
    failsWith(await validateAsset(id, { root }), 'textures.ktx2_decode');
  });
});

test('geometry without Meshopt compression fails', () =>
  withFixture(() => fixture(), async ({ root, id }) => {
    await writeFile(GLB(root, id), rewriteGlbJson(await readFile(GLB(root, id)), (j) => {
      j.extensionsUsed = j.extensionsUsed.filter((e) => e !== 'EXT_meshopt_compression');
      j.extensionsRequired = (j.extensionsRequired ?? []).filter((e) => e !== 'EXT_meshopt_compression');
      for (const bv of j.bufferViews) delete bv.extensions;
      return j;
    }));
    const r = await validateAsset(id, { root });
    failsWith(r, 'runtime.meshopt', /absent/);
  }));

test('unsupported runtime extension fails', () =>
  withFixture(() => fixture({}, { texture: false }), async ({ root, id }) => {
    await writeFile(GLB(root, id), rewriteGlbJson(await readFile(GLB(root, id)), (j) => { j.extensionsUsed.push('KHR_materials_volume'); j.materials[0].extensions = { KHR_materials_volume: { thicknessFactor: 1 } }; return j; }));
    failsWith(await validateAsset(id, { root }), 'runtime.extensions', /unsupported: KHR_materials_volume/);
  }));

test('file over the class size budget fails', () =>
  withFixture(() => fixture({ budget_class: 'street_prop' }), async ({ root, id }) => {
    const budgets = JSON.parse(await readFile(new URL('../budgets.json', import.meta.url), 'utf8'));
    const glb = new Uint8Array(await readFile(GLB(root, id)));
    // pad the BIN chunk past the budget; the GLB stays well-formed
    const pad = budgets.classes.street_prop.max_bytes;
    const out = rewriteGlbJson(glb, (j) => j);
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const jsonLen = dv.getUint32(12, true), binOff = 20 + jsonLen, binLen = dv.getUint32(binOff, true);
    const big = new Uint8Array(out.length + pad);
    big.set(out);
    const bdv = new DataView(big.buffer);
    bdv.setUint32(8, big.length, true); bdv.setUint32(binOff, binLen + pad, true);
    await writeFile(GLB(root, id), big);
    failsWith(await validateAsset(id, { root }), 'budget.file_size');
  }));

for (const [name, patch, check_] of [
  ['no licence', { license: {} }, 'license.recorded'],
  ['placeholder licence', { license: { spdx: 'NOASSERTION', third_party: [] } }, 'license.recorded'],
  ['no source', { source: undefined }, 'source.recorded'],
  ['incomplete third-party entry', { license: { spdx: 'CC0-1.0', third_party: [{ id: 'x', license: 'CC0-1.0' }] } }, 'license.third_party.x'],
  ['third_party not a list', { license: { spdx: 'CC0-1.0', third_party: 'x' } }, 'license.third_party.list'],
]) {
  test(`provenance: ${name} fails`, () => withFixture(() => fixture(patch), async ({ root, id }) => failsWith(await validateAsset(id, { root }), check_)));
}

test('LOD1 with more triangles than LOD0 fails lod.fewer_triangles', () =>
  withFixture(() => fixture({ lods: [0, 1] }), async ({ root, id }) => {
    await writeFile(GLB(root, id, 1), await readFile(GLB(root, id)));
    failsWith(await validateAsset(id, { root }), 'lod.fewer_triangles');
  }));

// ------------------------------------------------------------------ CLI

test('CLI: no asset ids is a usage error (exit 2), never a pass', async () => {
  const lines = [];
  const code = await main([], { log: (s) => lines.push(s), error: (s) => lines.push(s) });
  assert.equal(code, 2);
  assert.match(lines.join('\n'), /nothing validated, not a pass/);
});

test('CLI: an unknown asset id exits 1 and names the asset', async () => {
  const lines = [];
  const code = await main(['prop.does_not_exist'], { log: (s) => lines.push(s), error: (s) => lines.push(s) });
  assert.equal(code, 1);
  assert.match(lines.join('\n'), /prop\.does_not_exist: FAIL/);
  await rm(new URL('../../work/prop.does_not_exist', import.meta.url), { recursive: true, force: true });
});
