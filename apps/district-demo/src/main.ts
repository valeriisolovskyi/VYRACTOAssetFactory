// VYRACTO district demo: one walkable city block dressed with factory assets, the avatar from
// the avatar editor (same origin -> same saved look) and a few pedestrians.
import {
  ACESFilmicToneMapping,
  Clock,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Avatar, type TemplateCache } from '../../avatar-editor/src/runtime/Avatar';
import {
  PALETTES,
  defaultConfig,
  optionsFor,
  parseConfig,
  parseIndex,
  figureBody,
  type AvatarConfig,
  type WardrobeIndex,
  type Slot,
} from '../../avatar-editor/src/core/wardrobe';
import { KITS, PROPS, type DistrictId } from './kits';
import { Atmosphere } from './atmosphere';
import { localToUtc, sunPosition, utcOffsetOn } from './sun';
import { PRESETS, fetchWeather, type Weather } from './weather';
import { makeLayout, rng } from './layout';
import { Player, Walker } from './player';
import { buildGround, InstanceField } from './world';
import { FrameStats, LOWER, TIERS, gpuName, probeTier, type Tier } from './quality';
import { BENCH_SCHEMA, GpuTimer, estimateGpuMemory, isSoftwareRenderer, makeReport, route, summarize, type FrameSample } from './bench';
import './styles.css';

const EDITOR_KEY = 'vyracto.avatar-editor.config.v1';
const params = new URLSearchParams(location.search);
const districtId: DistrictId = params.get('district') === 'coastal' ? 'coastal' : 'ne';
const kit = KITS[districtId];

// --- controlled failure: one overlay, no half-working demo --------------------------------------
const app = document.getElementById('app')!;
/** Show a full-screen error, expose it to tests (window.__district.error) and stop. */
function fatal(message: string): never {
  const box = document.createElement('div');
  box.className = 'fatal';
  box.setAttribute('role', 'alert');
  box.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:2em;background:#15181c;color:#f3f3f3;font:16px/1.5 system-ui,sans-serif;z-index:100;white-space:pre-wrap;text-align:center';
  box.textContent = `Демо не может запуститься.\n\n${message}`;
  document.body.append(box);
  const w = window as unknown as { __district?: { ready: boolean; error?: string } };
  w.__district = { ...(w.__district ?? {}), ready: false, error: message };
  throw new Error(message);
}

// --- renderer / scene ------------------------------------------------------------------------
// GPU probe on a throwaway context: the tier decides MSAA, which is fixed when the renderer is created.
const GPU = (() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) fatal('WebGL 2 недоступен в этом браузере (нужен для three.js). Включите аппаратное ускорение или обновите браузер.');
  const name = gpuName(gl);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
})();
const qParam = params.get('quality');
const autoQuality = !qParam || qParam === 'auto';
let tier: Tier = !autoQuality && qParam in TIERS ? (qParam as Tier) : probeTier(GPU);
// MSAA costs a lot of fill rate on integrated GPUs: off on the low tier (and if auto later drops to low)
const renderer = (() => {
  try {
    return new WebGLRenderer({ antialias: tier !== 'low', powerPreference: 'high-performance', preserveDrawingBuffer: params.has('capture') });
  } catch (e) {
    return fatal(`Не удалось создать WebGL-контекст: ${(e as Error).message}`);
  }
})();
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  try {
    fatal('WebGL-контекст потерян (драйвер или нехватка видеопамяти). Перезагрузите страницу; при повторе выберите ?quality=low.');
  } catch {
    /* overlay shown */
  }
});
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.55;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
app.append(renderer.domElement);

const scene = new Scene();
const camera = new PerspectiveCamera(55, 1, 0.1, 900);
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// Sky, sun / moon, weather and night lighting: real place, live time and weather by default.
const atmo = new Atmosphere(renderer, scene, kit.fog, kit.fogColor);

// --- quality tier: GPU probe, ?quality= override, automatic downgrade on low frame rate ---------
const npcParam = params.get('npcs');
const field = new InstanceField();
let onTier: (() => void) | null = null;
function applyTier(t: Tier) {
  tier = t;
  const q = TIERS[t];
  renderer.setPixelRatio(Math.min(devicePixelRatio, Number(params.get('dpr') ?? q.dpr)));
  resize();
  atmo.setQuality(q);
  field.quality = q;
  onTier?.();
}
applyTier(tier);
(window as unknown as { __atmo: Atmosphere }).__atmo = atmo;

