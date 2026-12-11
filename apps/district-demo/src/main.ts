// VYRACTO district demo: one walkable city block dressed with factory assets, the avatar from
// the avatar editor (same origin -> same saved look) and a few pedestrians.
import {
  ACESFilmicToneMapping,
  Clock,
  Color,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  MathUtils,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { Avatar } from '../../avatar-editor/src/runtime/Avatar';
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
import { KITS, type DistrictId } from './kits';
import { makeLayout, rng } from './layout';
import { Player, Walker } from './player';
import { buildGround, buildInstances, type InstanceStats } from './world';
import './styles.css';

const EDITOR_KEY = 'vyracto.avatar-editor.config.v1';
const params = new URLSearchParams(location.search);
const districtId: DistrictId = params.get('district') === 'coastal' ? 'coastal' : 'ne';
const kit = KITS[districtId];
const NPC_COUNT = Math.max(0, Math.min(32, Number(params.get('npcs') ?? 14)));

// --- renderer / scene ------------------------------------------------------------------------
const app = document.getElementById('app')!;
const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('capture') });
renderer.setPixelRatio(Math.min(devicePixelRatio, Number(params.get('dpr') ?? 1.5)));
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

// Sky + sun (the same sun drives the environment map so shading matches the sky).
const sunDir = new Vector3().setFromSphericalCoords(1, MathUtils.degToRad(90 - kit.sun.elevation), MathUtils.degToRad(kit.sun.azimuth));
const sky = new Sky();
sky.scale.setScalar(4000);
const su = sky.material.uniforms;
su.turbidity!.value = districtId === 'coastal' ? 3 : 5;
su.rayleigh!.value = districtId === 'coastal' ? 1.4 : 1.8;
su.mieCoefficient!.value = 0.004;
su.mieDirectionalG!.value = 0.8;
su.sunPosition!.value.copy(sunDir);
scene.add(sky);
{
  const pm = new PMREMGenerator(renderer);
  const envScene = new Scene();
  const s2 = new Sky();
  s2.scale.setScalar(1000);
  for (const k of Object.keys(su)) (s2.material.uniforms[k]!.value as unknown) = su[k]!.value;
  envScene.add(s2);
  scene.environment = pm.fromScene(envScene, 0.03).texture;
  scene.environmentIntensity = 0.55;
  pm.dispose();
}
scene.fog = new FogExp2(new Color(districtId === 'coastal' ? 0xd2dde6 : 0xc4c9cc), kit.fog);
const sun = new DirectionalLight(0xffeccf, 4.6);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
const SH = 48;
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 1, far: 400 });
sun.shadow.bias = -0.0002;
sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
scene.add(new HemisphereLight(0xd6e2ee, 0x6a5e50, 0.25));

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
  <div class="help">WASD / стрелки — идти · Shift — бежать · мышь — камера · колесо — зум · Q/E — поворот камеры</div>
  <div class="status"></div>`;
app.append(hud);
const status = hud.querySelector<HTMLDivElement>('.status')!;
const setStatus = (t: string) => (status.textContent = t);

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

function makeAvatar(index: WardrobeIndex, base: string): Avatar {
  const a = new Avatar(renderer, index, base);
  // Share one loader (one KTX2 worker pool) and one template cache across every avatar.
  const shared = a as unknown as { loader: GLTFLoader; cache: Map<string, unknown> };
  shared.loader = loader;
  shared.cache = avatarCache;
  return a;
}
const avatarCache = new Map<string, unknown>();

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
  npc?: (i: number) => [number, number, number, number] | null;
  /** Capture mode (?capture): advance n frames of dt seconds and render the last one. */
  frame?: (n: number, dt?: number) => void;
}
const api: DistrictApi = { ready: false };
(window as unknown as { __district: DistrictApi }).__district = api;

async function boot() {
  const layout = makeLayout(kit, 7);
  setStatus('загрузка улиц…');
  scene.add(await buildGround(renderer, kit, layout, 'ground/'));
  setStatus('загрузка зданий и растений…');
  const { group, stats } = await buildInstances(loader, 'models/', layout.placements, (d, t) => setStatus(`загрузка ассетов ${d}/${t}…`));
  scene.add(group);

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
    void (async () => {
      for (let i = 0; i < NPC_COUNT; i++) {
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

  setStatus('');
  const clock = new Clock();
  let frames = 0;
  let fpsT = 0;
  let fps = 0;
  let frozen = false;
  const capture = params.has('capture');
  const step = (dt: number, draw = true) => {
    if (!frozen) {
      player?.update(dt);
      for (const w of walkers) w.update(dt);
    }
    // keep the shadow frustum around the viewer (texel-snapped to avoid shimmering)
    const focus = player ? player.pos : camera.position;
    const texel = (2 * SH) / sun.shadow.mapSize.x;
    const fx = Math.round(focus.x / texel) * texel;
    const fz = Math.round(focus.z / texel) * texel;
    sun.target.position.set(fx, 0, fz);
    sun.position.set(fx + sunDir.x * 150, sunDir.y * 150, fz + sunDir.z * 150);
    if (draw) renderer.render(scene, camera);
  };
  const tick = () => {
    const dt = Math.min(clock.getDelta(), 0.1);
    if (capture) {
      requestAnimationFrame(tick);
      return;
    }
    step(dt);
    frames++;
    fpsT += dt;
    if (fpsT > 1) {
      fps = Math.round(frames / fpsT);
      frames = 0;
      fpsT = 0;
      const info = renderer.info.render;
      setStatus(`${fps} fps · ${info.calls} draw calls · ${(info.triangles / 1e6).toFixed(2)} M tris · аватар ${playerCfgSource} · прохожих ${walkers.length}`);
    }
    requestAnimationFrame(tick);
  };
  tick();

  api.stats = () => ({
    district: districtId,
    fps,
    ...(stats as InstanceStats),
    walkers: walkers.length,
    avatar: playerCfgSource,
    calls: renderer.info.render.calls,
    rendered_triangles: renderer.info.render.triangles,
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
  api.npc = (i) => {
    const w = walkers[i];
    if (!w) return null;
    const p = w.avatar.root.position;
    return [p.x, p.y, p.z, w.avatar.root.rotation.y];
  };
  api.frame = (n, dt = 1 / 30) => {
    for (let i = 0; i < n; i++) step(dt, i === n - 1);
  };
  api.ready = true;
}

boot().catch((e: unknown) => {
  console.error(e);
  setStatus(`Ошибка загрузки: ${(e as Error).message}`);
  api.error = String(e);
});
