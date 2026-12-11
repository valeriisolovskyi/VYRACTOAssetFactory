// Optimisation stage (ADR-0024 tool set in the VYRACTO repo: glTF-Transform + meshoptimizer +
// ktx2-encoder, all JS/WASM). Reads work/<id>/*.glb from the Blender stage and writes
// work/<id>/opt/*.glb with EXT_meshopt_compression geometry and KHR_texture_basisu textures.
//
//   node tools/optimize.mjs <asset-id> [...]
//
// Texture policy (recorded per texture in work/<id>/optimize.json):
//   base colour, emissive         ETC1S, sRGB, quality 230    (ADR-0024 provisional default)
//   metallic-roughness, occlusion ETC1S, linear, quality 200
//   normal                        UASTC + Zstd, normal-map mode (ADR-0024 proposal for detail maps)
// The ETC1S / UASTC policy is still open in VYRACTO (Q-35); this stage records what it did so the
// visual comparison can be made on these assets.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, reorder, meshopt, listTextureSlots } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { encodeToKTX2 } from 'ktx2-encoder';
import { PNG } from 'pngjs';
import { loadRecipe } from './lib/recipe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const TEXTURE_POLICY = {
  color: { isUASTC: false, qualityLevel: 230, compressionLevel: 2, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, generateMipmap: true },
  data: { isUASTC: false, qualityLevel: 200, compressionLevel: 2, isPerceptual: false, isSetKTX2SRGBTransferFunc: false, generateMipmap: true },
  normal: { isUASTC: true, uastcLDRQualityLevel: 2, needSupercompression: true, enableRDO: true, rdoQualityLevel: 1.0, isNormalMap: true, isPerceptual: false, isSetKTX2SRGBTransferFunc: false, generateMipmap: true },
};

function decodePng(buf) {
  let b = Buffer.from(buf);
  // Some third-party PNGs carry bytes after IEND, which pngjs rejects: cut at the end of IEND.
  const iend = b.lastIndexOf(Buffer.from('IEND'));
  if (iend > 0 && b.length > iend + 8) b = b.subarray(0, iend + 8);
  const png = PNG.sync.read(b);
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

/** Box-filter halving until both sides are <= max (power-of-two sources stay power-of-two). */
function downsample(img, max) {
  let { width: w, height: h, data } = img;
  while (w > max || h > max) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) for (let c = 0; c < 4; c++) {
      const i = (yy, xx) => ((Math.min(yy, h - 1) * w + Math.min(xx, w - 1)) * 4 + c);
      out[(y * nw + x) * 4 + c] = (data[i(2 * y, 2 * x)] + data[i(2 * y, 2 * x + 1)] + data[i(2 * y + 1, 2 * x)] + data[i(2 * y + 1, 2 * x + 1)] + 2) >> 2;
    }
    w = nw; h = nh; data = out;
  }
  return { width: w, height: h, data };
}

function classify(slots) {
  if (slots.some((s) => /normal/i.test(s))) return 'normal';
  if (slots.some((s) => /baseColor|emissive/i.test(s))) return 'color';
  return 'data';
}

