// GLB loading with the City Engine's loader set-up: GLTFLoader + MeshoptDecoder + KTX2Loader
// (Basis transcoder). A load either produces a complete model or fails with a typed error:
// a texture that failed to decode or download fails the whole load instead of rendering a
// silently untextured model.
import type { AnimationClip, Group, Material, Object3D, WebGLRenderer } from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { disposeObject, materialTextures } from '../viewer/dispose';
import { log } from '../app/log';

export type LoadErrorKind = 'not_found' | 'http' | 'network' | 'not_glb' | 'parse' | 'texture' | 'aborted';

export class AssetLoadError extends Error {
  constructor(
    readonly kind: LoadErrorKind,
    message: string,
    readonly url: string,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = 'AssetLoadError';
  }
}

export interface LoadedAsset {
  scene: Group;
  animations: AnimationClip[];
  url: string;
  bytes: number;
  loadMs: number;
  /** glTF extensions the file uses (from the GLB JSON). */
  extensionsUsed: string[];
  /** Number of images declared in the file. */
  textureCount: number;
  /** Textures in use that are GPU-compressed (KTX2 transcoded). */
  compressedTextures: number;
}

const GLB_MAGIC = 0x46546c67; // "glTF"

export function isGlb(buffer: ArrayBuffer): boolean {
  return buffer.byteLength >= 12 && new DataView(buffer).getUint32(0, true) === GLB_MAGIC;
}

type TextureDef = { name?: string; source?: number; extensions?: Record<string, { source?: number }> };
type ParsedGltf = Pick<GLTF, 'scene'> & { parser: { json: GLTF['parser']['json']; getDependencies(type: 'texture'): Promise<unknown[]> } };

/** Textures used by any material in the scene (what disposeObject releases). */
function sceneTextures(scene: Object3D): Set<unknown> {
  const used = new Set<unknown>();
  scene.traverse((o) => {
    const m = (o as { material?: Material | Material[] }).material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) for (const t of materialTextures(mat)) used.add(t);
  });
  return used;
}

/**
 * Disposes textures the parser returned that no scene material uses ("orphans"), each once even
 * if it appears several times. Textures used by materials are left to disposeObject / the viewer.
 * Returns how many were disposed.
 */
export function disposeOrphanTextures(resolved: readonly unknown[], used: ReadonlySet<unknown>): number {
  const orphans = new Set<{ dispose(): void }>();
  for (const t of resolved) if (t && !used.has(t)) orphans.add(t as { dispose(): void });
  orphans.forEach((t) => t.dispose());
  return orphans.size;
}

