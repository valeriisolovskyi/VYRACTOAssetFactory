// Technical validation of optimised assets (work/<id>/opt/*.glb). Artistic approval is a
// separate, human step: nothing here says an asset looks good.
//
//   node tools/validate.mjs <asset-id> [...]      exit code 1 if any asset has errors
//
// Checks: Khronos glTF-Validator (file integrity / spec), runtime format (Meshopt geometry, KTX2
// textures, no unsupported extensions), geometry (triangles per LOD budget, normals, UVs where
// textured), textures (power of two, max size), materials (alpha modes), scale and pivot
// (base centre, metres, plausible size), LOD consistency, file size budget, licence metadata.
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import validator from 'gltf-validator';
import { decodeKtx2 } from './lib/ktx2-decode.mjs';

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

const KTX2_MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

// Raw images of a GLB, read straight from the container (independent of glTF-Transform), in
// images[] order so they line up with validator pointers /images/N: { name, mimeType, data }.
function glbImages(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) return [];
  let off = 12, json = null, bin = null;
  while (off + 8 <= u8.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const body = u8.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len;
  }
  if (!json) return [];
  return (json.images ?? []).map((img) => {
    const bv = img.bufferView != null ? json.bufferViews?.[img.bufferView] : null;
    let data = null;
    if (bv && bin && (bv.buffer ?? 0) === 0) data = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    return { name: img.name ?? null, mimeType: img.mimeType ?? null, data };
  });
}

// Per-image container facts: declared mimeType, KTX2 magic, KTX2 container structure. Structure only:
// whether the Basis payload decodes is decided by decodeImages() below.
export function glbImageInfo(bytes) {
  return glbImages(bytes).map(({ mimeType, data }) => {
    const ktx2Bytes = !!data && data.length >= 12 && KTX2_MAGIC.every((b, i) => data[i] === b);
    const ktx2Problem = ktx2Bytes ? ktx2Structure(data) : 'not KTX2';
    return { mimeType, ktx2Bytes, ktx2Valid: ktx2Problem === null, ktx2Problem };
  });
}

// Decoder-level check: transcodes every KTX2 image whose container is sound with the runtime's Basis
// transcoder (tools/lib/ktx2-decode.mjs). Adds ktx2Decoded (true only after every mip level, layer and
// face decoded) and ktx2Decode ({ ok, problem | width, height, levels, format }) to each info entry.
export async function decodeImages(bytes, info = glbImageInfo(bytes)) {
  const raw = glbImages(bytes);
  for (const [i, img] of info.entries()) {
    img.name = raw[i]?.name ?? null;
    if (img.mimeType !== 'image/ktx2') continue;
    img.ktx2Decode = img.ktx2Valid ? await decodeKtx2(raw[i].data) : { ok: false, problem: `not decoded: container ${img.ktx2Problem}` };
    img.ktx2Decoded = img.ktx2Decode.ok === true;
  }
  return info;
}

// Structural check of a KTX2 container (spec section 3): header, index and level index must be
// self-consistent and every referenced byte range must lie inside the image. Returns null when the
// container is sound, else a short reason. It does not decode the Basis payload.
export function ktx2Structure(data) {
  if (data.length < 80) return `truncated header (${data.length} bytes)`;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u32 = (o) => dv.getUint32(o, true);
  const u64 = (o) => Number(dv.getBigUint64(o, true));
  const [w, h, layers, faces, levels] = [u32(20), u32(24), u32(32), u32(36), u32(40)];
  if (w === 0) return 'pixelWidth is 0';
  if (h === 0) return 'pixelHeight is 0 (1D textures are not used here)';
  if (faces !== 1 && faces !== 6) return `faceCount ${faces}`;
  if (layers > 2048) return `layerCount ${layers}`;
  const n = Math.max(levels, 1);
  if (n > 32 || 2 ** (n - 1) > Math.max(w, h)) return `levelCount ${levels} does not fit ${w}x${h}`;
  if (80 + n * 24 > data.length) return 'level index runs past the end of the file';
  const inside = (off, len) => off >= 0 && len >= 0 && off + len <= data.length;
  if (!inside(u32(48), u32(52)) || u32(52) === 0) return 'data format descriptor out of range';
  if (!inside(u32(56), u32(60))) return 'key/value data out of range';
  if (!inside(u64(64), u64(72))) return 'supercompression global data out of range';
  for (let i = 0; i < n; i++) {
    const off = u64(80 + i * 24), len = u64(88 + i * 24);
    if (len === 0 || !inside(off, len)) return `mip level ${i} out of range (offset ${off}, length ${len}, file ${data.length})`;
  }
  return null;
}

