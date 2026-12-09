// Technical validation of optimised assets (work/<id>/opt/*.glb). Artistic approval is a
// separate, human step: nothing here says an asset looks good.
//
//   node tools/validate.mjs <asset-id> [...]      exit code 1 if any asset has errors
//
// Checks: Khronos glTF-Validator (file integrity / spec), runtime format (Meshopt geometry, KTX2
// textures, no unsupported extensions), geometry (triangles per LOD budget, normals, UVs where
// textured), textures (power of two, max size), materials (alpha modes), scale and pivot
// (base centre, metres, plausible size), LOD consistency, file size budget, licence metadata.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import validator from 'gltf-validator';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGETS = JSON.parse(await readFile(join(ROOT, 'tools', 'budgets.json'), 'utf8'));
// Extensions the City Engine's GLTFLoader (three 0.187) handles with the decoders it registers.
const RUNTIME_EXTENSIONS = new Set(['EXT_meshopt_compression', 'KHR_texture_basisu', 'KHR_mesh_quantization', 'KHR_materials_emissive_strength', 'KHR_texture_transform']);

function ktx2Size(bytes) {
  // KTX2 header: identifier (12) + vkFormat, typeSize, pixelWidth, pixelHeight (uint32 LE)
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [dv.getUint32(20, true), dv.getUint32(24, true)];
}
const pow2 = (n) => n > 0 && (n & (n - 1)) === 0;

