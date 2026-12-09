// node --test tools/build-demo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extraEntry } from './build-demo.mjs';

/** Minimal GLB: one indexed primitive (12 indices), one KTX2 image of 256x128, two clips. */
function makeGlb() {
  const ktx2 = Buffer.alloc(64);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(ktx2, 0);
  ktx2.writeUInt32LE(256, 20);
  ktx2.writeUInt32LE(128, 24);
  const json = {
    asset: { version: '2.0' },
    accessors: [{ count: 12 }, { count: 8 }, { count: 3, max: [4] }, { count: 3, max: [1.25] }],
    meshes: [{ primitives: [{ indices: 0, attributes: { POSITION: 1 } }] }],
    materials: [{ name: 'skin' }],
    images: [{ name: 'base', mimeType: 'image/ktx2', bufferView: 0 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: ktx2.length }],
    animations: [
      { name: 'idle', samplers: [{ input: 2, output: 1 }], channels: [{ sampler: 0 }] },
      { name: 'walk', samplers: [{ input: 3, output: 1 }], channels: [{ sampler: 0 }, { sampler: 0 }] },
    ],
  };
  let j = Buffer.from(JSON.stringify(json));
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + j.length + 8 + ktx2.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(ktx2.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, j, bh, ktx2]);
}

const name = (sha) => `npc_test_LOD0.${sha.slice(0, 10)}.glb`;

test('reads geometry, texture and clip facts from the GLB', () => {
  const { entry, sha256 } = extraEntry('npc.test_a', makeGlb(), null, name);
  assert.equal(entry.triangles, 4);
  assert.equal(entry.lods[0].draw_calls, 1);
  assert.equal(entry.lods[0].url, `assets/npc.test_a/npc_test_LOD0.${sha256.slice(0, 10)}.glb`);
  assert.deepEqual(entry.lods[0].textures, [{ name: 'base', bytes: 64, px: [256, 128] }]);
  assert.deepEqual(entry.animations, [{ name: 'idle', duration_s: 4, channels: 1 }, { name: 'walk', duration_s: 1.25, channels: 2 }]);
  assert.deepEqual(entry.materials, ['skin']);
});

test('copies only recipe fields and never invents validation or art approval', () => {
  const recipe = { name: 'Test NPC', category: 'character/npc', version: '0.1.0', license: { spdx: 'X' }, budget_class: 'npc', params: { a: 1 } };
  const { entry } = extraEntry('npc.test_a', makeGlb(), recipe, name);
  assert.equal(entry.name, 'Test NPC');
  assert.equal(entry.category, 'character/npc');
  assert.equal(entry.validation, undefined);
  assert.equal(entry.art_review, undefined);
  assert.equal(entry.params, undefined);
  const bare = extraEntry('npc.test_a', makeGlb(), null, name).entry;
  assert.equal(bare.name, undefined);
  assert.equal(bare.category, undefined);
});

test('rejects ids that could escape the runtime folder', () => {
  assert.throws(() => extraEntry('../x', makeGlb(), null, name), /invalid asset id/);
  assert.throws(() => extraEntry('a/b', makeGlb(), null, name), /invalid asset id/);
});
