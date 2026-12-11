// Runtime compatibility check in a real browser: loads every packaged asset with the same
// three.js version (0.187.0) and the same loader set-up as the City Engine
// (GLTFLoader + MeshoptDecoder + KTX2Loader with the Basis transcoder, ACES Filmic, exposure 1.3,
// sRGB output), renders it, and records load time, draw calls, triangles and the KTX2 transcode
// target. Headless Chromium here renders WebGL2 with SwiftShader (CPU), so frame times are not
// device performance numbers; the check proves the files decode and render.
//
//   node tools/browser-check.mjs [asset-id ...]     (default: everything in dist/runtime/manifest.json)
//   node tools/browser-check.mjs --scene <scene.json>   street demo composition (see factory/scenes)
//   node tools/browser-check.mjs --crowd <crowd.json>   animated NPC crowd (SkeletonUtils.clone + AnimationMixer)
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.ktx2': 'image/ktx2' };

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000}</style>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script></head>
<body><script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Sky } from 'three/addons/objects/Sky.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
const W = 1280, H = 800;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.3;   // City Engine settings
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);
const ktx2 = new KTX2Loader().setTranscoderPath('/node_modules/three/examples/jsm/libs/basis/').detectSupport(renderer);
const gltf = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);

function stage(sunDir) {
  const scene = new THREE.Scene();
  const sky = new Sky(); sky.scale.setScalar(4000);
  const u = sky.material.uniforms; u.turbidity.value = 3; u.rayleigh.value = 1.4; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8;
  const sun = new THREE.Vector3(...sunDir).normalize(); u.sunPosition.value.copy(sun);
  scene.add(sky);
  const pm = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene(); envScene.add(sky.clone());
  scene.environment = pm.fromScene(envScene, 0.02).texture; scene.environmentIntensity = 0.3;
  const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x8a7a66, 0.15); scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff1dc, 1.7); key.position.copy(sun).multiplyScalar(80); key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0005; key.shadow.normalBias = 0.06;
  const s = key.shadow.camera; s.left = s.bottom = -40; s.right = s.top = 40; s.near = 1; s.far = 300; s.updateProjectionMatrix(); scene.add(key); scene.add(key.target);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x8c877f, roughness: 0.95 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.name = 'ground'; scene.add(ground);
  return scene;
}
function prepare(obj) {
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
}
async function load(url) {
  const t0 = performance.now();
  const g = await gltf.loadAsync(url);
  return { scene: g.scene, animations: g.animations, ms: Math.round(performance.now() - t0) };
}
function snap() { return renderer.domElement.toDataURL('image/png'); }

window.checkAsset = async (url, view) => {
  const scene = stage(view.sun ?? [-0.55, 0.45, 0.7]);
  const { scene: obj, animations, ms } = await load(url);
  prepare(obj); scene.add(obj);
  // skinned characters: pose with a clip (engine uses AnimationMixer), measure the posed bounds
  let clips = null;
  if (animations.length) {
    clips = animations.map((a) => ({ name: a.name, seconds: +a.duration.toFixed(3), tracks: a.tracks.length }));
    const mixer = new THREE.AnimationMixer(obj);
    const clip = animations.find((a) => a.name === (view.clip ?? 'walk')) ?? animations[0];
    mixer.clipAction(clip).play(); mixer.update(view.clipTime ?? 0.3);
    obj.updateMatrixWorld(true);
  }
  const box = new THREE.Box3().setFromObject(obj); const size = box.getSize(new THREE.Vector3()); const c = box.getCenter(new THREE.Vector3());
  const cam = new THREE.PerspectiveCamera(view.fov ?? 40, W / H, 0.1, 3000);
  const dist = Math.max(size.x, size.y, size.z) * (view.distance ?? 1.55);
  const dir = new THREE.Vector3(...(view.dir ?? [-0.55, 0.12, 1])).normalize();
  cam.position.copy(c).addScaledVector(dir, dist); cam.position.y = Math.max(view.eye ?? 1.7, cam.position.y);
  cam.lookAt(c.x, c.y * (view.aimY ?? 0.9), c.z);
  renderer.info.reset(); renderer.render(scene, cam);
  const info = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries };
  let format = null; obj.traverse((o) => { if (o.isMesh && o.material.map && !format) format = o.material.map.format; });
  const names = { [THREE.RGBA_BPTC_Format]: 'BPTC (BC7)', [THREE.RGBA_ASTC_4x4_Format]: 'ASTC 4x4', [THREE.RGB_ETC2_Format]: 'ETC2 RGB', [THREE.RGBA_ETC2_EAC_Format]: 'ETC2 RGBA', [THREE.RGBA_S3TC_DXT5_Format]: 'S3TC DXT5', [THREE.RGB_S3TC_DXT1_Format]: 'S3TC DXT1', [THREE.RGBAFormat]: 'RGBA (uncompressed)' };
  return { loadMs: ms, clips, size: size.toArray().map((v) => +v.toFixed(3)), info, ktx2Target: format == null ? null : (names[format] ?? String(format)), image: snap() };
};