// --- UI ----------------------------------------------------------------------------------------
const hud = document.createElement('div');
hud.className = 'hud';
hud.innerHTML = `
  <div class="title">VYRACTO · <b>${kit.label}</b></div>
  <div class="switch">
    <a href="?district=ne" class="${districtId === 'ne' ? 'on' : ''}">Бостон / Нью-Йорк</a>
    <a href="?district=coastal" class="${districtId === 'coastal' ? 'on' : ''}">Побережье</a>
    <a href="../editor/" class="editor">Изменить аватар ↗</a>
  </div>
  <div class="env">
    <span class="clock"></span>
    <input type="range" class="tod" min="0" max="24" step="0.25" title="Время суток" />
    <button class="now" title="Реальное время на месте района">Сейчас</button>
    <select class="wx" title="Погода">
      <option value="live">Погода: реальная</option>
      ${Object.entries(PRESETS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}
    </select>
  </div>
  <div class="wxinfo"></div>
  <div class="help">WASD / стрелки — идти · Shift — бежать · мышь — камера · колесо — зум · Q/E — поворот камеры</div>
  <div class="status"></div>`;
app.append(hud);
const status = hud.querySelector<HTMLDivElement>('.status')!;
const setStatus = (t: string) => (status.textContent = t);

// --- time + weather ----------------------------------------------------------------------------
const loc = kit.locale;
const todIn = hud.querySelector<HTMLInputElement>('.tod')!;
const clockOut = hud.querySelector<HTMLSpanElement>('.clock')!;
const nowBtn = hud.querySelector<HTMLButtonElement>('.now')!;
const wxSel = hud.querySelector<HTMLSelectElement>('.wx')!;
const wxInfo = hud.querySelector<HTMLDivElement>('.wxinfo')!;
/** Local calendar date + time at the district (wall clock incl. daylight saving). */
function localParts(d: Date) {
  const probe = new Date(d.getTime() + loc.utcOffset * 3600e3);
  const off = utcOffsetOn(loc, probe.getUTCFullYear(), probe.getUTCMonth(), probe.getUTCDate());
  const l = new Date(d.getTime() + off * 3600e3);
  return { y: l.getUTCFullYear(), m: l.getUTCMonth(), d: l.getUTCDate(), hours: l.getUTCHours() + l.getUTCMinutes() / 60 + l.getUTCSeconds() / 3600, off };
}
const parseHours = (v: string | null) => {
  const m = v?.match(/^(\d{1,2})(?::(\d{2}))?$/);
  return m ? Math.min(24, Number(m[1]) + Number(m[2] ?? 0) / 60) : null;
};
let timeOverride: number | null = parseHours(params.get('time'));
const dateParam = params.get('date')?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
let wxMode = params.get('weather') ?? 'live';
if (wxMode !== 'live' && !PRESETS[wxMode]) wxMode = 'live';
wxSel.value = wxMode;
let liveWeather: Weather | null = null;
let liveError = '';
function currentInstant(): Date {
  const now = new Date();
  if (timeOverride === null && !dateParam) return now;
  const p = localParts(now);
  const [y, m, d] = dateParam ? [Number(dateParam[1]), Number(dateParam[2]) - 1, Number(dateParam[3])] : [p.y, p.m, p.d];
  return localToUtc(loc, y, m, d, timeOverride ?? p.hours);
}
function currentWeather(): Weather {
  if (wxMode !== 'live') return { ...PRESETS[wxMode]!, tempC: null, source: 'вручную' };
  return liveWeather ?? { ...PRESETS.clear!, tempC: null, source: liveError ? `нет данных (${liveError})` : 'загрузка…' };
}
const hhmm = (h: number) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
function refreshSky() {
  const t = currentInstant();
  const sp = sunPosition(t, loc.lat, loc.lon);
  const w = currentWeather();
  atmo.apply(sp, w);
  const p = localParts(t);
  if (document.activeElement !== todIn) todIn.value = String(p.hours);
  clockOut.textContent = `${loc.name} · ${hhmm(p.hours)}${timeOverride === null && !dateParam ? ' (сейчас)' : ''}`;
  nowBtn.disabled = timeOverride === null && !dateParam;
  const temp = w.tempC === null ? '' : `, ${Math.round(w.tempC)}°C`;
  wxInfo.textContent = `Солнце ${sp.elevation.toFixed(0)}° над горизонтом, азимут ${sp.azimuth.toFixed(0)}° · ${w.label}${temp}, ветер ${w.wind.toFixed(0)} м/с · ${w.source}`;
}
async function pollWeather() {
  try {
    liveWeather = await fetchWeather(kit.station);
    liveError = '';
  } catch (e) {
    liveError = (e as Error).message;
  }
  refreshSky();
}
todIn.addEventListener('input', () => {
  timeOverride = Number(todIn.value);
  refreshSky();
});
nowBtn.addEventListener('click', () => {
  timeOverride = null;
  refreshSky();
});
wxSel.addEventListener('change', () => {
  wxMode = wxSel.value;
  if (wxMode === 'live' && !liveWeather) void pollWeather();
  refreshSky();
});
refreshSky();
if (!params.has('capture')) {
  void pollWeather();
  setInterval(() => void pollWeather(), 10 * 60e3);
  setInterval(refreshSky, 15e3);
}

