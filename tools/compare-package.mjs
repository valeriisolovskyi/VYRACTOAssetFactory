#!/usr/bin/env node
// Builds a review package that holds an earlier ("before") runtime package next to the current one,
// so the model showroom can show original and improved assets side by side on identical podiums.
//
//   node tools/compare-package.mjs --before <runtime dir> --after <runtime dir> --out <dir> [--label v0.1]
//
// Before entries get the id `before.<id>`, "(before)" in their name and their files under
// assets/before.<id>/. Both entries keep their own validation and art_review records unchanged:
// this tool never approves anything. The output is a viewing aid, not a hand-over package, so it
// writes no manifest.json.
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const before = arg('before');
const after = arg('after');
const out = arg('out');
const label = arg('label', 'before');
if (!before || !after || !out) {
  console.error('usage: compare-package.mjs --before <runtime dir> --after <runtime dir> --out <dir> [--label text]');
  process.exit(2);
}
const B = resolve(before), A = resolve(after), O = resolve(out);
if ([B, A].some((p) => p === O || p.startsWith(O + '/') || O.startsWith(p + '/'))) {
  console.error('--out must not overlap the input packages');
  process.exit(2);
}

const read = async (dir) => JSON.parse(await readFile(join(dir, 'catalog.json'), 'utf8'));
const [cb, ca] = await Promise.all([read(B), read(A)]);
await rm(O, { recursive: true, force: true });
await mkdir(join(O, 'assets'), { recursive: true });

const rewrite = (v, from, to) => (typeof v === 'string' && v.startsWith(`assets/${from}/`) ? `assets/${to}/${v.slice(from.length + 8)}` : v);
const assets = [];
for (const a of ca.assets) {
  await cp(join(A, 'assets', a.id), join(O, 'assets', a.id), { recursive: true });
  assets.push(a);
}
const afterIds = new Set(ca.assets.map((a) => a.id));
for (const a of cb.assets) {
  const id = `before.${a.id}`;
  try { await stat(join(B, 'assets', a.id)); } catch { continue; }
  await cp(join(B, 'assets', a.id), join(O, 'assets', id), { recursive: true });
  const e = structuredClone(a);
  e.id = id;
  e.name = `${a.name} (${label})`;
  e.compare_of = afterIds.has(a.id) ? a.id : null;
  e.lods = (e.lods ?? []).map((l) => ({ ...l, url: rewrite(l.url, a.id, id) }));
  if (Array.isArray(e.previews)) e.previews = e.previews.map((p) => (typeof p === 'string' ? rewrite(p, a.id, id) : { ...p, url: rewrite(p.url, a.id, id) }));
  assets.push(e);
}
const catalog = { ...ca, generatedAt: new Date().toISOString(), comparison: { before: cb.generatedAt ?? null, after: ca.generatedAt ?? null, label }, assets };
await writeFile(join(O, 'catalog.json'), JSON.stringify(catalog, null, 2));
console.log(`compare package: ${ca.assets.length} current + ${assets.length - ca.assets.length} ${label} assets -> ${O}`);
