// KTX2 diagnostic policy (tools/lib/validator-policy.mjs) against REAL gltf-validator output.
// Every case starts from tools/test/validator-output/<scenario>.json, captured from the pinned
// validator by capture-validator-output.mjs together with the GLB it was produced from. Where a test
// needs an altered diagnostic (text, severity, pointer) it copies a real message and changes one field;
// those are labelled "derived" and are not validator output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import validator from 'gltf-validator';
import { describeImages, isKtx2Notice, KTX2_COMPAT_NOTICES, PINNED_VALIDATOR_VERSION, summarizeIssues } from '../lib/validator-policy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'validator-output');
const ROOT = join(HERE, '..', '..');
const SCENARIOS = ['ktx2_valid', 'ktx2_corrupt_payload', 'ktx2_truncated', 'ktx2_bad_identifier', 'ktx2_mime_over_garbage', 'ktx2_bytes_declared_png',
  'png_garbage', 'png_truncated', 'jpeg_corrupt', 'mixed_one_ktx2', 'ktx2_with_real_error'];

async function load(name) {
  const glb = new Uint8Array(await readFile(join(OUT, `${name}.glb`)));
  const rec = JSON.parse(await readFile(join(OUT, `${name}.json`), 'utf8'));
  return { glb, rec, issues: rec.issues, images: await describeImages(glb), v: { validatorVersion: rec.validatorVersion } };
}
const key = (m) => `${m.code}@${m.pointer}#${m.severity}`;
const counts = (s) => [s.numErrors, s.numWarnings, s.numInfos, s.numHints];
const MIME_MSG = KTX2_COMPAT_NOTICES[0].message, FMT_MSG = KTX2_COMPAT_NOTICES[1].message;
function deepFreeze(o) { if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; }

// ------------------------------------------------------------------ pinning

test('the validator in the lockfile, in node_modules and in the captured output is the pinned one', async () => {
  const lock = JSON.parse(await readFile(join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages['node_modules/gltf-validator'].version, PINNED_VALIDATOR_VERSION);
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.devDependencies['gltf-validator'], PINNED_VALIDATOR_VERSION, 'package.json must pin the exact version, no range');
  assert.equal(createRequire(import.meta.url)('gltf-validator/package.json').version, PINNED_VALIDATOR_VERSION);
  for (const s of SCENARIOS) assert.equal((await load(s)).rec.validatorVersion, PINNED_VALIDATOR_VERSION, s);
});

test('captured output is reproduced exactly by the installed validator (fixtures are real, not edited)', async () => {
  for (const s of SCENARIOS) {
    const { glb, issues } = await load(s);
    const live = await validator.validateBytes(glb, { maxIssues: 0, externalResourceFunction: () => Promise.reject(new Error('no external resources')) });
    assert.deepEqual(live.issues, issues, s);
  }
});

test('allow-list: exactly two rules, exact strings, severity 1, anchored pointers, frozen', () => {
  assert.deepEqual(KTX2_COMPAT_NOTICES.map((r) => [r.code, r.severity, r.message, r.pointer.source]), [
    ['VALUE_NOT_IN_LIST', 1, "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png').", '^\\/images\\/(0|[1-9][0-9]*)\\/mimeType$'],
    ['IMAGE_UNRECOGNIZED_FORMAT', 1, 'Image format not recognized.', '^\\/images\\/(0|[1-9][0-9]*)$'],
  ]);
  assert.ok(Object.isFrozen(KTX2_COMPAT_NOTICES) && KTX2_COMPAT_NOTICES.every(Object.isFrozen));
});

// ------------------------------------------------------------------ valid KTX2

test('valid KTX2: the two real notices are excused and nothing else; counts recomputed', async () => {
  const { issues, images, v } = await load('ktx2_valid');
  assert.deepEqual(images.map((i) => [i.mimeType, i.ktx2Identifier, i.ktx2Problem, i.ktx2Decoded]), [['image/ktx2', true, null, true]]);
  const s = summarizeIssues(issues, images, v);
  assert.deepEqual(s.excused.map(key).sort(), ['IMAGE_UNRECOGNIZED_FORMAT@/images/0#1', 'VALUE_NOT_IN_LIST@/images/0/mimeType#1']);
  assert.deepEqual(s.messages.map(key), ['UNSUPPORTED_EXTENSION@/extensionsUsed/0#2', 'UNSUPPORTED_EXTENSION@/extensionsUsed/2#2', 'UNUSED_OBJECT@/images/0#2']);
  assert.deepEqual(counts(s), [0, 0, 3, 0]);
  assert.deepEqual(counts(issues), [0, 2, 3, 0], 'raw validator counts include the two notices');
});

