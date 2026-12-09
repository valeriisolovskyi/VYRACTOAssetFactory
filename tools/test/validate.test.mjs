// Unit tests for the Node stage. No Blender needed: fixtures are built with glTF-Transform in a
// temporary factory root (assets/<id>/asset.json + work/<id>/opt/*.glb).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { encodeToKTX2 } from 'ktx2-encoder';
import { validateAsset } from '../validate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BUDGETS = JSON.parse(await readFile(join(ROOT, 'tools', 'budgets.json'), 'utf8'));

async function boxGlb({ offset = [0, 0, 0], size = [0.5, 0.8, 0.5], texture = true } = {}) {
  await MeshoptEncoder.ready;
  const doc = new Document();
  const buf = doc.createBuffer();
  const [sx, sy, sz] = size, [ox, oy, oz] = offset;
  const pos = [], nor = [], uv = [], idx = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [-1, 0, 0], [0, 1, 0]], [[0, 0, -1], [1, 0, 0], [0, 1, 0]]];
  for (const [n, u, v] of faces) {
    const base = pos.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 1, 2].map((k) => (n[k] + u[k] * a + v[k] * b) * 0.5);
      pos.push(p[0] * sx + ox, (p[1] + 0.5) * sy + oy, p[2] * sz + oz);
      nor.push(...n);
      uv.push((a + 1) / 2, (b + 1) / 2);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const mat = doc.createMaterial('vyr_test').setRoughnessFactor(0.8);
  if (texture) {
    const px = new Uint8Array(16 * 16 * 4).fill(200);
    const ktx = await encodeToKTX2(new Uint8Array(1), { isUASTC: false, qualityLevel: 128, generateMipmap: true, imageDecoder: async () => ({ width: 16, height: 16, data: px }) });
    mat.setBaseColorTexture(doc.createTexture('base').setImage(ktx).setMimeType('image/ktx2'));
    doc.createExtension((await import('@gltf-transform/extensions')).KHRTextureBasisu).setRequired(true);
  }
  const prim = doc.createPrimitive().setMaterial(mat)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buf))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buf))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buf))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buf));
  doc.createScene().addChild(doc.createNode('box').setMesh(doc.createMesh('box').addPrimitive(prim)));
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).writeBinary(doc);
}

async function fixture(recipePatch = {}, glbOpts = {}) {
  const root = await mkdtemp(join(tmpdir(), 'vyr-factory-'));
  const id = 'prop.test.box';
  const recipe = { id, version: '0.0.1', budget_class: 'street_prop', pivot: 'base_centre', lods: [0],
    source: { type: 'procedural', origin: 'test' }, license: { spdx: 'CC0-1.0', third_party: [] }, ...recipePatch };
  await mkdir(join(root, 'assets', id), { recursive: true });
  await writeFile(join(root, 'assets', id, 'asset.json'), JSON.stringify(recipe));
  await mkdir(join(root, 'work', id, 'opt'), { recursive: true });
  await writeFile(join(root, 'work', id, 'opt', 'prop_test_box_LOD0.glb'), await boxGlb(glbOpts));
  return { root, id };
}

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
