// Vegetation quality spike: assembles an isolated runtime package for the vegetation showroom
// (apps/model-showroom/vegetation.html) without touching dist/runtime/.
//
//   node spikes/vegetation-quality/package-spike.mjs [--fab-dir <dir with <id>/<file>_LOD0.glb>] [--out dist/vegetation-spike]
//
// Output (git-ignored):
//   <out>/catalog.json       schema vyracto.asset-catalog/0.x, same record shape as tools/package.mjs,
//                            plus an optional `vegetation.spike` block (role, wind profile).
//   <out>/assets/<id>/*.glb  content-hashed copies
//   <out>/hdri/*.hdr         Poly Haven HDRIs (CC0), sha256-pinned below
//
// Factory assets come from work/<id>/opt (factory/veg.py run). Fab/Megascans assets come from
// --fab-dir (default: the project's private folder); they are licensed for internal use only and
// must never be committed or published (docs/FAB.md).
// Every asset is passed through tools/validate.mjs; the result is recorded as it is, pass or not.
import { readFile, writeFile, mkdir, copyFile, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { loadRecipe } from '../../tools/lib/recipe.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
const OUT = join(ROOT, opt('--out', 'dist/vegetation-spike'));
const FAB_DIR = opt('--fab-dir', '/mnt/project-files/showroom/fab_update');

const HDRI_SHA256 = {
  'san_giuseppe_bridge_2k.hdr': '2275cdd6a5f6ed26056273c08d7d4b6fc392164593137e6f25deea8170ca7c2b',
  'venice_sunset_1k.hdr': '0e72ed46b5316cb5fb67fc81ff85b024a09146fd89ef3811a8d2299647ada118',
  'blouberg_sunrise_2_1k.hdr': '1cb809a131ff3cb7df94b639d5967fc6fc08ecd25b6c43930af3b5d99f1d8855',
};

const cfg = JSON.parse(await readFile(join(HERE, 'assets.json'), 'utf8'));
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const exists = (p) => access(p).then(() => true, () => false);
const sha = (b) => createHash('sha256').update(b).digest('hex');

/** Triangles, primitives, materials, bounds and texture sizes measured from the GLB itself. */
async function glbStats(file) {
  const doc = await io.read(file);
  const root = doc.getRoot();
  let triangles = 0, primitives = 0, vertices = 0;
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
    primitives++;
    const n = p.getAttribute('POSITION').getCount();
    vertices += n;
    triangles += (p.getIndices()?.getCount() ?? n) / 3;
  }
  const b = getBounds(root.listScenes()[0]);
  const textures = root.listTextures().map((t) => ({ name: t.getName(), mime: t.getMimeType(), px: t.getSize(), bytes: t.getImage()?.byteLength ?? 0 }));
  const materials = root.listMaterials().map((m) => ({ name: m.getName(), alphaMode: m.getAlphaMode(), alphaCutoff: m.getAlphaCutoff(), doubleSided: m.getDoubleSided() }));
  return { triangles, primitives, vertices, size_m: b.max.map((v, i) => +(v - b.min[i]).toFixed(3)), textures, materials };
}

function validate(id) {
  const r = spawnSync('node', [join(ROOT, 'tools', 'validate.mjs'), id], { cwd: ROOT, encoding: 'utf8' });
  return r.status;
}

await rm(OUT, { recursive: true, force: true });
await mkdir(join(OUT, 'hdri'), { recursive: true });

// ---- HDRIs (CC0, Poly Haven, mirrored in the three.js repository)
const hdri = [];
for (const h of cfg.hdri) {
  const cache = join(ROOT, 'work', 'vegetation-spike', 'hdri', h.file);
  if (!(await exists(cache))) {
    const res = await fetch(cfg.hdri_mirror + h.file);
    if (!res.ok) throw new Error(`HDRI ${h.file}: HTTP ${res.status}`);
    await mkdir(dirname(cache), { recursive: true });
    await writeFile(cache, Buffer.from(await res.arrayBuffer()));
  }
  const bytes = await readFile(cache);
  const digest = sha(bytes);
  if (HDRI_SHA256[h.file] && HDRI_SHA256[h.file] !== digest) throw new Error(`HDRI ${h.file}: sha256 ${digest} does not match the pinned value`);
  await copyFile(cache, join(OUT, 'hdri', h.file));
  hdri.push({ ...h, url: `hdri/${h.file}`, bytes: bytes.byteLength, sha256: digest, license: 'CC0-1.0', source: h.polyhaven });
}

