// Unit tests for the Node stage. No Blender needed: fixtures are built with glTF-Transform in a
// temporary factory root (assets/<id>/asset.json + work/<id>/opt/*.glb).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAsset } from '../validate.mjs';
import { fixture } from './fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUDGETS = JSON.parse(await readFile(join(ROOT, 'tools', 'budgets.json'), 'utf8'));

const failed = (r, check) => r.checks.filter((c) => c.check === check && c.status === 'error');

test('a valid Meshopt + KTX2 prop passes', async () => {
  const { root, id } = await fixture();
  const r = await validateAsset(id, { root });
  assert.equal(r.status, 'pass', JSON.stringify(r.checks.filter((c) => c.status !== 'pass')));
  assert.equal(r.lods[0].triangles, 12);
  await rm(root, { recursive: true });
});

test('KTX2 MIME notices from the validator are not counted as warnings or errors', async () => {
  const { root, id } = await fixture();
  const r = await validateAsset(id, { root });
  const v = r.checks.find((c) => c.check === 'gltf_validator.errors');
  assert.match(v.detail, /^0 errors, 0 warnings/);
  assert.equal(r.checks.some((c) => c.check === 'gltf_validator.warnings'), false);
  await rm(root, { recursive: true });
});

test('an off-centre pivot fails', async () => {
  const { root, id } = await fixture({}, { offset: [1.5, 0, 0] });
  const r = await validateAsset(id, { root });
  assert.equal(r.status, 'fail');
  assert.equal(failed(r, 'pivot.centred_xz').length, 1);
  await rm(root, { recursive: true });
});

test('a model below ground fails the base check', async () => {
  const { root, id } = await fixture({}, { offset: [0, -0.3, 0] });
  const r = await validateAsset(id, { root });
  assert.equal(failed(r, 'pivot.base_at_y0').length, 1);
  await rm(root, { recursive: true });
});

test('missing licence metadata fails', async () => {
  const { root, id } = await fixture({ license: {} });
  const r = await validateAsset(id, { root });
  assert.equal(failed(r, 'license.recorded').length, 1);
  await rm(root, { recursive: true });
});

test("a prop without textures still passes (textures are optional)", async () => {
  const { root, id } = await fixture({}, { texture: false });
  const r = await validateAsset(id, { root });
  assert.equal(r.status, 'pass'); // no texture at all is allowed
  await rm(root, { recursive: true });
});

test('every recipe in assets/ is complete and uses a known budget class', async () => {
  const ids = (await readdir(join(ROOT, 'assets'))).filter((d) => !d.startsWith('.'));
  assert.ok(ids.length > 0);
  for (const id of ids) {
    const r = JSON.parse(await readFile(join(ROOT, 'assets', id, 'asset.json'), 'utf8'));
    for (const k of ['id', 'name', 'category', 'version', 'generator', 'seed', 'lods', 'budget_class', 'pivot', 'source', 'license']) {
      assert.ok(r[k] !== undefined, `${id}: missing ${k}`);
    }
    assert.equal(r.id, id, `${id}: id does not match its folder`);
    assert.ok(BUDGETS.classes[r.budget_class], `${id}: unknown budget class ${r.budget_class}`);
    assert.ok(r.license.spdx, `${id}: no licence`);
  }
});

