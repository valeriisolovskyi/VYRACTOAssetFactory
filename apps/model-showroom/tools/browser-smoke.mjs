// Browser smoke test for a running showroom (dev or preview server). Uses Playwright with
// Chromium, like tools/browser-check.mjs at the repository root. Not part of `npm test` because it
// needs a browser and a runtime package.
//
//   node tools/browser-smoke.mjs --url http://localhost:5180/ [--out shots/] [--local-glb file.glb]
//        [--broken-catalog runtime/catalog-broken.json]
//
// Checks: catalog loads, every catalog asset loads without console errors, KTX2 textures are
// GPU-compressed, orbit/zoom/reset change the camera, switching assets twice leaves the same GPU
// resource counts (no accumulation), comparison mode, optional local animated GLB, optional
// broken catalog (missing GLB / bad path / corrupt texture must show errors).
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const BASE = args.url ?? 'http://localhost:5180/';
const OUT = resolve(args.out ?? 'smoke-shots');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 960 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

const idle = async (timeout = 120000) => {
  await page.waitForFunction(() => {
    const o = document.querySelector('.overlay');
    return o && (o.hidden || !o.classList.contains('is-loading'));
  }, null, { timeout });
  await page.waitForTimeout(400);
};
const gpu = () => page.evaluate(() => window.__showroom.gpu());
const cam = () => page.evaluate(() => window.__showroom.camera());
const shot = (name) => page.screenshot({ path: join(OUT, `${name}.png`) });

// 1. Gallery
await page.goto(BASE);
await page.waitForSelector('.card', { timeout: 30000 });
const ids = await page.$$eval('.card', (cs) => cs.map((c) => c.dataset.id));
check('catalog lists assets', ids.length > 0, `${ids.length} assets`);
check('badges keep tech and art separate', (await page.$$('.card .badge-tech')).length === ids.length && (await page.$$('.card .badge-art')).length === ids.length);

// 2. Every asset loads
const firstPass = {};
for (const id of ids) {
  const before = consoleErrors.length;
  await page.evaluate((i) => window.__showroom.select(i), id);
  await idle();
  const err = await page.$eval('.overlay', (o) => (o.classList.contains('is-error') && !o.hidden ? o.textContent : ''));
  const details = await page.$eval('.details', (d) => d.textContent);
  const m = /(\d+) in file · (\d+) GPU-compressed/.exec(details);
  check(`load ${id}`, !err && consoleErrors.length === before, err || (m ? `${m[2]}/${m[1]} textures GPU-compressed` : ''));
  if (m && Number(m[1]) > 0) check(`KTX2 transcoded ${id}`, Number(m[2]) > 0);
  firstPass[id] = await gpu();
}

// 3. GPU resources do not accumulate: load everything again and compare counts per asset.
let stable = true;
const diffs = [];
for (const id of ids) {
  await page.evaluate((i) => window.__showroom.select(i), id);
  await idle();
  const g = await gpu();
  if (g.geometries !== firstPass[id].geometries || g.textures !== firstPass[id].textures) {
    stable = false;
    diffs.push(`${id}: ${firstPass[id].geometries}/${firstPass[id].textures} -> ${g.geometries}/${g.textures}`);
  }
}
check('no GPU resource accumulation across switches', stable, stable ? `geometries/textures identical on 2nd pass for ${ids.length} assets` : diffs.join('; '));

// 4. Camera controls on a hero asset
const hero = ids.find((i) => i.startsWith('bld.')) ?? ids[0];
await page.evaluate((i) => window.__showroom.select(i), hero);
await idle();
await shot('01-single-building');
const box = await page.$eval('.viewport-canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
const c0 = await cam();
await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 220, cy + 30, { steps: 8 }); await page.mouse.up();
await page.waitForTimeout(600);
const c1 = await cam();
check('orbit drag moves the camera', JSON.stringify(c0.position) !== JSON.stringify(c1.position));
const dist = (c) => Math.hypot(...c.position.map((v, i) => v - c.target[i]));
await page.mouse.move(cx, cy); await page.mouse.wheel(0, -600);
await page.waitForTimeout(800);
const c2 = await cam();
check('wheel zooms in', dist(c2) < dist(c1), `${dist(c1).toFixed(1)} -> ${dist(c2).toFixed(1)} m`);
await page.mouse.move(cx, cy); await page.mouse.down({ button: 'right' }); await page.mouse.move(cx + 120, cy, { steps: 6 }); await page.mouse.up({ button: 'right' });
await page.waitForTimeout(600);
const c3 = await cam();
check('right-drag pans the target', JSON.stringify(c3.target) !== JSON.stringify(c2.target));
await page.click('text=Reset camera');
await page.waitForTimeout(300);
const c4 = await cam();
check('reset camera restores the framing', Math.abs(dist(c4) - dist(c0)) < 0.01 * dist(c0) && c4.target.every((v, i) => Math.abs(v - c0.target[i]) < 1e-3));

