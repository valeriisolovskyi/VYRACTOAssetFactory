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
// Integrity gate: every LOD in validation.json must name a plain *_LOD<n>.glb file inside
// work/<id>/opt (no paths, no symlink escapes), carry a well-formed sha256, match the recipe's LOD
// list, and the bytes read for packaging must hash to exactly that value. The verified bytes are the
// bytes written (read once).
// Validator-policy gate (PR #9): validation.json must come from the current KTX2 policy
// (lib/validator-policy.mjs POLICY_ID) and the pinned gltf-validator, for this asset id, with zero
// errors; older reports are refused (re-run tools/validate.mjs).
// Atomic publication (publishRelease): the release is built in a staging folder next to dist/runtime
// (a copy of the previous release plus the requested assets); only when every asset passed and the
// manifest/catalog/ATTRIBUTION are written is it swapped in. Any failure removes the staging folder
// and leaves the previous release byte-for-byte unchanged.
//
//   node tools/package.mjs [--target game|internal|public] <asset-id> [...]     (default target: game)
import { readFile, writeFile, mkdir, copyFile, readdir, rm, rename, cp, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readGlbJson, glbAnimations } from './lib/glb-info.mjs';
import { decodeImages } from './validate.mjs';
import { POLICY_ID, PINNED_VALIDATOR_VERSION } from './lib/validator-policy.mjs';
import { loadRecipe } from './lib/recipe.mjs';
import { licenseGate, attributionText, LICENSE_POLICY_ID, TARGETS } from './lib/license-policy.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist', 'runtime');
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));

/**
 * Read one file of an existing release. Only a file that genuinely does not exist (ENOENT) is
 * `null`; malformed JSON, a wrong shape, permission or any other I/O error refuses publication, so a
 * damaged catalog can never be mistaken for an empty one (which would drop every asset as an orphan).
 */
export async function readReleaseFile(path, label) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw new GateError(`cannot read existing ${label} ${path} (${e?.code ?? e?.message}); refusing to publish over it`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new GateError(`existing ${label} ${path} is malformed JSON (${e.message}); refusing to publish over it. Fix or remove the release folder deliberately`);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.assets)) throw new GateError(`existing ${label} ${path} has no "assets" list; refusing to publish over it`);
  return data;
}

/** The previous release's catalog + manifest, or empty ones for a genuinely new release folder. */
export async function readRelease(dir) {
  const cat = await readReleaseFile(join(dir, 'catalog.json'), 'catalog');
  const man = await readReleaseFile(join(dir, 'manifest.json'), 'manifest');
  let assetDirs = [];
  try {
    assetDirs = await readdir(join(dir, 'assets'));
  } catch (e) {
    if (e?.code !== 'ENOENT') throw new GateError(`cannot list ${join(dir, 'assets')} (${e?.code ?? e?.message}); refusing to publish`);
  }
  if (!cat && !man) {
    if (assetDirs.length) throw new GateError(`${dir} has asset folders (${assetDirs.slice(0, 5).join(', ')}${assetDirs.length > 5 ? ', ...' : ''}) but no catalog.json / manifest.json; refusing to treat it as empty`);
    return { cat: { assets: [] }, man: { assets: [] } };
  }
  if (!cat || !man) throw new GateError(`${dir} has ${cat ? 'catalog.json but no manifest.json' : 'manifest.json but no catalog.json'}; inconsistent release, refusing to publish`);
  return { cat, man };
}

export class GateError extends Error {}

/** Validation-record gate: technical validation passed and KTX2 decoding was checked and passed for every LOD. */
export function releaseGate(id, val) {
  if (!val || typeof val !== 'object') throw new GateError(`${id}: no validation report; not packaged`);
  if (val.asset_id !== undefined && val.asset_id !== id) throw new GateError(`${id}: validation.json is for ${val.asset_id}; not packaged`);
  if (val.status !== 'pass' || val.errors !== 0) throw new GateError(`${id}: validation ${val.status} with ${val.errors} error(s); not packaged`);
  if (val.validator?.policy !== POLICY_ID || val.validator?.gltf_validator !== PINNED_VALIDATOR_VERSION) {
    throw new GateError(`${id}: validation.json predates the current validator policy (${JSON.stringify(val.validator ?? null)}); re-run tools/validate.mjs. Not packaged`);
  }
  for (const l of val.lods ?? []) {
    for (const name of ['textures.ktx2_container', 'textures.ktx2_decode']) {
      const c = (val.checks ?? []).find((x) => x.check === name && x.lod === l.lod);
      if (!c) throw new GateError(`${id}: LOD${l.lod} (${l.file}) has no ${name} result in validation.json; re-run tools/validate.mjs. Not packaged`);
      if (c.status !== 'pass') throw new GateError(`${id}: LOD${l.lod} (${l.file}) ${name} ${c.status}: ${c.detail}. Not packaged`);
    }
  }
}

const LOD_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*_LOD(0|[1-9][0-9]*)\.glb$/;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * Integrity gate. Checks the validation record's LOD entries against the recipe and the files on disk
 * and returns Map(file -> verified bytes). Throws GateError naming the asset and the problem.
 */
