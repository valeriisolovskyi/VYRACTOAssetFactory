#!/usr/bin/env node
// Synthetic stand-ins for every id in demo-assets.json, for CI (the real assets are Fab-licensed and
// never leave Val's machine). Writes a factory-shaped dir:
//   <out>/work/<id>/opt/<stem>_LOD0.glb   plain box, sized per category
//   <out>/work/<id>/validation.json       PR #9 record shape (status pass, policy, LOD0 sha256)
//   <out>/assets/<id>/asset.json          own licence (LicenseRef-VYRACTO-Proprietary)
// The validation records are FIXTURES: they exercise the packer and the runtime, they are not
// validator output. Usage: node tools/make-fixture-assets.mjs <out dir> [--corrupt <id>]
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINNED_VALIDATOR_VERSION, VALIDATOR_POLICY_ID } from './pack.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal valid GLB: one box mesh (24 verts with normals), base at y=0, centred in x/z. */
export function boxGlb([sx, sy, sz]) {
  const faces = [[[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]];
  const pos = [], nor = [], idx = [];
  for (const [n, u, v] of faces) {
    const b = pos.length / 3;
    for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 1, 2].map((k) => (n[k] + a * u[k] + c * v[k]) / 2);
      pos.push(p[0] * sx, (p[1] + 0.5) * sy, p[2] * sz);
      nor.push(...n);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const P = Buffer.from(new Float32Array(pos).buffer), N = Buffer.from(new Float32Array(nor).buffer), I = Buffer.from(new Uint16Array(idx).buffer);
  const bin = Buffer.concat([P, N, I, Buffer.alloc((4 - ((P.length + N.length + I.length) % 4)) % 4)]);
  const json = {
    asset: { version: '2.0', generator: 'district-demo fixture' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'box' }],
    materials: [{ name: 'fixture', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 0, roughnessFactor: 0.9 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: P.length }, { buffer: 0, byteOffset: P.length, byteLength: N.length }, { buffer: 0, byteOffset: P.length + N.length, byteLength: I.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-sx / 2, 0, -sz / 2], max: [sx / 2, sy, sz / 2] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
  };
  let j = Buffer.from(JSON.stringify(json));
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + j.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([header, ch(j.length, 0x4e4f534a), j, ch(bin.length, 0x004e4942), bin]);
}

const SIZE = (id) => (id.startsWith('bld.') ? [20, 18, 14] : id.startsWith('veg.tree.') ? [4, 9, 4] : id.startsWith('veg.') ? [0.8, 0.8, 0.8] : id.endsWith('lamp_a') ? [0.3, 6, 0.3] : [1.2, 0.9, 0.5]);

export async function makeFixtures(out, { corrupt = [] } = {}) {
  const list = JSON.parse(await readFile(join(APP, 'demo-assets.json'), 'utf8'));
  for (const id of [...list.required, ...list.optional]) {
    const stem = id.replaceAll('.', '_');
    let bytes = boxGlb(SIZE(id));
    if (corrupt.includes(id)) bytes = Buffer.concat([bytes.subarray(0, 20), Buffer.from('not a glb chunk')]);
    await mkdir(join(out, 'work', id, 'opt'), { recursive: true });
    await writeFile(join(out, 'work', id, 'opt', `${stem}_LOD0.glb`), bytes);
    await writeFile(join(out, 'work', id, 'validation.json'), JSON.stringify({ status: 'pass', errors: 0, note: 'FIXTURE record (tools/make-fixture-assets.mjs), not validator output',
      validator: { policy: VALIDATOR_POLICY_ID, gltf_validator: PINNED_VALIDATOR_VERSION }, lods: [{ lod: 0, file: `${stem}_LOD0.glb`, sha256: createHash('sha256').update(bytes).digest('hex') }] }));
    await mkdir(join(out, 'assets', id), { recursive: true });
    await writeFile(join(out, 'assets', id, 'asset.json'), JSON.stringify({ id, version: '0.0.0', generator: 'fixture', source: { type: 'procedural', origin: 'tools/make-fixture-assets.mjs' },
      license: { spdx: 'LicenseRef-VYRACTO-Proprietary', attribution: null, third_party: [] } }));
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const out = resolve(process.argv[2] ?? 'fixture-assets');
  const ci = process.argv.indexOf('--corrupt');
  await makeFixtures(out, { corrupt: ci > 0 ? [process.argv[ci + 1]] : [] });
  console.log(`fixtures in ${out}`);
}