// glTF-Validator 2.0.0-dev.3.10 (the installed version) predates KHR_texture_basisu. For every
// sound KTX2 image it emits exactly these two compatibility notices, both severity 1 (warning), plus an
// UNUSED_OBJECT info on the image that is left alone. The table is the whole allow-list: code,
// severity, pointer shape and message must all match.
export const KTX2_COMPAT_NOTICES = [
  // Messages are compared as whole strings (===), exactly as gltf-validator 2.0.0-dev.3.10 emits them.
  { code: 'VALUE_NOT_IN_LIST', severity: 1, pointer: /^\/images\/(\d+)\/mimeType$/, message: "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png')." },
  { code: 'IMAGE_UNRECOGNIZED_FORMAT', severity: 1, pointer: /^\/images\/(\d+)$/, message: 'Image format not recognized.' },
];

// True only for one of the notices above, on an image that is declared image/ktx2, carries KTX2 bytes,
// has a sound container AND decoded completely (decodeImages). Severity-0 errors, other codes, other
// messages, other pointers and images that fail any of those conditions are never excused.
export function isKtx2Notice(m, images) {
  const rule = KTX2_COMPAT_NOTICES.find((r) => r.code === m.code);
  if (!rule || m.severity !== rule.severity) return false;
  const hit = rule.pointer.exec(m.pointer ?? '');
  if (!hit || m.message !== rule.message) return false;
  const img = images[Number(hit[1])];
  return !!img && img.mimeType === 'image/ktx2' && img.ktx2Bytes === true && img.ktx2Valid === true && img.ktx2Decoded === true;
}

// Filter the known KTX2 notices and recount every severity from the remaining set, so the summary
// and the pass/fail decision use the same issues.
export function summarizeIssues(issues, images) {
  const messages = issues.messages.filter((m) => !isKtx2Notice(m, images));
  const n = (sev) => messages.filter((m) => m.severity === sev).length;
  return { ...issues, messages, numErrors: n(0), numWarnings: n(1), numInfos: n(2), numHints: n(3) };
}