export async function integrityGate(id, recipe, val, work) {
  const p = [];
  const entries = Array.isArray(val?.lods) ? val.lods : null;
  if (!entries || entries.length === 0) throw new GateError(`${id}: validation.json lists no LODs; re-run tools/validate.mjs. Not packaged`);
  const seen = new Set();
  for (const [i, l] of entries.entries()) {
    const where = `validation.json lods[${i}]`;
    if (!l || typeof l !== 'object') { p.push(`${where} is not an object`); continue; }
    if (typeof l.file !== 'string' || !LOD_NAME.test(l.file) || l.file !== basename(l.file)) { p.push(`${where}: file ${JSON.stringify(l.file)} is not a plain *_LOD<n>.glb name inside work/${id}/opt`); continue; }
    const n = Number(LOD_NAME.exec(l.file)[1]);
    if (l.lod !== n) p.push(`${where}: lod ${JSON.stringify(l.lod)} does not match file ${l.file}`);
    if (seen.has(n)) p.push(`${where}: LOD ${n} listed twice`);
    seen.add(n);
    if (typeof l.sha256 !== 'string') p.push(`${where} (${l.file}): no sha256 recorded; re-run tools/validate.mjs`);
    else if (!SHA256.test(l.sha256)) p.push(`${where} (${l.file}): malformed sha256 ${JSON.stringify(l.sha256)}`);
  }
  const want = Array.isArray(recipe?.lods) ? [...recipe.lods].sort((a, b) => a - b) : null;
  const got = [...seen].sort((a, b) => a - b);
  if (want && (want.length !== got.length || want.some((x, i) => x !== got[i]))) p.push(`validation.json covers LOD ${got.join(', ') || 'none'} but the recipe lists LOD ${want.join(', ')}`);
  if (p.length) throw new GateError(`${id}: ${p.join('; ')}. Not packaged`);
  const optDir = await realpath(join(work, 'opt')).catch(() => null);
  if (!optDir) throw new GateError(`${id}: work/${id}/opt is missing. Not packaged`);
  const out = new Map();
  for (const l of entries) {
    const path = join(optDir, l.file);
    const real = await realpath(path).catch(() => null);
    if (!real) throw new GateError(`${id}: ${l.file} is missing from work/${id}/opt. Not packaged`);
    if (dirname(real) !== optDir) throw new GateError(`${id}: ${l.file} resolves outside work/${id}/opt (${real}). Not packaged`);
    const bytes = await readFile(real);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== l.sha256) throw new GateError(`${id}: ${l.file} changed after validation (sha256 ${hash.slice(0, 12)} != recorded ${l.sha256.slice(0, 12)}); re-run tools/validate.mjs. Not packaged`);
    out.set(l.file, bytes);
  }
  return out;
}

/**
 * PR #9 API: all release-gate problems as a list (empty = packageable). Wraps releaseGate +
 * integrityGate so both call styles apply exactly the same rules.
 */
