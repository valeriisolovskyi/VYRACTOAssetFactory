// Technical validation of optimised assets (work/<id>/opt/*.glb). Artistic approval is a
// separate, human step: nothing here says an asset looks good, and nothing here touches art_review.
//
//   node tools/validate.mjs <asset-id> [...]      exit 1 if any asset fails, 2 on usage errors
//
// Checks: recipe and files present, GLB container, Khronos glTF-Validator (file integrity / spec,
// with the single KTX2 exception defined in lib/validator-policy.mjs), runtime format (Meshopt
// geometry, KTX2 textures that decode with the runtime transcoder, no unsupported extensions),
// geometry (POSITION, triangles per LOD budget, normals, UVs where textured), textures (power of two,
// max size), materials (alpha modes), scale and pivot (base centre, metres, plausible size), LOD
// set and consistency, file size budget, licence and provenance metadata.
//
// A missing or unreadable input is always an explicit failed check with the asset id and the reason,
// never a crash and never a pass.
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import validator from 'gltf-validator';
import { parseGlb } from './lib/glb-container.mjs';
import { hasKtx2Identifier, ktx2Structure } from './lib/ktx2.mjs';
import { describeImages, summarizeIssues, isKtx2Notice, KTX2_COMPAT_NOTICES, PINNED_VALIDATOR_VERSION, POLICY_ID } from './lib/validator-policy.mjs';

// Re-exported so callers and tests have one import point for the policy.
export { describeImages, summarizeIssues, isKtx2Notice, KTX2_COMPAT_NOTICES, PINNED_VALIDATOR_VERSION, POLICY_ID };
export { ktx2Structure };

// Compatibility helpers for the PR #8 / #11 call sites (tools/package.mjs decode gate, helper tests).
// They are thin views over the single policy implementation above (lib/validator-policy.mjs,
// lib/glb-container.mjs, lib/ktx2.mjs); there is no second KTX2 or GLB parser.
/** Per-image container facts in images[] order: { mimeType, ktx2Bytes, ktx2Valid, ktx2Problem }. */
export function glbImageInfo(bytes) {
  const glb = parseGlb(bytes);
  if (!glb.ok) return [];
  return glb.images.map((img) => {
    const ktx2Bytes = hasKtx2Identifier(img.data);
    const ktx2Problem = !img.data ? (img.problem ?? 'no payload') : ktx2Bytes ? ktx2Structure(img.data) : 'not KTX2';
    return { mimeType: img.mimeType ?? null, ktx2Bytes, ktx2Valid: ktx2Bytes && ktx2Problem === null, ktx2Problem };
  });
}
/** describeImages() plus the PR #8 field names (ktx2Bytes, ktx2Valid). Every KTX2 image is fully decoded. */
export async function decodeImages(bytes) {
  return (await describeImages(bytes)).map((im) => ({ ...im, ktx2Bytes: im.ktx2Identifier === true, ktx2Valid: im.ktx2Identifier === true && im.ktx2Problem === null }));
}
// Ported from PR #5: generated vegetation recipes live in work/<id>/recipe.json (tools/lib/recipe.mjs).
import { recipePath as resolveRecipePath } from './lib/recipe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGETS = JSON.parse(await readFile(join(ROOT, 'tools', 'budgets.json'), 'utf8'));
// Extensions the City Engine's GLTFLoader (three 0.187) handles with the decoders it registers.
const RUNTIME_EXTENSIONS = new Set(['EXT_meshopt_compression', 'KHR_texture_basisu', 'KHR_mesh_quantization', 'KHR_materials_emissive_strength', 'KHR_texture_transform']);
const LOD_FILE = /_LOD(0|[1-9][0-9]*)\.glb$/;
const PLACEHOLDER_SPDX = new Set(['NOASSERTION', 'NONE', 'UNKNOWN', 'TODO', 'TBD']);
const pow2 = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;
const errText = (e) => e?.code ?? e?.message ?? String(e);

