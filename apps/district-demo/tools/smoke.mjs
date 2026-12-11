#!/usr/bin/env node
// Browser smoke for the district demo. Serves <root> (a folder with district/ = this app's dist and,
// optionally, editor/ = the avatar editor demo with its wardrobe/), then for each district checks:
// assets all load, pedestrians spawn, W walks, Shift runs faster, building walls stop the avatar,
// no page errors. Screenshots go to smoke-out/.
//   node tools/smoke.mjs <root> [--npcs 4]
import { createServer } from 'node:http';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = resolve(process.argv[2] ?? 'dist/..');
const ni = process.argv.indexOf('--npcs');
const npcs = ni > 0 ? Number(process.argv[ni + 1]) : 4;
const outDir = resolve('smoke-out');
await mkdir(outDir, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.png': 'image/png' };
const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  const file = join(root, p);
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const f = (await stat(file)).isDirectory() ? join(file, 'index.html') : file;
    res.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream' }).end(await readFile(f));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/district/`;

let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
for (const district of ['ne', 'coastal']) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${base}?district=${district}&npcs=${npcs}&capture=1&dpr=1`);
  await page.waitForFunction(() => window.__district?.ready || window.__district?.error, null, { timeout: 240000 });
  const err = await page.evaluate(() => window.__district.error ?? null);
  check(`${district}: boots`, !err, err ?? '');
  if (err) continue;
  const st = await page.evaluate(() => window.__district.stats());
  check(`${district}: all kit assets load`, st.missing.length === 0 && st.assets > 10, `${st.assets} assets, ${st.instances} instances, ${(st.lod0TrianglesAllPlacements / 1e6).toFixed(2)} M LOD0 tris (unculled), missing ${st.missing.join(',') || 'none'}`);
  const hasAvatar = st.player !== null;
  check(`${district}: avatar loaded`, hasAvatar, st.avatar);
  if (hasAvatar) {
    await page.waitForFunction((n) => window.__district.stats().walkers >= n, npcs, { timeout: 240000 }).catch(() => {});
    const w = (await page.evaluate(() => window.__district.stats())).walkers;
    check(`${district}: pedestrians walk`, w >= npcs, `${w}/${npcs}`);
    // walk south along the sidewalk (camera behind, facing +z)
    await page.evaluate(() => window.__district.place(9.4, 20, 0, Math.PI, 0.25, 4.5));
    await page.keyboard.down('KeyW');
    await page.evaluate(() => window.__district.frame(30, 1 / 30));
    const walk = await page.evaluate(() => window.__district.stats());
    await page.keyboard.down('ShiftLeft');
    await page.evaluate(() => window.__district.frame(30, 1 / 30));
    const run = await page.evaluate(() => window.__district.stats());
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.up('KeyW');
    const dWalk = walk.player[1] - 20;
    const dRun = run.player[1] - walk.player[1];
    check(`${district}: W walks`, walk.state === 'walk' && dWalk > 1.2 && dWalk < 1.8, `${dWalk.toFixed(2)} m in 1 s, state ${walk.state}`);
    check(`${district}: Shift runs`, run.state === 'run' && dRun > 3.5, `${dRun.toFixed(2)} m in 1 s`);
    await page.screenshot({ path: join(outDir, `${district}_walk.jpg`), quality: 80 });
    // walk east into the building row: must stop at the facade line (x = 11)
    await page.evaluate(() => window.__district.place(9.4, 50, Math.PI / 2, -Math.PI / 2, 0.25, 4.5));
    await page.keyboard.down('KeyW');
    await page.evaluate(() => window.__district.frame(90, 1 / 30));
    await page.keyboard.up('KeyW');
    const wall = await page.evaluate(() => window.__district.stats());
    check(`${district}: building wall blocks`, wall.player[0] < 11, `stopped at x=${wall.player[0].toFixed(2)}`);
  }
  for (const [h, w] of [[21, 'rain'], [6.5, 'snow'], [13, 'fog'], [null, 'live']]) {
    const r = await page.evaluate(([h, w]) => { const r = window.__district.sky(h, w); window.__district.frame(2); return r; }, [h, w]);
    if (h === 21) check(`${district}: night sun below horizon`, r.sun.elevation < -10, `${r.sun.elevation.toFixed(1)}°`);
  }
  check(`${district}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await page.close();
}
await browser.close();
server.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
