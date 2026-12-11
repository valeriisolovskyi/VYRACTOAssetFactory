// Unit tests for the container readers: tools/lib/glb-container.mjs, tools/lib/ktx2.mjs and the
// runtime-transcoder decode gate tools/lib/ktx2-decode.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGlb } from '../lib/glb-container.mjs';
import { hasKtx2Identifier, ktx2Size, ktx2Structure, KTX2_IDENTIFIER } from '../lib/ktx2.mjs';
import { decodeKtx2 } from '../lib/ktx2-decode.mjs';
import { boxGlb, corruptBasisPayload, realKtx2, rewriteGlbJson, GARBAGE } from './fixtures.mjs';

test('KTX2 identifier: all 12 bytes required', async () => {
  const k = await realKtx2();
  assert.equal(KTX2_IDENTIFIER.length, 12);
  assert.equal(hasKtx2Identifier(k), true);
  for (let i = 0; i < 12; i++) { const b = k.slice(); b[i] ^= 0xff; assert.equal(hasKtx2Identifier(b), false, `byte ${i}`); }
  assert.equal(hasKtx2Identifier(k.slice(0, 11)), false);
  assert.equal(hasKtx2Identifier(null), false);
  assert.deepEqual(ktx2Size(k), { width: 16, height: 16 });
  assert.equal(ktx2Size(k.slice(0, 40)), null);
});

test('ktx2Structure: sound file passes; truncation, zero dims, 3D, bad level count and ranges are reported', async () => {
  const k = await realKtx2();
  assert.equal(ktx2Structure(k), null);
  assert.match(ktx2Structure(k.slice(0, 60)), /truncated header/);
  assert.match(ktx2Structure(k.slice(0, k.length - 10)), /out of range/);
  assert.match(ktx2Structure(GARBAGE), /identifier/);
  const set = (off, v) => { const b = k.slice(); new DataView(b.buffer).setUint32(off, v, true); return b; };
  assert.match(ktx2Structure(set(20, 0)), /pixelWidth is 0/);
  assert.match(ktx2Structure(set(24, 0)), /pixelHeight is 0/);
  assert.match(ktx2Structure(set(28, 4)), /pixelDepth/);
  assert.match(ktx2Structure(set(36, 3)), /faceCount 3/);
  assert.match(ktx2Structure(set(40, 30)), /levelCount/);
});

test('decodeKtx2: real KTX2 decodes every level; corrupt payload, codebooks or junk do not', async () => {
  const k = await realKtx2();
  const ok = await decodeKtx2(k);
  assert.deepEqual([ok.ok, ok.width, ok.height, ok.levels, ok.format], [true, 16, 16, 5, 'ETC1S']);
  for (const part of ['levels', 'global']) {
    const bad = corruptBasisPayload(k, part);
    assert.equal(ktx2Structure(bad), null, `${part}: container stays structurally sound`);
    const r = await decodeKtx2(bad);
    assert.equal(r.ok, false, part);
  }
  assert.equal((await decodeKtx2(new Uint8Array(64))).ok, false);
});

test('parseGlb: images located in BIN in images[] order; defects reported, never thrown', async () => {
  const glb = await boxGlb({ images: ['ktx2', { mime: 'image/png', bytes: GARBAGE }] });
  const g = parseGlb(glb);
  assert.equal(g.ok, true);
  assert.deepEqual(g.images.map((i) => [i.index, i.mimeType, i.data?.byteLength > 0, i.problem]), [[0, 'image/ktx2', true, null], [1, 'image/png', true, null]]);
  assert.equal(hasKtx2Identifier(g.images[0].data), true);
  const uri = parseGlb(rewriteGlbJson(glb, (j) => { j.images[0] = { uri: 'x.ktx2', mimeType: 'image/ktx2' }; return j; }));
  assert.match(uri.images[0].problem, /uri/);
  const noBv = parseGlb(rewriteGlbJson(glb, (j) => { j.images[0].bufferView = 99; return j; }));
  assert.match(noBv.images[0].problem, /does not exist/);
  for (const [bytes, re] of [[new Uint8Array(0), /too short/], [GARBAGE, /bad magic/], [glb.slice(0, 30), /does not match/]]) {
    const r = parseGlb(bytes);
    assert.equal(r.ok, false);
    assert.match(r.problem, re);
  }
});