const tree = ids.find((i) => i.startsWith('veg.'));
if (tree) { await page.evaluate((i) => window.__showroom.select(i), tree); await idle(); await shot('02-single-tree'); }
const bench = ids.find((i) => i.includes('bench'));
if (bench) {
  await page.evaluate((i) => window.__showroom.select(i), bench); await idle();
  await page.click('text=Studio');
  await page.waitForTimeout(300);
  await shot('03-single-bench-studio-panel');
  await page.click('text=Studio');
}

// 5. Comparison
const props = ids.filter((i) => i.startsWith('prop.')).slice(0, 4);
if (props.length > 1) {
  await page.goto('about:blank');
  await page.goto(`${BASE}#compare=${props.join(',')}`);
  await page.waitForSelector('.card');
  await page.waitForFunction((n) => window.__showroom.state().exhibits.length === n, props.length, { timeout: 120000 });
  await idle();
  const labels = await page.$$eval('.label-name', (ls) => ls.map((l) => l.textContent));
  check('comparison shows one labelled podium per asset', labels.length === props.length, labels.join(', '));
  await shot('04-compare-props');
  await page.click('.seg:text("Single")');
  await page.waitForFunction(() => window.__showroom.state().mode === 'single' && window.__showroom.state().exhibits.length === 1, null, { timeout: 60000 });
  check('return to single presentation', true);
}

// 5b. Street lighting preset (sky background, low sun, AO composer) renders through the UI select
{
  await page.click('.tool:text("Studio")');
  await page.selectOption('select[aria-label="Lighting"]', 'street');
  const f0 = await page.evaluate(() => window.__showroom.frames());
  await page.waitForTimeout(1500);
  const f1 = await page.evaluate(() => window.__showroom.frames());
  const calls = (await page.evaluate(() => window.__showroom.gpu())).calls;
  await shot('04b-street-lighting');
  check('street lighting preset renders', f1 > f0 && calls > 1, `${f1 - f0} frames, ${calls} draw calls per frame`);
  await page.selectOption('select[aria-label="Lighting"]', 'neutral');
  await page.click('.tool:text("Studio")');
}

// 6. Local animated GLB
if (args['local-glb']) {
  await page.setInputFiles('input[type=file]', resolve(args['local-glb']));
  await page.waitForSelector('.anim-bar:not([hidden])', { timeout: 120000 });
  await idle();
  const clips = await page.$$eval('.anim-bar option', (os) => os.map((o) => o.value));
  check('animation clips listed from the file', clips.length > 0, clips.join(', '));
  const walk = clips.find((c) => c === 'walk');
  if (walk) await page.selectOption('.anim-bar select', walk);
  await page.waitForTimeout(1500);
  await shot('05-local-npc-walk');
  const before = await page.evaluate(() => window.__showroom.frames());
  await page.click('.anim-bar .tool');
  const paused = await page.$eval('.anim-bar .tool', (b) => b.textContent);
  check('play/pause toggles', paused === 'Play', `button now "${paused}"`);
  check('render loop running', (await page.evaluate(() => window.__showroom.frames())) > before);
}

// 7. Broken catalog: errors, not fake previews
if (args['broken-catalog']) {
  await page.goto(`${BASE}?catalog=${encodeURIComponent(args['broken-catalog'])}`);
  await page.waitForSelector('.card');
  const issues = await page.$eval('.gallery-issues', (e) => e.textContent);
  check('invalid path entry is skipped and reported', /skipped/.test(issues), issues.trim().slice(0, 120));
  for (const [id, re] of [['test.missing_glb', /not found/i], ['test.corrupt_texture', /texture/i]]) {
    if (!(await page.$(`.card[data-id="${id}"]`))) continue;
    await page.evaluate((i) => window.__showroom.select(i), id);
    await page.waitForSelector('.overlay.is-error:not([hidden])', { timeout: 60000 });
    const t = await page.$eval('.overlay', (o) => o.textContent);
    const exhibits = await page.evaluate(() => window.__showroom.state().exhibits.length);
    check(`${id} shows an error and no model`, re.test(t) && exhibits === 0, t.slice(0, 140));
    await shot(`06-error-${id}`);
  }
  await page.goto(`${BASE}?catalog=${encodeURIComponent('runtime/does-not-exist.json')}`);
  await page.waitForSelector('.gallery-state');
  check('missing catalog shows the empty state', /No runtime package found/.test(await page.$eval('.gallery-state', (e) => e.textContent)));
  await shot('07-empty-state');
}

// 8. ?catalog= is limited to the page's own origin
{
  const requested = [];
  const onReq = (r) => { if (r.url().startsWith('http://cross-origin.invalid/')) requested.push(r.url()); };
  page.on('request', onReq);
  await page.goto(`${BASE}?catalog=${encodeURIComponent('http://cross-origin.invalid/catalog.json')}`);
  await page.waitForSelector('.gallery-state');
  const t = await page.$eval('.gallery-state', (e) => e.textContent);
  check('cross-origin ?catalog= is refused, not fetched', /origin/.test(t) && requested.length === 0, `${t.trim().slice(0, 120)}; requests: ${requested.length}`);
  page.off('request', onReq);
}

const unexpected = consoleErrors.filter((e) => !/404|Couldn't load texture|load failed|compare load failed|Failed to load resource|catalog/.test(e));
check('no unexpected console errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
