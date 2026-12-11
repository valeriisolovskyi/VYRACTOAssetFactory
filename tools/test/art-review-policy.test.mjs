// Asset approval policy: technical validation is automated, artistic approval is a human decision.
// No code in the pipeline may write an art_review status other than "pending", and the validator's
// result carries no art_review field at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAsset } from '../validate.mjs';
import { fixture } from './fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function sources(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'test', '__pycache__'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await sources(p));
    else if (/\.(mjs|js|py)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('no pipeline source sets art_review to anything but pending', async () => {
  const files = [...await sources(join(ROOT, 'tools')), ...await sources(join(ROOT, 'factory'))];
  assert.ok(files.length > 5);
  const offenders = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    for (const m of text.matchAll(/art_review[^\n]*/g)) {
      const status = /status['"]?\s*[:=]\s*['"]([^'"]+)['"]/.exec(m[0])?.[1];
      if (status !== undefined && status !== 'pending') offenders.push(`${relative(ROOT, f)}: ${m[0].trim()}`);
      if (/approved/i.test(m[0])) offenders.push(`${relative(ROOT, f)}: ${m[0].trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
  const pkg = await readFile(join(ROOT, 'tools', 'package.mjs'), 'utf8');
  assert.match(pkg, /art_review: \{ status: 'pending'/, 'package.mjs must write art_review pending');
});

test('a technically passing asset gets no art_review from the validator', async () => {
  const { root, id } = await fixture();
  try {
    const r = await validateAsset(id, { root });
    assert.equal(r.status, 'pass');
    assert.equal(JSON.stringify(r).includes('art_review'), false);
    const written = JSON.parse(await readFile(join(root, 'work', id, 'validation.json'), 'utf8'));
    assert.equal('art_review' in written, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