/** Recipe fields validateAsset relies on. Returns a list of problems (empty when usable). */
export function recipeProblems(recipe, id) {
  const p = [];
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) return ['asset.json is not a JSON object'];
  if (recipe.id !== id) p.push(`id ${JSON.stringify(recipe.id)} does not match folder ${id}`);
  if (!nonEmpty(recipe.version)) p.push('version missing');
  const lods = recipe.lods;
  if (!Array.isArray(lods) || lods.length === 0) p.push('lods must be a non-empty array');
  else {
    if (!lods.every((l) => Number.isInteger(l) && l >= 0)) p.push(`lods must be non-negative integers: ${JSON.stringify(lods)}`);
    if (new Set(lods).size !== lods.length) p.push(`lods has duplicates: ${JSON.stringify(lods)}`);
    if (!lods.includes(0)) p.push('lods must include LOD 0');
  }
  if (!nonEmpty(recipe.budget_class)) p.push('budget_class missing');
  if (recipe.pivot !== undefined && !nonEmpty(recipe.pivot)) p.push(`pivot must be a non-empty string: ${JSON.stringify(recipe.pivot)}`);
  return p;
}

export async function validateAsset(id, { root = ROOT } = {}) {
  await MeshoptDecoder.ready;
  const checks = [];
  const add = (lod, check, ok, detail, severity = 'error') => checks.push({ lod, check, status: ok ? 'pass' : severity, detail });
  const lods = [];

  // 0. recipe and input files. Every path is derived from `root`.
  const recipePath = await resolveRecipePath(id, root);
  let recipe = {};
  try {
    recipe = JSON.parse(await readFile(recipePath, 'utf8'));
    add(null, 'files.recipe', true, recipePath);
  } catch (e) {
    add(null, 'files.recipe', false, `${id}: cannot read ${recipePath}: ${errText(e)}`);
  }
  const problems = recipeProblems(recipe, id);
  add(null, 'recipe.schema', problems.length === 0, problems.length ? `${id}: ${problems.join('; ')}` : 'id, version, lods, budget_class, pivot ok');
  const budget = typeof recipe?.budget_class === 'string' && Object.hasOwn(BUDGETS.classes, recipe.budget_class) ? BUDGETS.classes[recipe.budget_class] : null;
  add(null, 'budget_class.known', !!budget, `${recipe?.budget_class ?? 'missing'}${budget ? '' : ` (known: ${Object.keys(BUDGETS.classes).join(', ')})`}`);
  const recipeLods = Array.isArray(recipe?.lods) ? recipe.lods : [];

  const dir = join(root, 'work', id, 'opt');
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.glb')).sort();
    add(null, 'files.optimised_glb', files.length > 0, files.length ? `${files.length} file(s) in ${dir}` : `${id}: no .glb in ${dir}`);
  } catch (e) {
    add(null, 'files.optimised_glb', false, `${id}: cannot read ${dir}: ${errText(e)}`);
  }
  const badNames = files.filter((f) => !LOD_FILE.test(f));
  add(null, 'files.lod_names', badNames.length === 0, badNames.length ? `${id}: not named *_LOD<n>.glb: ${badNames.join(', ')}` : 'all files named *_LOD<n>.glb');
  const lodFiles = files.filter((f) => LOD_FILE.test(f)).map((f) => ({ f, lod: Number(LOD_FILE.exec(f)[1]) }));
  const dupes = [...new Set(lodFiles.map((x) => x.lod).filter((l, i, a) => a.indexOf(l) !== i))];
  add(null, 'files.lod_unique', dupes.length === 0, dupes.length ? `${id}: several files for LOD ${dupes.join(', ')}` : 'one file per LOD');

  // licence and provenance (per asset)
  const lic = recipe?.license ?? {};
  add(null, 'license.recorded', nonEmpty(lic.spdx) && !PLACEHOLDER_SPDX.has(lic.spdx.trim().toUpperCase()), `spdx=${lic.spdx ?? 'missing'}`);
  add(null, 'source.recorded', nonEmpty(recipe?.source?.type) && nonEmpty(recipe?.source?.origin), `${recipe?.source?.type}: ${recipe?.source?.origin}`);
  const tps = lic.third_party ?? [];
  add(null, 'license.third_party.list', Array.isArray(tps), Array.isArray(tps) ? `${tps.length} third-party item(s)` : 'license.third_party is not an array');
  if (Array.isArray(tps)) for (const [i, tp] of tps.entries()) add(null, `license.third_party.${tp?.id ?? i}`, nonEmpty(tp?.id) && nonEmpty(tp?.license) && nonEmpty(tp?.url), JSON.stringify(tp));

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  let validatorVersion = null;
  for (const { f, lod } of lodFiles) {
    try {
      const entry = await validateLod({ id, f, lod, dir, root, io, budget, recipe, add });
      validatorVersion ??= entry.validatorVersion;
      if (entry.lod) lods.push(entry.lod);
    } catch (e) {
      // Any unexpected failure on one file is reported against that file, never swallowed.
      add(lod, 'files.lod_readable', false, `${id} ${f}: ${e?.message ?? e}`);
    }
  }

  // 5. LOD set and consistency
  lods.sort((a, b) => a.lod - b.lod);
  const found = lods.map((l) => l.lod), want = [...recipeLods].sort((a, b) => a - b);
  const sameSet = found.length === want.length && found.every((l, i) => l === want[i]);
  add(null, 'lod.present', sameSet && want.length > 0, `${sameSet ? '' : `${id}: `}validated LOD ${found.join(', ') || 'none'}; recipe lists ${want.join(', ') || 'none'}`);
  for (let i = 1; i < lods.length; i++) {
    add(lods[i].lod, 'lod.fewer_triangles', lods[i].triangles < lods[i - 1].triangles, `${lods[i - 1].triangles} -> ${lods[i].triangles}`);
    const s0 = lods[0].size_m, s = lods[i].size_m;
    const dev = Math.max(...s0.map((v, k) => Math.abs(s[k] - v) / Math.max(v, 0.01)));
    add(lods[i].lod, 'lod.same_extent', dev <= BUDGETS.lod_bbox_tolerance, `max extent deviation ${(dev * 100).toFixed(0)}% from LOD0`);
  }
  if (recipe?.vegetation && lods.length > 1) {
    // PR #5: each LOD should cut triangles substantially, and never introduce new materials
    const mats0 = new Set(lods[0].materials);
    for (let i = 1; i < lods.length; i++) {
      const r = lods[i].triangles / Math.max(1, lods[i - 1].triangles);
      add(lods[i].lod, 'lod.reduction_ratio', r <= 0.6, `${(r * 100).toFixed(0)}% of LOD${lods[i - 1].lod} triangles`, 'warning');
      add(lods[i].lod, 'lod.same_materials', lods[i].materials.every((m) => mats0.has(m)), `materials ${lods[i].materials.join(', ')}`);
    }
  }
  // PR #5: export reproducibility (factory/veg.py repro writes work/<id>/repro.json)
  let reproducible = null;
  try {
    const rp = JSON.parse(await readFile(join(root, 'work', id, 'repro.json'), 'utf8'));
    const build = JSON.parse(await readFile(join(root, 'work', id, 'build.json'), 'utf8'));
    const current = Object.entries(rp.lods).every(([l, r]) => build.lods[l]?.sha256 === r.reference);
    if (!current) add(null, 'export.reproducible', false, `repro.json is from an earlier build (${rp.checked_at}): rerun factory/veg.py repro`, 'warning');
    else {
      reproducible = rp.identical;
      add(null, 'export.reproducible', rp.identical, `rebuild ${rp.identical ? 'byte-identical' : 'differs'} (${rp.checked_at})`);
    }
  } catch {
    if (recipe?.vegetation) add(null, 'export.reproducible', false, 'not checked yet: run factory/veg.py repro', 'warning');
  }

  const errors = checks.filter((c) => c.status === 'error').length;
  const warnings = checks.filter((c) => c.status === 'warning').length;
  const result = { asset_id: id, version: recipe?.version ?? null, status: errors ? 'fail' : 'pass', errors, warnings, validated_at: new Date().toISOString(),
    validator: { gltf_validator: validatorVersion, policy: POLICY_ID, pinned_gltf_validator: PINNED_VALIDATOR_VERSION },
    note: 'Technical validation only. Artistic approval is a separate human review.', reproducible, lods, checks };
  await mkdir(join(root, 'work', id), { recursive: true });
  await writeFile(join(root, 'work', id, 'validation.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

async function validateLod({ id, f, lod, dir, root, io, budget, recipe, add }) {
  const bytes = await readFile(join(dir, f));
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  // 1. GLB container (independent of both libraries below)
  const glb = parseGlb(bytes);
  add(lod, 'files.glb_container', glb.ok, glb.ok ? `${bytes.byteLength} bytes, ${glb.images.length} image(s)` : `${id} ${f}: ${glb.problem}`);

  // 2. Khronos validator + the KTX2 exception policy
  let validatorVersion = null;
  try {
    const rep = await validator.validateBytes(new Uint8Array(bytes), { maxIssues: 0, externalResourceFunction: () => Promise.reject(new Error('no external resources')) });
    validatorVersion = rep.validatorVersion ?? null;
    add(lod, 'gltf_validator.version', validatorVersion === PINNED_VALIDATOR_VERSION, `report from ${validatorVersion}; policy pinned to ${PINNED_VALIDATOR_VERSION}`);
    const images = await describeImages(bytes);
    const ist = summarizeIssues(rep.issues, images, { validatorVersion });
    const errs = ist.messages.filter((m) => m.severity === 0);
    add(lod, 'gltf_validator.errors', ist.numErrors === 0 && ist.numOther === 0 && !ist.truncated,
      `${ist.numErrors} errors, ${ist.numWarnings} warnings, ${ist.numInfos} infos, ${ist.numHints} hints${ist.numOther ? `, ${ist.numOther} with unknown severity` : ''}; ${ist.excused.length} KTX2 compatibility notice(s) excused${errs.length ? ': ' + errs.slice(0, 5).map((m) => `${m.code} ${m.pointer ?? ''}`).join('; ') : ''}`);
    if (ist.numWarnings) add(lod, 'gltf_validator.warnings', false, ist.messages.filter((m) => m.severity === 1).slice(0, 5).map((m) => `${m.code} ${m.pointer ?? ''}: ${m.message}`).join('; '), 'warning');
    // Image diagnostics left after the KTX2 exception fail the asset whatever severity they carry.
    const badImages = ist.messages.filter((m) => /^IMAGE_/.test(m.code ?? '') || (/^\/images\//.test(m.pointer ?? '') && m.severity <= 1));
    add(lod, 'images.validator_diagnostics', badImages.length === 0, badImages.length ? badImages.slice(0, 5).map((m) => `${m.code} ${m.pointer} (severity ${m.severity})`).join('; ') : `no image diagnostics left (${images.length} image(s))`);

    // KTX2 images: payload located, container sound, fully decoded, header dims match decoded dims.
    const label = (im) => `images[${im.index}]${im.name ? ` "${im.name}"` : ''}`;
    const noPayload = images.filter((im) => im.payloadProblem);
    add(lod, 'images.payload', noPayload.length === 0, noPayload.length ? noPayload.map((im) => `${label(im)}: ${im.payloadProblem}`).join('; ') : `${images.length} embedded image payload(s) located`);
    const ktx = images.filter((im) => im.mimeType === 'image/ktx2');
    const badContainer = ktx.filter((im) => im.ktx2Problem !== null);
    add(lod, 'textures.ktx2_container', badContainer.length === 0, ktx.length === 0 ? 'no KTX2 images'
      : badContainer.length ? badContainer.map((im) => `${label(im)}: ${im.ktx2Problem}`).join('; ') : `${ktx.length} KTX2 container(s) structurally sound`);
    const badDecode = ktx.filter((im) => !im.ktx2Decoded || im.ktx2Decode.width !== im.ktx2Size?.width || im.ktx2Decode.height !== im.ktx2Size?.height);
    add(lod, 'textures.ktx2_decode', badDecode.length === 0, ktx.length === 0 ? 'no KTX2 images'
      : badDecode.length ? badDecode.map((im) => `${label(im)}: ${im.ktx2Decode?.ok ? `decoded ${im.ktx2Decode.width}x${im.ktx2Decode.height} but header says ${im.ktx2Size?.width}x${im.ktx2Size?.height}` : im.ktx2Decode?.problem ?? 'not decoded'}`).join('; ')
        : `${ktx.length} KTX2 image(s) fully transcoded with the runtime Basis transcoder: ${ktx.map((im) => `${label(im)} ${im.ktx2Decode.format} ${im.ktx2Decode.width}x${im.ktx2Decode.height}, ${im.ktx2Decode.levels} level(s)`).join('; ')}`);
    const notKtx = images.filter((im) => im.mimeType !== 'image/ktx2');
    add(lod, 'textures.ktx2_only', notKtx.length === 0, notKtx.length ? `runtime textures must be KTX2: ${notKtx.map((im) => `${label(im)} ${im.mimeType}`).join('; ')}` : 'all images declared image/ktx2');
    const bigOrNpot = ktx.filter((im) => im.ktx2Size && (!pow2(im.ktx2Size.width) || !pow2(im.ktx2Size.height) || Math.max(im.ktx2Size.width, im.ktx2Size.height) > BUDGETS.max_texture_px));
    add(lod, 'textures.ktx2_pow2_max', bigOrNpot.length === 0 && badContainer.length === 0,
      ktx.map((im) => `${label(im)} ${im.ktx2Size ? `${im.ktx2Size.width}x${im.ktx2Size.height}` : 'no size'}${im.ktx2Problem ? ` (${im.ktx2Problem})` : ''}`).join('; ') || 'no textures');
  } catch (e) {
    add(lod, 'gltf_validator.run', false, `${id} ${f}: validator could not run: ${e?.message ?? e}`);
  }
  if (!glb.ok) return { validatorVersion };

  // 3. structure (glTF-Transform)
  let doc;
  try {
    doc = await io.readBinary(new Uint8Array(bytes));
  } catch (e) {
    add(lod, 'structure.readable', false, `${id} ${f}: glTF-Transform could not read the file: ${e.message}`);
    return { validatorVersion };
  }
  const gltfRoot = doc.getRoot();
  const used = gltfRoot.listExtensionsUsed().map((e) => e.extensionName);
  const unsupported = used.filter((e) => !RUNTIME_EXTENSIONS.has(e));
  add(lod, 'runtime.extensions', unsupported.length === 0, `used: ${used.join(', ') || 'none'}${unsupported.length ? `; unsupported: ${unsupported.join(', ')}` : ''}`);
  add(lod, 'runtime.meshopt', used.includes('EXT_meshopt_compression'), `EXT_meshopt_compression ${used.includes('EXT_meshopt_compression') ? 'present' : 'absent'} (geometry must be Meshopt-compressed, ADR-0024)`);

  const scene = gltfRoot.getDefaultScene() ?? gltfRoot.listScenes()[0];
  add(lod, 'structure.scene', !!scene, scene ? `scene "${scene.getName()}"` : `${id} ${f}: no scene`);
  let tris = 0, prims = 0, missingPos = 0;
  for (const mesh of gltfRoot.listMeshes()) for (const p of mesh.listPrimitives()) {
    prims++;
    const pos = p.getAttribute('POSITION');
    if (!pos) { missingPos++; add(lod, `geometry.position.${mesh.getName()}`, false, `${id} ${f}: primitive without POSITION`); continue; }
    const idx = p.getIndices();
    const n = idx ? idx.getCount() : pos.getCount();
    tris += p.getMode() === 4 ? Math.floor(n / 3) : 0;
    const mat = p.getMaterial();
    const textured = mat && (mat.getBaseColorTexture() || mat.getNormalTexture());
    if (!p.getAttribute('NORMAL')) add(lod, `geometry.normals.${mesh.getName()}`, false, 'primitive without NORMAL');
    if (textured && !p.getAttribute('TEXCOORD_0')) add(lod, `geometry.uv.${mat.getName()}`, false, 'textured primitive without TEXCOORD_0');
  }
  add(lod, 'structure.meshes', prims > 0 && tris > 0, prims ? `${prims} primitive(s), ${tris} triangles` : `${id} ${f}: no mesh primitives`);
  const lim = budget?.triangles?.[lod];
  add(lod, 'budget.triangles', Number.isFinite(lim) && tris <= lim, `${tris} triangles (limit ${lim ?? `none defined for LOD${lod}`}), ${prims} primitives (draw calls per instance)`);
  add(lod, 'budget.draw_calls', prims <= 12, `${prims} primitives`, 'warning');

  // 4. textures and materials
  const missingImage = gltfRoot.listTextures().filter((t) => !t.getImage() || t.getImage().byteLength === 0);
  add(lod, 'textures.image_data', missingImage.length === 0, missingImage.length ? `${id} ${f}: texture(s) without image data: ${missingImage.map((t) => t.getName() || '(unnamed)').join(', ')}` : `${gltfRoot.listTextures().length} texture(s) with image data`);
  for (const m of gltfRoot.listMaterials()) {
    // PR #5: vegetation declares its cut-out slots (alpha_materials) and may carry back faces in the
    // geometry instead of doubleSided (extras.vyr_two_sided = 'duplicated')
    const alphaSlots = Array.isArray(recipe?.alpha_materials) ? recipe.alpha_materials : [];
    const isAlphaSlot = alphaSlots.some((s) => m.getName().endsWith(`_${s}`));
    if (/leaf|impostor/i.test(m.getName()) || isAlphaSlot) add(lod, `materials.alpha.${m.getName()}`, m.getAlphaMode() === 'MASK' && (m.getDoubleSided() || m.getExtras()?.vyr_two_sided === 'duplicated'), `alphaMode=${m.getAlphaMode()}, doubleSided=${m.getDoubleSided()}${m.getExtras()?.vyr_two_sided ? ', back faces in geometry' : ''}`);
    if (recipe?.vegetation && isAlphaSlot) add(lod, `materials.alpha_cutoff.${m.getName()}`, Math.abs(m.getAlphaCutoff() - 0.5) < 1e-6, `alphaCutoff=${m.getAlphaCutoff()} (three.js alphaTest)`);
    const unsupportedMat = m.listExtensions().map((e) => e.extensionName).filter((e) => !RUNTIME_EXTENSIONS.has(e));
    if (unsupportedMat.length) add(lod, `materials.webgl_compat.${m.getName()}`, false, `material extensions not handled by the engine: ${unsupportedMat.join(', ')}`);
    if (m.getAlphaMode() === 'BLEND') add(lod, `materials.blend.${m.getName()}`, false, 'alpha BLEND: sorted transparency, keep rare', 'warning');
  }

  // 5. scale and pivot
  if (!scene || prims === 0 || missingPos > 0) return { validatorVersion };
  // Skinned meshes (PR #2): Meshopt quantisation moves the dequantisation transform into the inverse
  // bind matrices, so node-based bounds are meaningless; measure the unquantised Blender export
  // (bind pose, work/<id>/<file>) instead. A missing bind-pose source is a failed check, not a pass.
  const skinned = gltfRoot.listSkins().length > 0;
  let boundsScene = scene;
  if (skinned) {
    const src = join(root, 'work', id, f);
    try {
      const bdoc = await io.read(src);
      boundsScene = bdoc.getRoot().getDefaultScene() ?? bdoc.getRoot().listScenes()[0];
    } catch (e) {
      add(lod, 'files.bind_pose_source', false, `${id} ${f}: cannot read ${src}: ${errText(e)}`);
      return { validatorVersion };
    }
    const skins = gltfRoot.listSkins();
    const joints = Math.max(...skins.map((s) => s.listJoints().length));
    add(lod, 'skin.joints', joints <= 64, `${skins.length} skin(s), ${joints} joints (limit 64 for GPU skinning uniforms)`);
    const req = recipe?.animations?.required ?? [];
    const clips = gltfRoot.listAnimations().map((a) => a.getName());
    add(lod, 'animation.clips', req.every((c) => clips.includes(c)), `clips: ${clips.join(', ') || 'none'}; required: ${req.join(', ') || 'none'}`);
    for (const mesh of gltfRoot.listMeshes()) for (const p of mesh.listPrimitives()) {
      const ok = p.getAttribute('JOINTS_0') && p.getAttribute('WEIGHTS_0') && !p.getAttribute('JOINTS_1');
      add(lod, `skin.influences.${mesh.getName()}`, !!ok, ok ? 'JOINTS_0/WEIGHTS_0 only (<= 4 influences)' : 'missing or more than 4 influences');
    }
  }
  const { min, max } = getBounds(boundsScene);
  if (![...min, ...max].every(Number.isFinite)) {
    add(lod, 'structure.bounds', false, `${id} ${f}: scene has no measurable geometry`);
    return { validatorVersion };
  }
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const tol = BUDGETS.pivot_tolerance_m;
  // modular kits (PR #15) keep the source's snapping origin: a piece may reach below grade (foundation)
  add(lod, 'pivot.base_at_y0', Math.abs(min[1]) <= tol, `min y = ${min[1].toFixed(3)} m`, recipe?.pivot === 'kit' ? 'warning' : undefined);
  const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
  const footprint = Math.max(size[0], size[2]);
  // characters (PR #2): pivot is between the ankles; the A-pose bind pose holds the hands forward,
  // so the bind-pose bbox centre sits ahead of the pivot (budget centre_tolerance_m).
  // vegetation (PR #5): single-trunk plants are pivoted at the trunk foot, so an asymmetric crown
  // may sit off-centre.
  const trunkPivot = recipe?.vegetation?.pivot_mode === 'trunk_base';
  const ctol = budget?.centre_tolerance_m ?? Math.max(tol, footprint * (trunkPivot ? 0.25 : 0.1));
  if ((recipe?.pivot ?? 'base_centre') === 'base_centre') add(lod, 'pivot.centred_xz', Math.abs(cx) <= ctol && Math.abs(cz) <= ctol, `bbox centre x=${cx.toFixed(2)}, z=${cz.toFixed(2)} m (tolerance ${ctol.toFixed(2)} m${trunkPivot ? ', trunk-foot pivot' : ''})`);
  if (budget) {
    add(lod, 'scale.height', size[1] >= budget.height_m[0] && size[1] <= budget.height_m[1], `height ${size[1].toFixed(2)} m (expected ${budget.height_m.join('–')})`);
    add(lod, 'scale.footprint', footprint >= budget.footprint_m[0] && footprint <= budget.footprint_m[1], `footprint ${size[0].toFixed(2)} x ${size[2].toFixed(2)} m`);
    add(lod, 'budget.file_size', bytes.byteLength <= budget.max_bytes, `${(bytes.byteLength / 1048576).toFixed(2)} MiB (limit ${(budget.max_bytes / 1048576).toFixed(0)} MiB)`);
  }
  if (recipe?.vegetation) {
    // PR #5: COLOR_0 (baked crown occlusion + tint) on foliage primitives; LOD0 inside the species range
    const noColor = gltfRoot.listMeshes().flatMap((me) => me.listPrimitives()).filter((p) => /_foliage$/.test(p.getMaterial()?.getName() ?? '') && !p.getAttribute('COLOR_0')).length;
    add(lod, 'vegetation.vertex_colour', noColor === 0, `${noColor} foliage primitives without COLOR_0`, 'warning');
    const ex = recipe.vegetation.dimensions_expected, k = recipe.vegetation.variation ?? {};
    if (lod === 0 && ex?.height_m) {
      const hOk = size[1] >= ex.height_m[0] * 0.95 && size[1] <= ex.height_m[1] * 1.05;
      add(lod, 'vegetation.height_in_species_range', hOk, `height ${size[1].toFixed(2)} m, species ${ex.height_m.join('–')} m (variant target ${k.height_m ?? '-'})`);
      if (ex.crown_width_m) {
        const wOk = footprint >= ex.crown_width_m[0] * 0.8 && footprint <= ex.crown_width_m[1] * 1.2;
        add(lod, 'vegetation.width_in_species_range', wOk, `crown ${footprint.toFixed(2)} m, species ${ex.crown_width_m.join('–')} m`);
      }
    }
  }
  return {
    validatorVersion,
    lod: { lod, file: f, bytes: bytes.byteLength, sha256, triangles: tris, primitives: prims, materials: gltfRoot.listMaterials().map((m) => m.getName()),
      textures: gltfRoot.listTextures().map((t) => ({ name: t.getName(), mime: t.getMimeType(), bytes: t.getImage()?.byteLength ?? 0 })),
      bbox: { min: min.map((v) => +v.toFixed(3)), max: max.map((v) => +v.toFixed(3)) }, size_m: size.map((v) => +v.toFixed(3)), extensions: used },
  };
}

export async function main(ids = process.argv.slice(2), log = console) {
  if (ids.length === 0) {
    log.error('usage: node tools/validate.mjs <asset-id> [...]   (no asset ids given: nothing validated, not a pass)');
    return 2;
  }
  let failed = 0;
  for (const id of ids) {
    let r;
    try {
      r = await validateAsset(id);
    } catch (e) {
      log.error(`${id}: FAIL (validator crashed: ${e?.stack ?? e})`);
      failed++;
      continue;
    }
    log.log(`${id}: ${r.status.toUpperCase()} (${r.errors} errors, ${r.warnings} warnings)`);
    for (const c of r.checks.filter((c) => c.status !== 'pass')) log.log(`  [${c.status}] LOD${c.lod ?? '-'} ${c.check}: ${c.detail}`);
    if (r.status !== 'pass') failed++;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
