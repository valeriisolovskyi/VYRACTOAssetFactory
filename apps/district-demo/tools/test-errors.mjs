#!/usr/bin/env node
// Controlled-failure checks for the built district demo: every broken start must end in one error
// overlay with window.__district.error set and ready === false, never in a partially working scene.
//   node tools/test-errors.mjs <dist dir of a packed demo>
// Cases: a valid pack boots (control), required GLB corrupt (GLTFLoader parse error), no pack report,
// failed pack report, required asset absent from the pack, required GLB not loadable (404), WebGL
// unavailable. In CI the dist is built from tools/make-fixture-assets.mjs stand-ins.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const dist = resolve(process.argv[2] ?? 'dist');
const report = JSON.parse(await readFile(join(dist, 'models', 'pack-report.json'), 'utf8'));
const required = report.included.find((i) => i.kind === 'required' && i.id.startsWith('bld.ne.'))?.id;
if (!required) throw new Error('need a packed demo with a required NE building in models/pack-report.json');

const cases = [
  { name: 'valid pack boots (control case)', ok: true, mutate: async () => {} },
  { name: 'required GLB corrupt (GLTF parse fails)', expect: new RegExp(`не загрузились: .*${required.replaceAll('.', '\\.')}`), mutate: (d) => writeFile(join(d, 'models', `${required}.glb`), 'glTF\u0002\u0000\u0000\u0000garbage') },
  { name: 'no pack report', expect: /не упаковано/, mutate: (d) => rm(join(d, 'models', 'pack-report.json')) },
  { name: 'failed pack report', expect: /завершилась с ошибкой/, mutate: (d) => writeFile(join(d, 'models', 'pack-report.json'), JSON.stringify({ ...report, ok: false })) },
  {
    name: 'required asset rejected by the packer', expect: new RegExp(`Нет обязательных ассетов: .*${required.replaceAll('.', '\\.')}`),
    mutate: (d) => writeFile(join(d, 'models', 'pack-report.json'), JSON.stringify({ ...report, included: report.included.filter((i) => i.id !== required), rejected: [{ id: required, kind: 'required', problems: ['test'] }] })),
  },
  { name: 'required GLB not loadable', expect: new RegExp(`не загрузились: .*${required.replaceAll('.', '\\.')}`), mutate: (d) => rm(join(d, 'models', `${required}.glb`)) },
  { name: 'WebGL unavailable', expect: /WebGL 2 недоступен/, mutate: async () => {}, args: ['--disable-webgl', '--disable-webgl2', '--disable-3d-apis'] },
];

let failed = 0;
for (const c of cases) {
  const root = await mkdtemp(join(tmpdir(), 'dd-err-'));
  await cp(dist, join(root, 'district'), { recursive: true });
  await c.mutate(join(root, 'district'));
  const srv = await serve(root);
  const browser = await chromium.launch({ args: c.args ?? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
    await page.goto(`${srv.url}district/?district=ne&capture=1`);
    await page.waitForFunction(() => window.__district?.ready || window.__district?.error, null, { timeout: 240000 });
    const st = await page.evaluate(() => ({ ready: window.__district.ready, error: window.__district.error ?? null, overlay: document.querySelector('.fatal')?.textContent ?? null }));
    const ok = c.ok ? st.ready === true && !st.error && !st.overlay : st.ready === false && c.expect.test(st.error ?? '') && !!st.overlay;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}: ${st.error}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${c.name}: ${e.message}`);
  } finally {
    await browser.close();
    srv.close();
    await rm(root, { recursive: true, force: true });
  }
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