export async function validateAsset(id, { root = ROOT } = {}) {
  await MeshoptDecoder.ready;
  const recipe = JSON.parse(await readFile(join(root, 'assets', id, 'asset.json'), 'utf8'));
  const budget = BUDGETS.classes[recipe.budget_class];
  const dir = join(root, 'work', id, 'opt');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.glb')).sort();
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const checks = [];
  const add = (lod, check, ok, detail, severity = 'error') => checks.push({ lod, check, status: ok ? 'pass' : severity, detail });
  const lods = [];

  // licence and provenance (per asset)
  const lic = recipe.license ?? {};
  add(null, 'license.recorded', !!lic.spdx, `spdx=${lic.spdx ?? 'missing'}`);
  add(null, 'source.recorded', !!recipe.source?.type && !!recipe.source?.origin, `${recipe.source?.type}: ${recipe.source?.origin}`);
  for (const tp of lic.third_party ?? []) add(null, `license.third_party.${tp.id}`, !!tp.license && !!tp.url, JSON.stringify(tp));
  add(null, 'budget_class.known', !!budget, recipe.budget_class);

  for (const f of files) {
    const lod = Number(/_LOD(\d+)\.glb$/.exec(f)?.[1] ?? 0);
    const bytes = await readFile(join(dir, f));
    // 1. Khronos validator
    const rep = await validator.validateBytes(new Uint8Array(bytes), { maxIssues: 0, externalResourceFunction: () => Promise.reject(new Error('no external resources')) });
    const ist = rep.issues;
    // glTF-Validator 2.0.0-dev.3.10 predates KHR_texture_basisu: it flags the image/ktx2 MIME type and
    // cannot parse KTX2 payloads. Those two codes are re-classified as info; KTX2 headers are checked below.
    const ktx2Noise = (m) => (m.code === 'VALUE_NOT_IN_LIST' && /image\/ktx2/.test(m.message)) || m.code === 'IMAGE_UNRECOGNIZED_FORMAT';
    ist.messages = ist.messages.filter((m) => !ktx2Noise(m));
    // Recount every severity from the filtered set so the summary and the pass/fail use the same issues.
    ist.numErrors = ist.messages.filter((m) => m.severity === 0).length;
    ist.numWarnings = ist.messages.filter((m) => m.severity === 1).length;
    ist.numInfos = ist.messages.filter((m) => m.severity === 2).length;
    ist.numHints = ist.messages.filter((m) => m.severity === 3).length;
    add(lod, 'gltf_validator.errors', ist.numErrors === 0, `${ist.numErrors} errors, ${ist.numWarnings} warnings, ${ist.numInfos} infos${ist.numErrors ? ': ' + ist.messages.filter((m) => m.severity === 0).slice(0, 5).map((m) => `${m.code} ${m.pointer ?? ''}`).join('; ') : ''}`);
    if (ist.numWarnings) add(lod, 'gltf_validator.warnings', false, ist.messages.filter((m) => m.severity === 1).slice(0, 5).map((m) => `${m.code}: ${m.message}`).join('; '), 'warning');

    // 2. structure
    const doc = await io.readBinary(new Uint8Array(bytes));
    const root = doc.getRoot();
    const used = root.listExtensionsUsed().map((e) => e.extensionName);
    const unsupported = used.filter((e) => !RUNTIME_EXTENSIONS.has(e));
    add(lod, 'runtime.extensions', unsupported.length === 0, `used: ${used.join(', ') || 'none'}${unsupported.length ? `; unsupported: ${unsupported.join(', ')}` : ''}`);
    add(lod, 'runtime.meshopt', used.includes('EXT_meshopt_compression'), 'geometry compressed with Meshopt (ADR-0024)');

    let tris = 0, prims = 0;
    for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
      prims++;
      const idx = p.getIndices();
      const n = idx ? idx.getCount() : p.getAttribute('POSITION').getCount();
      tris += p.getMode() === 4 ? n / 3 : 0;
      const mat = p.getMaterial();
      const textured = mat && (mat.getBaseColorTexture() || mat.getNormalTexture());
      if (!p.getAttribute('NORMAL')) add(lod, `geometry.normals.${mesh.getName()}`, false, 'primitive without NORMAL');
      if (textured && !p.getAttribute('TEXCOORD_0')) add(lod, `geometry.uv.${mat.getName()}`, false, 'textured primitive without TEXCOORD_0');
      if (mat?.getNormalTexture() && !p.getAttribute('TANGENT')) { /* three.js derives tangents in the shader: fine */ }
    }
    const lim = budget?.triangles?.[lod];
    add(lod, 'budget.triangles', lim == null || tris <= lim, `${tris} triangles (limit ${lim ?? 'n/a'}), ${prims} primitives (draw calls per instance)`);
    add(lod, 'budget.draw_calls', prims <= 12, `${prims} primitives`, 'warning');

    // 3. textures
    let texOk = true;
    const texInfo = [];
    for (const t of root.listTextures()) {
      const mime = t.getMimeType();
      const [w, h] = mime === 'image/ktx2' ? ktx2Size(t.getImage()) : [0, 0];
      const ok = mime === 'image/ktx2' && pow2(w) && pow2(h) && Math.max(w, h) <= BUDGETS.max_texture_px;
      texOk &&= ok;
      texInfo.push(`${t.getName()} ${mime} ${w}x${h}`);
    }
    add(lod, 'textures.ktx2_pow2_max', texOk, texInfo.join('; ') || 'no textures');
    for (const m of root.listMaterials()) {
      const missing = [m.getBaseColorTexture(), m.getNormalTexture(), m.getMetallicRoughnessTexture()].some((t) => t && !t.getImage());
      if (missing) add(lod, `materials.missing_texture.${m.getName()}`, false, 'texture without image data');
      if (/leaf|impostor/i.test(m.getName())) add(lod, `materials.alpha.${m.getName()}`, m.getAlphaMode() === 'MASK' && m.getDoubleSided(), `alphaMode=${m.getAlphaMode()}, doubleSided=${m.getDoubleSided()}`);
      if (m.getAlphaMode() === 'BLEND') add(lod, `materials.blend.${m.getName()}`, false, 'alpha BLEND: sorted transparency, keep rare', 'warning');
    }

    // 4. scale and pivot
    const scene = root.listScenes()[0];
    // Skinned meshes: Meshopt quantisation moves the dequantisation transform into the inverse
    // bind matrices, so node-based bounds are meaningless; measure the unquantised Blender export
    // (bind pose) instead. Skin/clip checks below.
    const skinned = root.listSkins().length > 0;
    const boundsDoc = skinned ? await io.read(join(ROOT, 'work', id, f)) : doc;
    const { min, max } = getBounds(boundsDoc.getRoot().listScenes()[0]);
    if (skinned) {
      const skins = root.listSkins();
      const joints = Math.max(...skins.map((s) => s.listJoints().length));
      add(lod, 'skin.joints', joints <= 64, `${skins.length} skin(s), ${joints} joints (limit 64 for GPU skinning uniforms)`);
      const req = recipe.animations?.required ?? [];
      const clips = root.listAnimations().map((a) => a.getName());
      add(lod, 'animation.clips', req.every((c) => clips.includes(c)), `clips: ${clips.join(', ') || 'none'}; required: ${req.join(', ') || 'none'}`);
      for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
        const ok = p.getAttribute('JOINTS_0') && p.getAttribute('WEIGHTS_0') && !p.getAttribute('JOINTS_1');
        add(lod, `skin.influences.${mesh.getName()}`, !!ok, ok ? 'JOINTS_0/WEIGHTS_0 only (<= 4 influences)' : 'missing or more than 4 influences');
      }
    }
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const tol = BUDGETS.pivot_tolerance_m;
    add(lod, 'pivot.base_at_y0', Math.abs(min[1]) <= tol, `min y = ${min[1].toFixed(3)} m`);
    const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
    const footprint = Math.max(size[0], size[2]);
    // characters: pivot is between the ankles; the A-pose bind pose holds the hands forward,
    // so the bind-pose bbox centre sits ahead of the pivot (budget centre_tolerance_m)
    const ctol = budget?.centre_tolerance_m ?? Math.max(tol, footprint * 0.1);
    if ((recipe.pivot ?? 'base_centre') === 'base_centre') add(lod, 'pivot.centred_xz', Math.abs(cx) <= ctol && Math.abs(cz) <= ctol, `bbox centre x=${cx.toFixed(2)}, z=${cz.toFixed(2)} m (tolerance ${ctol.toFixed(2)})`);
    if (budget) {
      add(lod, 'scale.height', size[1] >= budget.height_m[0] && size[1] <= budget.height_m[1], `height ${size[1].toFixed(2)} m (expected ${budget.height_m.join('–')})`);
      add(lod, 'scale.footprint', footprint >= budget.footprint_m[0] && footprint <= budget.footprint_m[1], `footprint ${size[0].toFixed(2)} x ${size[2].toFixed(2)} m`);
      add(lod, 'budget.file_size', bytes.byteLength <= budget.max_bytes, `${(bytes.byteLength / 1048576).toFixed(2)} MiB (limit ${(budget.max_bytes / 1048576).toFixed(0)} MiB)`);
    }
    lods.push({ lod, file: f, bytes: bytes.byteLength, triangles: tris, primitives: prims, materials: root.listMaterials().map((m) => m.getName()),
      textures: root.listTextures().map((t) => ({ name: t.getName(), mime: t.getMimeType(), px: t.getMimeType() === 'image/ktx2' ? ktx2Size(t.getImage()) : null, bytes: t.getImage().byteLength })),
      bbox: { min: min.map((v) => +v.toFixed(3)), max: max.map((v) => +v.toFixed(3)) }, size_m: size.map((v) => +v.toFixed(3)), extensions: used });
  }

  // 5. LOD consistency
  lods.sort((a, b) => a.lod - b.lod);
  add(null, 'lod.present', lods.length === (recipe.lods ?? [0]).length, `found LOD ${lods.map((l) => l.lod).join(', ')}; recipe lists ${(recipe.lods ?? [0]).join(', ')}`);
  for (let i = 1; i < lods.length; i++) {
    add(lods[i].lod, 'lod.fewer_triangles', lods[i].triangles < lods[i - 1].triangles, `${lods[i - 1].triangles} -> ${lods[i].triangles}`);
    const s0 = lods[0].size_m, s = lods[i].size_m;
    const dev = Math.max(...s0.map((v, k) => Math.abs(s[k] - v) / Math.max(v, 0.01)));
    add(lods[i].lod, 'lod.same_extent', dev <= BUDGETS.lod_bbox_tolerance, `max extent deviation ${(dev * 100).toFixed(0)}% from LOD0`);
  }

  const errors = checks.filter((c) => c.status === 'error').length;
  const warnings = checks.filter((c) => c.status === 'warning').length;
  const result = { asset_id: id, version: recipe.version, status: errors ? 'fail' : 'pass', errors, warnings, validated_at: new Date().toISOString(),
    note: 'Technical validation only. Artistic approval is a separate human review.', lods, checks };
  await writeFile(join(root, 'work', id, 'validation.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

async function main() {
  const ids = process.argv.slice(2);
  let failed = 0;
  for (const id of ids) {
    const r = await validateAsset(id);
    console.log(`${id}: ${r.status.toUpperCase()} (${r.errors} errors, ${r.warnings} warnings)`);
    for (const c of r.checks.filter((c) => c.status !== 'pass')) console.log(`  [${c.status}] LOD${c.lod ?? '-'} ${c.check}: ${c.detail}`);
    if (r.status === 'fail') failed++;
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
