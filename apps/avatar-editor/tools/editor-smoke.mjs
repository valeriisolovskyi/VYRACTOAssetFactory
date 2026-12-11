#!/usr/bin/env node
// Browser smoke for the avatar editor: serves dist/ (vite build output, with wardrobe data), clicks
// the avatar's parts, checks that the organizer opens for the right slot, swaps type/colour/size,
// switches body, and writes screenshots to smoke-out/.
//   node tools/editor-smoke.mjs [distDir]
import { createServer } from 'node:http';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const dist = resolve(process.argv[2] ?? 'dist');
const outDir = resolve('smoke-out');
await mkdir(outDir, { recursive: true });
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
const url = `http://127.0.0.1:${server.address().port}/`;

const results = [];
const canon = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? v.map(canon) : Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== null && v[k] !== undefined).map((k) => [k, canon(v[k])]))) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const check = (name, ok, info = '') => {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
await page.waitForFunction(() => window.__editor && ('ready' in window.__editor), null, { timeout: 120000 });
const ready = await page.evaluate(() => window.__editor.ready);
check('editor boots', ready, ready ? '' : await page.evaluate(() => window.__editor.error));
if (!ready) process.exit(1);
await page.evaluate(() => window.__editor.idle());
await page.waitForTimeout(800);
await page.screenshot({ path: join(outDir, '00_start.png') });
const stats = await page.evaluate(() => window.__editor.stats());
check('avatar assembled', stats.items.length >= 2, `${stats.items.join(', ')}; ${stats.tris} tris, ${stats.meshes} meshes`);

// Click every slot's on-screen centre, expect the organizer for that slot.
const worn0 = Object.keys((await page.evaluate(() => window.__editor.config())).outfit);
const slots = await page.$$eval('.org-tab[data-slot]', (b) => b.map((x) => x.dataset.slot).filter((x) => x !== 'skin'));
const clickSlots = slots.filter((s) => worn0.includes(s));
for (const slot of clickSlots) {
  await page.evaluate(() => window.__editor.open(null));
  await page.waitForTimeout(600);
  const pt = await page.evaluate((s) => window.__editor.project(s), slot);
  if (!pt) {
    check(`click ${slot}`, false, 'slot not on avatar');
    continue;
  }
  // The box centre can fall between the legs/feet: search nearby for a pixel on that part.
  let hitPt = null;
  for (const [dx, dy] of [[0, 0], [-20, 0], [20, 0], [-40, 0], [40, 0], [0, -20], [0, 20], [-60, 0], [60, 0], [-30, -20], [30, -20], [-30, 20], [30, 20]]) {
    const q = { x: pt.x + dx, y: pt.y + dy };
    if ((await page.evaluate(({ x, y }) => window.__editor.pick(x, y), q)) === slot) {
      hitPt = q;
      break;
    }
  }
  const picked = hitPt ? slot : null;
  await page.mouse.click((hitPt ?? pt).x, (hitPt ?? pt).y);
  await page.waitForTimeout(700);
  const open = await page.$eval('.organizer', (e) => e.dataset.open);
  const pressed = await page.$eval('.organizer .org-tab[aria-pressed="true"]', (e) => e.dataset.slot).catch(() => null);
  check(`click ${slot} opens organizer`, open === 'true' && pressed === slot, `picked=${picked} tab=${pressed}`);
  await page.screenshot({ path: join(outDir, `10_click_${slot}.png`) });
}

// Swap type, colour, size on 'top'
await page.evaluate(() => window.__editor.open('top'));
await page.waitForTimeout(600);
const opts = await page.$$eval('.org-opt[data-item]', (b) => b.map((x) => x.dataset.item));
const before = await page.evaluate(() => window.__editor.config().outfit.top?.item);
const other = opts.find((o) => o !== before);
if (other) {
  await page.click(`.org-opt[data-item="${other}"]`);
  await page.evaluate(() => window.__editor.idle());
  const after = await page.evaluate(() => window.__editor.config().outfit.top?.item);
  check('swap top type', after === other, `${before} -> ${after}`);
}
// GPU memory stays flat while the same items are swapped back and forth (instances dispose what
// they own; templates are cached), and a failing change leaves the avatar as it was.
{
  const items = await page.evaluate(() => window.__editor.stats().items);
  const topNow = await page.evaluate(() => window.__editor.config().outfit.top.item);
  const alt = opts.find((o) => o !== topNow);
  const cycle = async () => {
    for (let k = 0; k < 3; k++) {
      await page.evaluate((x) => window.__editor.setItem('top', x), alt);
      await page.waitForTimeout(150);
      await page.evaluate((x) => window.__editor.setItem('top', x), topNow);
      await page.waitForTimeout(150);
    }
    return page.evaluate(() => window.__editor.memory());
  };
  const m1 = await cycle();
  const m2 = await cycle();
  check('swaps do not grow GPU memory', m2.geometries <= m1.geometries && m2.textures <= m1.textures, `${JSON.stringify(m1)} -> ${JSON.stringify(m2)}`);
  const cfgNow = await page.evaluate(() => window.__editor.config());
  const err = await page.evaluate((c) => window.__editor.apply({ ...c, outfit: { ...c.outfit, top: { item: 'item.top.does_not_exist', color: null, size: 'M' } } }).then(() => null, (e) => e.message), cfgNow);
  const after = await page.evaluate(() => window.__editor.stats().items);
  check('failed change keeps the avatar', !!err && JSON.stringify(after) === JSON.stringify(items), err ?? 'no error');
}
await page.click('.org-swatch[data-color="#c0392b"]');
await page.click('.org-size[data-size="XL"]');
await page.evaluate(() => window.__editor.idle());
const top = await page.evaluate(() => window.__editor.config().outfit.top);
check('colour + size applied', top?.color === '#c0392b' && top?.size === 'XL', JSON.stringify(top));
await page.waitForTimeout(500);
await page.screenshot({ path: join(outDir, '20_top_red_xl.png') });

for (const [slot, color] of [['bottom', '#f2f1ec'], ['feet', '#f1c40f'], ['hair', '#c0442b']]) {
  if (!slots.includes(slot)) continue;
  await page.evaluate((s) => window.__editor.open(s), slot);
  await page.waitForTimeout(500);
  await page.click(`.org-swatch[data-color="${color}"]`);
  await page.evaluate(() => window.__editor.idle());
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(outDir, `21_${slot}_colour.png`) });
}