// ---- assets
const entries = [];
for (const a of cfg.assets) {
  const work = join(ROOT, 'work', a.id);
  const optDir = join(work, 'opt');
  if (a.origin === 'fab') {
    // Stage the already-optimised GLB where the validator looks for it.
    const recipe = await loadRecipe(a.id);
    await mkdir(optDir, { recursive: true });
    const src = join(FAB_DIR, a.id, `${recipe.file_stem}_LOD0.glb`);
    if (!(await exists(src))) { console.warn(`${a.id}: no GLB at ${src}; skipped`); continue; }
    await copyFile(src, join(optDir, `${recipe.file_stem}_LOD0.glb`));
  }
  validate(a.id);
  const recipe = await loadRecipe(a.id);
  const val = JSON.parse(await readFile(join(work, 'validation.json'), 'utf8'));
  const stem = recipe.file_stem ?? basename(val.lods[0].file).replace(/_LOD0\.glb$/, '');
  const outDir = join(OUT, 'assets', a.id);
  await mkdir(outDir, { recursive: true });
  const lods = [];
  for (let l = 0; l < 4; l++) {
    const src = join(optDir, `${stem}_LOD${l}.glb`);
    if (!(await exists(src))) continue;
    const bytes = await readFile(src);
    const hash = sha(bytes);
    const name = `${stem}_LOD${l}.${hash.slice(0, 10)}.glb`;
    await copyFile(src, join(outDir, name));
    const s = await glbStats(src);
    lods.push({ lod: l, url: `assets/${a.id}/${name}`, bytes: bytes.byteLength, sha256: hash, triangles: s.triangles, draw_calls: s.primitives,
      vertices: s.vertices, size_m: s.size_m, materials: s.materials.map((m) => m.name), material_modes: s.materials,
      textures: s.textures.map((t) => ({ name: t.name, mime: t.mime, px: t.px, bytes: t.bytes })) });
  }
  if (!lods.length) { console.warn(`${a.id}: no optimised GLB; skipped`); continue; }
  const lod0 = lods[0];
  const veg = recipe.vegetation;
  entries.push({
    id: a.id, name: recipe.name ?? veg?.display_name ?? a.id, category: recipe.category, district: recipe.district ?? null, version: recipe.version,
    ...(recipe.description ? { description: recipe.description } : {}),
    source: recipe.source, license: recipe.license, attribution: recipe.license?.attribution ?? null,
    units: 'metres', up_axis: '+Y', front: recipe.front ?? '+Z', pivot: recipe.pivot ?? 'base_centre',
    dimensions_m: { width_x: lod0.size_m[0], height_y: lod0.size_m[1], depth_z: lod0.size_m[2] },
    triangles: lod0.triangles, materials: lod0.materials, lods,
    animations: [],
    optimization: { status: 'optimized', geometry: 'EXT_meshopt_compression', textures: 'KHR_texture_basisu (tools/optimize.mjs policy)' },
    validation: { status: val.status, errors: val.errors, warnings: val.warnings, validated_at: val.validated_at,
      issues: (val.checks ?? []).filter((c) => c.status === 'error').map((c) => `${c.lod === null || c.lod === undefined ? "" : `LOD${c.lod} `}${c.check}: ${c.detail ?? ''}`.trim()),
      report: `work/${a.id}/validation.json` },
    art_review: { status: 'pending', note: 'Technical validation is not artistic approval.' },
    previews: [],
    vegetation: {
      ...(veg ? { species_id: veg.species_id, botanical_name: veg.botanical_name, category: veg.category, lod_switch_m: veg.lod_profile?.switch_m } : {}),
      spike: { role: a.role, origin: a.origin, wind: a.wind, internal_only: a.origin === 'fab' },
    },
  });
  console.log(`${a.id}: ${lods.length} LOD(s), LOD0 ${lod0.triangles} tris, validation ${val.status}`);
}

const catalog = { schema: 'vyracto.asset-catalog/0.1', generatedAt: new Date().toISOString(), package: 'vegetation-quality-spike', target: 'internal', hdri, assets: entries };
await writeFile(join(OUT, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
console.log(`wrote ${join(OUT, 'catalog.json')} (${entries.length} assets, ${hdri.length} HDRIs)`);
