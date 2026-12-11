#!/usr/bin/env node
// Fit matrix: every logical wardrobe item on every body (base and figure variants) through the
// runtime's own checks (skeleton compatibility + rest-pose fit, src/runtime/rig.ts), in a headless
// browser against a built editor with wardrobe data. Writes smoke-out/fit-matrix.json and prints a
// summary; exit 1 if any combination fails.  node tools/fit-matrix.mjs [distDir] [bodyId ...]
// --cross A B: instead, put every item made for body A on body B as is (no variant choice), to see
// what the checks refuse; written to smoke-out/fit-cross-A-B.json, always exits 0.
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const argv = process.argv.slice(2);
const ci = argv.indexOf('--cross');
const cross = ci >= 0 ? argv.splice(ci, 3).slice(1) : null;
const dist = resolve(argv[0] ?? 'dist');
const only = argv.slice(1);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm' };
const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  const file = join(dist, p || 'index.html');
  if (!file.startsWith(dist)) return res.writeHead(403).end();
  try {
    const f = (await stat(file)).isDirectory() ? join(file, 'index.html') : file;
    res.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream' }).end(await readFile(f));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, r));
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
await page.goto(`http://127.0.0.1:${server.address().port}/?fit=report`);
await page.waitForFunction(() => window.__editor && 'ready' in window.__editor, null, { timeout: 120000 });
if (!(await page.evaluate(() => window.__editor.ready))) {
  console.error('editor did not boot:', await page.evaluate(() => window.__editor.error));
  process.exit(1);
}
const rows = cross
  ? await page.evaluate(async ([from, to]) => {
      const idx = await (await fetch('wardrobe/index.json')).json();
      const out = [];
      for (const it of idx.items.filter((i) => i.role !== 'body' && i.body === from)) {
        try {
          const r = await window.__editor.checkExact(to, it.id);
          out.push({ body: to, logical: it.logical, item: it.id, ok: !r.fit?.problems.length, fit: r.fit });
        } catch (e) {
          out.push({ body: to, logical: it.logical, item: it.id, ok: false, fit: null, error: e.message });
        }
      }
      return out;
    }, cross)
  : await page.evaluate((b) => window.__editor.fitMatrix(b.length ? b : undefined), only);
await browser.close();
server.close();
await mkdir('smoke-out', { recursive: true });
await writeFile(cross ? `smoke-out/fit-cross-${cross.join('-')}.json` : 'smoke-out/fit-matrix.json', JSON.stringify(rows, null, 1));
const bad = rows.filter((r) => !r.ok);
const fmt = (f) => (f ? `pen ${(f.penetration * 100).toFixed(1)}% float ${(f.floating * 100).toFixed(1)}% box +${f.boxOverflow.toFixed(2)} m` : '');
for (const r of bad) console.log(`FAIL ${r.body} ${r.logical} -> ${r.item ?? '-'}: ${r.error ?? r.fit?.problems.join('; ')} ${fmt(r.fit)}`);
console.log(`${rows.length - bad.length}/${rows.length} item x body combinations pass (${new Set(rows.map((r) => r.body)).size} bodies)`);
process.exit(bad.length && !cross ? 1 : 0);
