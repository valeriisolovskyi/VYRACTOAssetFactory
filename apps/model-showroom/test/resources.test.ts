import { AnimationClip, BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture, VectorKeyframeTrack } from 'three';
import { describe, expect, it } from 'vitest';
import { isGlb } from '../src/loaders/AssetLoader';
import { AnimationController, orderClips } from '../src/viewer/AnimationController';
import { CONTACT_LAYER, ContactShadow } from '../src/viewer/ContactShadow';
import { disposeObject } from '../src/viewer/dispose';
import { resolveInside } from '../tools/runtime-plugin';

describe('disposeObject', () => {
  it('disposes shared geometry, materials and textures exactly once and detaches the root', () => {
    const tex = new Texture();
    const mat = new MeshStandardMaterial({ map: tex, normalMap: tex });
    const geo = new BoxGeometry();
    const parent = new Group();
    const root = new Group();
    root.add(new Mesh(geo, mat), new Mesh(geo, [mat, new MeshStandardMaterial()]));
    parent.add(root);
    let geoEvents = 0, texEvents = 0;
    geo.addEventListener('dispose', () => geoEvents++);
    tex.addEventListener('dispose', () => texEvents++);
    const counts = disposeObject(root);
    expect(counts).toEqual({ geometries: 1, materials: 2, textures: 1, skeletons: 0 });
    expect(geoEvents).toBe(1);
    expect(texEvents).toBe(1);
    expect(root.parent).toBeNull();
  });
});

describe('animation', () => {
  const clip = (name: string) => new AnimationClip(name, 1, [new VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 1, 0, 0])]);

  it('orders idle, walk, run first when they exist', () => {
    expect(orderClips([clip('wave'), clip('run'), clip('Walk'), clip('idle')]).map((c) => c.name)).toEqual(['idle', 'Walk', 'run', 'wave']);
    expect(orderClips([clip('b'), clip('a')]).map((c) => c.name)).toEqual(['a', 'b']);
  });

  it('plays, pauses, changes speed and releases the mixer', () => {
    const root = new Group();
    const ctrl = new AnimationController(root, [clip('walk'), clip('idle')]);
    ctrl.select('walk');
    ctrl.update(0.5);
    expect(root.position.x).toBeCloseTo(0.5);
    ctrl.setPlaying(false);
    ctrl.update(0.25);
    expect(root.position.x).toBeCloseTo(0.5);
    ctrl.setSpeed(2);
    ctrl.setPlaying(true);
    ctrl.update(0.1);
    expect(root.position.x).toBeCloseTo(0.7);
    ctrl.dispose();
    expect(ctrl.current).toBeNull();
  });
});

describe('contact shadow', () => {
  it('everything the contact camera renders is on the contact layer', () => {
    const cs = new ContactShadow(1, 1, 1);
    const camera = cs.group.children.find((o) => (o as { isCamera?: boolean }).isCamera)!;
    expect(camera.layers.isEnabled(CONTACT_LAYER)).toBe(true);
    // The blur plane is drawn by that camera in both blur passes; the visible shadow plane is drawn by the main camera.
    const offscreen = cs.group.children.filter((o) => (o as { isMesh?: boolean }).isMesh && o.name !== 'contact-shadow');
    expect(offscreen).toHaveLength(1);
    expect(offscreen[0]!.layers.test(camera.layers)).toBe(true);
    cs.dispose();
  });
});

describe('loader and dev server guards', () => {
  it('recognises GLB magic', () => {
    const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]).buffer;
    expect(isGlb(glb)).toBe(true);
    expect(isGlb(new TextEncoder().encode('<!doctype html>').buffer as ArrayBuffer)).toBe(false);
  });

  it('serves runtime files only from inside the package directory', () => {
    expect(resolveInside('/pkg/runtime', 'catalog.json')).toBe('/pkg/runtime/catalog.json');
    expect(resolveInside('/pkg/runtime', 'assets/a/b.glb?x=1')).toBe('/pkg/runtime/assets/a/b.glb');
    expect(resolveInside('/pkg/runtime', '../secrets.txt')).toBeNull();
    expect(resolveInside('/pkg/runtime', '%2e%2e/secrets.txt')).toBeNull();
    expect(resolveInside('/pkg/runtime', '%E0%A4%A')).toBeNull();
  });
});
