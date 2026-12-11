// Kit validation report: every manifest kit is listed with an explicit status; nothing is dropped,
// a missing/failed/partial/tampered build can never be reported as "pass".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kitReport } from '../kits/kit_report.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kitrep-'));
  const kits = ['ok', 'missing', 'failed', 'partial', 'tampered', 'running', 'stale'];
  await mkdir(join(root, 'factory/data'), { recursive: true });
  await writeFile(join(root, 'factory/data/megascans_kits_manifest.json'),
    JSON.stringify(kits.map((k) => ({ uid: `uid-${k}`, title: k, zip: `${k}_ue_mid.zip`, size: 1 }))));
  await mkdir(join(root, 'work/kitlogs'), { recursive: true });
  for (const k of kits) {
    const id = `kit.street.ms_${k}`;
    await mkdir(join(root, 'assets', id), { recursive: true });
    await writeFile(join(root, 'assets', id, 'asset.json'), JSON.stringify({ id, lods: [0, 1],
      license: { spdx: 'LicenseRef-Fab-Standard', third_party: [{ id: `uid-${k}`, license: 'LicenseRef-Fab-Standard' }] } }));
    if (k === 'missing') continue;
    const w = join(root, 'work', id);
    await mkdir(join(w, 'opt'), { recursive: true });
    await writeFile(join(root, 'work/kitlogs', `${id}.log`), k === 'running' ? 'building...\n' : `x\nEXIT ${k === 'failed' ? 1 : 0}\n`);
    await writeFile(join(w, 'build.json'), '{}');
    if (k === 'failed' || k === 'running') continue;
    await writeFile(join(w, 'optimize.json'), '{}');
    const lods = k === 'partial' ? [0] : [0, 1];
    const files = [];
    for (const l of lods) {
      const bytes = Buffer.from(`${k}-${l}`);
      const file = `kit_${k}_LOD${l}.glb`;
      await writeFile(join(w, 'opt', file), k === 'tampered' && l === 1 ? Buffer.from('changed') : bytes);
      files.push({ lod: l, file, bytes: bytes.length, sha256: sha(bytes), triangles: 10 });
    }
    const at = k === 'stale' ? '2000-01-01T00:00:00Z' : new Date(Date.now() + 60_000).toISOString();
    await writeFile(join(w, 'validation.json'), JSON.stringify({ status: 'pass', errors: 0, warnings: 0, validated_at: at,
      validator: {}, checks: [{ lod: 0, check: 'x', status: 'pass' }], lods: files }));
  }
  return root;
}

test('KR1 every manifest kit is reported; only a complete, validated, untampered build passes', async () => {
  const root = await fixture();
  try {
    const r = await kitReport({ root, zips: undefined, repro: undefined });
    const st = Object.fromEntries(r.kits.map((k) => [k.kit_id.replace('kit.street.ms_', ''), k.status]));
    assert.equal(r.kits.length, 7);
    assert.deepEqual(st, { ok: 'pass', missing: 'not_built', failed: 'fail', partial: 'fail', tampered: 'fail', running: 'incomplete', stale: 'fail' });
    assert.equal(r.summary.pass, 1);
    assert.equal(r.summary.manifest_kits, r.summary.pass + r.summary.fail + r.summary.not_built + r.summary.incomplete);
    const failed = r.kits.find((k) => k.kit_id.endsWith('failed'));
    assert.equal(failed.build_status, 'optimize_failed');
    assert.equal(r.kits.find((k) => k.kit_id.endsWith('ok')).reproducibility.status, 'not_checked');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
