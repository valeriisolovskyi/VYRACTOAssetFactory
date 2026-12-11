#!/usr/bin/env node
// Avatar integration smoke for the district demo (runs in CI with fixture data): the built demo +
// a wardrobe at ../editor/wardrobe/ must give a player avatar with body, hair, clothing and a rigid
// accessory assembled by the PR #13 runtime (rig + fit checks passing), an animation that moves the
// bones, pedestrians dressed from the same wardrobe, and no console errors.
//   node tools/test-avatar.mjs <dist dir of a packed demo> <wardrobe dir>
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const dist = resolve(process.argv[2] ?? 'dist');
const wardrobe = resolve(process.argv[3] ?? 'fixture-wardrobe');
const root = await mkdtemp(join(tmpdir(), 'dd-avatar-'));
await cp(dist, join(root, 'district'), { recursive: true });
await cp(wardrobe, join(root, 'editor', 'wardrobe'), { recursive: true });
const srv = await serve(root);
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
};
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  // Live weather (api.weather.gov) may be unreachable from a sandbox; that is not an avatar error.
  const failedUrls = [];
  page.on('requestfailed', (r) => failedUrls.push(r.url()));
  // The editor's saved look (same origin) adds the glasses: a rigid mesh hanging from the head bone.
  await page.addInitScript(() =>
    localStorage.setItem(
      'vyracto.avatar-editor.config.v1',
      JSON.stringify({
        schema: 'vyracto.avatar-config', schemaVersion: 1, body: 'body.man.a',
        outfit: { hair: { item: 'hair.fade', color: null, size: 'M' }, top: { item: 'item.top.tee_basic', color: '#3366cc', size: 'L' }, bottom: { item: 'item.bottom.jeans', color: null, size: 'M' }, feet: { item: 'item.feet.sneakers', color: null, size: 'M' }, eyes: { item: 'item.eyes.glasses', color: null, size: 'M' } },
      }),
    ),
  );
  await page.goto(`${srv.url}district/?district=ne&npcs=3&quality=low&weather=clear`);
  await page.waitForFunction(() => window.__district?.ready || window.__district?.error, null, { timeout: 240000 });
  const boot = await page.evaluate(() => ({ ready: window.__district.ready, error: window.__district.error ?? null }));
  check('demo boots with the wardrobe', boot.ready === true && !boot.error, boot.error ?? '');
  const a0 = await page.evaluate(() => window.__district.avatar());
  check('player source is the editor look', (await page.evaluate(() => window.__district.stats().avatar)) === 'из редактора');
  const want = ['hair.fade.man_a', 'item.bottom.jeans.man_a', 'item.eyes.glasses.man_a', 'item.feet.sneakers.man_a', 'item.top.tee_basic.man_a'];
  check('body + hair + clothing + accessory assembled', JSON.stringify([...(a0?.items ?? [])].sort()) === JSON.stringify(want), (a0?.items ?? []).join(', '));
  check('rigid accessory kept next to skinned meshes', a0?.meshes === 6, `${a0?.meshes} meshes (body, hair, top, bottom, shoes, glasses)`);
  check('rig + fit checks pass for every worn slot', a0 && Object.values(a0.fit).every((p) => Array.isArray(p) && p.length === 0), JSON.stringify(a0?.fit));
  check('animation clips present', a0?.clips?.includes('idle') && a0?.clips?.includes('walk'), (a0?.clips ?? []).join(','));
  await page.waitForTimeout(1500);
  const a1 = await page.evaluate(() => window.__district.avatar());
  check('animation moves the bones', a1.pose !== a0.pose, a1.clip);
  await page.waitForFunction(() => window.__district.avatar()?.npcs.length >= 3, null, { timeout: 120000 }).catch(() => {});
  const a2 = await page.evaluate(() => window.__district.avatar());
  check('pedestrians dressed from the wardrobe', a2.npcs.length >= 3 && a2.npcs.every((n) => n >= 3), JSON.stringify(a2.npcs));
  const offline = failedUrls.length > 0 && failedUrls.every((u) => u.startsWith('https://api.weather.gov/'));
  const real = errors.filter((e) => !(offline && /^Failed to load resource/.test(e)));
  check('no console errors', real.length === 0, real.slice(0, 3).join(' | '));
} catch (e) {
  failed++;
  console.log(`FAIL ${e.message}`);
} finally {
  await browser.close();
  srv.close();
  await rm(root, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