export async function releaseGateProblems(id, recipe, val, work) {
  if (!val || typeof val !== 'object') return ['no validation report'];
  const p = [];
  if (val.asset_id !== id) p.push(`validation.json is for ${val.asset_id}, not ${id}`);
  if (val.status !== 'pass' || val.errors !== 0) p.push(`validation ${val.status} with ${val.errors} error(s)`);
  if (val.validator?.policy !== POLICY_ID || val.validator?.gltf_validator !== PINNED_VALIDATOR_VERSION) {
    p.push(`validation.json predates the current validator policy (${JSON.stringify(val.validator ?? null)}); re-run tools/validate.mjs`);
  }
  const want = [...(recipe?.lods ?? [])].sort((a, b) => a - b).join(',');
  const got = [...(Array.isArray(val.lods) ? val.lods : [])].map((l) => l?.lod).sort((a, b) => a - b).join(',');
  if (!want || want !== got) p.push(`validated LODs [${got}] do not match recipe LODs [${want}]`);
  if (p.length) return p;
  try {
    releaseGate(id, val);
    await integrityGate(id, recipe, val, work);
  } catch (e) {
    p.push(e instanceof GateError ? e.message : `${e?.code ?? e?.message ?? e}`);
  }
  return p;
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
  // hand-written recipes in assets/<id>/asset.json, generated vegetation variants in work/<id>/recipe.json
  const recipe = await loadRecipe(id, root);
  // licence first: a restricted or unknown-licence asset must not even be read into the package
  const licence = licenseGate({ ...recipe, id }, target);
  const work = join(root, 'work', id);
  const build = await readJson(join(work, 'build.json'));
  const opt = await readJson(join(work, 'optimize.json'));
  const val = await readJson(join(work, 'validation.json'));
  releaseGate(id, val);
  // Hash-verify and decode every LOD before anything is written, so a failing asset leaves no output.
  const lodBytes = await integrityGate(id, recipe, val, work);
  let ktx2Images = 0;
  for (const l of val.lods) ktx2Images += await decodeGate(id, l.file, lodBytes.get(l.file));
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
    previews, engine: recipe.engine, ...(recipe.tags ? { tags: recipe.tags } : {}),
    ...(recipe.vegetation ? { vegetation: {
      species_id: recipe.vegetation.species_id, botanical_name: recipe.vegetation.botanical_name, category: recipe.vegetation.category,
      variant: recipe.vegetation.variant, districts: recipe.vegetation.districts ?? null, species_file: recipe.vegetation.species_file, species_sha256: recipe.vegetation.species_sha256,
      strategy: { type: recipe.vegetation.strategy.type, archetype: recipe.vegetation.strategy.archetype ?? null, source_id: recipe.vegetation.strategy.source_id ?? null },
      variation: recipe.vegetation.variation, dimensions_expected: recipe.vegetation.dimensions_expected,
      lod_switch_m: recipe.vegetation.lod_profile.switch_m, normalisation: build.normalisation,
      reproducible: val.reproducible ?? null,
    } } : {}),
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

/**
 * Package `ids` for `target` into `dist` atomically. Returns the written catalog. On any error the
 * staging folder is removed and `dist` is left exactly as it was. `hooks.beforeSwap(stage)` exists for
 * failure-injection tests.
 */
export async function publishRelease(ids, { root = ROOT, dist = DIST, target = 'game', hooks = {} } = {}) {
  const parent = dirname(resolve(dist));
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stage = join(parent, `.${basename(dist)}.staging-${tag}`);
  const old = join(parent, `.${basename(dist)}.old-${tag}`);
  const hadDist = !!(await stat(dist).catch(() => null));
  try {
    await mkdir(parent, { recursive: true });
    if (hadDist) await cp(dist, stage, { recursive: true, errorOnExist: true, force: false });
    else await mkdir(stage, { recursive: true });
    const catPath = join(stage, 'catalog.json'), manPath = join(stage, 'manifest.json');
    const { cat, man } = await readRelease(stage);
    const existing = cat.license_target ?? (cat.assets.length ? 'unrecorded' : target);
    if (existing !== target) throw new GateError(`${dist} already holds a "${existing}" package; refusing to add "${target}" assets to it (delete it or use the same --target)`);
    for (const id of ids) {
      const { catalog, manifest } = await packageAsset(id, { root, dist: stage, target });
      cat.assets = cat.assets.filter((a) => a.id !== id).concat(catalog).sort((a, b) => a.id.localeCompare(b.id));
      man.assets = man.assets.filter((a) => a.id !== id && !a.id.startsWith(`${id}.lod`)).concat(manifest).sort((a, b) => a.id.localeCompare(b.id));
      console.log(`${id}: staged ${manifest.length} file(s), LOD0 ${(catalog.lods[0].bytes / 1e6).toFixed(2)} MB, ${catalog.triangles} triangles`);
    }
    // no orphans: every asset folder in the staged release must be in the catalog
    const listed = new Set(cat.assets.map((a) => a.id));
    for (const d of await readdir(join(stage, 'assets')).catch(() => [])) if (!listed.has(d)) await rm(join(stage, 'assets', d), { recursive: true, force: true });
    const stamp = new Date().toISOString();
    await writeFile(manPath, JSON.stringify({ generatedAt: stamp, note: 'VYRACTO Asset Factory runtime package. Entry shape matches apps/city/src/assets/assetManager.ts ManifestEntry; extra fields are informational.', assets: man.assets }, null, 2) + '\n');
    await writeFile(catPath, JSON.stringify({ generatedAt: stamp, schema: 'vyracto.asset-catalog/0.1', license_target: target, license_policy: LICENSE_POLICY_ID, assets: cat.assets }, null, 2) + '\n');
    const all = cat.assets.map((a) => a.license_policy && { id: a.id, attribution: a.license_policy.attribution ?? [], restricted: !!a.license_policy.restricted, components: (a.license?.third_party ?? []).map((t) => ({ class: t.license === 'LicenseRef-Fab-Standard' ? 'restricted' : 'other', url: t.url })) }).filter(Boolean);
    await writeFile(join(stage, 'ATTRIBUTION.md'), attributionText(all, { title: `Third-party asset attribution (target: ${target})` }));
    await hooks.beforeSwap?.(stage);
    // swap: old release aside, staged release in, old release removed
    if (hadDist) await rename(dist, old);
    try {
      await rename(stage, dist);
    } catch (e) {
      if (hadDist) await rename(old, dist);
      throw e;
    }
    if (hadDist) await rm(old, { recursive: true, force: true });
    return cat;
  } catch (e) {
    await rm(stage, { recursive: true, force: true });
    throw e;
  }
}

async function main() {
  const { ids, target } = parseArgs(process.argv.slice(2));
  if (ids.length === 0) throw new Error('usage: node tools/package.mjs [--target game|internal|public] <asset-id> [...] (no asset ids given: nothing packaged)');
  await publishRelease(ids, { target });
  console.log(`published ${ids.length} asset(s) to ${DIST} (target ${target})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