// --- loaders -----------------------------------------------------------------------------------
const ktx2 = new KTX2Loader().setTranscoderPath(new URL('basis/', document.baseURI).href).detectSupport(renderer);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);

async function findWardrobe(): Promise<{ base: string; index: WardrobeIndex } | null> {
  for (const base of [params.get('wardrobe') ?? '', '../editor/wardrobe/', 'wardrobe/'].filter(Boolean)) {
    try {
      const r = await fetch(base + 'index.json', { cache: 'no-cache' });
      if (r.ok) return { base, index: parseIndex(await r.json()) };
    } catch {
      /* try next */
    }
  }
  return null;
}

// One loader (one KTX2 worker pool) and one template cache for every avatar (AvatarOptions).
const avatarCache: TemplateCache = new Map();
function makeAvatar(index: WardrobeIndex, base: string): Avatar {
  return new Avatar(renderer, index, base, {
    load: (url) => loader.loadAsync(base + url).then((g) => ({ scene: g.scene, animations: g.animations })),
    cache: avatarCache,
  });
}

async function dress(a: Avatar, index: WardrobeIndex, cfg: AvatarConfig) {
  await a.apply(cfg);
  a.setHeight(cfg.height ?? 1);
  a.setSkin(cfg.skin ?? null);
  a.setBrows(cfg.outfit.hair?.color ?? cfg.hairColor ?? null);
  const b = cfg.build ?? 0;
  const base = index.bodies.find((x) => x.id === cfg.body)?.base ?? cfg.body;
  const fig = figureBody(index, base, b < -0.5 ? 'slim' : b > 0.5 ? 'heavy' : 'base');
  a.setBuild(fig === base ? b : b < 0 ? b + 0.75 : b - 0.75);
}

/** Random street look: anyone can wear anything (Val, 2026-12-10). */
function randomConfig(index: WardrobeIndex, seed: number): AvatarConfig {
  const r = rng(seed * 7919 + 13);
  const pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)]!;
  const bases = index.bodies.filter((b) => b.figure === 'base' || !b.figure);
  const fig = r();
  const base = pick(bases).id;
  const body = fig < 0.2 ? figureBody(index, base, 'slim') : fig > 0.82 ? figureBody(index, base, 'heavy') : base;
  const cfg = defaultConfig(index, body);
  const choose = (slot: Slot, p: number) => {
    const opts = optionsFor(index, body, slot);
    if (!opts.length || r() > p) return;
    cfg.outfit[slot] = { item: pick(opts).logical, color: r() < 0.75 ? pick(PALETTES.cloth) : null, size: 'M' };
  };
  choose('top', 1);
  choose('bottom', 1);
  choose('feet', 1);
  choose('outer', 0.3);
  choose('eyes', 0.25);
  choose('bag', 0.2);
  choose('head', 0.15);
  const hair = optionsFor(index, body, 'hair');
  if (hair.length) cfg.outfit.hair = { item: pick(hair).logical, color: pick(PALETTES.hair.slice(0, 9)), size: 'M' };
  if (/man\.(a|b|c|old)/.test(body) && r() < 0.35) choose('beard', 1);
  cfg.skin = pick(PALETTES.skin);
  cfg.height = 0.94 + r() * 0.12;
  cfg.build = fig < 0.2 ? -0.7 : fig > 0.82 ? 0.7 : (r() - 0.5) * 0.6;
  return cfg;
}

