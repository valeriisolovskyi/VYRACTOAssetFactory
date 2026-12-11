// The 3D studio: renderer, camera, controls, environment, lights, floor and the render loop.
// Exhibits are added and removed by the app; the studio never loads or disposes models itself
// except through Exhibit.dispose() called by the owner.
import {
  ACESFilmicToneMapping,
  Box3,
  Box3Helper,
  CircleGeometry,
  Group,
  Clock,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PCFSoftShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Texture,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Exhibit } from './Exhibit';
import { frameBox, frameBoxFront } from './framing';
import { PodiumMaterials } from './Podium';

export const BACKGROUNDS = {
  graphite: { label: 'Graphite', bg: 0x1b1c1e, floor: 0x26272a },
  charcoal: { label: 'Charcoal', bg: 0x0f1011, floor: 0x18191b },
  stone: { label: 'Stone', bg: 0x6f6d69, floor: 0x7b7975 },
} as const;
export type BackgroundKey = keyof typeof BACKGROUNDS;

/** Orbit limit: keeps the camera just above the target's horizon for normal use. */
const ORBIT_MAX_POLAR = Math.PI * 0.495;

export const LIGHTING = {
  neutral: { label: 'Neutral studio', key: 0xffffff, fill: 0xdfe6ee, rim: 0xffffff },
  warm: { label: 'Warm daylight', key: 0xffedd6, fill: 0xd6e2f0, rim: 0xfff3e0 },
  cool: { label: 'Cool overcast', key: 0xe8f0ff, fill: 0xe6ecf5, rim: 0xdfe8ff },
  // Outdoor street look: physical sky as background and image-based light, one low warm sun with soft
  // shadows, sky/ground bounce, aerial haze and ambient occlusion. Ignores the Background choice.
  street: { label: 'Sunny street (sky, low sun, AO)', key: 0xffe1bc, fill: 0xbcd3ee, rim: 0xffffff },
} as const;
export type LightingKey = keyof typeof LIGHTING;

/** Sun for the street preset: late-afternoon elevation and azimuth (degrees; azimuth 0 = +z, 90 = +x). */
export const STREET_SUN = { elevation: 24, azimuth: -58 } as const;
/** Haze colour of the street preset's aerial perspective (warm horizon). */
const STREET_HAZE = 0xd9dde0;
const STREET_GROUND = 0x8d857a;
/**
 * Street preset scales the shared sliders so their defaults give an outdoor balance: the baked sky is
 * much brighter than the studio room, and a sunny exterior needs a dominant sun for readable shadows.
 */
const STREET_SCALE = { environment: 0.3, key: 1.9, exposure: 0.8 } as const;

/** Unit vector towards the sun for an elevation/azimuth in degrees (y up). */
export function sunDirection(elevationDeg: number, azimuthDeg: number): Vector3 {
  const el = (elevationDeg * Math.PI) / 180;
  const az = (azimuthDeg * Math.PI) / 180;
  return new Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
}

export interface StudioSettings {
  background: BackgroundKey;
  lighting: LightingKey;
  environmentIntensity: number;
  keyIntensity: number;
  exposure: number;
  shadows: boolean;
  contactShadows: boolean;
  /** Screen-space ambient occlusion (street preset only). */
  ambientOcclusion: boolean;
  turntable: boolean;
  bounds: boolean;
}

export const DEFAULT_SETTINGS: StudioSettings = {
  background: 'graphite',
  lighting: 'neutral',
  environmentIntensity: 0.55,
  keyIntensity: 2.4,
  exposure: 1.0,
  shadows: true,
  contactShadows: true,
  ambientOcclusion: true,
  turntable: false,
  bounds: false,
};

export interface GpuStats {
  geometries: number;
  textures: number;
  programs: number;
  calls: number;
  triangles: number;
}

