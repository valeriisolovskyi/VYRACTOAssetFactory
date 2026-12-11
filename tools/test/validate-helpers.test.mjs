// Unit tests for the KTX2 helpers in tools/validate.mjs (glbImageInfo, ktx2Structure, decodeImages,
// isKtx2Notice, summarizeIssues) and the decoder in tools/lib/ktx2-decode.mjs. End-to-end cases are in
// validate-regressions.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeImages, glbImageInfo, isKtx2Notice, KTX2_COMPAT_NOTICES, ktx2Structure, summarizeIssues, PINNED_VALIDATOR_VERSION } from '../validate.mjs';
import { decodeKtx2 } from '../lib/ktx2-decode.mjs';
import { boxGlb, corruptBasisPayload, realKtx2 } from './fixtures.mjs';

// The exact messages gltf-validator 2.0.0-dev.3.10 emits for a sound KTX2 image (see regression A2).
const MIME_MSG = "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png').";
const FMT_MSG = 'Image format not recognized.';
const diag = (code, pointer, message, severity) => ({ code, pointer, message, severity });
const mimeWarn = (n = 0) => diag('VALUE_NOT_IN_LIST', `/images/${n}/mimeType`, MIME_MSG, 1);
const fmtWarn = (n = 0) => diag('IMAGE_UNRECOGNIZED_FORMAT', `/images/${n}`, FMT_MSG, 1);
// Integration (PR #8 tests on the PR #9 policy): image facts use describeImages()' shape
// (index, ktx2Identifier, ktx2Problem, ktx2Decoded). img() maps the PR #8 shape onto it.
const img = (o, index = 0) => ({ index, mimeType: o.mimeType, ktx2Identifier: o.ktx2Bytes === true, ktx2Problem: o.ktx2Valid === true ? null : 'not sound', ktx2Decoded: o.ktx2Decoded === true });
const SOUND = img({ mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: true, ktx2Decoded: true });

test('allow-list holds exactly the two known severity-1 notices, with full exact messages', () => {
  assert.deepEqual(KTX2_COMPAT_NOTICES.map((r) => [r.code, r.severity, r.message]),
    [['VALUE_NOT_IN_LIST', 1, MIME_MSG], ['IMAGE_UNRECOGNIZED_FORMAT', 1, FMT_MSG]]);
  for (const r of KTX2_COMPAT_NOTICES) assert.equal(typeof r.message, 'string', `${r.code}: message must be an exact string, not a pattern`);
});

test('MIME notice: only the exact full message is excused', () => {
  assert.equal(isKtx2Notice(mimeWarn(), [SOUND]), true);
  const variants = {
    'appended text': `${MIME_MSG} Extra.`,
    'appended whitespace': `${MIME_MSG} `,
    'prefix only': "Invalid value 'image/ktx2'.",
    'leading text': `Note: ${MIME_MSG}`,
    'altered punctuation (comma)': "Invalid value 'image/ktx2', Valid values are ('image/jpeg', 'image/png').",
    'altered punctuation (no final stop)': "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png')",
    'altered quotes': 'Invalid value "image/ktx2". Valid values are ("image/jpeg", "image/png").',
    'different MIME type (webp)': "Invalid value 'image/webp'. Valid values are ('image/jpeg', 'image/png').",
    'different MIME type (KTX2 upper case)': "Invalid value 'image/KTX2'. Valid values are ('image/jpeg', 'image/png').",
    'different valid-values list': "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png', 'image/webp').",
    'empty': '',
    'missing': undefined,
  };
  for (const [name, message] of Object.entries(variants)) assert.equal(isKtx2Notice({ ...mimeWarn(), message }, [SOUND]), false, name);
  assert.equal(isKtx2Notice({ ...mimeWarn(), severity: 0 }, [SOUND]), false, 'severity 0');
});

test('format notice: only the exact full message is excused', () => {
  assert.equal(isKtx2Notice(fmtWarn(), [SOUND]), true);
  for (const message of [`${FMT_MSG} Extra.`, 'Image format not recognized', 'Image format not recognized!', 'image format not recognized.', ` ${FMT_MSG}`]) {
    assert.equal(isKtx2Notice({ ...fmtWarn(), message }, [SOUND]), false, message);
  }
  assert.equal(isKtx2Notice({ ...fmtWarn(), severity: 0 }, [SOUND]), false, 'severity 0');
});

test('suppressed: the expected severity-1 compatibility warnings on a sound, decoded KTX2 image', () => {
  assert.equal(isKtx2Notice(mimeWarn(), [SOUND]), true);
  assert.equal(isKtx2Notice(fmtWarn(), [SOUND]), true);
});

test('not suppressed: IMAGE_UNRECOGNIZED_FORMAT (or the MIME notice) with severity 0', () => {
  assert.equal(isKtx2Notice({ ...fmtWarn(), severity: 0 }, [SOUND]), false);
  assert.equal(isKtx2Notice({ ...mimeWarn(), severity: 0 }, [SOUND]), false);
  assert.equal(isKtx2Notice({ ...fmtWarn(), severity: 2 }, [SOUND]), false);
  assert.equal(isKtx2Notice({ ...fmtWarn(), severity: undefined }, [SOUND]), false);
});

test('not suppressed: an unrelated warning at the same pointer', () => {
  assert.equal(isKtx2Notice(diag('IMAGE_NPOT_DIMENSIONS', '/images/0', 'Image has non-power-of-two dimensions.', 1), [SOUND]), false);
  assert.equal(isKtx2Notice(diag('IMAGE_UNRECOGNIZED_FORMAT', '/images/0', 'Some other wording.', 1), [SOUND]), false);
  assert.equal(isKtx2Notice(diag('VALUE_NOT_IN_LIST', '/images/0/mimeType', "Invalid value 'image/webp'.", 1), [SOUND]), false);
});