// --- boot --------------------------------------------------------------------------------------
interface DistrictApi {
  ready: boolean;
  error?: string;
  stats?: () => Record<string, unknown>;
  view?: (pos: [number, number, number], target: [number, number, number]) => void;
  place?: (x: number, z: number, facing: number, camYaw?: number, camPitch?: number, camDist?: number) => void;
  freeze?: (on: boolean) => void;
  setTier?: (t: Tier) => void;
  breakdown?: () => Record<string, number>;
  sky?: (hours: number | null, weather?: string) => unknown;
  npc?: (i: number) => [number, number, number, number] | null;
  avatar?: () => Record<string, unknown> | null;
  /** Capture mode (?capture): advance n frames of dt seconds and render the last one. */
  frame?: (n: number, dt?: number) => void;
  /** Benchmark: fixed camera route for `seconds` of real frames; resolves with the bench report (README "Benchmark"). */
  bench?: (opts?: { seconds?: number; warmup?: number; maxFrames?: number }) => Promise<unknown>;
}
const api: DistrictApi = { ready: false };
(window as unknown as { __district: DistrictApi }).__district = api;

interface PackReport {
  ok: boolean;
  target: string;
  included: { id: string; kind: string }[];
  skipped: { id: string; kind: string; reason: string }[];
  rejected: { id: string; kind: string; problems: string[] }[];
}

/** The packer's report (tools/pack.mjs): no report or a failed pack = not a runnable demo. */
async function packReport(): Promise<PackReport> {
  let r: Response;
  try {
    r = await fetch('models/pack-report.json', { cache: 'no-cache' });
  } catch (e) {
    throw new Error(`models/pack-report.json не загружается (${(e as Error).message}). Соберите демо: tools/pack.sh --target internal <папки ассетов>`);
  }
  if (!r.ok) throw new Error(`Демо не упаковано: нет models/pack-report.json (HTTP ${r.status}). Соберите: tools/pack.sh --target internal <папки ассетов>`);
  const rep = (await r.json()) as PackReport;
  if (!rep.ok) throw new Error('Упаковка ассетов завершилась с ошибкой (models/pack-report.json, ok=false).');
  return rep;
}

