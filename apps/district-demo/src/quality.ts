// Quality tiers and the GPU probe that picks one. Budget (mid-range laptop, integrated GPU,
// 1080p): 60 fps target, 30 fps floor -> the 'medium' tier is sized for Intel Iris Xe / AMD Vega.

export type Tier = 'low' | 'medium' | 'high';

export interface Quality {
  tier: Tier;
  /** Max device pixel ratio (render scale). */
  dpr: number;
  shadowMap: number;
  /** Half-size of the shadow box around the player, metres. */
  shadowHalf: number;
  npcs: number;
  /** LOD switch distances (m): [lod0 -> lod1, lod1 -> lod2, cull]. */
  tree: [number, number, number];
  plant: [number, number, number];
  prop: number;
  building: [number, number, number];
  /** Max point lights at night. */
  lamps: number;
  rainDrops: number;
}

export const TIERS: Record<Tier, Quality> = {
  high: { tier: 'high', dpr: 1.5, shadowMap: 4096, shadowHalf: 48, npcs: 14, tree: [45, 110, 320], plant: [26, 55, 90], prop: 110, building: [90, 180, 360], lamps: 8, rainDrops: 7000 },
  medium: { tier: 'medium', dpr: 1, shadowMap: 2048, shadowHalf: 36, npcs: 8, tree: [18, 60, 220], plant: [14, 30, 50], prop: 70, building: [60, 130, 300], lamps: 4, rainDrops: 3500 },
  low: { tier: 'low', dpr: 0.75, shadowMap: 1024, shadowHalf: 26, npcs: 4, tree: [12, 40, 160], plant: [9, 20, 32], prop: 45, building: [40, 90, 240], lamps: 2, rainDrops: 1500 },
};

export const LOWER: Record<Tier, Tier | null> = { high: 'medium', medium: 'low', low: null };

/** GPU name from WebGL (ANGLE string in Chromium). */
export function gpuName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = ext ? (gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : (gl.getParameter(gl.RENDERER) as string);
  // "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Laptop GPU (0x...) Direct3D11 vs_5_0 ps_5_0, D3D11)" -> the model
  const m = raw.match(/ANGLE \([^,]+, (.+?)(?: \(0x[0-9a-f]+\))?(?: Direct3D| OpenGL| Metal| Vulkan|,)/i);
  return (m?.[1] ?? raw).trim();
}

/** Tier from the GPU name (before any frame-time evidence). */
export function probeTier(name: string): Tier {
  const n = name.toLowerCase();
  if (/swiftshader|llvmpipe|software|microsoft basic|mali|adreno|powervr|intel.*\b(hd|uhd)\b/.test(n)) return 'low';
  if (/rtx|gtx [1-9]\d{3}|radeon rx|radeon pro|arc a\d|quadro|apple m\d (pro|max|ultra)/.test(n)) return 'high';
  // Iris Xe, Radeon(TM) Graphics / Vega, Apple M1-M3 base, unknown: the mid-range budget
  return 'medium';
}

/** Rolling frame-time stats. */
export class FrameStats {
  private samples: number[] = [];
  push(ms: number) {
    this.samples.push(ms);
    if (this.samples.length > 240) this.samples.shift();
  }
  get count() {
    return this.samples.length;
  }
  avg() {
    return this.samples.reduce((a, b) => a + b, 0) / Math.max(1, this.samples.length);
  }
  /** 99th percentile frame time (the "1 % low"). */
  p99() {
    const s = [...this.samples].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.99))] ?? 0;
  }
  reset() {
    this.samples = [];
  }
}
