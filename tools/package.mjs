// Runtime packaging: copies validated, optimised GLBs into dist/runtime/ with content-hashed names
// and writes two files:
//   dist/runtime/manifest.json  exactly the City Engine's shape (apps/city/src/assets/assetManager.ts:
//                               { assets: [{ id, kind, url, bytes, temporary, replacement? }] })
//   dist/runtime/catalog.json   the full factory record per asset (source, licence, LODs, stats,
//                               animation clips, optimisation and validation status, previews).
//                               Read by the model showroom (apps/model-showroom).
// Only assets whose validation passed are packaged.
//
//   node tools/package.mjs <asset-id> [...]
import { readFile, writeFile, mkdir, copyFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POLICY_ID, PINNED_VALIDATOR_VERSION } from './lib/validator-policy.mjs';
import { readGlbJson, glbAnimations } from './lib/glb-info.mjs';

import { loadRecipe } from './lib/recipe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist', 'runtime');
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));
const tryJson = async (p, d) => { try { return await readJson(p); } catch { return d; } };

/**
 * Release gate: a validation.json is trusted only if it passed with zero errors, was produced under
 * the current KTX2 policy and pinned validator, covers exactly the recipe's LODs, and every LOD file on
 * disk is byte-identical (sha256) to the one that was validated. Returns a list of problems.
 */
export async function releaseGateProblems(id, recipe, val, work) {
  const p = [];
  if (!val || typeof val !== 'object') return ['no validation report'];
  if (val.asset_id !== id) p.push(`validation.json is for ${val.asset_id}, not ${id}`);
  if (val.status !== 'pass' || val.errors !== 0) p.push(`validation ${val.status} with ${val.errors} error(s)`);
  if (val.validator?.policy !== POLICY_ID || val.validator?.gltf_validator !== PINNED_VALIDATOR_VERSION) {
    p.push(`validation.json predates the current validator policy (${JSON.stringify(val.validator ?? null)}); re-run tools/validate.mjs`);
  }
  const want = [...(recipe?.lods ?? [])].sort((a, b) => a - b).join(',');
  const got = [...(val.lods ?? [])].map((l) => l.lod).sort((a, b) => a - b).join(',');
  if (!want || want !== got) p.push(`validated LODs [${got}] do not match recipe LODs [${want}]`);
  for (const l of val.lods ?? []) {
    try {
      const hash = createHash('sha256').update(await readFile(join(work, 'opt', l.file))).digest('hex');
      if (hash !== l.sha256) p.push(`${l.file} changed since validation (sha256 ${hash.slice(0, 12)} != ${String(l.sha256).slice(0, 12)})`);
    } catch (e) {
      p.push(`${l.file}: ${e.code ?? e.message}`);
    }
  }
  return p;
}

async function packageAsset(id) {
  const recipe = await loadRecipe(id);
  const work = join(ROOT, 'work', id);
  const build = await readJson(join(work, 'build.json'));
  const opt = await readJson(join(work, 'optimize.json'));
  const val = await readJson(join(work, 'validation.json'));
  const gate = await releaseGateProblems(id, recipe, val, work);
  if (gate.length) throw new Error(`${id}: not packaged: ${gate.join('; ')}`);
  const outDir = join(DIST, 'assets', id);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const lods = [];
  let animations = [];
  for (const l of val.lods) {
    const src = join(work, 'opt', l.file);
    const bytes = await readFile(src);
    if (l.lod === 0) animations = glbAnimations(readGlbJson(bytes));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const name = l.file.replace(/\.glb$/, `.${hash.slice(0, 10)}.glb`);
    await copyFile(src, join(outDir, name));
    const o = opt.files.find((f) => basename(f.output) === l.file);
    lods.push({ lod: l.lod, url: `assets/${id}/${name}`, bytes: bytes.byteLength, sha256: hash, triangles: l.triangles, draw_calls: l.primitives,
      size_m: l.size_m, materials: l.materials, textures: (o?.textures ?? []).map((t) => ({ name: t.name, kind: t.kind, mode: t.mode, px: t.outPx, bytes: t.ktx2Bytes })),
      source_triangles: build.lods[l.lod]?.triangles });
  }
  const previews = [];
  for (const p of build.previews ?? []) {
    const dst = join(outDir, 'preview', basename(p));
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(join(ROOT, p), dst);
    previews.push(`assets/${id}/preview/${basename(p)}`);
  }
  const lod0 = lods.find((l) => l.lod === 0);
  const catalog = {
    id, name: recipe.name, category: recipe.category, district: recipe.district, version: recipe.version,
    ...(recipe.description ? { description: recipe.description } : {}),
    source: recipe.source, license: recipe.license, attribution: recipe.license?.attribution ?? null,
    generator: { file: build.generator, seed: build.seed, params: build.params, recipe_sha256: build.recipe_sha256, tools: build.tools, built_at: build.built_at },
    units: 'metres', up_axis: '+Y', front: recipe.front, pivot: recipe.pivot,
    dimensions_m: { width_x: lod0.size_m[0], height_y: lod0.size_m[1], depth_z: lod0.size_m[2] },
    triangles: lod0.triangles, materials: lod0.materials, lods,
    animations, // clips declared in the LOD0 GLB (name, duration_s, channels); [] for static assets
    optimization: { status: 'optimized', geometry: 'EXT_meshopt_compression (glTF-Transform meshopt, level medium)', textures: opt.policy },
    validation: { status: val.status, errors: val.errors, warnings: val.warnings, validated_at: val.validated_at, report: `work/${id}/validation.json` },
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
  return { catalog, manifest };
}

async function main() {
  const ids = process.argv.slice(2);
  if (ids.length === 0) throw new Error('usage: node tools/package.mjs <asset-id> [...] (no asset ids given: nothing packaged)');
  const catPath = join(DIST, 'catalog.json'), manPath = join(DIST, 'manifest.json');
  const cat = await tryJson(catPath, { assets: [] });
  const man = await tryJson(manPath, { assets: [] });
  for (const id of ids) {
    const { catalog, manifest } = await packageAsset(id);
    cat.assets = cat.assets.filter((a) => a.id !== id).concat(catalog).sort((a, b) => a.id.localeCompare(b.id));
    man.assets = man.assets.filter((a) => a.id !== id && !a.id.startsWith(`${id}.lod`)).concat(manifest).sort((a, b) => a.id.localeCompare(b.id));
    console.log(`${id}: packaged ${manifest.length} file(s), LOD0 ${(catalog.lods[0].bytes / 1e6).toFixed(2)} MB, ${catalog.triangles} triangles`);
  }
  const stamp = new Date().toISOString();
  await mkdir(DIST, { recursive: true });
  await writeFile(manPath, JSON.stringify({ generatedAt: stamp, note: 'VYRACTO Asset Factory runtime package. Entry shape matches apps/city/src/assets/assetManager.ts ManifestEntry; extra fields are informational.', assets: man.assets }, null, 2) + '\n');
  await writeFile(catPath, JSON.stringify({ generatedAt: stamp, schema: 'vyracto.asset-catalog/0.1', assets: cat.assets }, null, 2) + '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