export class Studio {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(35, 1, 0.05, 2000);
  readonly controls: OrbitControls;
  readonly podiumMaterials = new PodiumMaterials();
  private readonly labels = new CSS2DRenderer();
  private readonly env: Texture;
  private readonly skyEnv: Texture;
  private readonly composer: EffectComposer;
  private readonly gtao: GTAOPass;
  private readonly key = new DirectionalLight(0xffffff, 2.4);
  private readonly fill = new DirectionalLight(0xffffff, 0.5);
  private readonly rim = new DirectionalLight(0xffffff, 0.9);
  private readonly hemi = new HemisphereLight(0xffffff, 0x222222, 0.25);
  private readonly floor: Mesh<CircleGeometry, MeshStandardMaterial>;
  private readonly clock = new Clock();
  private readonly resizeObserver: ResizeObserver;
  private exhibits: Exhibit[] = [];
  /** Review-only street composition (debug handle compose()); counted in the stage like exhibits. */
  private composition: Group | null = null;
  private boundsHelpers: Box3Helper[] = [];
  private labelObjects: CSS2DObject[] = [];
  private frame = 0;
  private stageRadius = 5;
  settings: StudioSettings = { ...DEFAULT_SETTINGS };
  /** Called after every rendered frame. */
  onFrame: (() => void) | null = null;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    // Counters are reset once per frame (in draw()) so the AO composer's passes add up to the frame total.
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.domElement.className = 'viewport-canvas';
    container.appendChild(this.renderer.domElement);
    this.labels.domElement.className = 'viewport-labels';
    container.appendChild(this.labels.domElement);

    const pmrem = new PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.env = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    // Physical sky for the street preset, baked once into a prefiltered environment (background + IBL).
    const sky = new Sky();
    sky.scale.setScalar(1000);
    const u = sky.material.uniforms as Record<string, { value: unknown }>;
    const set = (k: string, v: unknown) => {
      const slot = u[k];
      if (slot) slot.value = v;
    };
    set('turbidity', 4);
    set('rayleigh', 1.4);
    set('mieCoefficient', 0.004);
    set('mieDirectionalG', 0.82);
    set('cloudCoverage', 0.28);
    set('cloudDensity', 0.35);
    set('sunPosition', sunDirection(STREET_SUN.elevation, STREET_SUN.azimuth));
    const skyScene = new Scene();
    skyScene.add(sky);
    this.skyEnv = pmrem.fromScene(skyScene, 0, 0.1, 1000, { size: 512 }).texture;
    sky.geometry.dispose();
    sky.material.dispose();
    pmrem.dispose();
    this.scene.environment = this.env;

    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.02;
    this.key.shadow.radius = 4;
    this.scene.add(this.key, this.key.target, this.fill, this.rim, this.hemi);

