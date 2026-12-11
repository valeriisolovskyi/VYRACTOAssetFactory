// Repository consistency audit (added by the full-repository consolidation). Static checks only: it
// needs no Blender, no built GLBs and no network, so it runs in CI on every pull request.
//
//   node tools/audit-repo.mjs [--json report.json]      exit 1 if any problem is found
//
// 1. Every assets/<id>/asset.json parses, its id equals its folder, and it passes recipeProblems()
//    from tools/validate.mjs (id, version, lods, budget_class, pivot).
// 2. Every recipe's budget_class, every vegetation species' budget_class and every class used by the
//    kit generator exist in tools/budgets.json, and every budget class has the fields its consumers
//    read (triangles per LOD, max_bytes, height_m, footprint_m).
// 3. Asset ids are unique, and engine.suggested_id values are unique.
// 4. Licence: every recipe is evaluated by tools/lib/license-policy.mjs for every target. Third-party
//    restricted content (Fab Standard) must never be allowed for public and must stay blocked for game
//    while Q1 is open; nothing may be rejected for internal (that means incomplete metadata).
// 5. Megascans kits: the manifest lists exactly the kit recipes, and every kit recipe is Fab Standard.
// 6. Nothing licensed or built is tracked: no third_party/, work/, dist/, public/models/, no .zip, and
//    no .glb/.ktx2 outside the test fixture folders.
// 7. Every relative static import in tracked .mjs files resolves to a tracked file.
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { recipeProblems } from './validate.mjs';
import { evaluateLicense, TARGETS } from './lib/license-policy.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));

