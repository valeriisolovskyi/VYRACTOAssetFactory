#!/usr/bin/env node
// Repeatable district-demo benchmark (report schema vyracto.district-demo.bench/1, README "Benchmark").
//   node tools/bench.mjs <root with district/ (+ editor/)> [--district ne|coastal] [--quality low|medium|high]
//        [--seconds 20] [--warmup 2] [--max-frames N] [--npcs 4] [--gpu] [--headed] [--out bench-out]
// Without --gpu Chromium renders with SwiftShader (software): the report says so in `evidence` and those
// numbers are NOT GPU performance. --gpu asks Chromium for the hardware GPU (use on a real machine,
// ideally --headed); the report's environment.gpu shows what was actually used, so a silent fallback to
// software is still labelled software. Exit 1 if the demo fails to start or the bench throws.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const root = resolve(argv.find((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--')) ?? '.');
const district = opt('--district', 'ne');
const quality = opt('--quality', 'medium');
const seconds = Number(opt('--seconds', 20));
const warmup = Number(opt('--warmup', 2));
const maxFrames = Number(opt('--max-frames', 100000));
const npcs = Number(opt('--npcs', 4));
const gpu = argv.includes('--gpu');
const outDir = resolve(opt('--out', 'bench-out'));

const args = gpu
  ? ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default', '--enable-features=Vulkan']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const srv = await serve(root);
const browser = await chromium.launch({ headless: !argv.includes('--headed'), args });
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${srv.url}district/?district=${district}&quality=${quality}&npcs=${npcs}&weather=clear&time=13`);
  await page.waitForFunction(() => window.__district?.ready || window.__district?.error, null, { timeout: 600000 });
  const err = await page.evaluate(() => window.__district.error ?? null);
  if (err) throw new Error(`demo did not start: ${err}`);
  const report = await page.evaluate((o) => window.__district.bench(o), { seconds, warmup, maxFrames });
  report.runner = { tool: 'tools/bench.mjs', requested_gpu: gpu, chromium: browser.version(), page_errors: errors };
  await mkdir(outDir, { recursive: true });
  const file = join(outDir, `bench-${district}-${quality}-${report.environment.software_renderer ? 'software' : 'gpu'}.json`);
  await writeFile(file, JSON.stringify(report, null, 2) + '\n');
  const f = report.frames;
  console.log(`${report.evidence} | ${report.environment.gpu} | ${f.frames} frames | avg ${f.avg_fps} fps | 1% low ${f.low_1pct_fps} fps | cpu ${f.cpu_ms.avg} ms | gpu ${f.gpu_ms?.avg ?? 'n/a'} ms | ${f.draw_calls.avg} calls | ${f.triangles.avg} tris`);
  console.log(`report: ${file}`);
} catch (e) {
  console.error(e.message);
  code = 1;
} finally {
  await browser.close();
  srv.close();
}
process.exit(code);
