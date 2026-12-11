// Shared fixtures for the Node-stage tests: tiny GLBs built with glTF-Transform in a temporary
// factory root (assets/<id>/asset.json + work/<id>/opt/*.glb). No Blender needed.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRTextureBasisu } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { encodeToKTX2 } from 'ktx2-encoder';

let ktx2Cache = null;
/** A real 16x16 ETC1S KTX2 with mips, encoded once per process. Returns a fresh copy. */
export async function realKtx2() {
  if (!ktx2Cache) {
    const px = new Uint8Array(16 * 16 * 4).fill(200);
    ktx2Cache = await encodeToKTX2(new Uint8Array(1), { isUASTC: false, qualityLevel: 128, generateMipmap: true, imageDecoder: async () => ({ width: 16, height: 16, data: px }) });
  }
  return ktx2Cache.slice();
}

/**
 * Copy of a KTX2 file whose container stays structurally sound (same header, index and byte ranges)
 * but whose Basis payload is overwritten with deterministic junk: part 'levels' = every mip level's
 * image data, 'global' = the supercompression global data (ETC1S codebooks and tables).
 */
export function corruptBasisPayload(ktx2, part = 'levels') {
  const b = ktx2.slice();
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const fill = (off, len, seed) => { for (let j = 0; j < len; j++) b[off + j] = (j * 131 + seed) & 255; };
  if (part === 'global') fill(Number(dv.getBigUint64(64, true)), Number(dv.getBigUint64(72, true)), 3);
  else for (let i = 0; i < Math.max(dv.getUint32(40, true), 1); i++) fill(Number(dv.getBigUint64(80 + i * 24, true)), Number(dv.getBigUint64(88 + i * 24, true)), 7 + i);
  return b;
}

export async function boxGlb({ offset = [0, 0, 0], size = [0.5, 0.8, 0.5], texture = true, image = null, images = null } = {}) {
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
  // images: several textures on one material, each 'ktx2' (a real encoded KTX2) or { mime, bytes }
  const list = images ?? (image ? [image] : texture ? ['ktx2'] : []);
  const slots = ['setBaseColorTexture', 'setNormalTexture', 'setEmissiveTexture', 'setOcclusionTexture'];
  let basisu = false;
  for (const [i, im] of list.entries()) {
    const real = im === 'ktx2';
    const bytes = real ? await realKtx2() : im.bytes;
    const mime = real ? 'image/ktx2' : im.mime;
    basisu ||= mime === 'image/ktx2';
    mat[slots[i]](doc.createTexture(`tex${i}`).setImage(bytes).setMimeType(mime));
  }
  if (basisu) doc.createExtension(KHRTextureBasisu).setRequired(true);
  const prim = doc.createPrimitive().setMaterial(mat)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buf))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buf))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uv)).setBuffer(buf))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buf));
  doc.createScene().addChild(doc.createNode('box').setMesh(doc.createMesh('box').addPrimitive(prim)));
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).writeBinary(doc);
}

export async function fixture(recipePatch = {}, glbOpts = {}) {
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


export async function skinnedGlb({ compress, height = 1.7 }) {
  await MeshoptEncoder.ready;
  const doc = new Document();
  const buf = doc.createBuffer();
  // one quad standing on y=0, centred, bound to a single joint
  const pos = new Float32Array([-0.2, 0, 0, 0.2, 0, 0, 0.2, height, 0, -0.2, height, 0]);
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const prim = doc.createPrimitive().setMaterial(doc.createMaterial('vyr_skin'))
    .setAttribute('POSITION', acc('VEC3', pos))
    .setAttribute('NORMAL', acc('VEC3', new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])))
    .setAttribute('JOINTS_0', acc('VEC4', new Uint8Array(16)))
    .setAttribute('WEIGHTS_0', acc('VEC4', new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])))
    .setIndices(acc('SCALAR', new Uint16Array([0, 1, 2, 0, 2, 3])));
  const joint = doc.createNode('root_bone');
  const ibm = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const skin = doc.createSkin('rig').addJoint(joint).setInverseBindMatrices(acc('MAT4', ibm));
  const node = doc.createNode('body').setMesh(doc.createMesh('body').addPrimitive(prim)).setSkin(skin);
  doc.createScene().addChild(joint).addChild(node);
  if (compress) await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).writeBinary(doc);
}

export async function skinnedFixture({ withSource = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'vyr-custom-root-'));
  const id = 'npc.test.missing';
  await mkdir(join(root, 'assets', id), { recursive: true });
  await writeFile(join(root, 'assets', id, 'asset.json'), JSON.stringify({ id, version: '0.0.1', budget_class: 'character', pivot: 'base_centre', lods: [0],
    source: { type: 'procedural', origin: 'test' }, license: { spdx: 'CC0-1.0', third_party: [] } }));
  await mkdir(join(root, 'work', id, 'opt'), { recursive: true });
  await writeFile(join(root, 'work', id, 'opt', 'npc_test_missing_LOD0.glb'), await skinnedGlb({ compress: true }));
  if (withSource) await writeFile(join(root, 'work', id, 'npc_test_missing_LOD0.glb'), await skinnedGlb({ compress: false }));
  return { root, id };
}


/** Rewrites the JSON chunk of a GLB (rebuilding chunk lengths and padding). */
export function rewriteGlbJson(bytes, edit) {
  const buf = Buffer.from(bytes);
  const jsonLen = buf.readUInt32LE(12);
  const json = edit(JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')));
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const rest = buf.subarray(20 + jsonLen); // BIN chunk (header + data)
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + text.length + rest.length, 8);
  header.writeUInt32LE(text.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  return new Uint8Array(Buffer.concat([header, text, rest]));
}

/** 48 bytes that start like a PNG and then stop: the validator reports IMAGE_UNEXPECTED_EOS. */
export const TRUNCATED_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(40).fill(0)]);
/** JPEG SOI marker followed by junk. */
export const CORRUPT_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0x11)]);
export const GARBAGE = new Uint8Array(64).fill(7);