// ------------------------------------------------------------------ altered messages (derived)

test('derived: altered, appended, whitespace, punctuation, quotes and case variants are never excused', async () => {
  const { issues, images, v } = await load('ktx2_valid');
  const mime = issues.messages.find((m) => m.code === 'VALUE_NOT_IN_LIST');
  const fmt = issues.messages.find((m) => m.code === 'IMAGE_UNRECOGNIZED_FORMAT');
  assert.equal(mime.message, MIME_MSG); assert.equal(fmt.message, FMT_MSG);
  const mimeVariants = {
    'appended text': `${MIME_MSG} Extra.`, 'trailing space': `${MIME_MSG} `, 'trailing newline': `${MIME_MSG}\n`, 'leading space': ` ${MIME_MSG}`,
    'leading text': `Note: ${MIME_MSG}`, 'prefix only': "Invalid value 'image/ktx2'.",
    'comma for stop': "Invalid value 'image/ktx2', Valid values are ('image/jpeg', 'image/png').",
    'no final stop': "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png')",
    'double quotes': 'Invalid value "image/ktx2". Valid values are ("image/jpeg", "image/png").',
    'typographic quotes': 'Invalid value ‘image/ktx2’. Valid values are (‘image/jpeg’, ‘image/png’).',
    'other MIME': "Invalid value 'image/webp'. Valid values are ('image/jpeg', 'image/png').",
    'upper case MIME': "Invalid value 'image/KTX2'. Valid values are ('image/jpeg', 'image/png').",
    'extended MIME list': "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png', 'image/webp').",
    'reordered MIME list': "Invalid value 'image/ktx2'. Valid values are ('image/png', 'image/jpeg').",
    'empty': '', 'non-string': 42, 'missing': undefined,
  };
  const fmtVariants = { 'appended text': `${FMT_MSG} Extra.`, 'no stop': 'Image format not recognized', 'bang': 'Image format not recognized!',
    'lower case': 'image format not recognized.', 'leading space': ` ${FMT_MSG}`, 'trailing tab': `${FMT_MSG}\t`, 'empty': '' };
  for (const [name, message] of Object.entries(mimeVariants)) {
    const s = summarizeIssues({ ...issues, messages: issues.messages.map((m) => (m === mime ? { ...m, message } : m)) }, images, v);
    assert.equal(s.excused.length, 1, `mime: ${name}`);
    assert.equal(s.numWarnings, 1, `mime: ${name} counted as a warning`);
  }
  for (const [name, message] of Object.entries(fmtVariants)) {
    const s = summarizeIssues({ ...issues, messages: issues.messages.map((m) => (m === fmt ? { ...m, message } : m)) }, images, v);
    assert.equal(s.excused.length, 1, `format: ${name}`);
    assert.equal(s.numWarnings, 1, `format: ${name} counted as a warning`);
  }
});

test('derived: wrong severity is never excused', async () => {
  const { issues, images } = await load('ktx2_valid');
  for (const m of issues.messages.filter((x) => KTX2_COMPAT_NOTICES.some((r) => r.code === x.code))) {
    for (const severity of [0, 2, 3, '1', 1.5, -1, null, undefined]) assert.equal(isKtx2Notice({ ...m, severity }, images), false, `${m.code} severity ${severity}`);
  }
  const s = summarizeIssues({ messages: issues.messages.map((m) => (m.code === 'IMAGE_UNRECOGNIZED_FORMAT' ? { ...m, severity: 0 } : m)) }, images, { validatorVersion: PINNED_VALIDATOR_VERSION });
  assert.equal(s.numErrors, 1, 'severity-0 format notice stays an error');
});

