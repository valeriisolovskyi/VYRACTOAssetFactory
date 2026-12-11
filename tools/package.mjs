// Runtime packaging: copies validated, optimised GLBs into dist/runtime/ with content-hashed names
// and writes two files:
//   dist/runtime/manifest.json  exactly the City Engine's shape (apps/city/src/assets/assetManager.ts:
//                               { assets: [{ id, kind, url, bytes, temporary, replacement? }] })
//   dist/runtime/catalog.json   the full factory record per asset (source, licence, LODs, stats,
//                               animation clips, optimisation and validation status, previews).
//                               Read by the model showroom (apps/model-showroom).
// Only assets whose validation passed are packaged. Release gate (KTX2): the validation record must
// hold a passing `textures.ktx2_decode` check for every LOD (missing = not packaged), and every KTX2
// image in every GLB being packaged is transcoded again here with the runtime Basis transcoder; any
// decoder failure stops packaging and names the asset, file and image. Art approval is separate and
// stays `pending`.
//
// Licence gate (tools/lib/license-policy.mjs, docs/LICENSE-POLICY.md): every asset is checked against
// the package target before anything is written. Unknown or incomplete licence metadata fails closed;
// Fab Standard content is allowed only in --target internal; CC-BY credits go to ATTRIBUTION.md.
// A dist folder holds one target only (recorded in catalog.json); mixing targets is an error.
//
//   node tools/package.mjs [--target game|internal|public] <asset-id> [...]     (default target: game)
import { readFile, writeFile, mkdir, copyFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readGlbJson, glbAnimations } from './lib/glb-info.mjs';
import { decodeImages } from './validate.mjs';
import { licenseGate, attributionText, LICENSE_POLICY_ID, TARGETS } from './lib/license-policy.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist', 'runtime');
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const tryJson = async (p, d) => { try { return await readJson(p); } catch { return d; } };

export class GateError extends Error {}

/** Validation-record gate: technical validation passed and KTX2 decoding was checked and passed for every LOD. */
export function releaseGate(id, val) {
  if (val.status !== 'pass') throw new GateError(`${id}: validation ${val.status}; not packaged`);
  for (const l of val.lods ?? []) {
    for (const name of ['textures.ktx2_container', 'textures.ktx2_decode']) {
      const c = (val.checks ?? []).find((x) => x.check === name && x.lod === l.lod);
      if (!c) throw new GateError(`${id}: LOD${l.lod} (${l.file}) has no ${name} result in validation.json; re-run tools/validate.mjs. Not packaged`);
      if (c.status !== 'pass') throw new GateError(`${id}: LOD${l.lod} (${l.file}) ${name} ${c.status}: ${c.detail}. Not packaged`);
    }
  }
}

/** Decode gate on the exact bytes being packaged: every KTX2 image must transcode completely. */
export async function decodeGate(id, file, bytes) {
  const images = await decodeImages(bytes);
  const ktx = images.map((im, i) => ({ ...im, i })).filter((im) => im.mimeType === 'image/ktx2');
  const bad = ktx.filter((im) => !im.ktx2Decoded);
  if (bad.length) {
    throw new GateError(`${id}: ${file}: KTX2 decode failed for ${bad.map((im) => `images[${im.i}]${im.name ? ` "${im.name}"` : ''} (${im.ktx2Decode?.problem ?? 'not decoded'})`).join('; ')}. Not packaged`);
  }
  return ktx.length;
}

