// Screenshots + measurements of the vegetation showroom (headless Chromium via Playwright).
//   node spikes/vegetation-quality/tools/shots.mjs --url http://localhost:5190/vegetation.html --out <dir> [--only name,...] [--bench]
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const url = opt('--url', 'http://localhost:5190/vegetation.html');
const out = opt('--out', 'dist/vegetation-spike-shots');
const only = opt('--only', '')?.split(',').filter(Boolean);
const W = +opt('--w', 1600), H = +opt('--h', 1000);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: W + 320, height: H }, deviceScaleFactor: 1 });
const log = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') log.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', (e) => log.push(`pageerror: ${e.message}`));
await page.goto(url);
await page.waitForFunction(() => window.__veg && (window.__veg.ready || window.__veg.error), null, { timeout: 600000 });
const err = await page.evaluate(() => window.__veg.error);
if (err) { console.error('page error:', err); process.exit(1); }
const veg = (fn, ...a) => page.evaluate(fn, ...a);
await veg(() => window.__veg.setLoop(false));
const canvas = page.locator('canvas.veg-canvas');
async function shot(name, setup, arg) {
  if (only?.length && !only.includes(name)) return;
  await veg(setup, arg);
  await veg(async () => { window.__veg.pauseWind(true); window.__veg.windTime(3.0); window.__veg.renderNow(); });
  await veg(() => window.__veg.renderNow());
  await canvas.screenshot({ timeout: 180000,  path: join(out, `${name}.jpg`), type: 'jpeg', quality: 88 });
  console.log('shot', name);
}
const ids = await veg(() => window.__veg.catalog.map((a) => a.id));
const SHOTS = {
  courtyard_eye_neutral: async () => { await window.__veg.setLighting('neutral'); await window.__veg.setMode('courtyard'); window.__veg.camera('eye'); },
  courtyard_overview_neutral: async () => { await window.__veg.setMode('courtyard'); window.__veg.camera('overview'); },
  courtyard_eye_warm: async () => { await window.__veg.setLighting('warm'); await window.__veg.setMode('courtyard'); window.__veg.camera('eye'); },
  courtyard_eye_overcast: async () => { await window.__veg.setLighting('overcast'); await window.__veg.setMode('courtyard'); window.__veg.camera('eye'); },
  courtyard_bed_neutral: async () => { await window.__veg.setLighting('neutral'); await window.__veg.setMode('courtyard'); window.__veg.camera('bed'); },
  courtyard_under_neutral: async () => { await window.__veg.setMode('courtyard'); window.__veg.camera('under'); },
  courtyard_under_no_translucency: async () => { window.__veg.setTranslucency(false); await window.__veg.setMode('courtyard'); window.__veg.camera('under'); },
  courtyard_eye_neutral_gtao: async () => { window.__veg.setTranslucency(true); window.__veg.setAO(true); await window.__veg.setMode('courtyard'); window.__veg.camera('eye'); },
  courtyard_overview_warm: async () => { window.__veg.setAO(false); await window.__veg.setLighting('warm'); await window.__veg.setMode('courtyard'); window.__veg.camera('overview'); },
  courtyard_overview_overcast: async () => { await window.__veg.setLighting('overcast'); await window.__veg.setMode('courtyard'); window.__veg.camera('overview'); },
  lod_plane_lod0: async () => { await window.__veg.setLighting('neutral'); await window.__veg.setHero('veg.tree.spike_hero_plane.v01'); window.__veg.setLod('0'); window.__veg.camera('full'); },
  lod_plane_lod1: async () => { window.__veg.setLod('1'); window.__veg.camera('full'); },
  lod_plane_lod2: async () => { window.__veg.setLod('2'); window.__veg.camera('full'); },
  density_large_street: async () => { window.__veg.setLod('auto'); await window.__veg.setMode('density', 'large'); window.__veg.camera('street'); },
  density_large_aerial: async () => { window.__veg.camera('aerial'); },
};
for (const [name, fn] of Object.entries(SHOTS)) await shot(name, fn);
for (const id of ids) {
  for (const cam of ['full', 'canopy', 'detail']) {
    await shot(`hero_${id.replace(/^veg\.(tree|plant)\./, '').replace(/\./g, '_')}_${cam}`, async ([id, cam]) => { await window.__veg.setLighting('neutral'); await window.__veg.setHero(id); window.__veg.camera(cam); }, [id, cam]);
  }
}
// Wind check: same view at two wind times, with wind on and off. Changed pixels prove the
// vertex animation runs (on) and that nothing else moves (off).
if (!only?.length || only.includes('wind_check')) {
  const { PNG } = require('pngjs');
  const grab = async (t, on) => {
    await veg(([t, on]) => { window.__veg.setWind(on, 1); window.__veg.windTime(t); window.__veg.renderNow(); }, [t, on]);
    return PNG.sync.read(await canvas.screenshot({ timeout: 180000, type: 'png' }));
  };
  await veg(async () => { await window.__veg.setMode('courtyard'); window.__veg.camera('eye'); });
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 24) n++; return n / (a.width * a.height); };
  const on = diff(await grab(1.0, true), await grab(2.5, true));
  const off = diff(await grab(1.0, false), await grab(2.5, false));
  await veg(() => window.__veg.setWind(true, 1));
  const msg = `wind check: changed pixels between t=1.0 s and t=2.5 s: wind on ${(on * 100).toFixed(2)} %, wind off ${(off * 100).toFixed(2)} %`;
  console.log(msg);
  await writeFile(join(out, 'wind_check.txt'), msg + '\n');
}
await writeFile(join(out, 'console.txt'), log.join('\n') + '\n');
console.log(`console errors/warnings: ${log.length}`);
await browser.close();