window.checkScene = async (comp) => {
  const scene = stage(comp.sun ?? [-0.5, 0.42, 0.75]);
  const cache = new Map(); const loads = {};
  for (const p of comp.place) {
    if (!cache.has(p.url)) { const r = await load(p.url); cache.set(p.url, r.scene); loads[p.url] = r.ms; }
    const o = cache.get(p.url).clone(); prepare(o);
    o.position.set(...p.at); o.rotation.y = (p.rotY ?? 0) * Math.PI / 180; if (p.scale) o.scale.setScalar(p.scale);
    scene.add(o);
  }
  const out = [];
  for (const v of comp.views) {
    const cam = new THREE.PerspectiveCamera(v.fov ?? 50, W / H, 0.1, 3000);
    cam.position.set(...v.pos); cam.lookAt(...v.target);
    renderer.render(scene, cam); renderer.info.reset(); renderer.render(scene, cam);
    out.push({ name: v.name, info: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }, image: snap() });
  }
  return { loads, views: out };
};
// NPC crowd: SkeletonUtils.clone per instance + one AnimationMixer each (the straightforward engine path)
window.checkCrowd = async (comp) => {
  const scene = stage(comp.sun ?? [-0.5, 0.5, 0.7]);
  const loaded = new Map(); const loads = {};
  const mixers = [];
  for (const p of comp.place) {
    if (!loaded.has(p.url)) { const r = await load(p.url); loaded.set(p.url, r); loads[p.url] = r.ms; }
    const src = loaded.get(p.url);
    const o = SkeletonUtils.clone(src.scene); prepare(o);
    o.position.set(...p.at); o.rotation.y = (p.rotY ?? 0) * Math.PI / 180;
    scene.add(o);
    const m = new THREE.AnimationMixer(o);
    const clip = src.animations.find((a) => a.name === p.clip) ?? src.animations[0];
    m.clipAction(clip).play(); m.update(p.t ?? 0); mixers.push(m);
  }
  const out = [];
  for (const v of comp.views) {
    const cam = new THREE.PerspectiveCamera(v.fov ?? 40, W / H, 0.1, 3000);
    cam.position.set(...v.pos); cam.lookAt(...v.target);
    renderer.info.reset(); renderer.render(scene, cam);
    out.push({ name: v.name, info: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }, image: snap() });
  }
  const t0 = performance.now(); for (let i = 0; i < 30; i++) for (const m of mixers) m.update(1 / 30);
  return { loads, views: out, mixerUpdateMsPerFrame: +((performance.now() - t0) / 30).toFixed(3), instances: mixers.length };
};
window.ready = true;
</script></body></html>`;

function serve() {
  const server = createServer(async (req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
    const path = normalize(join(ROOT, url));
    if (!path.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    try {
      const body = await readFile(path);
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

async function main() {
  const args = process.argv.slice(2);
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + '/');
  await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const outDir = join(ROOT, 'dist', 'runtime', 'browser-check');
  await mkdir(outDir, { recursive: true });
  const report = { checkedAt: new Date().toISOString(), three: '0.187.0', renderer: 'headless Chromium, WebGL2 via SwiftShader (CPU)', results: [] };
  const gl = await page.evaluate(() => { const c = document.createElement('canvas').getContext('webgl2'); return c ? c.getParameter(c.VERSION) : null; });
  report.webgl = gl;

  const save = async (name, dataUrl) => { const p = join(outDir, `${name}.png`); await writeFile(p, Buffer.from(dataUrl.split(',')[1], 'base64')); return p.replace(ROOT + '/', ''); };
  if (args[0] === '--scene' || args[0] === '--crowd') {
    const comp = JSON.parse(await readFile(args[1], 'utf8'));
    // entries may name a packaged asset by "asset" or "id" instead of a url
    const man = JSON.parse(await readFile(join(ROOT, 'dist', 'runtime', 'manifest.json'), 'utf8'));
    for (const p of comp.place) {
      if (p.url) continue;
      const e = man.assets.find((a) => a.id === (p.asset ?? p.id));
      if (!e) throw new Error(`scene asset ${p.asset ?? p.id} is not packaged`);
      p.url = `/dist/runtime/${e.url}`;
    }
    const r = await page.evaluate(([c, crowd]) => (crowd ? window.checkCrowd(c) : window.checkScene(c)), [comp, args[0] === '--crowd']);
    if (r.mixerUpdateMsPerFrame != null) { report.mixerUpdateMsPerFrame = r.mixerUpdateMsPerFrame; report.instances = r.instances; }
    for (const v of r.views) report.results.push({ scene: comp.name, view: v.name, info: v.info, screenshot: await save(`${comp.name}_${v.name}`, v.image) });
    report.loads = r.loads;
  } else {
    const man = JSON.parse(await readFile(join(ROOT, 'dist', 'runtime', 'manifest.json'), 'utf8'));
    const want = args.length ? man.assets.filter((a) => args.some((id) => a.id === id || a.id.startsWith(id + '.lod'))) : man.assets;
    for (const a of want) {
      const t0 = Date.now();
      const view = a.id.startsWith('veg.') ? { dir: [0, 0.05, 1], distance: 1.25, aimY: 0.85 }
        : a.id.startsWith('npc.') ? { dir: [0.45, 0.02, 1], distance: 2.3, aimY: 0.6, eye: 1.2, fov: 35 }
        : { dir: [-0.6, 0.1, 1], distance: 1.35, aimY: 0.75 };
      const errBefore = errors.length;
      try {
        const r = await page.evaluate(([u, v]) => window.checkAsset(u, v), [`/dist/runtime/${a.url}`, view]);
        const shot = await save(a.id, r.image);
        delete r.image;
        report.results.push({ id: a.id, status: errors.length === errBefore ? 'pass' : 'fail', ...r, wallMs: Date.now() - t0, screenshot: shot, errors: errors.slice(errBefore) });
      } catch (e) {
        report.results.push({ id: a.id, status: 'fail', error: String(e), errors: errors.slice(errBefore) });
      }
      const last = report.results.at(-1);
      console.log(`${a.id}: ${last.status} load ${last.loadMs ?? '-'} ms, ${last.info?.calls ?? '-'} draw calls, ${last.info?.triangles ?? '-'} tris, KTX2 -> ${last.ktx2Target ?? '-'}`);
    }
  }
  report.consoleErrors = errors;
  await writeFile(join(outDir, args[0] === '--scene' ? 'scene-report.json' : args[0] === '--crowd' ? 'crowd-report.json' : 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
  server.close();
  if (report.results.some((r) => r.status === 'fail')) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
