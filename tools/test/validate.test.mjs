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

// Regression for the PR #1 review finding: counts must come from the filtered message list.
import { summarizeIssues, isKtx2Notice, glbImageInfo } from '../validate.mjs';

const KTX2_IMG = { mimeType: 'image/ktx2', ktx2Bytes: true };
const PNG_IMG = { mimeType: 'image/png', ktx2Bytes: false };
const ktxMime = (i) => ({ code: 'VALUE_NOT_IN_LIST', message: "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png').", severity: 1, pointer: `/images/${i}/mimeType` });
const unrecognized = (i, severity = 1) => ({ code: 'IMAGE_UNRECOGNIZED_FORMAT', message: 'Image format not recognized.', severity, pointer: `/images/${i}` });

test('summarizeIssues drops the two KTX2 notices only for KTX2 images and recounts all severities', () => {
  const images = [KTX2_IMG, PNG_IMG];
  const raw = {
    numErrors: 1, numWarnings: 4, numInfos: 1, numHints: 0,
    messages: [
      ktxMime(0), unrecognized(0),                           // KTX2 image: both dropped
      unrecognized(1),                                       // PNG image: kept
      { code: 'ACCESSOR_INDEX_OOB', message: 'Index out of bounds.', severity: 0, pointer: '/accessors/0' },
      { code: 'MESH_PRIMITIVE_GENERATED_TANGENT_SPACE', message: 'tangents', severity: 1, pointer: '/meshes/0' },
      { code: 'UNUSED_OBJECT', message: 'unused', severity: 2, pointer: '/images/0' },
    ],
  };
  const s = summarizeIssues(raw, images);
  assert.deepEqual([s.numErrors, s.numWarnings, s.numInfos, s.numHints], [1, 2, 1, 0]);
  assert.deepEqual(s.messages.map((m) => `${m.code} ${m.pointer}`),
    ['IMAGE_UNRECOGNIZED_FORMAT /images/1', 'ACCESSOR_INDEX_OOB /accessors/0', 'MESH_PRIMITIVE_GENERATED_TANGENT_SPACE /meshes/0', 'UNUSED_OBJECT /images/0']);
  assert.equal(raw.messages.length, 6, 'input is not mutated');
});

test('IMAGE_UNRECOGNIZED_FORMAT is not filtered by its code alone', () => {
  // no image context, a PNG, a ktx2 MIME type over non-KTX2 bytes, an out-of-range index
  assert.equal(isKtx2Notice(unrecognized(0), []), false);
  assert.equal(isKtx2Notice(unrecognized(0), [PNG_IMG]), false);
  assert.equal(isKtx2Notice(unrecognized(0), [{ mimeType: 'image/ktx2', ktx2Bytes: false }]), false);
  assert.equal(isKtx2Notice(unrecognized(3), [KTX2_IMG]), false);
  assert.equal(isKtx2Notice(unrecognized(0), [KTX2_IMG]), true);
});

test('VALUE_NOT_IN_LIST is filtered only for the mimeType of a KTX2 image', () => {
  assert.equal(isKtx2Notice(ktxMime(0), [KTX2_IMG]), true);
  assert.equal(isKtx2Notice({ code: 'VALUE_NOT_IN_LIST', message: "Invalid value 'BLEND2'", severity: 0, pointer: '/materials/0/alphaMode' }, [KTX2_IMG]), false);
  assert.equal(isKtx2Notice({ ...ktxMime(0), pointer: '/images/0' }, [KTX2_IMG]), false);
  assert.equal(summarizeIssues({ messages: [{ code: 'VALUE_NOT_IN_LIST', message: "Invalid value 'BLEND2'", severity: 0, pointer: '/materials/0/alphaMode' }] }).numErrors, 1);
});

/** Rewrites the JSON chunk of a GLB (rebuilding chunk lengths and padding). */
function rewriteGlbJson(buf, edit) {
  const jsonLen = buf.readUInt32LE(12);
  const json = edit(JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')));
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  const pad = (4 - (text.length % 4)) % 4;
  text = Buffer.concat([text, Buffer.alloc(pad, 0x20)]);
  const rest = buf.subarray(20 + jsonLen); // BIN chunk (header + data)
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + rest.length, 8);
  header.writeUInt32LE(text.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, text, rest]);
}

test('a real validator error fails the asset even when KTX2 notices are present', async () => {
  const { root, id } = await fixture();
  const glbPath = join(root, 'work', id, 'opt', 'prop_test_box_LOD0.glb');
  // Point the scene at a node that does not exist: the validator reports an error
  // (UNRESOLVED_REFERENCE) next to its KTX2 notices.
  const bad = rewriteGlbJson(Buffer.from(await readFile(glbPath)), (j) => { j.scenes[0].nodes = [0, 7]; return j; });
  await writeFile(glbPath, bad);
  const r = await validateAsset(id, { root });
  assert.equal(r.status, 'fail');
  const v = r.checks.find((c) => c.check === 'gltf_validator.errors');
  assert.equal(v.status, 'error');
  assert.match(v.detail, /^1 errors?, /);
  assert.match(v.detail, /UNRESOLVED_REFERENCE/);
  assert.doesNotMatch(v.detail, /ktx2|IMAGE_UNRECOGNIZED_FORMAT/i);
  await rm(root, { recursive: true });
});

test('glbImageInfo identifies KTX2 images by declared MIME type and file identifier', async () => {
  const { root, id } = await fixture();
  const info = glbImageInfo(await readFile(join(root, 'work', id, 'opt', 'prop_test_box_LOD0.glb')));
  assert.deepEqual(info, [{ mimeType: 'image/ktx2', ktx2Bytes: true }]);
  await rm(root, { recursive: true });
});

test('end to end: a real KTX2 asset reports 0 validator errors and 0 warnings and passes', async () => {
  const { root, id } = await fixture();
  const r = await validateAsset(id, { root });
  const v = r.checks.find((c) => c.check === 'gltf_validator.errors');
  assert.equal(v.status, 'pass');
  assert.match(v.detail, /^0 errors, 0 warnings, \d+ infos/);
  assert.equal(r.status, 'pass');
  await rm(root, { recursive: true });
});

test('end to end: a non-KTX2 image the validator cannot recognise stays visible and counts', async () => {
  const { root, id } = await fixture();
  const glbPath = join(root, 'work', id, 'opt', 'prop_test_box_LOD0.glb');
  // Relabel the image as PNG and overwrite its first bytes: it is now a corrupt PNG.
  const buf = rewriteGlbJson(Buffer.from(await readFile(glbPath)), (j) => { j.images[0].mimeType = 'image/png'; return j; });
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const bv = json.bufferViews[json.images[0].bufferView];
  buf.fill(0x00, 20 + jsonLen + 8 + (bv.byteOffset ?? 0), 20 + jsonLen + 8 + (bv.byteOffset ?? 0) + 16);
  await writeFile(glbPath, buf);
  const r = await validateAsset(id, { root });
  const v = r.checks.find((c) => c.check === 'gltf_validator.errors');
  const w = r.checks.find((c) => c.check === 'gltf_validator.warnings');
  assert.ok(w, 'the unrecognised-image notice is reported');
  assert.match(w.detail, /IMAGE_UNRECOGNIZED_FORMAT/);
  assert.match(v.detail, /^\d+ errors, [1-9]\d* warnings/);
  // ...and the runtime check fails the asset: the texture is not KTX2
  assert.equal(r.status, 'fail');
  assert.equal(r.checks.find((c) => c.check === 'textures.ktx2_pow2_max').status, 'error');
  await rm(root, { recursive: true });
});
