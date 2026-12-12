// Vegetation spike: shader patch compatibility with the installed three.js, and LOD / culling
// bucketing of the instanced planting (no WebGL needed).
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, ShaderChunk, Vector3 } from 'three';
import { LIGHTS_BEGIN, isFoliage } from '../src/vegetation/wind';
import { VegetationKind } from '../src/vegetation/planting';
import type { LoadedAsset } from '../src/loaders/AssetLoader';

function fakeAsset(height: number, foliage: boolean): LoadedAsset {
  const scene = new Group();
  const m = new MeshStandardMaterial({ name: foliage ? 'leaf' : 'bark' });
  if (foliage) m.alphaTest = 0.5;
  const mesh = new Mesh(new BoxGeometry(1, height, 1).translate(0, height / 2, 0), m);
  scene.add(mesh);
  return { scene, animations: [], url: 'x', bytes: 0, loadMs: 0, extensionsUsed: [], textureCount: 0, compressedTextures: 0 };
}

describe('wind / translucency shader patch', () => {
  it('adds a translucency call after every RE_Direct in lights_fragment_begin', () => {
    const calls = ShaderChunk.lights_fragment_begin.split('RE_Direct( directLight,').length - 1;
    expect(calls).toBeGreaterThan(0);
    expect(LIGHTS_BEGIN.split('vegTranslucency(').length - 1).toBe(calls);
  });
  it('treats alpha-tested materials as foliage', () => {
    const a = new MeshStandardMaterial();
    a.alphaTest = 0.5;
    expect(isFoliage(a)).toBe(true);
    expect(isFoliage(new MeshStandardMaterial({ name: 'bark' }))).toBe(false);
  });
});

describe('instanced planting', () => {
  const kind = new VegetationKind({ id: 'veg.test', lods: [fakeAsset(10, true), fakeAsset(10, true), fakeAsset(10, true)], switchM: [0, 30, 80], cullM: 400, wind: { bend: 1, flutter: 1 } }, 64);
  const cam = new PerspectiveCamera(50, 1, 0.1, 1000);
  cam.position.set(0, 2, 0);
  cam.lookAt(0, 2, -1);
  cam.updateMatrixWorld();
  for (const z of [-10, -50, -120, 50]) kind.add({ position: new Vector3(0, 0, z), yaw: 0, scale: 1 });

  it('assigns LODs by distance and culls plants behind the camera', () => {
    kind.update(cam);
    expect(kind.lastCounts).toEqual([1, 1, 1]); // z=+50 is behind the camera
  });
  it('draws everything when culling is off and LOD is forced', () => {
    kind.forceLod = 0;
    kind.update(cam, false);
    expect(kind.lastCounts).toEqual([4, 0, 0]);
    kind.forceLod = null;
  });
  it('keeps one instanced mesh per LOD and primitive', () => {
    expect(kind.meshes()).toHaveLength(3);
    expect(kind.meshes()[0]!.customDepthMaterial).toBeDefined();
  });
});
