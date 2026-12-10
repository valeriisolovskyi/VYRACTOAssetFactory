#!/usr/bin/env node
// Builds public/wardrobe/index.json (+ copies GLBs to public/wardrobe/glb/) from a folder of
// factory GLBs: body.<g>.<x>.glb / body_<g>_<x>.glb and item.<slot>.<name>.<body>.glb (any of the
// factory's file stems). Role, slot and fit come from the GLB's own node extras (vyr_item, vyr_zones).
//   node tools/make-index.mjs <glb-dir> [--out public/wardrobe]
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const src = args.find((a) => !a.startsWith('--'));
const outIdx = args.indexOf('--out');
const out = resolve(outIdx >= 0 ? args[outIdx + 1] : 'public/wardrobe');
if (!src) {
  console.error('usage: make-index.mjs <glb-dir> [--out dir]');
  process.exit(2);
}

export function glbJson(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB');
  const len = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== 0x4e4f534a) throw new Error('first chunk is not JSON');
  return JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
}

const SLOTS = new Set(['hair', 'top', 'outer', 'bottom', 'feet', 'head']);
const toId = (stem) => stem.replace(/_lod\d+$/i, '').replace(/^(body|item|hair)_/, '$1.').replace(/(man|woman)_([a-z])$/, (m) => m);

const files = (await readdir(src)).filter((f) => f.toLowerCase().endsWith('.glb')).sort();
const bodies = [];
const items = [];
await mkdir(join(out, 'glb'), { recursive: true });
for (const f of files) {
  const buf = await readFile(join(src, f));
  const json = glbJson(buf);
  const extras = (json.nodes ?? []).map((n) => n.extras ?? {});
  const meshExtras = (json.meshes ?? []).map((m) => m.extras ?? {});
  const item = [...extras, ...meshExtras].map((e) => e.vyr_item).find(Boolean);
  const stem = basename(f, '.glb');
  let id = stem.includes('.') ? stem.replace(/_lod\d+$/i, '') : toId(stem);
  const url = `glb/${f}`;
  if (!item && /^body[._]/.test(stem)) {
    // body_man_a -> body.man.a
    id = id.replace(/^body\.?_?/, 'body.').replace(/_/g, '.');
    const m = /^body\.(man|woman)\.([a-z0-9]+)$/.exec(id);
    const label = m ? `${m[1] === 'man' ? 'Мужчина' : 'Женщина'} ${m[2].toUpperCase()}` : id;
    bodies.push({ id, label, url });
  } else if (item) {
    let slot = item.slot;
    if (/^hair[._]/.test(stem) || /^item[._]hair/.test(stem)) slot = 'hair';
    if (!SLOTS.has(slot)) {
      console.warn(`skip ${f}: slot ${slot}`);
      continue;
    }
    const fit = Array.isArray(item.fits) && item.fits[0];
    if (!fit) {
      console.warn(`skip ${f}: no vyr_item.fits`);
      continue;
    }
    // item_top_hoodie_man_a -> item.top.hoodie.man_a ; logical drops the per-body suffix
    if (!stem.includes('.')) {
      const mm = /^(item|hair)_(.+?)_((?:man|woman)_[a-z0-9]+)$/.exec(stem.replace(/_lod\d+$/i, ''));
      if (mm) {
        const rest = mm[1] === 'item' ? mm[2].replace(/^([a-z]+)_/, '$1.') : mm[2];
        id = `${mm[1]}.${rest}.${mm[3]}`;
      }
    }
    const logical = id.replace(/\.(man|woman)_[a-z0-9]+$/, '');
    items.push({ id, logical, slot, body: fit, url, tint: item.tint ?? null });
  } else {
    console.warn(`skip ${f}: neither body nor item`);
    continue;
  }
  await copyFile(join(src, f), join(out, 'glb', f));
}
const index = { schema: 'vyracto.wardrobe-index', version: 1, bodies, items };
await writeFile(join(out, 'index.json'), JSON.stringify(index, null, 2) + '\n');
console.log(`index: ${bodies.length} bodies, ${items.length} items -> ${join(out, 'index.json')}`);
