// Renderer, camera, sun, HDR environment and optional ambient occlusion for the vegetation
// showroom. Same base set-up as the model showroom Studio (WebGL2, sRGB output, ACES filmic, PCF
// shadows); lighting presets are outdoor daylight instead of studio lights.
import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  Color,
  DirectionalLight,
  EquirectangularReflectionMapping,
  HalfFloatType,
  HemisphereLight,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type DataTexture,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { windUniforms } from './wind';

export interface LightingPreset {
  label: string;
  hdri: string;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  sunColor: number;
  sunIntensity: number;
  envIntensity: number;
  exposure: number;
  shadowRadius: number;
  hemi: number;
  backgroundBlur: number;
}

export const LIGHTING: Record<'neutral' | 'warm' | 'overcast', LightingPreset> = {
  // Sun direction matches the brightest texel of each HDRI (measured), so the sky, reflections
  // and the shadow-casting sun agree. Warm is raised from the HDRI's 3 deg so the courtyard is lit.
  neutral: { label: 'Neutral daylight', hdri: 'san_giuseppe_bridge_2k.hdr', sunElevationDeg: 34, sunAzimuthDeg: 54, sunColor: 0xfff3e3, sunIntensity: 2.8, envIntensity: 0.7, exposure: 0.95, shadowRadius: 3, hemi: 0.1, backgroundBlur: 0.0 },
  warm: { label: 'Warm afternoon', hdri: 'venice_sunset_1k.hdr', sunElevationDeg: 16, sunAzimuthDeg: 54, sunColor: 0xffbf85, sunIntensity: 2.6, envIntensity: 0.85, exposure: 1.0, shadowRadius: 4, hemi: 0.1, backgroundBlur: 0.0 },
  overcast: { label: 'Overcast daylight', hdri: 'blouberg_sunrise_2_1k.hdr', sunElevationDeg: 55, sunAzimuthDeg: 250, sunColor: 0xe9eef4, sunIntensity: 0.45, envIntensity: 1.5, exposure: 1.05, shadowRadius: 16, hemi: 0.25, backgroundBlur: 0.0 },
};
export type LightingKey = keyof typeof LIGHTING;
export type ToneKey = 'aces' | 'agx' | 'neutral';

export class VegStage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(40, 1, 0.1, 800);
  readonly controls: OrbitControls;
  readonly sun = new DirectionalLight(0xffffff, 3);
  readonly hemi = new HemisphereLight(0xdfe9f5, 0x4a4238, 0.15);
  private readonly hdrLoader = new HDRLoader().setDataType(HalfFloatType);
  private readonly hdrCache = new Map<string, DataTexture>();
  private composer: EffectComposer | null = null;
  private gtao: GTAOPass | null = null;
  private lastTick = performance.now();
  private readonly ro: ResizeObserver;
  /** Centre and radius of the area that must receive sharp shadows. */
  shadowFocus = { centre: new Vector3(), radius: 25 };
  lighting: LightingKey = 'neutral';
  ao = false;
  windTime = 0;
  windRunning = true;
  frameMs: number[] = [];
  private lastFrame = performance.now();
  onBeforeRender: ((dt: number) => void) | null = null;

  constructor(private readonly container: HTMLElement, readonly runtimeBase: string) {
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.className = 'veg-canvas';

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  resize() {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.composer?.setSize(w, h);
  }

  setTone(t: ToneKey) {
    this.renderer.toneMapping = t === 'agx' ? AgXToneMapping : t === 'neutral' ? NeutralToneMapping : ACESFilmicToneMapping;
  }

  async setLighting(key: LightingKey) {
    this.lighting = key;
    const p = LIGHTING[key];
    let env = this.hdrCache.get(p.hdri);
    if (!env) {
      env = await this.hdrLoader.loadAsync(`${this.runtimeBase}hdri/${p.hdri}`);
      env.mapping = EquirectangularReflectionMapping;
      this.hdrCache.set(p.hdri, env);
    }
    this.scene.environment = env;
    this.scene.background = env;
    this.scene.backgroundBlurriness = p.backgroundBlur;
    this.scene.environmentIntensity = p.envIntensity;
    this.scene.backgroundIntensity = p.envIntensity;
    this.renderer.toneMappingExposure = p.exposure;
    this.sun.color = new Color(p.sunColor);
    this.sun.intensity = p.sunIntensity;
    this.sun.shadow.radius = p.shadowRadius;
    this.hemi.intensity = p.hemi;
    this.fitSun();
  }

  /** Points the sun at the shadow focus and fits the shadow camera tightly around it. */
  fitSun() {
    const p = LIGHTING[this.lighting];
    const el = (p.sunElevationDeg * Math.PI) / 180;
    const az = (p.sunAzimuthDeg * Math.PI) / 180;
    const dir = new Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    const { centre, radius } = this.shadowFocus;
    this.sun.target.position.copy(centre);
    this.sun.position.copy(centre).addScaledVector(dir, radius * 4);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    cam.near = radius * 0.5;
    cam.far = radius * 8;
    cam.updateProjectionMatrix();
    this.sun.shadow.needsUpdate = true;
  }

  setAO(on: boolean) {
    this.ao = on;
    if (on && !this.composer) {
      const w = this.renderer.domElement.width, h = this.renderer.domElement.height;
      this.composer = new EffectComposer(this.renderer);
      this.composer.renderTarget1.samples = this.composer.renderTarget2.samples = 4;
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.gtao = new GTAOPass(this.scene, this.camera, w, h);
      this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.0 });
      this.composer.addPass(this.gtao);
      this.composer.addPass(new OutputPass());
      this.resize();
    }
  }

  private tick() {
    const now = performance.now();
    this.frameMs.push(now - this.lastFrame);
    if (this.frameMs.length > 600) this.frameMs.shift();
    this.lastFrame = now;
    const dt = Math.min((now - this.lastTick) / 1000, 0.1);
    this.lastTick = now;
    if (this.windRunning) this.windTime += dt;
    windUniforms.uTime.value = this.windTime;
    this.controls.update();
    this.onBeforeRender?.(dt);
    this.renderer.info.autoReset = false;
    this.renderer.info.reset();
    if (this.ao && this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }

  /** Stops or restarts the animation loop (automation renders frames itself while stopped). */
  setLoop(on: boolean) {
    this.renderer.setAnimationLoop(on ? () => this.tick() : null);
  }

  /** Renders one frame now (used by the screenshot/bench automation). */
  renderNow() {
    this.renderer.info.reset();
    if (this.ao && this.composer) this.composer.render(0);
    else this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    this.controls.dispose();
    for (const t of this.hdrCache.values()) t.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}
