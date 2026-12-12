// Compression A/B: the same hero views rendered from the factory's raw GLB (float geometry,
// PNG textures) and from the optimised one (Meshopt + quantisation, KTX2 ETC1S/UASTC).
// Two showroom servers are needed: one on the optimised package, one on a copy whose LOD0 URLs
// point at the raw GLBs (see docs/vegetation-quality-spike.md, "Compression").
//   node spikes/vegetation-quality/tools/compression-ab.mjs --opt http://localhost:5190/vegetation.html --raw http://localhost:5191/vegetation.html --out <dir>
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const out = opt('--out', 'dist/vegetation-spike-ab');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function grab(url, id, cam) {
  const page = await browser.newPage({ viewport: { width: 1280 + 320, height: 800 } });
  await page.goto(url);
  await page.waitForFunction(() => window.__veg?.ready, null, { timeout: 600000 });
  await page.evaluate(async ([id, cam]) => { const v = window.__veg; v.setLoop(false); v.setWind(false); await v.setLighting('neutral'); await v.setHero(id); v.camera(cam); v.renderNow(); }, [id, cam]);
  const png = PNG.sync.read(await page.locator('canvas.veg-canvas').screenshot({ type: 'png', timeout: 180000 }));
  await page.close();
  return png;
}
const rows = [];
for (const id of ['veg.tree.spike_hero_plane.v01', 'veg.tree.spike_jacaranda.v01']) {
  for (const cam of ['full', 'detail']) {
    const a = await grab(opt('--raw', 'http://localhost:5191/vegetation.html'), id, cam);
    const b = await grab(opt('--opt', 'http://localhost:5190/vegetation.html'), id, cam);
    let se = 0, changed = 0;
    const n = a.width * a.height;
    for (let i = 0; i < a.data.length; i += 4) {
      let d = 0;
      for (let c = 0; c < 3; c++) { const e = a.data[i + c] - b.data[i + c]; se += e * e; d += Math.abs(e); }
      if (d > 30) changed++;
    }
    const mse = se / (n * 3);
    const psnr = 10 * Math.log10((255 * 255) / Math.max(mse, 1e-9));
    const tag = `${id.replace(/^veg\.tree\./, '').replace(/\./g, '_')}_${cam}`;
    await writeFile(join(out, `${tag}_raw.png`), PNG.sync.write(a));
    await writeFile(join(out, `${tag}_opt.png`), PNG.sync.write(b));
    rows.push({ asset: id, view: cam, psnr_db: +psnr.toFixed(2), pixels_changed_pct: +((changed / n) * 100).toFixed(2) });
    console.log(tag, `PSNR ${psnr.toFixed(2)} dB, ${((changed / n) * 100).toFixed(2)} % pixels differ by > 30/765`);
  }
}
await writeFile(join(out, 'compression-ab.json'), JSON.stringify(rows, null, 2) + '\n');
await browser.close();
