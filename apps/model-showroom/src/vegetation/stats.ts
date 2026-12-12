// Technical inspection numbers for the vegetation showroom. Everything is measured from the
// live scene and renderer; memory figures are estimates of GPU-side bytes (data uploaded, not
// driver overhead).
import type { BufferGeometry, Material, Object3D, Texture, WebGLRenderer } from 'three';
import { materialTextures } from '../viewer/dispose';

export interface SceneStats {
  drawCalls: number;
  triangles: number;
  materials: number;
  programs: number;
  textures: number;
  textureMB: number;
  geometryMB: number;
  instances: number;
  frameMsAvg: number;
  frameMsP95: number;
  fps: number;
}

function textureBytes(t: Texture): number {
  const any = t as Texture & { mipmaps?: { data?: ArrayBufferView; width: number; height: number }[]; isCompressedTexture?: boolean };
  if (any.isCompressedTexture && any.mipmaps?.length) return any.mipmaps.reduce((s, m) => s + (m.data?.byteLength ?? 0), 0);
  const img = t.image as { width?: number; height?: number; data?: ArrayBufferView } | undefined;
  if (img?.data) return img.data.byteLength * (t.generateMipmaps ? 1.33 : 1);
  if (img?.width && img?.height) return img.width * img.height * 4 * (t.generateMipmaps ? 1.33 : 1);
  return 0;
}

function geometryBytes(g: BufferGeometry): number {
  let b = g.index?.array.byteLength ?? 0;
  for (const a of Object.values(g.attributes)) b += (a.array as ArrayBufferView).byteLength;
  return b;
}

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

export function measure(root: Object3D, renderer: WebGLRenderer, frameMs: number[], extraTextures: Texture[] = []): SceneStats {
  const mats = new Set<Material>();
  const geos = new Set<BufferGeometry>();
  const texs = new Set<Texture>(extraTextures);
  let instanceBytes = 0;
  let instances = 0;
  root.traverse((o) => {
    const m = o as Object3D & { geometry?: BufferGeometry; material?: Material | Material[]; isInstancedMesh?: boolean; instanceMatrix?: { array: Float32Array }; count?: number; visible: boolean };
    if (!m.geometry || !m.material) return;
    if (m.isInstancedMesh) {
      instanceBytes += m.instanceMatrix!.array.byteLength;
      instances += m.count ?? 0;
      if (!m.count) return;
    }
    geos.add(m.geometry);
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      mats.add(mat);
      for (const t of materialTextures(mat)) texs.add(t);
    }
  });
  let tb = 0;
  for (const t of texs) tb += textureBytes(t);
  let gb = instanceBytes;
  for (const g of geos) gb += geometryBytes(g);
  const recent = frameMs.slice(-240);
  const avg = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0;
  const info = renderer.info;
  return {
    drawCalls: info.render.calls,
    triangles: info.render.triangles,
    materials: mats.size,
    programs: info.programs?.length ?? 0,
    textures: texs.size,
    textureMB: tb / 1048576,
    geometryMB: gb / 1048576,
    instances,
    frameMsAvg: avg,
    frameMsP95: percentile(recent, 95),
    fps: avg ? 1000 / avg : 0,
  };
}
