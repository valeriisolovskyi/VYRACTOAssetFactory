import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture } from 'three';
import { describe, expect, it } from 'vitest';
import { AssetLoadError, resolveTextures } from '../src/loaders/AssetLoader';

/** A parsed-GLB stand-in: a real scene (to observe disposal) and a parser with a scripted getDependencies. */
function parsed(textures: { name?: string }[], getDependencies: () => Promise<unknown[]>) {
  const tex = new Texture();
  const geo = new BoxGeometry();
  const mat = new MeshStandardMaterial({ map: tex });
  const scene = new Group();
  scene.add(new Mesh(geo, mat));
  const disposed = { geometry: 0, material: 0, texture: 0 };
  geo.addEventListener('dispose', () => disposed.geometry++);
  mat.addEventListener('dispose', () => disposed.material++);
  tex.addEventListener('dispose', () => disposed.texture++);
  let calls = 0;
  const gltf = {
    scene,
    parser: {
      json: { textures, images: [{ name: 'img0' }] },
      getDependencies: (type: 'texture') => {
        expect(type).toBe('texture');
        calls++;
        return getDependencies();
      },
    },
  };
  return { gltf: gltf as unknown as Parameters<typeof resolveTextures>[0], disposed, calls: () => calls };
}

const URL = 'http://localhost/runtime/assets/a/a.glb';

async function rejection(p: Promise<unknown>): Promise<AssetLoadError> {
  try {
    await p;
  } catch (e) {
    return e as AssetLoadError;
  }
  throw new Error('expected a rejection');
}

describe('resolveTextures', () => {
  it('turns a rejected getDependencies into a typed texture error and disposes the scene once', async () => {
    const t = parsed([{ name: 'base' }], () => Promise.reject(new Error('KTX2 transcoder failed to start')));
    const e = await rejection(resolveTextures(t.gltf, URL));
    expect(e).toBeInstanceOf(AssetLoadError);
    expect(e.kind).toBe('texture');
    expect(e.message).toMatch(/KTX2 transcoder failed to start/);
    expect(e.details).toEqual(['KTX2 transcoder failed to start']);
    expect(e.url).toBe(URL);
    expect(t.disposed).toEqual({ geometry: 1, material: 1, texture: 1 });
    expect(t.gltf.scene.children).toHaveLength(1); // disposed, not torn apart
  });

  it('handles a non-Error rejection value', async () => {
    const t = parsed([{}], () => Promise.reject('boom'));
    const e = await rejection(resolveTextures(t.gltf, URL));
    expect(e.kind).toBe('texture');
    expect(e.message).toMatch(/boom/);
    expect(t.disposed.geometry).toBe(1);
  });

  it('reports "aborted" (and disposes) when the load is cancelled while textures resolve', async () => {
    const ac = new AbortController();
    const t = parsed([{}], () => {
      ac.abort();
      return Promise.reject(new Error('fetch failed'));
    });
    const e = await rejection(resolveTextures(t.gltf, URL, ac.signal));
    expect(e.kind).toBe('aborted');
    expect(t.disposed).toEqual({ geometry: 1, material: 1, texture: 1 });
  });

  it('reports "aborted" for an AbortError rejection', async () => {
    const t = parsed([{}], () => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')));
    const e = await rejection(resolveTextures(t.gltf, URL));
    expect(e.kind).toBe('aborted');
    expect(t.disposed.geometry).toBe(1);
  });

  it('reports "aborted" when cancelled during a successful resolution', async () => {
    const ac = new AbortController();
    const t = parsed([{}], async () => {
      ac.abort();
      return [new Texture()];
    });
    const e = await rejection(resolveTextures(t.gltf, URL, ac.signal));
    expect(e.kind).toBe('aborted');
    expect(t.disposed.geometry).toBe(1);
  });

  it('keeps the null-texture behaviour: names the missing textures and disposes once', async () => {
    const t = parsed([{ name: 'base' }, {}, { name: 'normal' }], async () => [new Texture(), null, null]);
    const e = await rejection(resolveTextures(t.gltf, URL));
    expect(e.kind).toBe('texture');
    expect(e.message).toBe('2 texture(s) failed to load or decode.');
    expect(e.details).toEqual(['texture #1', 'normal']);
    expect(t.disposed).toEqual({ geometry: 1, material: 1, texture: 1 });
  });

  it('returns the resolved textures unchanged and disposes nothing on success', async () => {
    const a = new Texture(), b = new Texture();
    const t = parsed([{}, {}], async () => [a, b]);
    await expect(resolveTextures(t.gltf, URL)).resolves.toEqual([a, b]);
    expect(t.disposed).toEqual({ geometry: 0, material: 0, texture: 0 });
  });

  it('does not ask the parser when the file declares no textures', async () => {
    const t = parsed([], () => Promise.reject(new Error('should not be called')));
    await expect(resolveTextures(t.gltf, URL)).resolves.toEqual([]);
    expect(t.calls()).toBe(0);
    expect(t.disposed.geometry).toBe(0);
  });
});