async function boot() {
  const layout = makeLayout(kit, 7);
  const pr = await packReport();
  const used = new Set(layout.placements.map((p) => p.id));
  const included = new Set(pr.included.map((i) => i.id));
  const requiredHere = [...pr.included, ...pr.skipped, ...pr.rejected].filter((a) => a.kind === 'required' && used.has(a.id)).map((a) => a.id);
  const absent = requiredHere.filter((id) => !included.has(id));
  if (absent.length) throw new Error(`Нет обязательных ассетов: ${absent.join(', ')}`);
  setStatus('загрузка улиц…');
  const ground = await buildGround(renderer, kit, layout, 'ground/');
  scene.add(ground);
  setStatus('загрузка зданий и растений…');
  await field.load(loader, 'models/', layout.placements, (d, t) => setStatus(`загрузка ассетов ${d}/${t}…`));
  const failedRequired = requiredHere.filter((id) => field.stats.missing.includes(id));
  if (failedRequired.length) throw new Error(`Обязательные ассеты не загрузились: ${failedRequired.join(', ')}`);
  if (field.stats.missing.length) console.warn('optional assets not loaded:', field.stats.missing.join(', '));
  const group = field.group;
  const stats = field.stats;
  scene.add(group);
  const lampHeads = layout.placements
    .filter((p) => p.id === PROPS.lamp)
    .map((p) => new Vector3(p.x + Math.sin(p.rotY) * 1.75, p.y + 5.85, p.z + Math.cos(p.rotY) * 1.75));
  atmo.register(ground, group, lampHeads);
  refreshSky();

  setStatus('загрузка аватара…');
  const wardrobe = await findWardrobe();
  const colliders = { rects: layout.rects, circles: layout.circles };
  let player: Player | null = null;
  const walkers: Walker[] = [];
  let playerCfgSource = 'нет гардероба';
  if (wardrobe) {
    const { index, base } = wardrobe;
    const me = makeAvatar(index, base);
    let cfg = defaultConfig(index);
    playerCfgSource = 'по умолчанию';
    try {
      const saved = localStorage.getItem(EDITOR_KEY);
      if (saved) {
        cfg = parseConfig(index, JSON.parse(saved));
        playerCfgSource = 'из редактора';
      }
    } catch {
      /* keep default */
    }
    await dress(me, index, cfg);
    scene.add(me.root);
    player = new Player(me, camera, renderer.domElement, colliders);
    player.place(layout.spawn.x, layout.spawn.z, layout.spawn.rotY);
    me.play('idle');
    // pedestrians load in the background
    const maxNpcs = Math.max(0, Math.min(32, Number(npcParam ?? TIERS.high.npcs)));
    void (async () => {
      for (let i = 0; i < maxNpcs; i++) {
        const lane = layout.lanes[i % layout.lanes.length]!;
        const a = makeAvatar(index, base);
        try {
          await dress(a, index, randomConfig(index, i + 1));
        } catch (e) {
          console.warn('npc', e);
          continue;
        }
        scene.add(a.root);
        walkers.push(new Walker(a, lane, i + 3, 0.3));
      }
    })();
  } else {
    camera.position.set(14, 2, 22);
    camera.lookAt(0, 3, 0);
  }

  // tier changes hide pedestrians beyond the tier's budget
  const npcLimit = () => Number(npcParam ?? TIERS[tier].npcs);
  onTier = () => walkers.forEach((w, i) => (w.avatar.root.visible = i < npcLimit()));

  setStatus('');
  const clock = new Clock();
  const frameStats = new FrameStats();
  let lastFrame = performance.now();
  let tierCheckAt = performance.now() + 6000; // let loading settle first
  let frames = 0;
  let fpsT = 0;
  let fps = 0;
  let frozen = false;
  const capture = params.has('capture');
  const step = (dt: number, draw = true) => {
    if (!frozen) {
      player?.update(dt);
      const focus = player ? player.pos : camera.position;
      walkers.forEach((w, i) => {
        const r = w.avatar.root;
        const on = i < npcLimit();
        if (!on) return void (r.visible = false);
        // far pedestrians: no skinning work, hidden (fog hides them anyway)
        const near = r.position.distanceTo(focus) < 70;
        r.visible = near;
        if (near) w.update(dt);
        else w.advance(dt);
      });
    }
    field.update(camera, player ? player.pos : camera.position);
    atmo.update(dt, player ? player.pos : camera.position, camera.position);
    if (draw) renderer.render(scene, camera);
  };
  let benchRunning = false;
  const tick = () => {
    const dt = Math.min(clock.getDelta(), 0.1);
    if (capture || benchRunning) {
      requestAnimationFrame(tick);
      return;
    }
    step(dt);
    const now = performance.now();
    frameStats.push(now - lastFrame);
    lastFrame = now;
    frames++;
    fpsT += dt;
    if (fpsT > 1) {
      fps = Math.round(frames / fpsT);
      frames = 0;
      fpsT = 0;
      const info = renderer.info;
      setStatus(
        `${fps} fps · кадр ${frameStats.avg().toFixed(1)} мс (1% худших ${frameStats.p99().toFixed(1)} мс) · ${info.render.calls} draw calls · ${(info.render.triangles / 1e6).toFixed(2)} M треуг. · текстур ${info.memory.textures} · качество ${tier}${autoQuality ? ' (авто)' : ''} · ${GPU} · прохожих ${walkers.filter((w) => w.avatar.root.visible).length}/${walkers.length} · аватар ${playerCfgSource}`,
      );
      // automatic downgrade: after 4 s of evidence, below 45 fps on average -> next lower tier
      if (autoQuality && now > tierCheckAt && frameStats.count > 60) {
        const lower = LOWER[tier];
        if (frameStats.avg() > 1000 / 45 && lower) {
          applyTier(lower);
          frameStats.reset();
        }
        tierCheckAt = now + 4000;
      }
    }
    requestAnimationFrame(tick);
  };
  tick();

  api.stats = () => ({
    district: districtId,
    fps,
    ...stats,
    tier,
    gpu: GPU,
    frame_ms: frameStats.avg(),
    frame_p99_ms: frameStats.p99(),
    textures: renderer.info.memory.textures,
    geometries: renderer.info.memory.geometries,
    walkers: walkers.length,
    avatar: playerCfgSource,
    // actual three.js renderer counters for the last rendered frame (all passes incl. shadow maps)
    calls: renderer.info.render.calls,
    rendered_triangles: renderer.info.render.triangles,
    // instancing-layer estimate for the main pass (src/lod-select.ts), never a GPU measurement
    frame_estimate: field.lastFrame,
    player: player ? [player.pos.x, player.pos.z] : null,
    state: player?.state ?? null,
  });
  api.view = (p, t) => {
    frozen = true;
    camera.position.set(...p);
    camera.lookAt(new Vector3(...t));
  };
  api.place = (x, z, facing, camYaw, camPitch, camDist) => {
    if (!player) return;
    frozen = false;
    player.place(x, z, facing);
    if (camYaw !== undefined) player.camYaw = camYaw;
    if (camPitch !== undefined) player.camPitch = camPitch;
    if (camDist !== undefined) player.camDist = camDist;
    player.update(1);
    player.update(1);
  };
  api.freeze = (on) => (frozen = on);
  api.setTier = (t) => applyTier(t);
  api.breakdown = () => field.breakdown();
  api.sky = (hours, weather) => {
    timeOverride = hours;
    if (weather) wxMode = wxSel.value = weather;
    refreshSky();
    return { sun: atmo.sunPos, weather: atmo.weather };
  };
  api.avatar = () => {
    if (!player) return null;
    const a = player.avatar;
    const bones: number[] = [];
    a.root.updateMatrixWorld(true);
    a.root.traverse((o) => {
      if ((o as { isBone?: boolean }).isBone) bones.push(...o.matrixWorld.elements.slice(0, 3).map((v) => Math.round(v * 1e4) / 1e4));
    });
    const slots = ['hair', 'top', 'bottom', 'feet', 'eyes'] as const;
    return {
      ...a.stats(),
      clip: a.currentClip,
      clips: a.clips.map((c) => c.name),
      fit: Object.fromEntries(slots.map((s) => [s, a.fitReport(s)?.problems ?? null])),
      pose: bones.join(','),
      npcs: walkers.map((w) => w.avatar.stats().items.length),
    };
  };
  api.npc = (i) => {
    const w = walkers[i];
    if (!w) return null;
    const p = w.avatar.root.position;
    return [p.x, p.y, p.z, w.avatar.root.rotation.y];
  };
  api.bench = async ({ seconds = 20, warmup = 2, maxFrames = 100000 } = {}) => {
    if (benchRunning) throw new Error('bench already running');
    benchRunning = true;
    const wasFrozen = frozen;
    frozen = true; // the player stands still; the camera follows the fixed route
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const timer = new GpuTimer(gl);
    const samples: (FrameSample & { frame: number })[] = [];
    const lod: Record<string, number[]> = {};
    let visible = 0, shadowOnly = 0, culled = 0, total = 0, estCalls = 0, estTris = 0;
    const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
    try {
      let prev = await raf();
      const t0 = prev;
      let frame = 0;
      for (;;) {
        const now = await raf();
        const el = (now - t0) / 1000;
        if (el > warmup + seconds || samples.length >= maxFrames) break;
        const pose = route(Math.min(1, Math.max(0, (el - warmup) / seconds)));
        camera.position.set(...pose.eye);
        camera.lookAt(new Vector3(...pose.target));
        const c0 = performance.now();
        timer.begin(frame);
        step(Math.min((now - prev) / 1000, 0.1));
        timer.end();
        const cpu = performance.now() - c0;
        timer.poll();
        if (el >= warmup) {
          samples.push({ frame, interval: now - prev, cpu, gpu: null, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles });
          const u = field.lastFrame;
          for (const [k, v] of Object.entries(u.byCategory)) lod[k] = v.visible.map((n, i) => (lod[k]?.[i] ?? 0) + n);
          visible += u.visible;
          shadowOnly += u.shadowOnly;
          culled += u.culled;
          total += u.total;
          estCalls += u.estimatedDrawCalls;
          estTris += u.triangles;
        }
        prev = now;
        frame++;
      }
      for (let i = 0; i < 10; i++) {
        await raf();
        timer.poll();
      }
    } finally {
      benchRunning = false;
      frozen = wasFrozen;
    }
    for (const s of samples) s.gpu = timer.results.get(s.frame) ?? null;
    const n = Math.max(1, samples.length);
    const mem = estimateGpuMemory(scene, renderer, TIERS[tier].shadowMap);
    return makeReport(
      { gpu: GPU, software_renderer: isSoftwareRenderer(GPU), user_agent: navigator.userAgent, viewport: [innerWidth, innerHeight], device_pixel_ratio: renderer.getPixelRatio(), tier, district: districtId, gpu_timer: timer.available },
      summarize(samples),
      {
        route: 'street walk (pedestrian eye height) then rooftop orbit r=70 m',
        duration_s: seconds,
        warmup_s: warmup,
        placements: total / n,
        instances_visible_avg: Math.round(visible / n),
        instances_shadow_only_avg: Math.round(shadowOnly / n),
        instances_culled_avg: Math.round(culled / n),
        visible_by_category_and_lod_avg: Object.fromEntries(Object.entries(lod).map(([k, v]) => [k, v.map((x) => Math.round(x / n))])),
        // frames.draw_calls / frames.triangles are three.js renderer.info (actual, all passes incl. shadows);
        // these two are the instancing layer's ESTIMATE for the main pass only
        draw_calls_estimated_main_pass_avg: Math.round(estCalls / n),
        triangles_estimated_main_pass_avg: Math.round(estTris / n),
        pedestrians_visible: walkers.filter((w) => w.avatar.root.visible).length,
        gpu_memory_estimate_mb: Object.fromEntries(Object.entries(mem).map(([k, v]) => [k, Math.round(v / 1e5) / 10])),
        renderer_memory: { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures },
        programs: renderer.info.programs?.length ?? null,
      },
    );
  };
  api.frame = (n, dt = 1 / 30) => {
    for (let i = 0; i < n; i++) step(dt, i === n - 1);
  };
  api.ready = true;

  // ?bench=<seconds>: manual hardware benchmark (README "Benchmark"): runs once, shows the summary and
  // offers the JSON report as a download.
  const benchParam = params.get('bench');
  if (benchParam) {
    setTimeout(async () => {
      setStatus(`бенчмарк ${benchParam} с…`);
      const rep = (await api.bench!({ seconds: Number(benchParam) || 20 })) as ReturnType<typeof makeReport>;
      const f = rep.frames;
      const blob = new Blob([JSON.stringify(rep, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `district-bench-${districtId}-${tier}-${Date.now()}.json`;
      a.textContent = 'скачать отчёт (JSON)';
      setStatus(`${BENCH_SCHEMA}: ${rep.evidence} · ${f.avg_fps} fps средн. · 1% low ${f.low_1pct_fps} fps · CPU ${f.cpu_ms.avg} мс · GPU ${f.gpu_ms?.avg ?? 'н/д'} мс · ${f.draw_calls.avg} draw calls · `);
      status.append(a);
      (window as unknown as { __benchReport: unknown }).__benchReport = rep;
    }, 3000);
  }
}

boot().catch((e: unknown) => {
  console.error(e);
  setStatus(`Ошибка загрузки: ${(e as Error).message}`);
  api.ready = false;
  api.error = String((e as Error).message ?? e);
  renderer.setAnimationLoop(null);
  try {
    fatal((e as Error).message ?? String(e));
  } catch {
    /* overlay shown; nothing else runs */
  }
});
