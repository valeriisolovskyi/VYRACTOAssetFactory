#!/usr/bin/env node
// Synthetic avatar wardrobe for CI (the factory wardrobe GLBs are not in the repository). Writes the
// editor's factory index format: <out>/index.json + <out>/glb/*.glb, with skinned GLBs on a small rig
// (Root > pelvis > spine > head, pelvis > thigh_l): two bodies with an 'idle' and a 'walk' clip,
// hair (alpha-masked), top, bottom, shoes, and glasses = a rigid mesh hanging from the head bone.
// Tube-shaped stand-ins: they exercise assembly, re-binding, fit checks and animation, not looks.
//   node tools/make-fixture-wardrobe.mjs <out dir>
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const BONES = [
  ['Root', null, [0, 0, 0]],
  ['pelvis', 0, [0, 0.9, 0]],
  ['spine', 1, [0, 0.4, 0]],
  ['head', 2, [0, 0.35, 0]],
  ['thigh_l', 1, [0.1, -0.1, 0]],
];

function world(scale) {
  const out = [];
  BONES.forEach(([, p, t], i) => {
    const w = t.map((v) => v * scale);
    out[i] = p === null ? w : out[p].map((v, k) => v + w[k]);
  });
  return out;
}

/** Open tube, radius r, from y0 to y1 (already scaled); each vertex weighted to the bone below it. */
function tube(r, y0, y1, boneY) {
  const seg = 24, rings = Math.max(2, Math.ceil((y1 - y0) / 0.03));
  const pos = [], nor = [], joints = [], weights = [], idx = [];
  for (let j = 0; j <= rings; j++) {
    const y = y0 + ((y1 - y0) * j) / rings;
    let bone = 0;
    for (const [k, by] of boneY) if (by <= y + 1e-6 && by >= boneY.find(([b]) => b === bone)[1] && k !== 4) bone = k;
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      nor.push(Math.cos(a), 0, Math.sin(a));
      joints.push(bone, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }
  }
  for (let j = 0; j < rings; j++)
    for (let i = 0; i < seg; i++) {
      const a = j * seg + i, b = j * seg + ((i + 1) % seg), c = a + seg, d = b + seg;
      idx.push(a, c, b, b, c, d);
    }
  return { pos, nor, joints, weights, idx };
}

function glb({ scale = 1, skinned = [], rigidOnHead = null, clips = false, material = {}, extras = null }) {
  const W = world(scale);
  const boneY = W.map((w, i) => [i, w[1]]);
  const chunks = [];
  const views = [];
  const accessors = [];
  let off = 0;
  const add = (arr, Type, comp, type, count, extra = {}) => {
    const buf = Buffer.from(new Type(arr).buffer);
    const pad = Buffer.alloc((4 - (buf.length % 4)) % 4);
    views.push({ buffer: 0, byteOffset: off, byteLength: buf.length });
    chunks.push(buf, pad);
    off += buf.length + pad.length;
    accessors.push({ bufferView: views.length - 1, componentType: comp, count, type, ...extra });
    return accessors.length - 1;
  };
  const nodes = BONES.map(([name, , t]) => ({ name, translation: t.map((v) => v * scale) }));
  BONES.forEach(([, p], i) => {
    if (p !== null) (nodes[p].children ??= []).push(i);
  });
  const ibm = [];
  for (const w of W) ibm.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -w[0], -w[1], -w[2], 1);
  const skins = [{ joints: BONES.map((_, i) => i), inverseBindMatrices: add(ibm, Float32Array, 5126, 'MAT4', BONES.length), skeleton: 0 }];
  const materials = [{ name: material.name ?? 'cloth', pbrMetallicRoughness: { baseColorFactor: material.color ?? [0.6, 0.6, 0.6, 1], metallicFactor: 0, roughnessFactor: 0.9 }, ...(material.mask ? { alphaMode: 'MASK', alphaCutoff: 0.5 } : {}) }];
  const meshes = [];
  const sceneNodes = [0];
  const prim = (t, withSkin) => {
    const n = t.pos.length / 3;
    const mn = [0, 1, 2].map((k) => Math.min(...t.pos.filter((_, i) => i % 3 === k)));
    const mx = [0, 1, 2].map((k) => Math.max(...t.pos.filter((_, i) => i % 3 === k)));
    const attributes = { POSITION: add(t.pos, Float32Array, 5126, 'VEC3', n, { min: mn, max: mx }), NORMAL: add(t.nor, Float32Array, 5126, 'VEC3', n) };
    if (withSkin) {
      attributes.JOINTS_0 = add(t.joints, Uint16Array, 5123, 'VEC4', n);
      attributes.WEIGHTS_0 = add(t.weights, Float32Array, 5126, 'VEC4', n);
    }
    return { attributes, indices: add(t.idx, Uint32Array, 5125, 'SCALAR', t.idx.length), material: 0 };
  };
  for (const [name, r, y0, y1] of skinned) {
    meshes.push({ name, primitives: [prim(tube(r * scale, y0 * scale, y1 * scale, boneY), true)] });
    nodes.push({ name, mesh: meshes.length - 1, skin: 0 });
    sceneNodes.push(nodes.length - 1);
  }
  if (rigidOnHead) {
    const [name, r, h] = rigidOnHead;
    const t = tube(r * scale, -h / 2, h / 2, [[0, -1]]);
    meshes.push({ name, primitives: [prim(t, false)] });
    nodes.push({ name, mesh: meshes.length - 1, translation: [0, 0.1 * scale, 0] });
    (nodes[3].children ??= []).push(nodes.length - 1);
  }
  const animations = [];
  if (clips) {
    const times = add([0, 1, 2], Float32Array, 5126, 'SCALAR', 3, { min: [0], max: [2] });
    const s = Math.sin(0.4), c = Math.cos(0.4);
    for (const [name, axis] of [['idle', 1], ['walk', 0]]) {
      const q = axis === 1 ? [0, s, 0, c] : [s, 0, 0, c];
      const qn = axis === 1 ? [0, -s, 0, c] : [-s, 0, 0, c];
      const values = add([...q, ...qn, ...q], Float32Array, 5126, 'VEC4', 3);
      animations.push({ name, samplers: [{ input: times, output: values, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 3, path: 'rotation' } }] });
    }
  }
  const bin = Buffer.concat(chunks);
  const json = {
    asset: { version: '2.0', generator: 'district-demo fixture wardrobe' },
    scene: 0,
    scenes: [{ nodes: sceneNodes, ...(extras ? { extras } : {}) }],
    nodes, meshes, skins, materials, accessors, animations,
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
  };
  if (!animations.length) delete json.animations;
  let j = Buffer.from(JSON.stringify(json));
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + j.length + 8 + bin.length, 8);
  const ch = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, ch(j.length, 0x4e4f534a), j, ch(bin.length, 0x004e4942), bin]);
}