export async function packageAsset(id, { root = ROOT, dist = DIST, target = 'game' } = {}) {
  const recipe = await readJson(join(root, 'assets', id, 'asset.json'));
  // licence first: a restricted or unknown-licence asset must not even be read into the package
  const licence = licenseGate({ ...recipe, id }, target);
  const work = join(root, 'work', id);
  const build = await readJson(join(work, 'build.json'));
  const opt = await readJson(join(work, 'optimize.json'));
  const val = await readJson(join(work, 'validation.json'));
  releaseGate(id, val);
  // Decode every LOD before anything is written, so a failing asset leaves no partial output.
  const lodBytes = new Map();
  let ktx2Images = 0;
  for (const l of val.lods) {
    const bytes = await readFile(join(work, 'opt', l.file));
    ktx2Images += await decodeGate(id, l.file, bytes);
    lodBytes.set(l.file, bytes);
  }
  const outDir = join(dist, 'assets', id);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const lods = [];
  let animations = [];
  for (const l of val.lods) {
    const src = join(work, 'opt', l.file);
    const bytes = lodBytes.get(l.file);
    if (l.lod === 0) animations = glbAnimations(readGlbJson(bytes));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const name = l.file.replace(/\.glb$/, `.${hash.slice(0, 10)}.glb`);
    await writeFile(join(outDir, name), bytes);
    const o = opt.files.find((f) => basename(f.output) === l.file);
    lods.push({ lod: l.lod, url: `assets/${id}/${name}`, bytes: bytes.byteLength, sha256: hash, triangles: l.triangles, draw_calls: l.primitives,
      size_m: l.size_m, materials: l.materials, textures: (o?.textures ?? []).map((t) => ({ name: t.name, kind: t.kind, mode: t.mode, px: t.outPx, bytes: t.ktx2Bytes })),
      source_triangles: build.lods[l.lod]?.triangles });
  }
  const previews = [];
  for (const p of build.previews ?? []) {
    const dst = join(outDir, 'preview', basename(p));
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(join(root, p), dst);
    previews.push(`assets/${id}/preview/${basename(p)}`);
  }
  const lod0 = lods.find((l) => l.lod === 0);
  const catalog = {
    id, name: recipe.name, category: recipe.category, district: recipe.district, version: recipe.version,
    ...(recipe.description ? { description: recipe.description } : {}),
    source: recipe.source, license: recipe.license, attribution: recipe.license?.attribution ?? null,
    license_policy: { policy: LICENSE_POLICY_ID, target, decision: licence.decision, attribution: licence.attribution, restricted: licence.restricted },
    generator: { file: build.generator, seed: build.seed, params: build.params, recipe_sha256: build.recipe_sha256, tools: build.tools, built_at: build.built_at },
    units: 'metres', up_axis: '+Y', front: recipe.front, pivot: recipe.pivot,
    dimensions_m: { width_x: lod0.size_m[0], height_y: lod0.size_m[1], depth_z: lod0.size_m[2] },
    triangles: lod0.triangles, materials: lod0.materials, lods,
    animations, // clips declared in the LOD0 GLB (name, duration_s, channels); [] for static assets
    optimization: { status: 'optimized', geometry: 'EXT_meshopt_compression (glTF-Transform meshopt, level medium)', textures: opt.policy },
    validation: { status: val.status, errors: val.errors, warnings: val.warnings, validated_at: val.validated_at, report: `work/${id}/validation.json`,
      ktx2_decode: { status: 'pass', images: ktx2Images, note: 'every KTX2 image of every LOD fully transcoded with the runtime Basis transcoder at packaging time' } },
    art_review: { status: 'pending', note: 'Technical validation is not artistic approval.' },
    previews, engine: recipe.engine,
  };
  const manifest = lods.map((l) => ({
    id: l.lod === 0 ? id : `${id}.lod${l.lod}`, kind: 'glb', url: l.url, bytes: l.bytes, temporary: false,
    version: recipe.version, lod: l.lod, ...(l.lod === 0 && recipe.engine?.suggested_id ? { suggestedEngineId: recipe.engine.suggested_id } : {}),
  }));
  return { catalog, manifest, licence };
}

export function parseArgs(argv) {
  const ids = [];
  let target = 'game';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--target') target = argv[++i];
    else if (argv[i].startsWith('--target=')) target = argv[i].slice(9);
    else ids.push(argv[i]);
  }
  if (!(target in TARGETS)) throw new GateError(`unknown --target ${JSON.stringify(target)}; use one of ${Object.keys(TARGETS).join(', ')}`);
  return { ids, target };
}

async function main() {
  const { ids, target } = parseArgs(process.argv.slice(2));
  const catPath = join(DIST, 'catalog.json'), manPath = join(DIST, 'manifest.json');
  const cat = await tryJson(catPath, { assets: [] });
  const man = await tryJson(manPath, { assets: [] });
  const existing = cat.license_target ?? (cat.assets.length ? 'unrecorded' : target);
  if (existing !== target) throw new GateError(`${DIST} already holds a "${existing}" package; refusing to add "${target}" assets to it (delete dist/runtime or use the same --target)`);
  for (const id of ids) {
    const { catalog, manifest, licence } = await packageAsset(id, { target });
    cat.assets = cat.assets.filter((a) => a.id !== id).concat(catalog).sort((a, b) => a.id.localeCompare(b.id));
    man.assets = man.assets.filter((a) => a.id !== id && !a.id.startsWith(`${id}.lod`)).concat(manifest).sort((a, b) => a.id.localeCompare(b.id));
    console.log(`${id}: packaged ${manifest.length} file(s), LOD0 ${(catalog.lods[0].bytes / 1e6).toFixed(2)} MB, ${catalog.triangles} triangles`);
  }
  const stamp = new Date().toISOString();
  await mkdir(DIST, { recursive: true });
  await writeFile(manPath, JSON.stringify({ generatedAt: stamp, note: 'VYRACTO Asset Factory runtime package. Entry shape matches apps/city/src/assets/assetManager.ts ManifestEntry; extra fields are informational.', assets: man.assets }, null, 2) + '\n');
  await writeFile(catPath, JSON.stringify({ generatedAt: stamp, schema: 'vyracto.asset-catalog/0.1', license_target: target, license_policy: LICENSE_POLICY_ID, assets: cat.assets }, null, 2) + '\n');
  const all = cat.assets.map((a) => a.license_policy && { id: a.id, attribution: a.license_policy.attribution ?? [], restricted: !!a.license_policy.restricted, components: (a.license?.third_party ?? []).map((t) => ({ class: t.license === 'LicenseRef-Fab-Standard' ? 'restricted' : 'other', url: t.url })) }).filter(Boolean);
  await writeFile(join(DIST, 'ATTRIBUTION.md'), attributionText(all, { title: `Third-party asset attribution (target: ${target})` }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
