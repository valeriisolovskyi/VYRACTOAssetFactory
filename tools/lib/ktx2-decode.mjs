// Decoder-level KTX2 check: transcodes every mip level / layer / face of a KTX2 (Basis Universal
// ETC1S or UASTC) image with the same Basis transcoder the runtime uses (three.js 0.187,
// examples/jsm/libs/basis), to RGBA32. A container that is structurally sound but whose Basis payload
// cannot be decoded fails here. No new dependency: the transcoder ships with `three`.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const BASIS_DIR = new URL('../../node_modules/three/examples/jsm/libs/basis/', import.meta.url);
let modulePromise = null;

/** The Basis transcoder WASM module, loaded once per process. */
export function basisModule() {
  modulePromise ??= (async () => {
    const src = await readFile(new URL('basis_transcoder.js', BASIS_DIR), 'utf8');
    // The Emscripten build is a classic script that exposes `BASIS`; give it the CommonJS globals it
    // expects under Node and hand it the WASM bytes directly.
    const BASIS = new Function('require', '__dirname', `${src}\n;return BASIS;`)(createRequire(import.meta.url), fileURLToPath(BASIS_DIR));
    const M = await BASIS({ wasmBinary: await readFile(new URL('basis_transcoder.wasm', BASIS_DIR)) });
    M.initializeBasis();
    return M;
  })();
  return modulePromise;
}

/**
 * Decodes a KTX2 image completely. Returns { ok: true, width, height, levels, layers, faces, format }
 * or { ok: false, problem } naming the step that failed. Never throws for bad data.
 */
export async function decodeKtx2(bytes) {
  const M = await basisModule();
  const RGBA32 = M.transcoder_texture_format.cTFRGBA32.value;
  let file = null;
  try {
    file = new M.KTX2File(new Uint8Array(bytes));
    if (!file.isValid()) return { ok: false, problem: 'transcoder rejected the KTX2 file (isValid() false)' };
    const width = file.getWidth(), height = file.getHeight(), levels = file.getLevels();
    const layers = file.getLayers() || 1, faces = file.getFaces();
    const format = file.isUASTC() ? 'UASTC' : file.isETC1S?.() ? 'ETC1S' : 'other';
    if (!width || !height || !levels) return { ok: false, problem: `invalid dimensions ${width}x${height}, ${levels} levels` };
    if (!file.startTranscoding()) return { ok: false, problem: 'startTranscoding() failed (global Basis data / codebooks)' };
    for (let face = 0; face < faces; face++) {
      for (let mip = 0; mip < levels; mip++) {
        for (let layer = 0; layer < layers; layer++) {
          const size = file.getImageTranscodedSizeInBytes(mip, layer, face, RGBA32);
          if (!size) return { ok: false, problem: `mip ${mip} layer ${layer} face ${face}: zero transcoded size` };
          const dst = new Uint8Array(size);
          if (!file.transcodeImage(dst, mip, layer, face, RGBA32, 0, -1, -1)) {
            return { ok: false, problem: `transcodeImage failed at mip ${mip} layer ${layer} face ${face}` };
          }
        }
      }
    }
    return { ok: true, width, height, levels, layers, faces, format };
  } catch (e) {
    return { ok: false, problem: `transcoder error: ${e?.message ?? e}` };
  } finally {
    if (file) {
      try { file.close(); file.delete(); } catch { /* already released */ }
    }
  }
}