test('not suppressed: an unrelated error at the same pointer', () => {
  assert.equal(isKtx2Notice(diag('IMAGE_UNEXPECTED_EOS', '/images/0', 'Unexpected end of image stream.', 0), [SOUND]), false);
  assert.equal(isKtx2Notice(diag('IMAGE_DATA_INVALID', '/images/0', 'Image data is invalid.', 0), [SOUND]), false);
});

test('not suppressed: a diagnostic for a different image pointer or another pointer shape', () => {
  assert.equal(isKtx2Notice(fmtWarn(1), [SOUND]), false); // no images[1]
  assert.equal(isKtx2Notice(fmtWarn(1), [SOUND, img({ mimeType: 'image/png', ktx2Bytes: false, ktx2Valid: false }, 1)]), false);
  assert.equal(isKtx2Notice({ ...fmtWarn(), pointer: '/images/0/mimeType' }, [SOUND]), false);
  assert.equal(isKtx2Notice({ ...mimeWarn(), pointer: '/images/0' }, [SOUND]), false);
  assert.equal(isKtx2Notice({ ...fmtWarn(), pointer: '/textures/0' }, [SOUND]), false);
  assert.equal(isKtx2Notice({ ...fmtWarn(), pointer: undefined }, [SOUND]), false);
});

test('not suppressed: malformed, truncated, undecodable or non-KTX2 images', () => {
  for (const o of [
    { mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: false, ktx2Decoded: false },  // malformed / truncated container
    { mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: true, ktx2Decoded: false },   // sound container, bad payload
    { mimeType: 'image/ktx2', ktx2Bytes: true, ktx2Valid: true },                       // never decoded
    { mimeType: 'image/ktx2', ktx2Bytes: false, ktx2Valid: false },
    { mimeType: 'image/png', ktx2Bytes: true, ktx2Valid: true, ktx2Decoded: true },
  ]) {
    assert.equal(isKtx2Notice(fmtWarn(), [img(o)]), false, JSON.stringify(o));
    assert.equal(isKtx2Notice(mimeWarn(), [img(o)]), false, JSON.stringify(o));
  }
});

test('summarizeIssues: filters only excused notices and recounts every severity', () => {
  const issues = { numErrors: 3, numWarnings: 3, numInfos: 1, numHints: 0, messages: [
    fmtWarn(0), mimeWarn(0), { ...fmtWarn(0), severity: 0 }, fmtWarn(1),
    diag('X', '/meshes/0', 'x', 0), diag('IMAGE_UNEXPECTED_EOS', '/images/1', 'eos', 0), diag('UNUSED_OBJECT', '/images/0', 'unused', 2)] };
  const s = summarizeIssues(issues, [SOUND, img({ mimeType: 'image/png', ktx2Bytes: false, ktx2Valid: false }, 1)], { validatorVersion: PINNED_VALIDATOR_VERSION });
  // PR #9 rule 1: a report from any other validator version excuses nothing
  assert.equal(summarizeIssues(issues, [SOUND], { validatorVersion: '2.0.0-dev.3.9' }).messages.length, 7);
  assert.deepEqual([s.numErrors, s.numWarnings, s.numInfos, s.numHints], [3, 1, 1, 0]);
  assert.deepEqual(s.messages.map((m) => `${m.code}@${m.pointer}#${m.severity}`),
    ['IMAGE_UNRECOGNIZED_FORMAT@/images/0#0', 'IMAGE_UNRECOGNIZED_FORMAT@/images/1#1', 'X@/meshes/0#0', 'IMAGE_UNEXPECTED_EOS@/images/1#0', 'UNUSED_OBJECT@/images/0#2']);
  assert.equal(issues.messages.length, 7, 'input not mutated');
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

test('decodeKtx2: a real KTX2 decodes every level; a structurally sound container with a corrupted Basis payload does not', async () => {
  const k = await realKtx2();
  const ok = await decodeKtx2(k);
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.width, ok.height, ok.levels, ok.format], [16, 16, 5, 'ETC1S']);
  for (const part of ['levels', 'global']) {
    const bad = corruptBasisPayload(k, part);
    assert.equal(ktx2Structure(bad), null, `${part}: container must still be structurally sound`);
    const r = await decodeKtx2(bad);
    assert.equal(r.ok, false, part);
    assert.match(r.problem, part === 'levels' ? /transcodeImage failed/ : /startTranscoding\(\) failed/);
  }
  assert.equal((await decodeKtx2(new Uint8Array(64))).ok, false);
});

test('glbImageInfo is structure only; decodeImages adds the decoder result', async () => {
  const glb = await boxGlb({ images: ['ktx2', { mime: 'image/ktx2', bytes: corruptBasisPayload(await realKtx2(), 'levels') }, { mime: 'image/png', bytes: new Uint8Array(8) }] });
  const info = glbImageInfo(glb);
  assert.deepEqual(info.map((i) => [i.mimeType, i.ktx2Valid, 'ktx2Decoded' in i]), [['image/ktx2', true, false], ['image/ktx2', true, false], ['image/png', false, false]]);
  const dec = await decodeImages(glb);
  assert.deepEqual(dec.map((i) => i.ktx2Decoded), [true, false, false]); // PR #9 describeImages: false (not undefined) for non-KTX2
  assert.deepEqual(glbImageInfo(new Uint8Array(8)), []);
});