    this.floor = new Mesh(new CircleGeometry(1, 96), new MeshStandardMaterial({ roughness: 0.92, metalness: 0 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.floor.name = 'floor';
    this.scene.add(this.floor);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = ORBIT_MAX_POLAR;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.gtao = new GTAOPass(this.scene, this.camera, 512, 512);
    this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1, scale: 1, samples: 16 });
    this.composer.addPass(this.gtao);
    this.composer.addPass(new OutputPass());

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.applySettings();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize() {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  update(patch: Partial<StudioSettings>) {
    this.settings = { ...this.settings, ...patch };
    this.applySettings();
  }

  private applySettings() {
    const s = this.settings;
    const bg = BACKGROUNDS[s.background];
    const light = LIGHTING[s.lighting];
    const street = s.lighting === 'street';
    this.scene.background = street ? this.skyEnv : new Color(bg.bg);
    this.scene.environment = street ? this.skyEnv : this.env;
    this.floor.material.color.setHex(street ? STREET_GROUND : bg.floor);
    // Street compositions have their own ground surfaces at y = 0: drop the endless floor a little so it
    // does not z-fight with them.
    this.floor.position.y = street ? -0.03 : 0;
    this.fill.visible = !street;
    this.rim.visible = !street;
    if (street) {
      this.hemi.color.setHex(light.fill);
      this.hemi.groundColor.setHex(0x6b5a48);
      this.hemi.intensity = 0.15;
    } else {
      this.hemi.color.setHex(0xffffff);
      this.hemi.groundColor.setHex(0x222222);
      this.hemi.intensity = 0.25;
    }
    this.placeLights();
    this.updateFog();
    this.scene.environmentIntensity = s.environmentIntensity * (street ? STREET_SCALE.environment : 1);
    this.renderer.toneMappingExposure = s.exposure * (street ? STREET_SCALE.exposure : 1);
    this.key.color.setHex(light.key);
    this.key.intensity = s.keyIntensity * (street ? STREET_SCALE.key : 1);
    this.fill.color.setHex(light.fill);
    this.fill.intensity = s.keyIntensity * 0.22;
    this.rim.color.setHex(light.rim);
    this.rim.intensity = s.keyIntensity * 0.38;
    this.key.castShadow = s.shadows;
    for (const e of this.exhibits) {
      e.contact.visible = s.contactShadows;
      e.markContactDirty();
    }
    this.syncBounds();
  }

  private updateFog() {
    const bg = BACKGROUNDS[this.settings.background];
    const r = this.stageRadius;
    // Street: aerial haze starts well beyond the scene so near detail keeps full contrast.
    this.scene.fog = this.settings.lighting === 'street' ? new Fog(STREET_HAZE, Math.max(r * 3, 60), Math.max(r * 30, 900)) : new Fog(bg.bg, r * 4, r * 14);
  }

  /** Replaces the displayed exhibits. The caller owns (and disposes) the previous ones. */
  setExhibits(exhibits: Exhibit[], positionsX: number[] = []) {
    for (const e of this.exhibits) e.root.removeFromParent();
    for (const l of this.labelObjects) {
      l.element.remove();
      l.removeFromParent();
    }
    this.labelObjects = [];
    this.exhibits = exhibits;
    exhibits.forEach((e, i) => {
      e.root.position.set(positionsX[i] ?? 0, 0, 0);
      e.root.rotation.set(0, 0, 0);
      e.contact.visible = this.settings.contactShadows;
      e.markContactDirty();
      this.scene.add(e.root);
    });
    this.fitStage();
    this.syncBounds();
  }

  /**
   * Shows (or with null, removes) a free composition of models placed at their own world positions,
   * without podiums: used only to review assets together at true street scale. Lights, shadow camera,
   * floor and fog are fitted to it like exhibits. The caller owns and disposes the group.
   */
  setComposition(group: Group | null) {
    this.composition?.removeFromParent();
    this.composition = group;
    if (group) this.scene.add(group);
    this.fitStage();
  }

  /** Adds an HTML label in front of an exhibit's podium (comparison mode). */
  addLabel(exhibit: Exhibit, element: HTMLElement) {
    const obj = new CSS2DObject(element);
    obj.position.set(0, 0, exhibit.podium.spec.depth / 2 + 0.02);
    obj.center.set(0.5, -0.4);
    exhibit.root.add(obj);
    this.labelObjects.push(obj);
  }

  private stageBox(): Box3 {
    const box = new Box3();
    const tmp = new Box3();
    for (const e of this.exhibits) box.union(e.worldBox(tmp));
    if (this.composition) box.union(tmp.setFromObject(this.composition));
    return box;
  }

  /** Sizes floor, shadow camera and fog to the current exhibits. */
  private fitStage() {
    const box = this.stageBox();
    const size = box.isEmpty() ? new Vector3(2, 2, 2) : box.getSize(new Vector3());
    const r = Math.max(size.x, size.z, size.y * 0.6, 1) * 0.75;
    this.stageRadius = r;
    this.floor.scale.setScalar(r * 30);
    this.stageCentre.copy(box.isEmpty() ? new Vector3() : box.getCenter(new Vector3()));
    this.stageHeight = size.y;
    this.placeLights();
    this.updateFog();
  }

  private readonly stageCentre = new Vector3();
  private stageHeight = 2;

  /** Positions the key (sun), fill and rim lights and the shadow camera around the stage. */
  private placeLights() {
    const r = this.stageRadius;
    const centre = this.stageCentre;
    const street = this.settings.lighting === 'street';
    const dir = street ? sunDirection(STREET_SUN.elevation, STREET_SUN.azimuth) : new Vector3(-0.55, 0.9, 0.62).normalize();
    this.key.target.position.set(centre.x, 0, centre.z);
    this.key.position.copy(this.key.target.position).addScaledVector(dir, r * 6);
    this.fill.position.set(centre.x + r * 4, r * 2, centre.z + r * 3);
    this.rim.position.set(centre.x + r, r * 3, centre.z - r * 5);
    const cam = this.key.shadow.camera;
    // A low sun throws long shadows: widen the shadow frustum so they are not clipped.
    const ext = Math.max(r * (street ? 1.8 : 1.4), this.stageHeight * (street ? 1.4 : 0.8));
    cam.left = cam.bottom = -ext;
    cam.right = cam.top = ext;
    cam.near = r * 0.5;
    cam.far = r * 12;
    cam.updateProjectionMatrix();
    this.key.shadow.mapSize.set(street ? 4096 : 2048, street ? 4096 : 2048);
    this.key.shadow.map?.dispose();
    this.key.shadow.map = null;
    this.key.shadow.radius = street ? 3 : 4;
    this.key.shadow.needsUpdate = true;
  }

  private framing: 'three-quarter' | 'front' = 'three-quarter';

  /** Default view used by frameAll(): three-quarter for one model, frontal for a comparison row. */
  setFraming(f: 'three-quarter' | 'front') {
    this.framing = f;
  }

  /** Frames all exhibits. */
  frameAll() {
    const box = this.stageBox();
    if (box.isEmpty()) {
      box.set(new Vector3(-1, 0, -1), new Vector3(1, 1.5, 1));
    }
    const f = this.framing === 'front' ? frameBoxFront(box, this.camera.fov, this.camera.aspect) : frameBox(box, this.camera.fov, this.camera.aspect);
    // Flush any damping momentum left from user input so the reset lands exactly on the frame.
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = true;
    this.camera.position.copy(f.position);
    this.camera.near = f.near;
    this.camera.far = f.far;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(f.target);
    this.controls.maxPolarAngle = ORBIT_MAX_POLAR;
    this.controls.minDistance = f.distance * 0.08;
    this.controls.maxDistance = f.distance * 6;
    this.controls.update();
  }

  /** Places the camera at an explicit position/target (metres, world space), e.g. for close-up review views. */
  lookAt(position: [number, number, number], target: [number, number, number]) {
    this.controls.enableDamping = false;
    this.controls.update();
    this.camera.position.set(...position);
    this.controls.target.set(...target);
    this.controls.minDistance = Math.min(this.controls.minDistance, 0.05);
    this.controls.maxDistance = Math.max(this.controls.maxDistance, this.camera.position.distanceTo(this.controls.target) * 1.5);
    // Explicit review views may look up from below the target (e.g. eye height at a tall facade);
    // the orbit limit that keeps users above the floor would otherwise move the camera. frameAll() restores it.
    this.controls.maxPolarAngle = Math.PI * 0.95;
    this.controls.update();
    this.controls.enableDamping = true;
  }

  private syncBounds() {
    for (const h of this.boundsHelpers) {
      h.removeFromParent();
      h.dispose();
    }
    this.boundsHelpers = [];
    if (!this.settings.bounds) return;
    for (const e of this.exhibits) {
      const k = e.wrapper.scale.x;
      const sz = e.stats.size.clone().multiplyScalar(k);
      const top = e.podium.topY;
      const box = new Box3(new Vector3(-sz.x / 2, top, -sz.z / 2), new Vector3(sz.x / 2, top + sz.y, sz.z / 2));
      const helper = new Box3Helper(box, 0xc9b47a);
      e.turntable.add(helper);
      this.boundsHelpers.push(helper);
    }
  }

  gpuStats(): GpuStats {
    const info = this.renderer.info;
    return {
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length ?? 0,
      calls: info.render.calls,
      triangles: info.render.triangles,
    };
  }

  /** Renders a frame now and returns a downscaled JPEG of the canvas. */
  capture(width = 320): string {
    this.draw();
    const src = this.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = Math.round((width * src.height) / src.width);
    c.getContext('2d')?.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  }

  private tick() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.controls.update();
    const turn = this.settings.turntable ? dt * 0.25 : 0;
    for (const e of this.exhibits) {
      if (turn) e.turntable.rotation.y += turn;
      e.update(dt);
      if (this.settings.contactShadows && e.needsContactUpdate()) e.contact.update(this.renderer, this.scene);
    }
    this.draw();
    this.labels.render(this.scene, this.camera);
    this.frame++;
    this.onFrame?.();
  }

  /** Street preset renders through the AO composer; studio presets render directly. */
  private draw() {
    this.renderer.info.reset();
    if (this.settings.lighting === 'street' && this.settings.ambientOcclusion) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  get frameCount(): number {
    return this.frame;
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.env.dispose();
    this.skyEnv.dispose();
    this.gtao.dispose();
    this.composer.dispose();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.podiumMaterials.dispose();
    this.renderer.dispose();
  }
}
