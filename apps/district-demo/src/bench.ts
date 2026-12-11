// Repeatable benchmark for the district demo: a fixed camera route, real requestAnimationFrame frames,
// and one machine-readable report (schema vyracto.district-demo.bench/1, see README "Benchmark").
// Pure helpers here (no three.js runtime import) so tools/test-bench.ts can test them in Node.
import type { Object3D, WebGLRenderer, Texture, BufferGeometry, Material } from 'three';

export const BENCH_SCHEMA = 'vyracto.district-demo.bench/1';

/** Software rasterisers: numbers from these say nothing about GPU performance. */
export function isSoftwareRenderer(name: string): boolean {
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render|lavapipe/i.test(name);
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i]!;
}

const r2 = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

export interface FrameSample {
  /** rAF-to-rAF interval, ms (what the player sees). */
  interval: number;
  /** CPU time spent in update + render submission, ms. */
  cpu: number;
  /** GPU time of the frame from EXT_disjoint_timer_query_webgl2, ms (null = unavailable / disjoint). */
  gpu: number | null;
  calls: number;
  triangles: number;
}

export interface FrameSummary {
  frames: number;
  avg_fps: number | null;
  low_1pct_fps: number | null;
  frame_ms: { avg: number | null; p50: number | null; p95: number | null; p99: number | null; max: number | null };
  cpu_ms: { avg: number | null; p95: number | null; p99: number | null };
  gpu_ms: { avg: number | null; p95: number | null; p99: number | null; samples: number } | null;
  draw_calls: { avg: number | null; max: number | null };
  triangles: { avg: number | null; max: number | null };
}

/** Frame statistics. 1 % low = fps at the 99th-percentile frame time. */
export function summarize(samples: FrameSample[]): FrameSummary {
  const iv = samples.map((s) => s.interval).sort((a, b) => a - b);
  const cpu = samples.map((s) => s.cpu).sort((a, b) => a - b);
  const gpu = samples.map((s) => s.gpu).filter((g): g is number => g !== null && Number.isFinite(g)).sort((a, b) => a - b);
  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const p99 = percentile(iv, 99);
  return {
    frames: samples.length,
    avg_fps: r2(1000 / avg(iv)),
    low_1pct_fps: r2(1000 / p99),
    frame_ms: { avg: r2(avg(iv)), p50: r2(percentile(iv, 50)), p95: r2(percentile(iv, 95)), p99: r2(p99), max: r2(iv[iv.length - 1] ?? NaN) },
    cpu_ms: { avg: r2(avg(cpu)), p95: r2(percentile(cpu, 95)), p99: r2(percentile(cpu, 99)) },
    gpu_ms: gpu.length ? { avg: r2(avg(gpu)), p95: r2(percentile(gpu, 95)), p99: r2(percentile(gpu, 99)), samples: gpu.length } : null,
    draw_calls: { avg: r2(avg(samples.map((s) => s.calls))), max: samples.length ? Math.max(...samples.map((s) => s.calls)) : null },
    triangles: { avg: r2(avg(samples.map((s) => s.triangles))), max: samples.length ? Math.max(...samples.map((s) => s.triangles)) : null },
  };
}

/** Fixed, deterministic camera route over the block: (eye, target) at normalised time t in [0, 1]. */
export function route(t: number): { eye: [number, number, number]; target: [number, number, number] } {
  // 1st half: pedestrian eye height along the main street; 2nd half: rooftop orbit (worst case: whole block)
  if (t < 0.5) {
    const u = t / 0.5;
    const z = -90 + 180 * u;
    return { eye: [9.4, 1.7, z], target: [9.4, 1.7, z + 20] };
  }
  const a = ((t - 0.5) / 0.5) * Math.PI * 2;
  return { eye: [Math.cos(a) * 70, 28, Math.sin(a) * 70], target: [0, 4, 0] };
}

function textureBytes(t: Texture): number {
  const tt = t as Texture & { isCompressedTexture?: boolean; mipmaps?: { data?: ArrayBufferView; width: number; height: number }[] };
  if (tt.isCompressedTexture && tt.mipmaps?.length) return tt.mipmaps.reduce((s, m) => s + (m.data?.byteLength ?? m.width * m.height), 0);
  const img = t.image as { width?: number; height?: number } | undefined;
  const w = img?.width ?? 0, h = img?.height ?? 0;
  return Math.round(w * h * 4 * (t.generateMipmaps ? 4 / 3 : 1));
}

/**
 * GPU memory ESTIMATE (bytes): unique geometry buffers + unique textures (compressed sizes from the
 * KTX2 mip data, RGBA8 + mips otherwise) + shadow map. Browsers expose no real VRAM figure.
 */
export function estimateGpuMemory(root: Object3D, renderer: WebGLRenderer, shadowMapSize: number): { geometry: number; textures: number; shadow: number; total: number } {
  const geos = new Set<BufferGeometry>();
  const texs = new Set<Texture>();
  root.traverse((o) => {
    const m = o as Object3D & { geometry?: BufferGeometry; material?: Material | Material[]; count?: number; instanceMatrix?: { array: ArrayLike<number> } };
    if (m.geometry) geos.add(m.geometry);
    for (const mat of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) {
      for (const v of Object.values(mat)) if (v && (v as Texture).isTexture) texs.add(v as Texture);
    }
  });
  let geometry = 0;
  for (const g of geos) {
    for (const a of Object.values(g.attributes)) geometry += (a as { array: ArrayBufferView }).array.byteLength;
    if (g.index) geometry += g.index.array.byteLength;
  }
  let textures = 0;
  for (const t of texs) textures += textureBytes(t);
  const shadow = renderer.shadowMap.enabled ? shadowMapSize * shadowMapSize * 4 : 0;
  return { geometry, textures, shadow, total: geometry + textures + shadow };
}

export interface BenchEnvironment {
  gpu: string;
  software_renderer: boolean;
  user_agent: string;
  viewport: [number, number];
  device_pixel_ratio: number;
  tier: string;
  district: string;
  gpu_timer: boolean;
}

export function makeReport(env: BenchEnvironment, summary: FrameSummary, scene: Record<string, unknown>) {
  return {
    schema: BENCH_SCHEMA,
    created_at: new Date().toISOString(),
    environment: env,
    // Results from a software rasteriser are labelled and must never be quoted as hardware performance.
    evidence: env.software_renderer ? 'software-rendering (NOT GPU performance)' : 'hardware-gpu',
    frames: summary,
    scene,
  };
}

/** Poll-based GPU frame timer (EXT_disjoint_timer_query_webgl2). Null result when unavailable. */
export class GpuTimer {
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private pending: { q: WebGLQuery; frame: number }[] = [];
  private current: WebGLQuery | null = null;
  readonly results = new Map<number, number | null>();
  private gl: WebGL2RenderingContext;
  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as GpuTimer['ext'];
  }
  get available() {
    return !!this.ext;
  }
  begin(frame: number) {
    if (!this.ext || this.current) return;
    const q = this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.current = q;
    this.pending.push({ q, frame });
  }
  end() {
    if (!this.ext || !this.current) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.current = null;
  }
  poll() {
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    this.pending = this.pending.filter(({ q, frame }) => {
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
      this.results.set(frame, disjoint ? null : (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6);
      gl.deleteQuery(q);
      return false;
    });
  }
}
