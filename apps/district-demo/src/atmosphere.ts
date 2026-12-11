// Sky, sun / moon, fog, cloud cover, rain / snow, wet ground, wind sway and night lighting,
// all driven by a sun position (sun.ts) and a weather state (weather.ts).
import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  FogExp2,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  PointLight,
  Points,
  PointsMaterial,
  Scene,
  SphereGeometry,
  Vector3,
  type Material,
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { sunVector, type SunPos } from './sun';
import type { Weather } from './weather';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const PRECIP_BOX = { x: 44, y: 26, z: 44 };
const LAMP_LIGHTS = 8; // allocated once (shader light count stays fixed); tiers use fewer

interface Wettable {
  mat: MeshStandardMaterial;
  rough: number;
  color: Color;
}
interface Glow {
  mat: MeshStandardMaterial;
  color: number;
  strength: number;
  useMap: boolean;
}

export class Atmosphere {
  readonly sun = new DirectionalLight(0xffeccf, 4.6);
  private hemi = new HemisphereLight(0xd6e2ee, 0x6a5e50, 0.25);
  private sky = new Sky();
  private envSky = new Sky();
  private envScene = new Scene();
  private dome: Mesh;
  private envDome: Mesh;
  private fog: FogExp2;
  private pmrem: PMREMGenerator;
  private envTex: Texture | null = null;
  private envKey = '';
  private dir = new Vector3(0, 1, 0);
  private rain: LineSegments;
  private snow: Points;
  private rainPos: Float32Array;
  private snowPos: Float32Array;
  private wettable: Wettable[] = [];
  private glows: Glow[] = [];
  private lampLights: PointLight[] = [];
  private lampHeads: Vector3[] = [];
  private swayUniforms: Array<{ uTime: { value: number }; uWind: { value: number } }> = [];
  private time = 0;
  private shadowHalf = 48;
  private maxLamps = LAMP_LIGHTS;
  private rainFraction = 1;