const BODIES = [['body.man.a', 1], ['body.woman.a', 0.94]];
const ITEMS = [
  ['hair.fade', 'hair', { skinned: [['hair', 0.16, 1.62, 1.75]], material: { name: 'hair', mask: true, color: [0.2, 0.12, 0.05, 1] }, extras: { vyr_item: { layer: 0, hide: {} } } }],
  ['item.top.tee_basic', 'top', { skinned: [['tee', 0.165, 0.9, 1.45]], material: { color: [0.8, 0.2, 0.2, 1] }, extras: { vyr_item: { layer: 3, hide: {} } } }],
  ['item.bottom.jeans', 'bottom', { skinned: [['jeans', 0.16, 0.3, 0.95]], material: { color: [0.2, 0.3, 0.6, 1] }, extras: { vyr_item: { layer: 2, hide: {} } } }],
  ['item.feet.sneakers', 'feet', { skinned: [['shoes', 0.16, 0, 0.1]], material: { color: [0.9, 0.9, 0.9, 1] }, extras: { vyr_item: { layer: 1, hide: {} } } }],
  ['item.eyes.glasses', 'eyes', { rigidOnHead: ['glasses', 0.16, 0.04], material: { color: [0.1, 0.1, 0.1, 1] }, extras: { vyr_item: { layer: 6, hide: {} } } }],
];

export async function makeWardrobe(out) {
  await mkdir(join(out, 'glb'), { recursive: true });
  const items = [];
  for (const [id, scale] of BODIES) {
    const file = `glb/${id}.glb`;
    await writeFile(join(out, file), glb({ scale, skinned: [['body', 0.15, 0, 1.75]], clips: true, material: { name: 'skin', color: [0.8, 0.6, 0.5, 1] } }));
    items.push({ id, role: 'body', label: id, file });
    for (const [logical, slot, spec] of ITEMS) {
      const iid = `${logical}.${id.split('.').slice(1).join('_')}`;
      const f = `glb/${iid}.glb`;
      await writeFile(join(out, f), glb({ scale, ...spec }));
      items.push({ id: iid, role: 'item', logical, slot, label: logical, body: id, tint: null, file: f });
    }
  }
  await writeFile(join(out, 'index.json'), JSON.stringify({ note: 'FIXTURE wardrobe (tools/make-fixture-wardrobe.mjs), not factory output', items }, null, 1));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const out = resolve(process.argv[2] ?? 'fixture-wardrobe');
  await makeWardrobe(out);
  console.log(`fixture wardrobe in ${out}`);
}
