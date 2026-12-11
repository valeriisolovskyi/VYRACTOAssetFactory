#!/usr/bin/env node
// Machine-readable rebuild/validation report for every Megascans kit in the manifest.
// Reads only what the pipeline wrote (work/kitlogs/<id>.log, work/<id>/{build,optimize,validation}.json,
// work/<id>/opt/*.glb) plus, when present, a packaged release (dist/runtime/{catalog,manifest}.json)
// and a reproducibility file written by tools/kits/repro.sh. Nothing is inferred: a kit without a log,
// outputs or validation report is listed with that status, never dropped.
//
//   node tools/kits/kit_report.mjs [--zips <dir>] [--repro <repro.json>] [--out <report.json>]
//
// Exit code 1 if any manifest kit is not "pass" (missing, failed or partial), so CI/scripts can gate on it.
import { readFile, readdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const zipsDir = arg('--zips');
const reproPath = arg('--repro');
const outPath = arg('--out');

const readJson = async (p) => { try { return JSON.parse(await readFile(p, 'utf8')); } catch { return null; } };
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const sha256File = (p) => new Promise((res, rej) => {
  const h = createHash('sha256'); createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});

/** Kit ids in manifest order, from the recipes (source.local_dir ends with the zip stem). */
async function kitIndex(root) {
  const man = JSON.parse(await readFile(join(root, 'factory/data/megascans_kits_manifest.json'), 'utf8'));
  const byUid = new Map();
  for (const d of await readdir(join(root, 'assets'))) {
    if (!d.startsWith('kit.')) continue;
    const r = await readJson(join(root, 'assets', d, 'asset.json'));
    const uid = r?.license?.third_party?.[0]?.id;
    if (uid) byUid.set(uid, { id: r.id, recipe: r });
  }
  return man.map((m) => ({ ...m, ...(byUid.get(m.uid) ?? { id: null, recipe: null }) }));
}

export async function kitReport({ root = ROOT, zips = zipsDir, repro = reproPath } = {}) {
  const kits = await kitIndex(root);
  const reproData = repro ? await readJson(repro) : null;
  const catalog = await readJson(join(root, 'dist/runtime/catalog.json'));
  const manifest = await readJson(join(root, 'dist/runtime/manifest.json'));
  const catById = new Map((catalog?.assets ?? []).map((a) => [a.id, a]));
  const manUrls = new Map((manifest?.assets ?? []).map((a) => [a.url, a]));
  const out = [];
  for (const k of kits) {
    const e = { kit_id: k.id, fab_uid: k.uid, title: k.title, source_zip: k.zip };
    if (!k.id) { e.status = 'missing_recipe'; out.push(e); continue; }
    const w = join(root, 'work', k.id);
    // source zip as staged (size against the manifest; sha256 recorded for traceability)
    if (zips) {
      const z = join(zips, k.zip);
      if (await exists(z)) {
        const s = await stat(z);
        e.source_zip_bytes = s.size; e.source_zip_size_matches_manifest = s.size === k.size;
        e.source_zip_sha256 = await sha256File(z);
      } else e.source_zip_present = false;
    }
    e.license = { spdx: k.recipe.license?.spdx, third_party_id: k.recipe.license?.third_party?.[0]?.id, third_party_license: k.recipe.license?.third_party?.[0]?.license };
    e.lods_expected = k.recipe.lods;
    // pipeline log: last line "EXIT n"
    const log = await readFile(join(root, 'work/kitlogs', `${k.id}.log`), 'utf8').catch(() => null);
    const m = log?.trim().match(/EXIT (\d+)$/);
    e.pipeline_exit = m ? Number(m[1]) : null;
    const build = await readJson(join(w, 'build.json'));
    const opt = await readJson(join(w, 'optimize.json'));
    const val = await readJson(join(w, 'validation.json'));
    e.stages = { build: !!build, optimize: !!opt, validate: !!val };
    e.build_status = !log ? 'not_built' : e.pipeline_exit === null ? 'incomplete' : e.pipeline_exit === 0 ? 'ok'
      : !build ? 'build_failed' : !opt ? 'optimize_failed' : 'validate_failed';
    const files = (await readdir(join(w, 'opt')).catch(() => [])).filter((f) => f.endsWith('.glb')).sort();
    e.lods_generated = files.map((f) => Number(f.match(/_LOD(\d+)\.glb$/)?.[1])).filter((n) => Number.isInteger(n));
    e.lods_complete = e.lods_expected.every((l) => e.lods_generated.includes(l));
    if (val) {
      e.validation_status = val.status; e.errors = val.errors; e.warnings = val.warnings;
      e.validator = val.validator; e.validated_at = val.validated_at;
      // stale: validation older than the optimised files would mean the report does not cover them
      const newest = Math.max(0, ...(await Promise.all(files.map(async (f) => (await stat(join(w, 'opt', f))).mtimeMs))));
      e.validation_stale = Date.parse(val.validated_at) < newest;
      e.failed_rules = val.checks.filter((c) => c.status === 'fail' || c.status === false).map((c) => ({ lod: c.lod, check: c.check, detail: c.detail }));
      e.warning_rules = [...new Set(val.checks.filter((c) => c.status === 'warning').map((c) => c.check))];
      e.outputs = [];
      for (const l of val.lods ?? []) {
        const f = join(w, 'opt', l.file);
        const actual = (await exists(f)) ? await sha256File(f) : null;
        e.outputs.push({ lod: l.lod, file: l.file, bytes: l.bytes, triangles: l.triangles, primitives: l.primitives, size_m: l.size_m,
          sha256: l.sha256, sha256_on_disk_matches: actual === l.sha256 });
      }
    } else e.validation_status = 'not_validated';
    // packaged release: catalog entry and manifest URLs must carry the validated hashes
    if (catalog) {
      const c = catById.get(k.id);
      if (!c) e.packaged = { in_catalog: false };
      else {
        const lodOk = (e.outputs ?? []).every((o) => c.lods.some((cl) => cl.lod === o.lod && cl.sha256 === o.sha256 && manUrls.get(cl.url)));
        e.packaged = { in_catalog: true, target: catalog.license_target, lods: c.lods.map((cl) => cl.lod), hashes_match_validation: lodOk,
          manifest_urls_present: c.lods.every((cl) => manUrls.has(cl.url)) };
      }
    }
    const r = reproData?.kits?.[k.id];
    e.reproducibility = r ? { status: r.identical ? 'identical' : 'differs', checked_at: reproData.checked_at, first_sha256: r.first, second_sha256: r.second }
      : { status: 'not_checked' };
    e.status = e.build_status === 'ok' && e.validation_status === 'pass' && e.lods_complete && !e.validation_stale
      && (e.outputs ?? []).every((o) => o.sha256_on_disk_matches) && (!e.packaged || e.packaged.hashes_match_validation) ? 'pass'
      : e.build_status === 'not_built' || e.build_status === 'incomplete' ? e.build_status : 'fail';
    out.push(e);
  }
  const count = (f) => out.filter(f).length;
  return {
    schema: 'vyracto.kit-validation-report/1', generated_at: new Date().toISOString(),
    note: 'Technical rebuild + validation only; artistic approval is a separate human review. Built GLBs and Fab sources are not in the repository (Fab Standard: internal target only).',
    summary: {
      manifest_kits: kits.length, with_recipe: count((e) => e.kit_id), built_ok: count((e) => e.build_status === 'ok'),
      validation_pass: count((e) => e.validation_status === 'pass'), pass: count((e) => e.status === 'pass'),
      fail: count((e) => e.status === 'fail'), not_built: count((e) => e.status === 'not_built'), incomplete: count((e) => e.status === 'incomplete'),
      packaged: count((e) => e.packaged?.in_catalog), reproducibility_checked: count((e) => e.reproducibility.status !== 'not_checked'),
      reproducible_identical: count((e) => e.reproducibility.status === 'identical'),
    },
    kits: out,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rep = await kitReport();
  const text = JSON.stringify(rep, null, 1) + '\n';
  if (outPath) await writeFile(outPath, text); else process.stdout.write(text);
  console.error(JSON.stringify(rep.summary));
  process.exit(rep.summary.pass === rep.summary.manifest_kits ? 0 : 1);
}