// Body switch keeps the outfit
const bodies = await page.$$eval('#body option', (o) => o.map((x) => x.value));
if (bodies.length > 1) {
  const cfgBefore = await page.evaluate(() => window.__editor.config().outfit);
  await page.selectOption('#body', bodies[bodies.length - 1]);
  await page.evaluate(() => window.__editor.idle());
  await page.waitForTimeout(800);
  const cfgAfter = await page.evaluate(() => window.__editor.config().outfit);
  check('body switch keeps outfit', JSON.stringify(cfgBefore) === JSON.stringify(cfgAfter), bodies.at(-1));
  await page.screenshot({ path: join(outDir, '30_other_body.png') });
}

// Height slider
await page.evaluate(() => window.__editor.open(null));
await page.$eval('#height', (e) => { e.value = '1.1'; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(700);
const h = await page.evaluate(() => window.__editor.config().height);
const label = await page.$eval('#heightOut', (e) => e.textContent);
check('height slider', h === 1.1 && /\d+ см/.test(label), `${h} ${label}`);
await page.screenshot({ path: join(outDir, '35_height_tall.png') });
await page.$eval('#height', (e) => { e.value = '0.9'; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(700);
await page.screenshot({ path: join(outDir, '35_height_short.png') });

// Build slider
await page.$eval('#build', (e) => { e.value = '1'; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(700);
check('build slider', (await page.evaluate(() => window.__editor.config().build)) === 1);
await page.screenshot({ path: join(outDir, '36_build_heavy.png') });
await page.$eval('#build', (e) => { e.value = '-1'; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(700);
await page.screenshot({ path: join(outDir, '36_build_slim.png') });

// Saved avatars + wardrobe
await page.evaluate(() => localStorage.removeItem('vyracto.avatar-editor.avatars.v1'));
await page.evaluate(() => localStorage.removeItem('vyracto.avatar-editor.outfits.v1'));
await page.click('#library');
await page.fill('.lib-name', 'Тест');
await page.click('.lib-save-btn');
const savedCfg = await page.evaluate(() => window.__editor.config());
await page.click('.org-tab[data-tab="outfits"]');
await page.click('.lib-save-btn');
await page.waitForTimeout(300);
await page.screenshot({ path: join(outDir, '37_library.png') });
await page.click('#random');
await page.evaluate(() => window.__editor.idle());
await page.click('.org-tab[data-tab="avatars"]');
await page.click('.lib-card .lib-use');
await page.evaluate(() => window.__editor.idle());
const loaded = await page.evaluate(() => window.__editor.config());
check('saved avatar loads back', same(loaded, savedCfg), same(loaded, savedCfg) ? '' : JSON.stringify(canon(loaded)) + ' VS ' + JSON.stringify(canon(savedCfg)));
await page.click('#random');
await page.evaluate(() => window.__editor.idle());
const beforeWear = await page.evaluate(() => window.__editor.config());
await page.click('.org-tab[data-tab="outfits"]');
await page.click('.lib-card .lib-use');
await page.evaluate(() => window.__editor.idle());
const worn = await page.evaluate(() => window.__editor.config());
check('outfit from wardrobe keeps body + hair', worn.body === beforeWear.body && JSON.stringify(worn.outfit.hair) === JSON.stringify(beforeWear.outfit.hair) && worn.outfit.top?.item === savedCfg.outfit.top?.item, `${worn.body} ${worn.outfit.top?.item}`);
await page.click('#library');
await page.waitForTimeout(400);

// Skin tone (click on the face opens the skin panel)
await page.evaluate(() => window.__editor.open('skin'));
await page.waitForTimeout(600);
await page.click('.org-swatch[data-color="#f6dcc8"]');
await page.evaluate(() => window.__editor.idle());
check('skin tone', (await page.evaluate(() => window.__editor.config().skin)) === '#f6dcc8');
await page.waitForTimeout(400);
await page.screenshot({ path: join(outDir, '38_skin_light.png') });
await page.click('.org-swatch[data-color="#4a2a19"]');
await page.waitForTimeout(400);
await page.screenshot({ path: join(outDir, '38_skin_dark.png') });

// Animation preview
await page.evaluate(() => window.__editor.open(null));
const anims = await page.$$eval('.animbar button', (b) => b.map((x) => x.dataset.anim));
check('animation buttons', anims.includes('walk') && anims.includes('dance'), anims.join(','));
for (const a of ['dance', 'run', 'fold_arms']) {
  if (!anims.includes(a)) continue;
  await page.click(`.animbar button[data-anim="${a}"]`);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(outDir, `39_anim_${a}.png`) });
}
await page.click('.animbar button[data-anim="idle"]');

// Women's body with skirt + heels (heel pose from vyr_item.pose)
if (bodies.includes('body.woman.a')) {
  await page.selectOption('#body', 'body.woman.a');
  await page.evaluate(() => window.__editor.idle());
  for (const [slot, item] of [['bottom', 'item.bottom.skirt_midi'], ['feet', 'item.feet.heels'], ['hair', 'hair.bun']]) {
    await page.evaluate((s) => window.__editor.open(s), slot);
    await page.waitForTimeout(300);
    const sel = `.org-opt[data-item="${item}"]`;
    if (await page.$(sel)) {
      await page.click(sel);
      await page.evaluate(() => window.__editor.idle());
    }
  }
  const cfgW = await page.evaluate(() => window.__editor.config());
  check('woman body + skirt + heels', cfgW.body.startsWith('body.woman.a') && cfgW.outfit.feet?.item === 'item.feet.heels', `${cfgW.outfit.bottom?.item} ${cfgW.outfit.feet?.item}`);
  await page.evaluate(() => window.__editor.open(null));
  await page.waitForTimeout(1000);
  await page.screenshot({ path: join(outDir, '41_woman_skirt_heels.png') });
  await page.evaluate(() => window.__editor.open('feet'));
  await page.waitForTimeout(1000);
  await page.screenshot({ path: join(outDir, '42_heels_close.png') });
}

// Accessories + face items: wear the first option of each, then a full build switch (figure bodies)
await page.selectOption('#body', bodies[0]);
await page.evaluate(() => window.__editor.idle());
const accSlots = (await page.$$eval('.org-tab[data-slot]', (b) => b.map((x) => x.dataset.slot))).filter((s) => ['head', 'eyes', 'ears', 'neck', 'wrist', 'bag', 'beard', 'brows'].includes(s));
for (const s of accSlots) {
  await page.evaluate((x) => window.__editor.open(x), s);
  await page.waitForTimeout(250);
  const first = await page.$('.org-opt[data-item]');
  if (first) await first.click();
  await page.evaluate(() => window.__editor.idle());
}
const accCfg = await page.evaluate(() => window.__editor.config().outfit);
check('accessories worn', accSlots.length > 0 && accSlots.every((s) => accCfg[s]), accSlots.join(','));
await page.evaluate(() => window.__editor.open('eyes'));
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, '43_accessories_head.png') });
await page.evaluate(() => window.__editor.open(null));
await page.$eval('#build', (e) => { e.value = '1'; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(300);
await page.evaluate(() => window.__editor.idle());
const heavyBody = await page.evaluate(() => window.__editor.config().body);
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, '44_heavy_figure.png') });
await page.$eval('#build', (e) => { e.value = '-1'; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(300);
await page.evaluate(() => window.__editor.idle());
await page.waitForTimeout(900);
await page.screenshot({ path: join(outDir, '44_slim_figure.png') });
const slimBody = await page.evaluate(() => window.__editor.config().body);
check('figure bodies', /slim/.test(slimBody) && /heavy/.test(heavyBody), `${heavyBody} / ${slimBody}`);
const st = await page.evaluate(() => window.__editor.stats());
console.log(`kit: ${st.tris} tris, ${st.meshes} meshes`);
await page.$eval('#build', (e) => { e.value = '0'; e.dispatchEvent(new Event('input')); });
await page.evaluate(() => window.__editor.idle());

// Random looks
for (let i = 0; i < 3; i++) {
  await page.evaluate(() => window.__editor.open(null));
  await page.click('#random');
  await page.evaluate(() => window.__editor.idle());
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(outDir, `40_random_${i}.png`) });
}
const glErrors = errors.filter((e) => !/favicon/.test(e));
check('no console errors', glErrors.length === 0, glErrors.slice(0, 3).join(' | '));
await browser.close();
server.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