export async function audit(root = ROOT) {
  const problems = [];
  const bad = (area, msg) => problems.push({ area, msg });
  const stats = { recipes: 0, by_prefix: {}, kits: 0, licence: {}, budget_classes: 0, species: 0, imports_checked: 0 };

  const budgets = (await readJson(join(root, 'tools', 'budgets.json'))).classes;
  stats.budget_classes = Object.keys(budgets).length;
  for (const [k, b] of Object.entries(budgets)) {
    const ok = Array.isArray(b.triangles) && b.triangles.length > 0 && b.triangles.every((n) => Number.isInteger(n) && n > 0)
      && b.triangles.every((n, i, a) => i === 0 || n <= a[i - 1]) && Number.isInteger(b.max_bytes) && b.max_bytes > 0
      && Array.isArray(b.height_m) && b.height_m.length === 2 && b.height_m[0] < b.height_m[1]
      && Array.isArray(b.footprint_m) && b.footprint_m.length === 2 && b.footprint_m[0] < b.footprint_m[1];
    if (!ok) bad('budgets', `class ${k} is missing or has inconsistent triangles/max_bytes/height_m/footprint_m`);
  }

  // 1-4: recipes
  const ids = (await readdir(join(root, 'assets'), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const suggested = new Map();
  const recipes = new Map();
  for (const id of ids) {
    const p = join(root, 'assets', id, 'asset.json');
    let r;
    try { r = await readJson(p); } catch (e) { bad('recipe', `${id}: cannot read asset.json (${e.code ?? e.message})`); continue; }
    recipes.set(id, r);
    stats.recipes++;
    const prefix = id.split('.')[0];
    stats.by_prefix[prefix] = (stats.by_prefix[prefix] ?? 0) + 1;
    for (const x of recipeProblems(r, id)) bad('recipe', `${id}: ${x}`);
    if (r.budget_class && !Object.hasOwn(budgets, r.budget_class)) bad('budgets', `${id}: budget_class ${r.budget_class} not in tools/budgets.json`);
    const lim = budgets[r.budget_class]?.triangles;
    if (lim && Array.isArray(r.lods)) for (const l of r.lods) if (lim[l] === undefined) bad('budgets', `${id}: LOD${l} has no triangle budget in class ${r.budget_class}`);
    const sid = r.engine?.suggested_id;
    if (sid) {
      if (suggested.has(sid)) bad('ids', `${id}: engine.suggested_id ${sid} also used by ${suggested.get(sid)}`);
      else suggested.set(sid, id);
    }
    const restricted = (r.license?.third_party ?? []).some((t) => t?.license === 'LicenseRef-Fab-Standard') || r.license?.spdx === 'LicenseRef-Fab-Standard';
    for (const t of Object.keys(TARGETS)) {
      const d = evaluateLicense({ ...r, id }, t);
      stats.licence[`${t}:${d.decision}`] = (stats.licence[`${t}:${d.decision}`] ?? 0) + 1;
      if (t === 'internal' && d.decision !== 'allow') bad('licence', `${id}: rejected even for internal (${d.reasons.join('; ')})`);
      if (restricted && t === 'public' && d.decision === 'allow') bad('licence', `${id}: Fab Standard content allowed for public`);
      if (restricted && t === 'game' && d.decision === 'allow') bad('licence', `${id}: Fab Standard content allowed for game while Q1 is open`);
      if (restricted && !d.restricted) bad('licence', `${id}: Fab Standard content not marked restricted for ${t}`);
    }
  }

  // 2b: vegetation species
  const spDir = join(root, 'vegetation', 'species');
  if (existsSync(spDir)) for (const f of (await readdir(spDir)).filter((x) => x.endsWith('.json'))) {
    stats.species++;
    const s = await readJson(join(spDir, f));
    if (!Object.hasOwn(budgets, s.budget_class)) bad('budgets', `vegetation/species/${f}: budget_class ${s.budget_class} not in tools/budgets.json`);
  }

  // 5: kits
  const kitIds = ids.filter((id) => id.startsWith('kit.'));
  stats.kits = kitIds.length;
  const manPath = join(root, 'factory', 'data', 'megascans_kits_manifest.json');
  if (existsSync(manPath)) {
    const man = await readJson(manPath);
    const entries = Array.isArray(man) ? man : (man.kits ?? man.listings ?? man.items ?? []);
    // manifest entries are Fab listings ({ uid, title, zip, size }); each kit recipe records its listing
    // uid as license.third_party[0].id. One recipe per listing, both ways.
    const uids = entries.map((e) => e.uid);
    stats.kit_manifest_entries = entries.length;
    if (new Set(uids).size !== uids.length) bad('kits', 'megascans_kits_manifest.json lists a Fab listing twice');
    const byUid = new Map();
    for (const id of kitIds) {
      const uid = recipes.get(id)?.license?.third_party?.[0]?.id;
      if (byUid.has(uid)) bad('kits', `${id}: Fab listing ${uid} also used by ${byUid.get(uid)}`);
      byUid.set(uid, id);
      if (!uids.includes(uid)) bad('kits', `${id}: Fab listing ${uid} not in megascans_kits_manifest.json`);
    }
    for (const e of entries) if (!byUid.has(e.uid)) bad('kits', `manifest listing ${e.uid} (${e.title}) has no kit recipe`);
  }
  for (const id of kitIds) {
    const r = recipes.get(id);
    const fab = (r?.license?.third_party ?? []).some((t) => t?.license === 'LicenseRef-Fab-Standard');
    if (!fab) bad('kits', `${id}: kit recipe does not declare its Fab Standard third-party source`);
  }

  // 6: tracked files
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const f of tracked) {
    if (/(^|\/)third_party\//.test(f) && !/^tools\/third_party\/[^/]+\.(sh|md)$/.test(f)) bad('tracked', `${f}: licensed third-party sources must not be committed`);
    if (/^(work|dist)\//.test(f) || /(^|\/)public\/models\//.test(f)) bad('tracked', `${f}: build output must not be committed`);
    if (/\.(zip|uasset|umap)$/i.test(f)) bad('tracked', `${f}: source archive / Unreal file must not be committed`);
    if (/\.(glb|ktx2)$/i.test(f) && !/^tools\/test\/validator-output\//.test(f)) bad('tracked', `${f}: built runtime asset outside the test fixtures`);
  }

  // 7: relative imports
  const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm;
  const trackedSet = new Set(tracked);
  for (const f of tracked.filter((x) => /\.(mjs|ts)$/.test(x) && !x.includes('node_modules/'))) {
    const src = await readFile(join(root, f), 'utf8');
    for (const m of src.matchAll(IMPORT)) {
      const spec = m[1] ?? m[2];
      stats.imports_checked++;
      const target = relative(root, resolve(root, dirname(f), spec));
      const candidates = [target, `${target}.ts`, `${target}.mjs`, `${target}.js`, target.replace(/\.js$/, '.ts'), join(target, 'index.ts')];
      if (!candidates.some((c) => trackedSet.has(c))) bad('imports', `${f}: import ${spec} does not resolve to a tracked file`);
    }
  }
  return { ok: problems.length === 0, stats, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await audit();
  const i = process.argv.indexOf('--json');
  if (i > 0) await (await import('node:fs/promises')).writeFile(process.argv[i + 1], JSON.stringify(r, null, 2) + '\n');
  console.log(JSON.stringify(r.stats, null, 1));
  for (const p of r.problems.slice(0, 200)) console.log(`[${p.area}] ${p.msg}`);
  console.log(r.ok ? 'AUDIT PASS' : `AUDIT FAIL: ${r.problems.length} problem(s)`);
  process.exit(r.ok ? 0 : 1);
}