export async function validateAsset(id, { root = ROOT } = {}) {
  await MeshoptDecoder.ready;
  const checks = [];
  const add = (lod, check, ok, detail, severity = 'error') => checks.push({ lod, check, status: ok ? 'pass' : severity, detail });
  const lods = [];
  // Every path below is derived from `root` (default: this repository). A missing input is reported
  // as a failed check, not thrown, so a broken asset never looks like a crash of the tool.
  const recipePath = join(root, 'assets', id, 'asset.json');
  let recipe = {};
  try {
    recipe = JSON.parse(await readFile(recipePath, 'utf8'));
    add(null, 'files.recipe', true, recipePath);
  } catch (e) {
    add(null, 'files.recipe', false, `cannot read ${recipePath}: ${e.code ?? e.message}`);
  }
  const budget = BUDGETS.classes[recipe.budget_class];
  const dir = join(root, 'work', id, 'opt');
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.glb')).sort();
    add(null, 'files.optimised_glb', files.length > 0, files.length ? `${files.length} file(s) in ${dir}` : `no .glb in ${dir}`);
  } catch (e) {
    add(null, 'files.optimised_glb', false, `cannot read ${dir}: ${e.code ?? e.message}`);
  }
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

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
    const images = await decodeImages(bytes);
    const ist = summarizeIssues(rep.issues, images);
    add(lod, 'gltf_validator.errors', ist.numErrors === 0, `${ist.numErrors} errors, ${ist.numWarnings} warnings, ${ist.numInfos} infos${ist.numErrors ? ': ' + ist.messages.filter((m) => m.severity === 0).slice(0, 5).map((m) => `${m.code} ${m.pointer ?? ''}`).join('; ') : ''}`);
    if (ist.numWarnings) add(lod, 'gltf_validator.warnings', false, ist.messages.filter((m) => m.severity === 1).slice(0, 5).map((m) => `${m.code}: ${m.message}`).join('; '), 'warning');
    // Validator image diagnostics left after the narrow KTX2 exception fail the asset, whatever severity
    // the validator gave them.
    const badImages = ist.messages.filter((m) => /^IMAGE_/.test(m.code) && /^\/images\//.test(m.pointer ?? ''));
    add(lod, 'images.validator_diagnostics', badImages.length === 0, badImages.length ? badImages.slice(0, 5).map((m) => `${m.code} ${m.pointer} (severity ${m.severity})`).join('; ') : `no image diagnostics left (${images.length} image(s))`);
    // KTX2: container structure and payload decoding are separate checks. Only the decode check says the
    // texture is readable.
    const ktx = images.map((im, i) => ({ ...im, i })).filter((im) => im.mimeType === 'image/ktx2');
    const label = (im) => `images[${im.i}]${im.name ? ` "${im.name}"` : ''}`;
    const badContainer = ktx.filter((im) => !im.ktx2Valid);
    add(lod, 'textures.ktx2_container', badContainer.length === 0, ktx.length === 0 ? 'no KTX2 images'
      : badContainer.length ? badContainer.map((im) => `${label(im)}: ${im.ktx2Problem}`).join('; ') : `${ktx.length} KTX2 container(s) structurally sound (structure only, not decoding)`);
    const badDecode = ktx.filter((im) => !im.ktx2Decoded);
    add(lod, 'textures.ktx2_decode', badDecode.length === 0, ktx.length === 0 ? 'no KTX2 images'
      : badDecode.length ? badDecode.map((im) => `${label(im)}: ${im.ktx2Decode?.problem ?? 'not decoded'}`).join('; ')
        : `${ktx.length} KTX2 image(s) fully transcoded with the runtime Basis transcoder: ${ktx.map((im) => `${label(im)} ${im.ktx2Decode.format} ${im.ktx2Decode.width}x${im.ktx2Decode.height}, ${im.ktx2Decode.levels} level(s)`).join('; ')}`);

    // 2. structure
    const doc = await io.readBinary(new Uint8Array(bytes));
    const gltfRoot = doc.getRoot();
    const used = gltfRoot.listExtensionsUsed().map((e) => e.extensionName);
    const unsupported = used.filter((e) => !RUNTIME_EXTENSIONS.has(e));
    add(lod, 'runtime.extensions', unsupported.length === 0, `used: ${used.join(', ') || 'none'}${unsupported.length ? `; unsupported: ${unsupported.join(', ')}` : ''}`);
    add(lod, 'runtime.meshopt', used.includes('EXT_meshopt_compression'), 'geometry compressed with Meshopt (ADR-0024)');

    let tris = 0, prims = 0;
    for (const mesh of gltfRoot.listMeshes()) for (const p of mesh.listPrimitives()) {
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
    for (const t of gltfRoot.listTextures()) {
      const mime = t.getMimeType();
      const img = t.getImage();
      const magic = !!img && img.byteLength >= 12 && KTX2_MAGIC.every((b, k) => img[k] === b);
      const problem = mime === 'image/ktx2' ? (magic ? ktx2Structure(img) : 'bytes are not KTX2') : null;
      const [w, h] = mime === 'image/ktx2' && magic && img.byteLength >= 28 ? ktx2Size(img) : [0, 0];
      const ok = mime === 'image/ktx2' && !problem && pow2(w) && pow2(h) && Math.max(w, h) <= BUDGETS.max_texture_px;
      texOk &&= ok;
      texInfo.push(`${t.getName()} ${mime}${problem ? ` (${problem})` : ''} ${w}x${h}`);
    }
    add(lod, 'textures.ktx2_pow2_max', texOk, texInfo.join('; ') || 'no textures');
    for (const m of gltfRoot.listMaterials()) {
      const missing = [m.getBaseColorTexture(), m.getNormalTexture(), m.getMetallicRoughnessTexture()].some((t) => t && !t.getImage());
      if (missing) add(lod, `materials.missing_texture.${m.getName()}`, false, 'texture without image data');
      if (/leaf|impostor/i.test(m.getName())) add(lod, `materials.alpha.${m.getName()}`, m.getAlphaMode() === 'MASK' && m.getDoubleSided(), `alphaMode=${m.getAlphaMode()}, doubleSided=${m.getDoubleSided()}`);
      if (m.getAlphaMode() === 'BLEND') add(lod, `materials.blend.${m.getName()}`, false, 'alpha BLEND: sorted transparency, keep rare', 'warning');
    }

    // 4. scale and pivot
    const scene = gltfRoot.listScenes()[0];
    // Skinned meshes: Meshopt quantisation moves the dequantisation transform into the inverse
    // bind matrices, so node-based bounds are meaningless; measure the unquantised Blender export
    // (bind pose) instead. Skin/clip checks below.
    const skinned = gltfRoot.listSkins().length > 0;
    let boundsDoc = doc;
    if (skinned) {
      const src = join(root, 'work', id, f); // unquantised Blender export next to opt/
      try {
        boundsDoc = await io.read(src);
      } catch (e) {
        add(lod, 'files.bind_pose_source', false, `cannot read ${src}: ${e.code ?? e.message}`);
        continue;
      }
    }
    const { min, max } = getBounds(boundsDoc.getRoot().listScenes()[0]);
    if (skinned) {
      const skins = gltfRoot.listSkins();
      const joints = Math.max(...skins.map((s) => s.listJoints().length));
      add(lod, 'skin.joints', joints <= 64, `${skins.length} skin(s), ${joints} joints (limit 64 for GPU skinning uniforms)`);
      const req = recipe.animations?.required ?? [];
      const clips = gltfRoot.listAnimations().map((a) => a.getName());
      add(lod, 'animation.clips', req.every((c) => clips.includes(c)), `clips: ${clips.join(', ') || 'none'}; required: ${req.join(', ') || 'none'}`);
      for (const mesh of gltfRoot.listMeshes()) for (const p of mesh.listPrimitives()) {
        const ok = p.getAttribute('JOINTS_0') && p.getAttribute('WEIGHTS_0') && !p.getAttribute('JOINTS_1');
        add(lod, `skin.influences.${mesh.getName()}`, !!ok, ok ? 'JOINTS_0/WEIGHTS_0 only (<= 4 influences)' : 'missing or more than 4 influences');
      }
    }
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    const tol = BUDGETS.pivot_tolerance_m;
    // modular kits keep the source's snapping origin: a piece may reach below grade (foundation)
    add(lod, 'pivot.base_at_y0', Math.abs(min[1]) <= tol, `min y = ${min[1].toFixed(3)} m`, recipe.pivot === 'kit' ? 'warning' : undefined);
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
    // sha256 of the exact validated bytes: tools/package.mjs refuses to package anything else
    lods.push({ lod, file: f, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'), triangles: tris, primitives: prims, materials: gltfRoot.listMaterials().map((m) => m.getName()),
      textures: gltfRoot.listTextures().map((t) => ({ name: t.getName(), mime: t.getMimeType(), px: t.getMimeType() === 'image/ktx2' && t.getImage().byteLength >= 28 ? ktx2Size(t.getImage()) : null, bytes: t.getImage().byteLength })),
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
  await mkdir(join(root, 'work', id), { recursive: true });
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