test('derived: wrong JSON pointer shape or target is never excused', async () => {
  const { issues, images } = await load('ktx2_valid');
  const mime = issues.messages.find((m) => m.code === 'VALUE_NOT_IN_LIST');
  const fmt = issues.messages.find((m) => m.code === 'IMAGE_UNRECOGNIZED_FORMAT');
  for (const pointer of ['/images/0', '/images/00/mimeType', '/images/+0/mimeType', '/images/0/mimeType/', '/images/0/mimeType/x', '/images/1/mimeType', '/images/-1/mimeType',
    '/textures/0/mimeType', 'images/0/mimeType', '/images/0/uri', ' /images/0/mimeType', '/images/0x0/mimeType', '/images/1e0/mimeType', '', undefined, 0]) {
    assert.equal(isKtx2Notice({ ...mime, pointer }, images), false, `mime at ${pointer}`);
  }
  for (const pointer of ['/images/0/mimeType', '/images/00', '/images/0/', '/images/1', '/images/99999999999999999999', '/textures/0', '/images', '', undefined]) {
    assert.equal(isKtx2Notice({ ...fmt, pointer }, images), false, `format at ${pointer}`);
  }
});

// ------------------------------------------------------------------ bad images (all real output)

for (const [scenario, why] of [
  ['ktx2_corrupt_payload', 'container sound but Basis payload does not decode'],
  ['ktx2_truncated', 'truncated KTX2 header'],
  ['ktx2_bad_identifier', 'last identifier byte wrong'],
  ['ktx2_mime_over_garbage', 'image/ktx2 declared over non-KTX2 bytes'],
]) {
  test(`real output, ${scenario} (${why}): both notices kept and counted`, async () => {
    const { issues, images, v } = await load(scenario);
    assert.equal(images[0].mimeType, 'image/ktx2');
    assert.equal(images[0].ktx2Decoded, false);
    const s = summarizeIssues(issues, images, v);
    assert.equal(s.excused.length, 0);
    assert.deepEqual(s.messages.filter((m) => m.severity === 1).map(key).sort(), ['IMAGE_UNRECOGNIZED_FORMAT@/images/0#1', 'VALUE_NOT_IN_LIST@/images/0/mimeType#1']);
    assert.equal(s.numWarnings, 2);
  });
}

test('real output: KTX2 bytes declared image/png (wrong MIME type) keep their diagnostic', async () => {
  const { issues, images, v } = await load('ktx2_bytes_declared_png');
  assert.deepEqual([images[0].mimeType, images[0].ktx2Identifier], ['image/png', true]);
  const s = summarizeIssues(issues, images, v);
  assert.equal(s.excused.length, 0);
  assert.deepEqual(s.messages.map(key), ['UNSUPPORTED_EXTENSION@/extensionsUsed/0#2', 'IMAGE_UNRECOGNIZED_FORMAT@/images/0#1']);
});

test('real output: corrupt PNG and JPEG keep their diagnostics (warning / error)', async () => {
  const g = await load('png_garbage');
  assert.deepEqual(summarizeIssues(g.issues, g.images, g.v).messages.map(key), ['UNSUPPORTED_EXTENSION@/extensionsUsed/0#2', 'IMAGE_UNRECOGNIZED_FORMAT@/images/0#1']);
  for (const name of ['png_truncated', 'jpeg_corrupt']) {
    const x = await load(name);
    const s = summarizeIssues(x.issues, x.images, x.v);
    assert.equal(s.excused.length, 0, name);
    assert.equal(s.numErrors, 1, name);
    assert.deepEqual(s.messages.filter((m) => m.severity === 0).map(key), ['IMAGE_UNEXPECTED_EOS@/images/0#0'], name);
  }
});

