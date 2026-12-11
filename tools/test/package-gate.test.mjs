// Release gate in tools/package.mjs: only a current, passing validation of the exact bytes on disk
// may be packaged. Packaging never changes art_review (see art-review-policy.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateAsset } from '../validate.mjs';
import { releaseGateProblems } from '../package.mjs';
import { fixture } from './fixtures.mjs';

async function validated(patch = {}) {
  const fx = await fixture(patch);
  const val = await validateAsset(fx.id, { root: fx.root });
  const recipe = JSON.parse(await readFile(join(fx.root, 'assets', fx.id, 'asset.json'), 'utf8'));
  return { ...fx, val, recipe, work: join(fx.root, 'work', fx.id) };
}

test('a fresh passing validation of the bytes on disk clears the gate', async () => {
  const { root, id, val, recipe, work } = await validated();
  try {
    assert.equal(val.status, 'pass');
    assert.deepEqual(await releaseGateProblems(id, recipe, val, work), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('gate refuses: failed validation, stale policy, wrong asset, LOD mismatch, changed or missing file', async () => {
  const { root, id, val, recipe, work } = await validated();
  try {
    const gate = (v, r = recipe) => releaseGateProblems(id, r, v, work);
    assert.match((await gate({ ...val, status: 'fail', errors: 1 })).join(), /validation fail with 1 error/);
    assert.match((await gate({ ...val, errors: 1 })).join(), /with 1 error/);
    assert.match((await gate({ ...val, validator: undefined })).join(), /predates the current validator policy/);
    assert.match((await gate({ ...val, validator: { ...val.validator, policy: 'old' } })).join(), /predates/);
    assert.match((await gate({ ...val, asset_id: 'other' })).join(), /is for other/);
    assert.match((await gate(val, { ...recipe, lods: [0, 1] })).join(), /do not match recipe LODs/);
    assert.match((await gate({ ...val, lods: [] })).join(), /do not match recipe LODs/);
    assert.deepEqual(await gate(null), ['no validation report']);
    await appendFile(join(work, 'opt', val.lods[0].file), Buffer.from([0]));
    assert.match((await gate(val)).join(), /changed (since|after) validation/);
    await rm(join(work, 'opt', val.lods[0].file));
    assert.match((await gate(val)).join(), /ENOENT|is missing from/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
