// Vegetation quality spike showroom (docs/vegetation-quality-spike.md).
// Reads the spike runtime package (spikes/vegetation-quality/package-spike.mjs) through the same
// /runtime/ route, GLB loader (Meshopt + KTX2) and dispose helpers as the model showroom.
//
// Views: hero (one asset, close-ups), courtyard (urban composition), density (5-10 / 50-100 /
// 250-500 instances). Controls: lighting preset, wind on/off + strength, translucency, ambient
// occlusion, shadows, LOD mode, culling, alpha-to-coverage, tone mapping. A stats panel shows the
// technical numbers; art approval is a separate, always-pending human decision.
// window.__veg exposes the same controls for the screenshot and benchmark scripts.
import { Box3, Vector3, type MeshStandardMaterial } from 'three';
import { AssetLoader, type LoadedAsset } from '../loaders/AssetLoader';
import { disposeObject } from '../viewer/dispose';
import { buildCourtyard, type Courtyard } from './courtyard';
import { VegetationKind } from './planting';
import { measure, percentile, type SceneStats } from './stats';
import { LIGHTING, VegStage, type LightingKey, type ToneKey } from './stage';
import { windUniforms } from './wind';
import './vegetation.css';

interface CatalogLod { lod: number; url: string; triangles: number; bytes: number; draw_calls: number; textures: { name: string; px: number[] | null; bytes: number; mime: string }[] }
interface CatalogAsset {
  id: string; name: string; category: string; lods: CatalogLod[]; dimensions_m: { width_x: number; height_y: number; depth_z: number };
  license: { spdx: string; attribution: string | null }; source: { type?: string; origin?: string; title?: string };
  validation: { status: string; errors: number; warnings: number; issues?: string[] };
  art_review: { status: string };
  vegetation: { lod_switch_m?: number[]; spike: { role: string; origin: string; wind: { bend: number; flutter: number }; internal_only: boolean } };
}

type Mode = 'hero' | 'courtyard' | 'density';
type Density = 'small' | 'medium' | 'large';
const DENSITY_COUNT: Record<Density, number> = { small: 8, medium: 80, large: 400 };

