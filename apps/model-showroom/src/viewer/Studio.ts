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
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Texture,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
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
} as const;
export type LightingKey = keyof typeof LIGHTING;

export interface StudioSettings {
  background: BackgroundKey;
  lighting: LightingKey;
  environmentIntensity: number;
  keyIntensity: number;
  exposure: number;
  shadows: boolean;
  contactShadows: boolean;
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
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.domElement.className = 'viewport-canvas';
    container.appendChild(this.renderer.domElement);
    this.labels.domElement.className = 'viewport-labels';
    container.appendChild(this.labels.domElement);

    const pmrem = new PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.env = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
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
    this.scene.background = new Color(bg.bg);
    this.floor.material.color.setHex(bg.floor);
    this.updateFog();
    this.scene.environmentIntensity = s.environmentIntensity;
    this.renderer.toneMappingExposure = s.exposure;
    this.key.color.setHex(light.key);
    this.key.intensity = s.keyIntensity;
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
    this.scene.fog = new Fog(bg.bg, r * 4, r * 14);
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
    const centre = box.isEmpty() ? new Vector3() : box.getCenter(new Vector3());
    const dir = new Vector3(-0.55, 0.9, 0.62).normalize();
    this.key.target.position.set(centre.x, 0, centre.z);
    this.key.position.copy(this.key.target.position).addScaledVector(dir, r * 6);
    this.fill.position.set(centre.x + r * 4, r * 2, centre.z + r * 3);
    this.rim.position.set(centre.x + r, r * 3, centre.z - r * 5);
    const cam = this.key.shadow.camera;
    const ext = Math.max(r * 1.4, size.y * 0.8);
    cam.left = cam.bottom = -ext;
    cam.right = cam.top = ext;
    cam.near = r * 0.5;
    cam.far = r * 12;
    cam.updateProjectionMatrix();
    this.key.shadow.needsUpdate = true;
    this.updateFog();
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
    this.renderer.render(this.scene, this.camera);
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
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
    this.frame++;
    this.onFrame?.();
  }

  get frameCount(): number {
    return this.frame;
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.env.dispose();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.podiumMaterials.dispose();
    this.renderer.dispose();
  }
}