  /** Applies a quality tier: shadow map size and coverage, lamp lights, rain density. */
  setQuality(q: { shadowMap: number; shadowHalf: number; lamps: number; rainDrops: number }) {
    const s = this.sun.shadow;
    if (s.mapSize.x !== q.shadowMap) {
      s.mapSize.set(q.shadowMap, q.shadowMap);
      s.map?.dispose();
      s.map = null;
    }
    this.shadowHalf = q.shadowHalf;
    Object.assign(s.camera, { left: -q.shadowHalf, right: q.shadowHalf, top: q.shadowHalf, bottom: -q.shadowHalf, near: 1, far: 400 });
    s.camera.updateProjectionMatrix();
    this.maxLamps = Math.min(LAMP_LIGHTS, q.lamps);
    this.rainFraction = Math.min(1, q.rainDrops / 7000);
    this.lampT = 1;
    this.apply(this.sunPos, this.weather);
  }
  night = 0;
  debug() {
    return { glows: this.glows.map((g) => `${g.mat.name}:${g.mat.emissiveIntensity.toFixed(2)}`), lamps: this.lampLights.map((l) => l.intensity), sway: this.swayUniforms.length, wet: this.wettable.length };
  }
  sunPos: SunPos = { elevation: 40, azimuth: 200 };
  weather: Weather = { cloud: 0, rain: 0, snow: 0, fog: 0, wind: 2, tempC: null, label: 'Ясно', source: '' };

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly scene: Scene,
    private readonly baseFog: number,
    private readonly clearFog: number,
  ) {
    this.pmrem = new PMREMGenerator(renderer);
    this.sky.scale.setScalar(4000);
    this.envSky.scale.setScalar(1000);
    const domeMat = () => new MeshBasicMaterial({ color: 0xb5babe, side: BackSide, transparent: true, opacity: 0, fog: false, depthWrite: false });
    this.dome = new Mesh(new SphereGeometry(3000, 32, 16), domeMat());
    this.dome.renderOrder = -1;
    this.envDome = new Mesh(new SphereGeometry(900, 32, 16), domeMat());
    this.envScene.add(this.envSky, this.envDome);
    this.fog = new FogExp2(new Color(clearFog), baseFog);
    scene.fog = this.fog;
    scene.add(this.sky, this.dome);

    const s = this.sun;
    s.castShadow = true;
    s.shadow.bias = -0.0002;
    s.shadow.normalBias = 0.04;
    scene.add(s, s.target, this.hemi);

    // precipitation around the camera
    const nRain = 7000;
    this.rainPos = new Float32Array(nRain * 6);
    for (let i = 0; i < nRain; i++) this.seedDrop(this.rainPos, i, true);
    const rg = new BufferGeometry();
    rg.setAttribute('position', new BufferAttribute(this.rainPos, 3));
    this.rain = new LineSegments(rg, new LineBasicMaterial({ color: 0xd4dce6, transparent: true, opacity: 0.5, fog: true }));
    this.rain.frustumCulled = false;
    const nSnow = 6000;
    this.snowPos = new Float32Array(nSnow * 3);
    for (let i = 0; i < nSnow; i++) {
      this.snowPos[i * 3] = (Math.random() - 0.5) * PRECIP_BOX.x;
      this.snowPos[i * 3 + 1] = Math.random() * PRECIP_BOX.y;
      this.snowPos[i * 3 + 2] = (Math.random() - 0.5) * PRECIP_BOX.z;
    }
    const sg = new BufferGeometry();
    sg.setAttribute('position', new BufferAttribute(this.snowPos, 3));
    this.snow = new Points(sg, new PointsMaterial({ color: 0xffffff, size: 0.06, transparent: true, opacity: 0.9, depthWrite: false }));
    this.snow.frustumCulled = false;
    scene.add(this.rain, this.snow);

    for (let i = 0; i < LAMP_LIGHTS; i++) {
      const l = new PointLight(0xffd29a, 0, 26, 2);
      l.visible = false;
      this.lampLights.push(l);
      scene.add(l);
    }
  }

  private seedDrop(a: Float32Array, i: number, randomY: boolean) {
    const x = (Math.random() - 0.5) * PRECIP_BOX.x;
    const z = (Math.random() - 0.5) * PRECIP_BOX.z;
    const y = randomY ? Math.random() * PRECIP_BOX.y : PRECIP_BOX.y;
    a.set([x, y, z, x, y + 0.45, z], i * 6);
  }

  /** Registers ground materials (wet look), building / lamp materials (night glow), foliage (wind). */
  register(ground: Object3D, instances: Object3D, lampHeads: Vector3[]) {
    const seen = new Set<Material>();
    ground.traverse((o) => {
      const m = (o as Mesh).material as MeshStandardMaterial | undefined;
      if (!m?.isMeshStandardMaterial || seen.has(m)) return;
      seen.add(m);
      this.wettable.push({ mat: m, rough: m.roughness, color: m.color.clone() });
    });
    instances.traverse((o) => {
      const mesh = o as Mesh;
      const m = mesh.material as MeshStandardMaterial | undefined;
      if (!m?.isMeshStandardMaterial || seen.has(m)) return;
      seen.add(m);
      const n = m.name;
      if (/lamp_diffuser/.test(n)) this.glows.push({ mat: m, color: 0xffe0b0, strength: 6, useMap: false });
      else if (/shop_interior/.test(n)) this.glows.push({ mat: m, color: 0xffffff, strength: 1.4, useMap: true });
      else if (/window_glazing|glass_dark/.test(n)) this.glows.push({ mat: m, color: 0xffc27a, strength: 0.35, useMap: true });
      else if (/^(veg\.tree|veg\.plant)/.test(mesh.name) && m.alphaTest > 0) this.addSway(m, mesh.name.startsWith('veg.tree') ? 1 : 0.5);
    });
    this.lampHeads = lampHeads;
  }

  private addSway(m: MeshStandardMaterial, amount: number) {
    const u = { uTime: { value: 0 }, uWind: { value: 0 } };
    this.swayUniforms.push(u);
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = u.uTime;
      sh.uniforms.uWind = u.uWind;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWind;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            vec2 seed = instanceMatrix[3].xz;
          #else
            vec2 seed = vec2(0.0);
          #endif
          float h = max(position.y, 0.0);
          float ph = uTime * (1.1 + 0.25 * uWind) + seed.x * 0.37 + seed.y * 0.23;
          float gust = 0.6 + 0.4 * sin(uTime * 0.37 + seed.x * 0.05);
          float amp = uWind * gust * ${(0.006 * amount).toFixed(4)} * h;
          transformed.x += amp * (sin(ph) + 0.35 * sin(ph * 2.7 + position.z * 1.7));
          transformed.z += amp * 0.6 * cos(ph * 0.8 + position.x * 1.3);`,
        );
    };
    m.customProgramCacheKey = () => `sway${amount}`;
    m.needsUpdate = true;
  }

  /** Re-applies sun position + weather to every light, material and the sky. */
  apply(sunPos: SunPos, weather: Weather) {
    this.sunPos = sunPos;
    this.weather = weather;
    const el = sunPos.elevation;
    const c = weather.cloud;
    const day = smooth(-8, 6, el);
    this.night = 1 - smooth(-6, 3, el);
    const golden = 1 - smooth(2, 25, el);

    // direct light: sun above the horizon, moon after dusk
    const sv = sunVector(sunPos);
    if (el > -3) this.dir.set(...sv);
    else this.dir.set(...sunVector({ elevation: 38, azimuth: (sunPos.azimuth + 180) % 360 }));
    const sunI = 4.6 * smooth(-2, 10, el) * (1 - 0.88 * c);
    const moonI = 0.32 * this.night * (1 - 0.75 * c);
    this.sun.intensity = el > -3 ? sunI : moonI;
    this.sun.color.set(el > -3 ? 0xffeccf : 0x9db4ff).lerp(new Color(0xff8a48), el > -3 ? golden * 0.75 : 0);
    this.sun.castShadow = this.sun.intensity > 0.05;

    // sky shader + cloud dome
    const u = this.sky.material.uniforms;
    const sunVec = new Vector3(...sv);
    u.sunPosition!.value.copy(sunVec);
    u.turbidity!.value = lerp(3.5, 12, c);
    u.rayleigh!.value = lerp(1.6, 0.6, c) * (0.4 + 0.6 * day) + 0.2;
    u.mieCoefficient!.value = lerp(0.004, 0.02, Math.max(c * 0.5, weather.fog));
    u.mieDirectionalG!.value = 0.8;
    const domeCol = new Color(0xb9bec3).lerp(new Color(0x5d646d), Math.max(weather.rain, weather.snow * 0.4)).multiplyScalar(lerp(0.06, 1, day));
    const domeOpacity = Math.min(0.97, c * 0.92 + weather.fog * 0.3);
    for (const d of [this.dome, this.envDome]) {
      const m = d.material as MeshBasicMaterial;
      m.color.copy(domeCol).multiplyScalar(d === this.envDome ? 0.3 : 1);
      m.opacity = domeOpacity;
      d.visible = domeOpacity > 0.01;
    }

    // ambient + environment
    this.hemi.color.set(0xd6e2ee).lerp(new Color(0x41557a), this.night);
    this.hemi.groundColor.set(0x6a5e50).lerp(new Color(0x2a2622), this.night);
    const twilight = smooth(-9, -2, el) * (1 - smooth(1, 10, el));
    this.hemi.intensity = lerp(0.25 + 0.1 * c, 0.5, this.night) + 0.7 * twilight;
    this.scene.environmentIntensity = (0.55 - 0.3 * c) * (0.25 + 0.75 * day);
    this.renderer.toneMappingExposure = lerp(0.55 - 0.08 * c, 1.1, this.night);
    const key = `${el.toFixed(0)}|${sunPos.azimuth.toFixed(0)}|${c.toFixed(1)}|${weather.rain.toFixed(1)}|${weather.fog.toFixed(1)}`;
    if (key !== this.envKey) {
      this.envKey = key;
      const eu = this.envSky.material.uniforms;
      for (const k of Object.keys(u)) (eu[k]!.value as unknown) = u[k]!.value;
      const old = this.envTex;
      this.envTex = this.pmrem.fromScene(this.envScene, 0.03).texture;
      this.scene.environment = this.envTex;
      old?.dispose();
    }

    // fog
    const fogDay = new Color(this.clearFog).lerp(new Color(0xa7acb1), Math.max(c * 0.8, weather.fog));
    this.fog.color.copy(fogDay).lerp(new Color(0x0e131b), this.night * 0.92);
    this.fog.density = this.baseFog * (1 + 1.2 * c + 7 * weather.fog + 2.5 * weather.rain + 4 * weather.snow);

    // wet ground
    const wet = Math.max(weather.rain, weather.snow * 0.4);
    for (const w of this.wettable) {
      w.mat.roughness = w.rough * (1 - 0.6 * wet);
      w.mat.color.copy(w.color).multiplyScalar(1 - 0.32 * weather.rain);
      w.mat.envMapIntensity = 0.35 + 0.35 * wet;
    }

    // night glow: lamps, shop interiors, a few lit windows
    for (const g of this.glows) {
      g.mat.emissive.setHex(g.color);
      if (g.useMap && g.mat.map) g.mat.emissiveMap = g.mat.map;
      g.mat.emissiveIntensity = g.strength * this.night;
      g.mat.needsUpdate = true;
    }

    this.rain.visible = weather.rain > 0.02;
    (this.rain.material as LineBasicMaterial).opacity = 0.3 + 0.35 * weather.rain;
    this.rain.geometry.setDrawRange(0, Math.floor((this.rainPos.length / 3) * weather.rain * this.rainFraction));
    this.snow.visible = weather.snow > 0.02;
    this.snow.geometry.setDrawRange(0, Math.floor((this.snowPos.length / 3) * weather.snow * this.rainFraction));
    void AdditiveBlending;
  }

  private lampT = 1;
  update(dt: number, focus: Vector3, camera: Vector3) {
    this.time += dt;
    for (const s of this.swayUniforms) {
      s.uTime.value = this.time;
      s.uWind.value = Math.min(this.weather.wind, 20);
    }
    // shadow frustum follows the viewer (texel-snapped)
    const texel = (2 * this.shadowHalf) / this.sun.shadow.mapSize.x;
    const fx = Math.round(focus.x / texel) * texel;
    const fz = Math.round(focus.z / texel) * texel;
    this.sun.target.position.set(fx, 0, fz);
    this.sun.position.set(fx + this.dir.x * 150, this.dir.y * 150, fz + this.dir.z * 150);

    // precipitation box follows the camera
    if (this.rain.visible) {
      const a = this.rainPos;
      const fall = (9 + this.weather.wind * 0.1) * dt;
      const drift = this.weather.wind * 0.08 * dt;
      for (let i = 0; i < a.length; i += 6) {
        a[i + 1]! -= fall;
        a[i + 4]! -= fall;
        a[i]! += drift;
        a[i + 3]! += drift * 1.04;
        if (a[i + 1]! < 0) this.seedDrop(a, i / 6, false);
      }
      this.rain.geometry.attributes.position!.needsUpdate = true;
      this.rain.position.set(camera.x, 0, camera.z);
    }
    if (this.snow.visible) {
      const a = this.snowPos;
      for (let i = 0; i < a.length; i += 3) {
        a[i + 1]! -= (0.9 + (i % 7) * 0.05) * dt;
        a[i]! += Math.sin(this.time * 0.8 + i) * 0.3 * dt + this.weather.wind * 0.05 * dt;
        if (a[i + 1]! < 0) a[i + 1] = PRECIP_BOX.y;
        if (a[i]! > PRECIP_BOX.x / 2) a[i] = -PRECIP_BOX.x / 2;
      }
      this.snow.geometry.attributes.position!.needsUpdate = true;
      this.snow.position.set(camera.x, 0, camera.z);
    }

    // street lamp lights: the nearest lamps get a point light at night
    this.lampT += dt;
    if (this.lampT > 0.5) {
      this.lampT = 0;
      const near = this.night > 0.01 ? [...this.lampHeads].sort((p, q) => p.distanceToSquared(focus) - q.distanceToSquared(focus)).slice(0, this.maxLamps) : [];
      // Unused lights are removed from shading entirely (visible=false): every visible point light
      // costs every lit pixel, even at intensity 0. Toggling recompiles shaders once at dusk / dawn.
      this.lampLights.forEach((l, i) => {
        const p = near[i];
        l.visible = !!p;
        l.intensity = p ? 55 * this.night : 0;
        if (p) l.position.copy(p);
      });
    }
  }
}
