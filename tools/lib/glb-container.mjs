// Strict reader for the GLB container (glTF 2.0 binary, spec section 4.4), independent of
// glTF-Transform and of gltf-validator. It never throws: every structural defect is returned as a
// `problem` string so the validator can fail the asset with a clear reason instead of crashing.
//
//   parseGlb(bytes) -> { ok: true, json, bin, images } | { ok: false, problem }
//
// images[] lines up with glTF `images[N]` (and validator pointers /images/N):
//   { index, name, mimeType, data: Uint8Array | null, problem: string | null }
// `data` is the exact byte range of the image's bufferView inside the BIN chunk. An image whose
// payload cannot be located (no bufferView, external URI, range outside BIN) has data = null and a
// problem; it is never treated as valid.

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const asU8 = (bytes) => (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
const isIndex = (v) => Number.isInteger(v) && v >= 0;

export function parseGlb(bytes) {
  const u8 = asU8(bytes);
  if (u8.byteLength < 12) return { ok: false, problem: `file too short for a GLB header (${u8.byteLength} bytes)` };
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC) return { ok: false, problem: 'not a GLB file (bad magic)' };
  const version = dv.getUint32(4, true);
  if (version !== 2) return { ok: false, problem: `unsupported GLB version ${version}` };
  const length = dv.getUint32(8, true);
  if (length !== u8.byteLength) return { ok: false, problem: `GLB header length ${length} does not match file size ${u8.byteLength}` };

  let off = 12, json = null, bin = null, index = 0;
  while (off < u8.byteLength) {
    if (off + 8 > u8.byteLength) return { ok: false, problem: `chunk ${index} header truncated at byte ${off}` };
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    if (len % 4 !== 0) return { ok: false, problem: `chunk ${index} length ${len} is not 4-byte aligned` };
    if (off + 8 + len > u8.byteLength) return { ok: false, problem: `chunk ${index} (length ${len}) runs past the end of the file` };
    const body = u8.subarray(off + 8, off + 8 + len);
    if (index === 0) {
      if (type !== CHUNK_JSON) return { ok: false, problem: 'first chunk is not JSON' };
      try {
        json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch (e) {
        return { ok: false, problem: `JSON chunk does not parse: ${e.message}` };
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, problem: 'JSON chunk is not an object' };
    } else if (index === 1 && type === CHUNK_BIN) {
      bin = body;
    } else if (type === CHUNK_JSON || type === CHUNK_BIN) {
      return { ok: false, problem: `unexpected ${type === CHUNK_JSON ? 'JSON' : 'BIN'} chunk at position ${index}` };
    }
    off += 8 + len;
    index++;
  }
  if (!json) return { ok: false, problem: 'GLB has no JSON chunk' };
  return { ok: true, json, bin, images: imagesOf(json, bin) };
}

function imagesOf(json, bin) {
  const list = Array.isArray(json.images) ? json.images : [];
  return list.map((img, index) => {
    const out = { index, name: img?.name ?? null, mimeType: img?.mimeType ?? null, data: null, problem: null };
    if (img?.uri !== undefined) return { ...out, problem: 'image uses a uri, not an embedded bufferView' };
    if (!isIndex(img?.bufferView)) return { ...out, problem: 'image has no bufferView' };
    const bv = json.bufferViews?.[img.bufferView];
    if (!bv) return { ...out, problem: `bufferView ${img.bufferView} does not exist` };
    if ((bv.buffer ?? 0) !== 0) return { ...out, problem: `bufferView ${img.bufferView} is not in the GLB BIN chunk` };
    if (!bin) return { ...out, problem: 'GLB has no BIN chunk' };
    const start = bv.byteOffset ?? 0, len = bv.byteLength;
    if (!isIndex(start) || !isIndex(len) || len === 0) return { ...out, problem: `bufferView ${img.bufferView} has an invalid range` };
    if (start + len > bin.byteLength) return { ...out, problem: `bufferView ${img.bufferView} (${start}+${len}) runs past the BIN chunk (${bin.byteLength} bytes)` };
    return { ...out, data: bin.subarray(start, start + len) };
  });
}
