// Smoke test + screenshots of a built wardrobe editor folder.
//   node tools/wardrobe/editor-smoke.mjs dist/wardrobe-editor /tmp/we [looks.json]
// looks.json: [{"body": "body.man.b", "items": {"hair": "hair.afro", "top": null}, "colors": {"top": [0.7,0.18,0.16]}, "view": [azimuth, distance]}]
// Exits 1 on any page error, failed request or editor error status.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// playwright from the repo, else the machine-wide copy (cloud containers)
const pw = (await import('playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js'))).default;
const [dir, outPrefix, looksFile] = process.argv.slice(2);
const looks = looksFile ? JSON.parse(fs.readFileSync(looksFile, 'utf8')) : [{}];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary' };
const root = path.resolve(dir);
const srv = http.createServer((q, res) => {
  const p = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (!p.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); res.end(d); });
}).listen(0);
const port = srv.address().port;
const browser = await pw.chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
page.on('requestfailed', (r) => problems.push('requestfailed: ' + r.url()));
page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
await page.goto(`http://localhost:${port}/index.html`);
await page.waitForFunction('window.__wardrobe?.ready', null, { timeout: 240000 });
let i = 0;
for (const look of looks) {
  await page.evaluate(async (lk) => {
    const w = window.__wardrobe;
    if (lk.body) w.state.body = lk.body;
    Object.assign(w.state.items, lk.items || {});
    Object.assign(w.state.colors, lk.colors || {});
    Object.assign(w.state.sizes, lk.sizes || {});
    await w.rebuild();
    const [az, dist] = lk.view || [0.35, 4.3];
    w.camera.position.set(Math.sin(az) * dist, 1.3, Math.cos(az) * dist);
    w.camera.position.y = lk.camY ?? 1.2;
    if (lk.targetY !== undefined) { w.controls.target.set(0, lk.targetY, 0); }
    if (lk.targetY === undefined) w.controls.target.set(0, 0.95, 0);
    w.controls.update();
  }, look);
  await page.waitForTimeout(1500);
  const st = await page.textContent('#status');
  if (/ошибка/.test(st)) problems.push(`look ${i}: ${st}`);
  await page.screenshot({ path: `${outPrefix}_${i}.png` });
  console.log(`look ${i}: ${st}`);
  i++;
}
await browser.close();
srv.close();
if (problems.length) { console.log(problems.join('\n')); process.exit(1); }
console.log('editor smoke: OK');
