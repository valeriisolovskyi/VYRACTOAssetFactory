// Unit tests for the KTX2 notice helpers in tools/validate.mjs (glbImageInfo, ktx2Structure,
// isKtx2Notice, summarizeIssues). End-to-end cases are in validate-regressions.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glbImageInfo, isKtx2Notice, ktx2Structure, summarizeIssues } from '../validate.mjs';
import { boxGlb, realKtx2 } from './fixtures.mjs';

const warn = (code, pointer, message = '') => ({ code, pointer, message, severity: 1 });
const SOUND = { mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: true };

test('isKtx2Notice: only the two known notices, on their exact pointers, on a sound KTX2 image', () => {
  const images = [SOUND];
  assert.equal(isKtx2Notice(warn('IMAGE_UNRECOGNIZED_FORMAT', '/images/0'), images), true);
  assert.equal(isKtx2Notice(warn('VALUE_NOT_IN_LIST', '/images/0/mimeType', "Invalid value 'image/ktx2'."), images), true);
  assert.equal(isKtx2Notice(warn('IMAGE_UNRECOGNIZED_FORMAT', '/images/0/mimeType'), images), false);
  assert.equal(isKtx2Notice(warn('IMAGE_UNRECOGNIZED_FORMAT', '/images/1'), images), false);
  assert.equal(isKtx2Notice(warn('IMAGE_UNRECOGNIZED_FORMAT', '/textures/0'), images), false);
  assert.equal(isKtx2Notice(warn('IMAGE_UNRECOGNIZED_FORMAT', undefined), images), false);
  assert.equal(isKtx2Notice(warn('VALUE_NOT_IN_LIST', '/images/0/mimeType', "Invalid value 'image/webp'."), images), false);
  assert.equal(isKtx2Notice(warn('VALUE_NOT_IN_LIST', '/images/0', "Invalid value 'image/ktx2'."), images), false);
  assert.equal(isKtx2Notice({ code: 'IMAGE_UNEXPECTED_EOS', pointer: '/images/0', severity: 0 }, images), false);
  assert.equal(isKtx2Notice({ code: 'UNUSED_OBJECT', pointer: '/images/0', severity: 2 }, images), false);
});

test('isKtx2Notice: kept for PNG, for image/ktx2 without KTX2 bytes, and for malformed KTX2', () => {
  const m = warn('IMAGE_UNRECOGNIZED_FORMAT', '/images/0');
  assert.equal(isKtx2Notice(m, [{ mimeType: 'image/png', ktx2Bytes: false, ktx2Valid: false }]), false);
  assert.equal(isKtx2Notice(m, [{ mimeType: 'image/png', ktx2Bytes: true, ktx2Valid: true }]), false);
  assert.equal(isKtx2Notice(m, [{ mimeType: 'image/ktx2', ktx2Bytes: false, ktx2Valid: false }]), false);
  assert.equal(isKtx2Notice(m, [{ mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: false }]), false);
  assert.equal(isKtx2Notice(m, []), false);
});

test('summarizeIssues: filters only excused notices and recounts every severity', () => {
  const issues = { numErrors: 2, numWarnings: 3, numInfos: 1, numHints: 0, messages: [
    warn('IMAGE_UNRECOGNIZED_FORMAT', '/images/0'), warn('VALUE_NOT_IN_LIST', '/images/0/mimeType', "'image/ktx2'"),
    warn('IMAGE_UNRECOGNIZED_FORMAT', '/images/1'), { code: 'X', pointer: '/meshes/0', severity: 0 },
    { code: 'IMAGE_UNEXPECTED_EOS', pointer: '/images/1', severity: 0 }, { code: 'UNUSED_OBJECT', pointer: '/images/0', severity: 2 }] };
  const s = summarizeIssues(issues, [SOUND, { mimeType: 'image/png', ktx2Bytes: false, ktx2Valid: false }]);
  assert.deepEqual([s.numErrors, s.numWarnings, s.numInfos, s.numHints], [2, 1, 1, 0]);
  assert.deepEqual(s.messages.map((m) => `${m.code}@${m.pointer}`),
    ['IMAGE_UNRECOGNIZED_FORMAT@/images/1', 'X@/meshes/0', 'IMAGE_UNEXPECTED_EOS@/images/1', 'UNUSED_OBJECT@/images/0']);
  assert.equal(issues.messages.length, 6, 'input not mutated');
});

test('ktx2Structure: sound file passes; truncation and out-of-range indices are reported', async () => {
  const k = await realKtx2();
  assert.equal(ktx2Structure(k), null);
  assert.match(ktx2Structure(k.slice(0, 60)), /truncated header/);
  assert.match(ktx2Structure(k.slice(0, k.length - 10)), /out of range/);
  const zero = k.slice();
  new DataView(zero.buffer).setUint32(20, 0, true);
  assert.match(ktx2Structure(zero), /pixelWidth is 0/);
  const lv = k.slice();
  new DataView(lv.buffer).setUint32(40, 30, true);
  assert.match(ktx2Structure(lv), /levelCount/);
});

test('glbImageInfo: declared MIME type, KTX2 magic and structure per image, straight from the GLB', async () => {
  assert.deepEqual(glbImageInfo(await boxGlb()), [{ mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: true, ktx2Problem: null }]);
  const fake = glbImageInfo(await boxGlb({ image: { mime: 'image/ktx2', bytes: new Uint8Array(64).fill(7) } }));
  assert.deepEqual(fake, [{ mimeType: 'image/ktx2', ktx2Bytes: false, ktx2Valid: false, ktx2Problem: 'not KTX2' }]);
  const multi = glbImageInfo(await boxGlb({ images: ['ktx2', { mime: 'image/png', bytes: new Uint8Array(8) }] }));
  assert.deepEqual(multi.map((i) => [i.mimeType, i.ktx2Valid]), [['image/ktx2', true], ['image/png', false]]);
  assert.deepEqual(glbImageInfo(new Uint8Array(8)), []);
});