const app = document.getElementById('app')!;
app.innerHTML = `
<div class="veg-view" id="view"></div>
<aside class="veg-panel">
  <h1>Vegetation quality spike</h1>
  <p class="veg-pending">Visual approval: <b>PENDING</b> (human art review). Numbers below are technical only.</p>
  <section><h2>View</h2>
    <div class="row" id="modes"></div>
    <label>Asset <select id="asset"></select></label>
    <label>Camera <select id="cam"></select></label>
    <label>Density <select id="density"><option value="small">Small (8)</option><option value="medium">Medium (80)</option><option value="large">Large (400)</option></select></label>
  </section>
  <section><h2>Lighting</h2>
    <label>Preset <select id="light">${Object.entries(LIGHTING).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select></label>
    <label>Tone mapping <select id="tone"><option value="aces">ACES filmic (engine)</option><option value="agx">AgX</option><option value="neutral">Khronos neutral</option></select></label>
    <label><input type="checkbox" id="shadows" checked> Sun shadows</label>
    <label><input type="checkbox" id="ao"> Ambient occlusion (GTAO)</label>
  </section>
  <section><h2>Foliage</h2>
    <label><input type="checkbox" id="wind" checked> Wind</label>
    <label>Wind strength <input type="range" id="windI" min="0" max="3" step="0.1" value="1"></label>
    <label><input type="checkbox" id="trans" checked> Leaf translucency</label>
    <label><input type="checkbox" id="a2c"> Alpha to coverage (MSAA)</label>
    <label>LOD <select id="lod"><option value="auto">Auto (distance)</option><option value="0">Force LOD0</option><option value="1">Force LOD1</option><option value="2">Force LOD2</option></select></label>
    <label><input type="checkbox" id="cull" checked> Per-instance culling</label>
  </section>
  <section><h2>Technical</h2><table id="stats"></table></section>
  <section><h2>Asset</h2><div id="info"></div></section>
  <p class="veg-status" id="status">Loading…</p>
</aside>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $('view');
const statusEl = $('status');
const runtimeBase = new URL('runtime/', location.href).href;
const stage = new VegStage(view, runtimeBase);
const loader = new AssetLoader(stage.renderer, new URL('basis/', location.href).href);

let catalog: CatalogAsset[] = [];
const kinds = new Map<string, VegetationKind>();
const loaded = new Map<string, LoadedAsset[]>();
let courtyard: Courtyard | null = null;
let mode: Mode = 'courtyard';
let density: Density = 'small';
let heroId = '';
let cullEnabled = true;
const errors: string[] = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
const origError = console.error.bind(console);
console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')); origError(...a); };

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

async function loadKinds() {
  for (const a of catalog) {
    const lods: LoadedAsset[] = [];
    for (const l of [...a.lods].sort((x, y) => x.lod - y.lod)) lods.push(await loader.load(new URL(l.url, runtimeBase).href));
    loaded.set(a.id, lods);
    const isTree = a.category.includes('tree');
    const kind = new VegetationKind({
      id: a.id, lods, wind: a.vegetation.spike.wind,
      switchM: a.vegetation.lod_switch_m ?? [0],
      cullM: isTree ? 400 : a.dimensions_m.height_y > 0.6 ? 90 : 60,
    }, 512);
    kinds.set(a.id, kind);
    stage.scene.add(kind.root);
  }
}

function disposeKinds() {
  for (const k of kinds.values()) k.dispose();
  for (const lods of loaded.values()) for (const l of lods) disposeObject(l.scene);
  kinds.clear();
  loaded.clear();
}

const byRole = (role: string) => catalog.filter((a) => a.vegetation.spike.role === role).map((a) => a.id);

function plantCourtyard() {
  for (const k of kinds.values()) k.clear();
  const r = rng(42);
  const put = (id: string | undefined, x: number, y: number, z: number, scale = 1) => {
    if (!id) return;
    kinds.get(id)?.add({ position: new Vector3(x, y, z), yaw: r() * Math.PI * 2, scale: scale * (0.9 + r() * 0.2) });
  };
  const soil = 0.4;
  const [hero] = byRole('hero_deciduous_tree');
  const [jac] = byRole('flowering_tree');
  const [shrub] = byRole('ornamental_shrub');
  const [grass] = byRole('decorative_grass');
  const bed = byRole('flower_bed');
  const find = (s: string) => bed.find((id) => id.includes(s));
  put(hero, -9, soil, -6);
  put(hero, 9, soil, -6);
  put(jac, 0, soil, 6);
  for (let i = 0; i < 6; i++) put(shrub, -14 + (r() - 0.5) * 0.6, soil, 4 + i * 1.9);
  // decorative grass clusters: 5 tufts each, so a clump reads as one full plant
  for (let c = 0; c < 6; c++) {
    const cz = -0.2 + c * 2.15, cx = 14 + (c % 2 ? 0.35 : -0.35);
    for (let k = 0; k < 5; k++) put(grass, cx + (r() - 0.5) * 0.5, soil, cz + (r() - 0.5) * 0.5, 1.15 + r() * 0.25);
  }
  // flower bed: boxwood edge, sea thrift front, gazania drifts, periwinkle filler
  for (let i = 0; i < 30; i++) put(find('rosemary'), -8.6 + i * 0.59, soil, -12.85);
  for (let i = 0; i < 48; i++) put(find('sea_thrift'), -8.6 + i * 0.36 + (r() - 0.5) * 0.15, soil, -11.15 + (r() - 0.5) * 0.15);
  for (let i = 0; i < 44; i++) put(find('gazania'), -8.5 + r() * 17, soil, -12.2 + r() * 0.8);
  for (let i = 0; i < 14; i++) put(byRole('ground_cover')[0], -8.2 + r() * 16.4, soil, -12.0 + r() * 0.9);
  for (let i = 0; i < 26; i++) put(find('chamomile'), -8.5 + r() * 17, soil, -12.3 + r() * 1.0);
  // groundcover rings under the trees
  for (const [cx, cz, rad] of [[-9, -6, 2.2], [9, -6, 2.2], [0, 6, 3.0]] as const) {
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + r() * 0.3;
      put(byRole('ground_cover')[0], cx + Math.cos(a) * rad * (0.6 + r() * 0.35), soil, cz + Math.sin(a) * rad * (0.6 + r() * 0.35));
    }
  }
}

/** Density bench: plants on a jittered grid over the courtyard and the plaza around it. */
function plantDensity(n: number) {
  for (const k of kinds.values()) k.clear();
  const r = rng(7 + n);
  const ids = catalog.map((a) => a.id);
  // mix by role: trees are a minority, ground plants the majority (like real planting)
  const weights = catalog.map((a) => (a.category.includes('tree') ? 0.6 : a.vegetation.spike.role === 'flower_bed' ? 1.4 : 1));
  const wsum = weights.reduce((a, b) => a + b, 0);
  const side = Math.ceil(Math.sqrt(n));
  const span = Math.min(90, 8 + side * 4.2);
  for (let i = 0; i < n; i++) {
    let u = r() * wsum, k = 0;
    while (u > weights[k]! && k < ids.length - 1) u -= weights[k++]!;
    if (n <= 10) k = i % ids.length; // small: one of each
    const gx = (i % side) / Math.max(side - 1, 1) - 0.5, gz = Math.floor(i / side) / Math.max(side - 1, 1) - 0.5;
    kinds.get(ids[k]!)!.add({ position: new Vector3(gx * span + (r() - 0.5) * 2, 0, gz * span + (r() - 0.5) * 2 + 4), yaw: r() * 6.283, scale: 0.85 + r() * 0.3 });
  }
}

function plantHero() {
  for (const k of kinds.values()) k.clear();
  kinds.get(heroId)?.add({ position: new Vector3(0, 0, 0), yaw: 0.6, scale: 1 });
}

const CAMS: Record<Mode, Record<string, () => void>> = {
  hero: {
    full: () => frameHero(1.0, 0.45),
    canopy: () => frameHero(0.45, 0.72),
    detail: () => frameHero(0.18, 0.62),
    under: () => { const h = heroHeight(); setCam(new Vector3(h * 0.18, 1.6, h * 0.12), new Vector3(0, h * 0.75, 0)); },
  },
  courtyard: {
    eye: () => setCam(new Vector3(3, 1.7, 15), new Vector3(-2, 4, -4)),
    overview: () => setCam(new Vector3(6, 20, 36), new Vector3(0, 2, -3)),
    bed: () => setCam(new Vector3(-3.5, 1.5, -8.2), new Vector3(0.5, 0.4, -12)),
    under: () => setCam(new Vector3(-6.5, 1.6, -3.5), new Vector3(-9, 8, -7)),
  },
  density: {
    street: () => setCam(new Vector3(0, 1.7, 48), new Vector3(0, 3, 0)),
    aerial: () => setCam(new Vector3(55, 45, 60), new Vector3(0, 0, 0)),
  },
};

function heroHeight() {
  const k = kinds.get(heroId);
  return k ? k.height : 2;
}
function frameHero(frac: number, lookAt: number) {
  const k = kinds.get(heroId);
  if (!k) return;
  const box = new Box3().setFromObject(loaded.get(heroId)![0]!.scene);
  const size = box.getSize(new Vector3());
  const h = Math.max(size.y, size.x * 0.8);
  const dist = (h * frac) / (2 * Math.tan((stage.camera.fov * Math.PI) / 360)) * 1.15;
  const target = new Vector3(0, size.y * lookAt, 0);
  setCam(target.clone().add(new Vector3(0.55, 0.12, 0.83).normalize().multiplyScalar(dist)), target);
}
function setCam(eye: Vector3, target: Vector3) {
  stage.camera.position.copy(eye);
  stage.controls.target.copy(target);
  stage.camera.near = Math.max(0.02, eye.distanceTo(target) * 0.01);
  stage.camera.far = 900;
  stage.camera.updateProjectionMatrix();
  stage.controls.update();
}

async function setMode(m: Mode, d: Density = density) {
  mode = m;
  density = d;
  if (m === 'hero') {
    plantHero();
    stage.shadowFocus = { centre: new Vector3(0, 0, 0), radius: Math.max(heroHeight() * 0.8, 3) };
    if (courtyard) courtyard.group.visible = false;
    heroGround(true);
  } else if (m === 'courtyard') {
    plantCourtyard();
    stage.shadowFocus = { centre: new Vector3(0, 0, -2), radius: 28 };
    if (courtyard) courtyard.group.visible = true;
    heroGround(false);
  } else {
    plantDensity(DENSITY_COUNT[d]);
    stage.shadowFocus = { centre: new Vector3(0, 0, 4), radius: 48 };
    if (courtyard) courtyard.group.visible = false; // open plaza: plants only, no architecture overlap
    heroGround(true);
  }
  stage.fitSun();
  fillCams();
  CAMS[m][Object.keys(CAMS[m])[0]!]!();
  renderInfo();
}

// Hero ground: the courtyard paving alone (architecture hidden) so the plant reads on its own.
let heroGroundMesh: import('three').Object3D | null = null;
function heroGround(on: boolean) {
  if (!courtyard) return;
  if (!heroGroundMesh) heroGroundMesh = courtyard.group.children.find((c) => (c as { geometry?: { type: string } }).geometry?.type === 'PlaneGeometry') ?? null;
  if (heroGroundMesh && on) {
    heroGroundMesh.removeFromParent();
    stage.scene.add(heroGroundMesh);
  } else if (heroGroundMesh && !on && heroGroundMesh.parent !== courtyard.group) {
    heroGroundMesh.removeFromParent();
    courtyard.group.add(heroGroundMesh);
  }
}

function fillCams() {
  const sel = $<HTMLSelectElement>('cam');
  sel.innerHTML = Object.keys(CAMS[mode]).map((k) => `<option>${k}</option>`).join('');
}

function setWind(on: boolean, intensity?: number) {
  windUniforms.uWindEnabled.value = on ? 1 : 0;
  if (intensity !== undefined) windUniforms.uWindIntensity.value = intensity;
}
function setTranslucency(on: boolean) {
  windUniforms.uTranslucency.value = on ? 1 : 0;
}
function setAlphaToCoverage(on: boolean) {
  for (const k of kinds.values()) for (const m of k.materials()) {
    const s = m as MeshStandardMaterial;
    if (s.alphaTest > 0) { s.alphaToCoverage = on; s.needsUpdate = true; }
  }
}
function setLod(v: string) {
  for (const k of kinds.values()) k.forceLod = v === 'auto' ? null : Number(v);
}

function stats(): SceneStats & { lodCounts: Record<string, number[]> } {
  const s = measure(stage.scene, stage.renderer, stage.frameMs, stage.scene.environment ? [stage.scene.environment] : []);
  const lodCounts: Record<string, number[]> = {};
  let plants = 0;
  for (const [id, k] of kinds) { lodCounts[id] = [...k.lastCounts]; plants += k.lastCounts.reduce((a, b) => a + b, 0); }
  return { ...s, instances: plants, lodCounts };
}

function renderStats() {
  const s = stats();
  const rows: [string, string][] = [
    ['Frame time', `${s.frameMsAvg.toFixed(1)} ms avg, ${s.frameMsP95.toFixed(1)} ms p95 (${s.fps.toFixed(0)} fps)`],
    ['Draw calls', `${s.drawCalls} (incl. shadow pass)`],
    ['Triangles', `${(s.triangles / 1e6).toFixed(2)} M (incl. shadow pass)`],
    ['Plants drawn', `${s.instances}`],
    ['Materials / programs', `${s.materials} / ${s.programs}`],
    ['Textures (GPU est.)', `${s.textures}, ${s.textureMB.toFixed(1)} MB`],
    ['Geometry (GPU est.)', `${s.geometryMB.toFixed(1)} MB`],
    ['Shadow map', `${stage.sun.shadow.mapSize.x}² (${((stage.sun.shadow.mapSize.x ** 2 * 4) / 1048576).toFixed(0)} MB)`],
    ['LOD instances', Object.entries(s.lodCounts).filter(([, c]) => c.some((x) => x)).map(([id, c]) => `${id.replace(/^veg\.(tree|plant)\./, '')}: ${c.join('/')}`).join('<br>')],
  ];
  $('stats').innerHTML = rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('');
}

function renderInfo() {
  const a = catalog.find((x) => x.id === (mode === 'hero' ? heroId : heroId));
  if (!a) return;
  const lods = a.lods.map((l) => `LOD${l.lod}: ${l.triangles.toLocaleString()} tris, ${(l.bytes / 1e6).toFixed(2)} MB`).join('<br>');
  $('info').innerHTML = `<b>${a.name}</b><br><code>${a.id}</code><br>Role: ${a.vegetation.spike.role}<br>
    Size: ${a.dimensions_m.width_x.toFixed(1)} × ${a.dimensions_m.height_y.toFixed(1)} × ${a.dimensions_m.depth_z.toFixed(1)} m<br>${lods}<br>
    Licence: ${a.license.spdx}${a.vegetation.spike.internal_only ? ' (internal only)' : ''}<br>
    Source: ${a.source.title ?? a.source.origin ?? a.source.type ?? ''}<br>
    Technical validation: <b>${a.validation.status}</b> (${a.validation.errors} errors, ${a.validation.warnings} warnings)${a.validation.issues?.length ? `<br><small>${a.validation.issues.join('<br>')}</small>` : ''}<br>
    Art review: <b>${a.art_review.status}</b>`;
}

/** Renders n frames back to back (no vsync) and returns frame-time statistics in ms. */
function bench(n = 120) {
  const times: number[] = [];
  const gl = stage.renderer.getContext();
  const px = new Uint8Array(4);
  stage.onBeforeRender?.(0);
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    windUniforms.uTime.value += 1 / 60;
    for (const k of kinds.values()) k.update(stage.camera, cullEnabled);
    stage.renderNow();
    // read one pixel back: forces the whole frame to finish (gl.finish() alone does not block on
    // every implementation), so the time includes the GPU work
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    times.push(performance.now() - t0);
  }
  const avg = times.reduce((a, b) => a + b, 0) / n;
  return { frames: n, avgMs: avg, p50Ms: percentile(times, 50), p95Ms: percentile(times, 95), maxMs: Math.max(...times) };
}

stage.onBeforeRender = () => {
  for (const k of kinds.values()) k.update(stage.camera, cullEnabled);
};

function bindUi() {
  const modes = $('modes');
  for (const m of ['hero', 'courtyard', 'density'] as Mode[]) {
    const b = document.createElement('button');
    b.textContent = m[0]!.toUpperCase() + m.slice(1);
    b.onclick = () => void setMode(m);
    modes.appendChild(b);
  }
  const asset = $<HTMLSelectElement>('asset');
  asset.innerHTML = catalog.map((a) => `<option value="${a.id}">${a.name}</option>`).join('');
  asset.onchange = () => { heroId = asset.value; void setMode('hero'); };
  $<HTMLSelectElement>('cam').onchange = (e) => CAMS[mode][(e.target as HTMLSelectElement).value]?.();
  $<HTMLSelectElement>('density').onchange = (e) => void setMode('density', (e.target as HTMLSelectElement).value as Density);
  $<HTMLSelectElement>('light').onchange = (e) => void stage.setLighting((e.target as HTMLSelectElement).value as LightingKey);
  $<HTMLSelectElement>('tone').onchange = (e) => stage.setTone((e.target as HTMLSelectElement).value as ToneKey);
  $<HTMLInputElement>('shadows').onchange = (e) => { stage.sun.castShadow = (e.target as HTMLInputElement).checked; };
  $<HTMLInputElement>('ao').onchange = (e) => stage.setAO((e.target as HTMLInputElement).checked);
  $<HTMLInputElement>('wind').onchange = (e) => setWind((e.target as HTMLInputElement).checked);
  $<HTMLInputElement>('windI').oninput = (e) => setWind(true, Number((e.target as HTMLInputElement).value));
  $<HTMLInputElement>('trans').onchange = (e) => setTranslucency((e.target as HTMLInputElement).checked);
  $<HTMLInputElement>('a2c').onchange = (e) => setAlphaToCoverage((e.target as HTMLInputElement).checked);
  $<HTMLSelectElement>('lod').onchange = (e) => setLod((e.target as HTMLSelectElement).value);
  $<HTMLInputElement>('cull').onchange = (e) => { cullEnabled = (e.target as HTMLInputElement).checked; };
  setInterval(renderStats, 500);
}

/** Loads and disposes every asset n times; returns renderer memory before/after (leak check). */
async function reloadCycle(n = 3) {
  const before = { ...stage.renderer.info.memory, programs: stage.renderer.info.programs?.length ?? 0 };
  for (let i = 0; i < n; i++) {
    disposeKinds();
    stage.renderNow();
    await loadKinds();
    await setMode(mode, density);
    stage.renderNow();
  }
  const after = { ...stage.renderer.info.memory, programs: stage.renderer.info.programs?.length ?? 0 };
  return { cycles: n, before, after };
}

async function main() {
  const res = await fetch(new URL('catalog.json', runtimeBase));
  if (!res.ok) throw new Error(`catalog: HTTP ${res.status}`);
  catalog = ((await res.json()) as { assets: CatalogAsset[] }).assets;
  heroId = catalog[0]?.id ?? '';
  courtyard = buildCourtyard();
  stage.scene.add(courtyard.group);
  const params = new URLSearchParams(location.search);
  await stage.setLighting((params.get('light') as LightingKey) ?? 'neutral');
  await loadKinds();
  bindUi();
  await setMode((params.get('mode') as Mode) ?? 'courtyard', (params.get('density') as Density) ?? 'small');
  statusEl.textContent = `${catalog.length} assets loaded`;
  (window as unknown as { __veg: unknown }).__veg = {
    ready: true, errors, catalog,
    setMode, setLighting: (k: LightingKey) => stage.setLighting(k), setWind, setTranslucency, setAlphaToCoverage, setLod,
    setAO: (on: boolean) => stage.setAO(on), setShadows: (on: boolean) => { stage.sun.castShadow = on; },
    setTone: (t: ToneKey) => stage.setTone(t), setCull: (on: boolean) => { cullEnabled = on; },
    setHero: (id: string) => { heroId = id; return setMode('hero'); },
    camera: (preset: string) => CAMS[mode][preset]?.(),
    setCam: (eye: number[], target: number[]) => setCam(new Vector3(...eye), new Vector3(...target)),
    pauseWind: (p: boolean) => { stage.windRunning = !p; }, windTime: (t: number) => { stage.windTime = t; windUniforms.uTime.value = t; },
    renderNow: () => { for (const k of kinds.values()) k.update(stage.camera, cullEnabled); stage.renderNow(); },
    setLoop: (on: boolean) => stage.setLoop(on),
    stats, bench, reloadCycle,
  };
}

main().catch((e) => {
  statusEl.textContent = `Error: ${(e as Error).message}`;
  errors.push(String(e));
  (window as unknown as { __veg: unknown }).__veg = { ready: false, error: String(e), errors };
});