const isAbort = (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError';

/**
 * Resolves every texture the GLB declares and returns them (index-aligned with json.textures).
 * GLTFLoader turns a texture that failed to load into `null` and only logs it, so any null fails
 * the load. On every failure the parsed scene is disposed exactly once here, together with any
 * returned texture no material uses, and a typed error is thrown: 'aborted' when the load was
 * cancelled meanwhile, otherwise 'texture'. On success only those unused ("orphan") textures are
 * disposed; textures held by materials stay alive with the scene.
 */
export async function resolveTextures(gltf: ParsedGltf, url: string, signal?: AbortSignal): Promise<unknown[]> {
  let resolved: unknown[] = [];
  // Every failure path: scene resources once (disposeObject de-duplicates), then the returned
  // textures no material holds. `resolved` is empty until getDependencies has succeeded.
  const fail = (err: AssetLoadError): never => {
    const used = sceneTextures(gltf.scene);
    disposeObject(gltf.scene);
    disposeOrphanTextures(resolved, used);
    throw err;
  };
  const aborted = () => new AssetLoadError('aborted', 'Load cancelled', url);
  const declared = (gltf.parser.json.textures ?? []) as TextureDef[];
  if (declared.length > 0) {
    try {
      resolved = await gltf.parser.getDependencies('texture');
    } catch (e) {
      if (signal?.aborted || isAbort(e)) return fail(aborted());
      const message = e instanceof Error ? e.message : String(e);
      return fail(new AssetLoadError('texture', `Textures could not be loaded: ${message}`, url, [message]));
    }
  }
  if (signal?.aborted) return fail(aborted());
  const images = (gltf.parser.json.images ?? []) as { name?: string; uri?: string }[];
  const label = (i: number) => {
    const def = declared[i];
    // KTX2 images are referenced through KHR_texture_basisu.source.
    const src = def?.extensions?.KHR_texture_basisu?.source ?? def?.source ?? -1;
    const img = images[src];
    return def?.name ?? img?.name ?? img?.uri ?? `texture #${i}`;
  };
  const missing = declared.map((_, i) => (resolved[i] ? null : label(i))).filter((n): n is string => n !== null);
  if (missing.length > 0) return fail(new AssetLoadError('texture', `${missing.length} texture(s) failed to load or decode.`, url, missing));
  // Success: textures the parser created but no material uses (orphans) are released now.
  disposeOrphanTextures(resolved, sceneTextures(gltf.scene));
  return resolved;
}

export class AssetLoader {
  private readonly gltf: GLTFLoader;
  private readonly ktx2: KTX2Loader;

  constructor(renderer: WebGLRenderer, transcoderPath: string) {
    this.ktx2 = new KTX2Loader().setTranscoderPath(transcoderPath).detectSupport(renderer);
    this.gltf = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(this.ktx2);
  }

  async load(source: string | File, signal?: AbortSignal): Promise<LoadedAsset> {
    const url = typeof source === 'string' ? source : `local:${source.name}`;
    const t0 = performance.now();
    const buffer = await this.fetchBuffer(source, signal);
    if (!isGlb(buffer)) throw new AssetLoadError('not_glb', 'The file is not a binary glTF (.glb).', url);

    let gltf: GLTF;
    try {
      // Resource path: external URIs (if any) resolve next to the GLB.
      const base = typeof source === 'string' ? source.slice(0, source.lastIndexOf('/') + 1) : '';
      gltf = await this.gltf.parseAsync(buffer, base);
    } catch (e) {
      throw new AssetLoadError('parse', `The GLB could not be parsed: ${(e as Error).message}`, url);
    }
    if (signal?.aborted) {
      disposeObject(gltf.scene);
      throw new AssetLoadError('aborted', 'Load cancelled', url);
    }

    await resolveTextures(gltf, url, signal);

    let compressed = 0;
    const used = sceneTextures(gltf.scene);
    // Count image sources, not Texture objects (texCoord/transform variants are clones of one image).
    const sources = new Set<unknown>();
    for (const t of used) if ((t as { isCompressedTexture?: boolean }).isCompressedTexture) sources.add((t as { source: unknown }).source);
    compressed = sources.size;

    const loadMs = Math.round(performance.now() - t0);
    const extensionsUsed = ((gltf.parser.json.extensionsUsed ?? []) as string[]).slice().sort();
    log.info(`loaded ${url} in ${loadMs} ms (${(buffer.byteLength / 1e6).toFixed(2)} MB, ${gltf.animations.length} clip(s))`);
    return {
      scene: gltf.scene,
      animations: gltf.animations,
      url,
      bytes: buffer.byteLength,
      loadMs,
      extensionsUsed,
      textureCount: ((gltf.parser.json.images ?? []) as unknown[]).length,
      compressedTextures: compressed,
    };
  }

  private async fetchBuffer(source: string | File, signal?: AbortSignal): Promise<ArrayBuffer> {
    if (typeof source !== 'string') return source.arrayBuffer();
    let res: Response;
    try {
      res = await fetch(source, { signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new AssetLoadError('aborted', 'Load cancelled', source);
      throw new AssetLoadError('network', `Network error while loading the GLB: ${(e as Error).message}`, source);
    }
    if (res.status === 404) throw new AssetLoadError('not_found', 'GLB file not found (HTTP 404). The catalog points to a file that is not in the runtime package.', source);
    if (!res.ok) throw new AssetLoadError('http', `GLB request failed with HTTP ${res.status}.`, source);
    try {
      return await res.arrayBuffer();
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new AssetLoadError('aborted', 'Load cancelled', source);
      throw new AssetLoadError('network', `Download interrupted: ${(e as Error).message}`, source);
    }
  }

  dispose(): void {
    this.ktx2.dispose();
  }
}
