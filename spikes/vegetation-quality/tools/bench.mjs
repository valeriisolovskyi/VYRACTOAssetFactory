// Vegetation spike benchmark: three densities x two cameras x render configurations, plus a
// load/unload leak check. Drives apps/model-showroom/vegetation.html through window.__veg.
//
//   node spikes/vegetation-quality/tools/bench.mjs --url http://localhost:5190/vegetation.html \
//        [--frames 30] [--out dist/vegetation-spike-bench.json] [--gpu]
//
// Without --gpu, Chromium renders with SwiftShader (CPU): draw calls, triangles, memory and
// instance counts are exact, frame times are NOT GPU numbers. With --gpu the script asks Chromium
// for the system GPU (run it on a machine that has one). The renderer string is recorded.
// Frame times come from __veg.bench(): n frames rendered back to back with gl.finish() after each,
// so they include CPU work (LOD/culling) and the full GPU frame, without vsync.
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const url = opt('--url', 'http://localhost:5190/vegetation.html');
const frames = +opt('--frames', 30);
const out = opt('--out', 'dist/vegetation-spike-bench.json');
const gpu = argv.includes('--gpu');
const W = +opt('--w', 1600), H = +opt('--h', 900);

const browser = await chromium.launch({ args: gpu ? ['--ignore-gpu-blocklist', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: W + 320, height: H } });
const console_ = [];
page.on('console', (m) => { if (m.type() === 'error') console_.push(m.text()); });
page.on('pageerror', (e) => console_.push(`pageerror: ${e.message}`));
await page.goto(url);
await page.waitForFunction(() => window.__veg && (window.__veg.ready || window.__veg.error), null, { timeout: 900000 });
const env = await page.evaluate(() => {
  const gl = document.querySelector('canvas.veg-canvas').getContext('webgl2');
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return { userAgent: navigator.userAgent, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR), canvas: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
});
await page.evaluate(() => { window.__veg.setLoop(false); window.__veg.setLighting('neutral'); });
console.log('renderer:', env.renderer);

const CONFIGS = {
  default: { lod: 'auto', cull: true, shadows: true, trans: true, wind: true, ao: false },
  lod0_nocull: { lod: '0', cull: false, shadows: true, trans: true, wind: true, ao: false },
  no_shadows: { lod: 'auto', cull: true, shadows: false, trans: true, wind: true, ao: false },
  no_translucency: { lod: 'auto', cull: true, shadows: true, trans: false, wind: true, ao: false },
  no_wind: { lod: 'auto', cull: true, shadows: true, trans: true, wind: false, ao: false },
  gtao: { lod: 'auto', cull: true, shadows: true, trans: true, wind: true, ao: true },
};
const results = [];
for (const density of ['small', 'medium', 'large']) {
  for (const cam of ['street', 'aerial']) {
    for (const [name, c] of Object.entries(CONFIGS)) {
      if (cam === 'aerial' && !['default', 'lod0_nocull'].includes(name)) continue;
      const r = await page.evaluate(async ([density, cam, c, frames]) => {
        const v = window.__veg;
        await v.setMode('density', density);
        v.camera(cam);
        v.setLod(c.lod); v.setCull(c.cull); v.setShadows(c.shadows); v.setTranslucency(c.trans); v.setWind(c.wind, 1); v.setAO(c.ao);
        v.renderNow(); v.renderNow(); // compile + warm up
        const b = v.bench(frames);
        v.renderNow();
        const s = v.stats();
        v.setAO(false);
        return { ...b, drawCalls: s.drawCalls, triangles: s.triangles, instances: s.instances, materials: s.materials, programs: s.programs, textureMB: s.textureMB, geometryMB: s.geometryMB, lodCounts: s.lodCounts };
      }, [density, cam, c, name === 'lod0_nocull' && density === 'large' ? Math.min(frames, 8) : frames]);
      const planted = { small: 8, medium: 80, large: 400 }[density];
      results.push({ density, planted, camera: cam, config: name, ...r });
      console.log(`${density.padEnd(6)} ${cam.padEnd(6)} ${name.padEnd(15)} ${r.avgMs.toFixed(1).padStart(7)} ms avg ${r.p95Ms.toFixed(1).padStart(7)} p95  ${String(r.drawCalls).padStart(4)} calls ${(r.triangles / 1e6).toFixed(2).padStart(6)} M tris  ${r.instances} inst`);
    }
  }
}
// leak check: dispose and reload every asset three times
await page.evaluate(() => window.__veg.setMode('courtyard'));
const leak = await page.evaluate(() => window.__veg.reloadCycle(3));
console.log('reload x3:', JSON.stringify(leak));
const report = {
  measured_at: new Date().toISOString(),
  environment: { ...env, host: { platform: os.platform(), cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, memGB: Math.round(os.totalmem() / 1e9) }, mode: gpu ? 'system GPU' : 'SwiftShader (CPU) - frame times are not GPU numbers' },
  frames_per_measurement: frames, results, leak, console_errors: console_,
};
await writeFile(out, JSON.stringify(report, null, 2) + '\n');
console.log(`console errors: ${console_.length}; wrote ${out}`);
await browser.close();