export async function optimizeFile(src, dst, { maxTexturePx = 1024, maxNormalPx = 1024, aoPng = null, aoExclude = /glass|leaf|impostor|interior/i } = {}) {
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(src);
  const report = { source: src, sourceBytes: (await readFile(src)).byteLength, textures: [], materials: [] };

  // Material fixes the Blender exporter cannot express reliably.
  for (const m of doc.getRoot().listMaterials()) {
    // vegetation foliage ships explicit back faces (extras.vyr_two_sided = 'duplicated'), see factory/vegetation/materials.py
    if (m.getAlphaMode() === 'MASK' && m.getExtras()?.vyr_two_sided !== 'duplicated') m.setDoubleSided(true);
    report.materials.push({ name: m.getName(), alphaMode: m.getAlphaMode(), doubleSided: m.getDoubleSided() });
  }

  // Baked ambient occlusion (UV1) from the Blender stage -> occlusionTexture on opaque materials.
  if (aoPng) {
    const aoTex = doc.createTexture('ao').setImage(new Uint8Array(await readFile(aoPng))).setMimeType('image/png');
    for (const m of doc.getRoot().listMaterials()) {
      if (aoExclude.test(m.getName()) || m.getAlphaMode() === 'BLEND') continue;
      m.setOcclusionTexture(aoTex).setOcclusionStrength(1.0);
      m.getOcclusionTextureInfo().setTexCoord(1);
    }
    report.ao = aoPng;
  }

  await doc.transform(dedup(), prune(), weld());

  for (const tex of doc.getRoot().listTextures()) {
    const slots = listTextureSlots(tex);
    const kind = classify(slots);
    const before = tex.getImage().byteLength;
    let img = decodePng(tex.getImage());
    const srcSize = [img.width, img.height];
    img = downsample(img, kind === 'normal' ? Math.min(maxNormalPx, maxTexturePx) : (tex.getName() === 'ao' ? 2048 : maxTexturePx));
    const opts = { ...TEXTURE_POLICY[kind], imageDecoder: async () => img };
    const t0 = performance.now();
    const ktx = await encodeToKTX2(new Uint8Array(1), opts);
    tex.setImage(ktx).setMimeType('image/ktx2');
    if (tex.getURI()) tex.setURI(tex.getURI().replace(/\.png$/i, '.ktx2'));
    report.textures.push({ name: tex.getName(), slots, kind, mode: opts.isUASTC ? 'UASTC+zstd' : 'ETC1S', srcPx: srcSize, outPx: [img.width, img.height],
      pngBytes: before, ktx2Bytes: ktx.byteLength, encodeMs: Math.round(performance.now() - t0) });
  }
  if (report.textures.length) doc.createExtension((await import('@gltf-transform/extensions')).KHRTextureBasisu).setRequired(true);

  await doc.transform(reorder({ encoder: MeshoptEncoder }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const out = await io.writeBinary(doc);
  await mkdir(dirname(dst), { recursive: true });
  await writeFile(dst, out);
  report.output = dst;
  report.outputBytes = out.byteLength;
  return report;
}

async function main() {
  const ids = process.argv.slice(2);
  if (!ids.length) throw new Error('usage: node tools/optimize.mjs <asset-id> [...]');
  for (const id of ids) {
    const work = join(ROOT, 'work', id);
    const recipe = await loadRecipe(id);
    const files = (await readdir(work)).filter((f) => f.endsWith('.glb')).sort();
    const build = JSON.parse(await readFile(join(work, 'build.json'), 'utf8'));
    const reports = [];
    for (const f of files) {
      const t0 = performance.now();
      const lod = Number(/_LOD(\d+)\.glb$/.exec(f)?.[1] ?? 0);
      const lodPx = recipe.lod_texture_max_px?.[lod];   // far LODs can carry smaller textures (object {"1":..} for NPCs, array for vegetation); never above texture_max_px
      const maxTex = Math.min(recipe.texture_max_px ?? 1024, lodPx ?? Infinity);
      const r = await optimizeFile(join(work, f), join(work, 'opt', f), { maxTexturePx: maxTex, maxNormalPx: Math.min(recipe.normal_max_px ?? 1024, maxTex),
        aoPng: (() => { const l = Object.values(build.lods).find((x) => x.file.endsWith(f)); return l?.ao ? join(ROOT, l.ao) : null; })(),
        aoMaxPx: null });
      r.seconds = +((performance.now() - t0) / 1000).toFixed(1);
      r.source = r.source.replace(ROOT + '/', '');
      r.output = r.output.replace(ROOT + '/', '');
      reports.push(r);
      console.log(`${id}/${f}: ${(r.sourceBytes / 1e6).toFixed(2)} MB -> ${(r.outputBytes / 1e6).toFixed(3)} MB (${r.textures.length} textures, ${r.seconds}s)`);
    }
    await writeFile(join(work, 'optimize.json'), JSON.stringify({ asset_id: id, policy: TEXTURE_POLICY, files: reports }, null, 2) + '\n');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
