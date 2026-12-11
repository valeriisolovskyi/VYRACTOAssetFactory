// Bundle the wardrobe editor (apps/wardrobe-editor) into a static folder that any static file
// server can host (the laptop showroom's Node server, `python -m http.server`, a CDN).
//
//   node tools/optimize.mjs <ids>                      # meshopt + KTX2 GLBs in work/<id>/opt/
//   node tools/wardrobe/build-editor.mjs --out dist/wardrobe-editor [--raw]
//
// Picks every asset whose recipe has params.role "body" or "item" and a built LOD0 GLB
// (work/<id>/opt/ unless --raw), reads vyr_item / names from the recipes and writes wardrobe.json.
// three.js modules are copied from node_modules by following their imports (no bundler).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const out = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : path.join(ROOT, 'dist/wardrobe-editor'));
const raw = args.includes('--raw');
const T = path.join(ROOT, 'node_modules/three');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'glb'), { recursive: true });
for (const f of ['index.html', 'editor.js']) fs.copyFileSync(path.join(ROOT, 'apps/wardrobe-editor', f), path.join(out, f));

// ---- three.js: copy entry modules and everything they import (relative specifiers only)
const seen = new Set();
function copyModule(abs) {
  if (seen.has(abs)) return;
  seen.add(abs);
  const rel = path.relative(T, abs);
  const dst = path.join(out, 'vendor/three', rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const src = fs.readFileSync(abs, 'utf8');
  fs.writeFileSync(dst, src);
  for (const m of src.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1] || m[2];
    if (spec === 'three') copyModule(path.join(T, 'build/three.module.js'));
    else if (spec.startsWith('.')) copyModule(path.resolve(path.dirname(abs), spec));
  }
}
copyModule(path.join(T, 'build/three.module.js'));
for (const f of ['loaders/GLTFLoader.js', 'loaders/KTX2Loader.js', 'libs/meshopt_decoder.module.js', 'controls/OrbitControls.js',
  'environments/RoomEnvironment.js', 'utils/SkeletonUtils.js']) copyModule(path.join(T, 'examples/jsm', f));
fs.mkdirSync(path.join(out, 'vendor/basis'), { recursive: true });
for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) fs.copyFileSync(path.join(T, 'examples/jsm/libs/basis', f), path.join(out, 'vendor/basis', f));

// ---- assets
const cat = { schema: 'vyracto.wardrobe-editor', version: 1, bodies: [], items: [], defaults: {} };
const byLogical = new Map();
let bytes = 0;
for (const id of fs.readdirSync(path.join(ROOT, 'assets')).sort()) {
  const rf = path.join(ROOT, 'assets', id, 'asset.json');
  if (!fs.existsSync(rf)) continue;
  const r = JSON.parse(fs.readFileSync(rf, 'utf8'));
  const role = r.params?.role;
  if (role !== 'body' && role !== 'item') continue;
  const dir = path.join(ROOT, 'work', id, raw ? '' : 'opt');
  const glb = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.endsWith('_LOD0.glb'));
  if (!glb) { console.warn('skip (not built):', id); continue; }
  fs.copyFileSync(path.join(dir, glb), path.join(out, 'glb', id + '.glb'));
  bytes += fs.statSync(path.join(dir, glb)).size;
  const url = `./glb/${id}.glb`;
  if (role === 'body') {
    cat.bodies.push({ id, name: r.params.wardrobe?.label || id.split('.').pop().toUpperCase(), url });
    continue;
  }
  const it = r.params.item;
  const logical = id.replace(/\.(man|woman)_[a-z0-9_]+$/, "");
  if (!byLogical.has(logical)) {
    const e = { logical, slot: it.slot, style: it.style, name: it.label || r.name.replace(/ \(fits .*\)$/, ''), tint: it.tint, variants: {} };
    byLogical.set(logical, e);
    cat.items.push(e);
  }
  byLogical.get(logical).variants[it.fits[0]] = url;
}
const order = { hair: 0, top: 1, bottom: 2, feet: 3, eyes: 4, head: 5, neck: 6, ears: 7, wrist: 8, bag: 9, beard: 10, brows: 11 };
cat.items.sort((a, b) => order[a.slot] - order[b.slot]);
// default outfit: first item of each slot that has a variant for the first body
for (const slot of ['hair', 'top', 'bottom', 'feet']) {
  const pref = { hair: 'hair.fade', top: 'item.top.tee_basic', bottom: 'item.bottom.jeans', feet: 'item.feet.sneakers' }[slot];
  const it = cat.items.find((x) => x.logical === pref) || cat.items.find((x) => x.slot === slot);
  if (it) cat.defaults[slot] = it.logical;
}
fs.writeFileSync(path.join(out, 'wardrobe.json'), JSON.stringify(cat, null, 2));
console.log(`wardrobe editor -> ${out}: ${cat.bodies.length} bodies, ${cat.items.length} items, ${(bytes / 1048576).toFixed(1)} MB GLB, ${seen.size} three modules`);