test('real output: several images, only the KTX2 one is excused', async () => {
  const { issues, images, v } = await load('mixed_one_ktx2');
  assert.deepEqual(images.map((i) => [i.mimeType, i.ktx2Decoded]), [['image/ktx2', true], ['image/png', false], ['image/png', false]]);
  const s = summarizeIssues(issues, images, v);
  assert.deepEqual(s.excused.map(key).sort(), ['IMAGE_UNRECOGNIZED_FORMAT@/images/0#1', 'VALUE_NOT_IN_LIST@/images/0/mimeType#1']);
  assert.deepEqual(s.messages.filter((m) => m.pointer?.startsWith('/images/1') || m.pointer?.startsWith('/images/2')).map(key),
    ['IMAGE_UNRECOGNIZED_FORMAT@/images/1#1', 'IMAGE_UNEXPECTED_EOS@/images/2#0']);
  assert.deepEqual(counts(s), [1, 2, 3, 0]); // EOS; format@1 + tangent space; 2 extensions + unused
});

test('real output: a real validator error next to valid KTX2 notices still counts', async () => {
  const { issues, images, v } = await load('ktx2_with_real_error');
  const s = summarizeIssues(issues, images, v);
  assert.equal(s.excused.length, 2);
  assert.deepEqual(s.messages.filter((m) => m.severity === 0).map(key), ['UNRESOLVED_REFERENCE@/scenes/0/nodes/1#0']);
  assert.deepEqual(counts(s), [1, 0, 3, 0]);
});

test('notices pointing at an image index that does not exist are kept', async () => {
  const { issues, images, v } = await load('ktx2_valid');
  const shifted = issues.messages.map((m) => (m.pointer?.startsWith('/images/0') ? { ...m, pointer: m.pointer.replace('/images/0', '/images/1') } : m)); // derived
  const s = summarizeIssues({ messages: shifted }, images, v);
  assert.equal(s.excused.length, 0);
});

// ------------------------------------------------------------------ recount, version, immutability

test('recount covers errors, warnings, infos, hints and unknown severities; raw totals are ignored', async () => {
  const { issues, images, v } = await load('ktx2_with_real_error');
  const hint = { ...issues.messages.find((m) => m.severity === 2), severity: 3 }; // derived
  const odd = { ...issues.messages.find((m) => m.severity === 2), severity: 7 };  // derived
  const s = summarizeIssues({ numErrors: 99, numWarnings: 99, numInfos: 99, numHints: 99, messages: [...issues.messages, hint, odd] }, images, v);
  assert.deepEqual([...counts(s), s.numOther], [1, 0, 3, 1, 1]);
  assert.equal(s.messages.length, s.numErrors + s.numWarnings + s.numInfos + s.numHints + s.numOther);
});

test('a report from any other validator version excuses nothing', async () => {
  const { issues, images } = await load('ktx2_valid');
  for (const validatorVersion of ['2.0.0-dev.3.11', '2.0.0', '', undefined, null]) {
    const s = summarizeIssues(issues, images, { validatorVersion });
    assert.equal(s.excused.length, 0, String(validatorVersion));
    assert.equal(s.numWarnings, 2);
    assert.equal(s.policy.applied, false);
  }
});

test('summarizeIssues does not mutate its input and is deterministic', async () => {
  const { issues, images, v } = await load('mixed_one_ktx2');
  const before = JSON.stringify(issues);
  deepFreeze(issues);
  const a = summarizeIssues(issues, images, v), b = summarizeIssues(issues, images, v);
  assert.equal(JSON.stringify(issues), before);
  assert.deepEqual(a, b);
  for (const m of [...a.messages, ...a.excused]) assert.equal(issues.messages.includes(m), false, 'returns copies, not the original objects');
  a.messages[0].code = 'CHANGED';
  assert.notEqual(issues.messages[0].code, 'CHANGED');
});

test('isKtx2Notice tolerates malformed input without throwing', async () => {
  const { images } = await load('ktx2_valid');
  for (const m of [null, undefined, 1, 'x', {}, { code: 'IMAGE_UNRECOGNIZED_FORMAT' }]) assert.equal(isKtx2Notice(m, images), false);
  const { issues } = await load('ktx2_valid');
  const fmt = issues.messages.find((m) => m.code === 'IMAGE_UNRECOGNIZED_FORMAT');
  for (const imgs of [undefined, null, [], [null], [{}], [{ ...images[0], index: 1 }]]) assert.equal(isKtx2Notice(fmt, imgs), false, JSON.stringify(imgs));
  assert.deepEqual(summarizeIssues(undefined, []).messages, []);
});
