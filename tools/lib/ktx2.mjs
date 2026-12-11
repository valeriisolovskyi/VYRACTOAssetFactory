// KTX2 container facts (KTX 2.0 spec section 3). Structure only: whether the Basis payload decodes
// is decided by ./ktx2-decode.mjs.

/** The complete 12-byte KTX2 file identifier: «KTX 20»\r\n\x1A\n */
export const KTX2_IDENTIFIER = Object.freeze([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
const HEADER_BYTES = 80;

/** True only when all 12 identifier bytes are present and exact. */
export function hasKtx2Identifier(data) {
  return !!data && data.length >= KTX2_IDENTIFIER.length && KTX2_IDENTIFIER.every((b, i) => data[i] === b);
}

/** { width, height } from a KTX2 header, or null when the header is incomplete or not KTX2. */
export function ktx2Size(data) {
  if (!hasKtx2Identifier(data) || data.length < HEADER_BYTES) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { width: dv.getUint32(20, true), height: dv.getUint32(24, true) };
}

/**
 * Returns null when the KTX2 container is structurally sound, else a short reason. Header, level
 * index and every referenced byte range must be self-consistent and inside the file.
 */
export function ktx2Structure(data) {
  if (!hasKtx2Identifier(data)) return 'missing or incomplete KTX2 identifier';
  if (data.length < HEADER_BYTES) return `truncated header (${data.length} bytes)`;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u32 = (o) => dv.getUint32(o, true);
  const u64 = (o) => Number(dv.getBigUint64(o, true));
  const [w, h, depth, layers, faces, levels] = [u32(20), u32(24), u32(28), u32(32), u32(36), u32(40)];
  if (w === 0) return 'pixelWidth is 0';
  if (h === 0) return 'pixelHeight is 0 (1D textures are not used here)';
  if (depth !== 0) return `pixelDepth ${depth} (3D textures are not used here)`;
  if (faces !== 1 && faces !== 6) return `faceCount ${faces}`;
  if (layers > 2048) return `layerCount ${layers}`;
  const n = Math.max(levels, 1);
  if (n > 32 || 2 ** (n - 1) > Math.max(w, h)) return `levelCount ${levels} does not fit ${w}x${h}`;
  if (HEADER_BYTES + n * 24 > data.length) return 'level index runs past the end of the file';
  const inside = (off, len) => off >= 0 && len >= 0 && off + len <= data.length;
  if (!inside(u32(48), u32(52)) || u32(52) === 0) return 'data format descriptor out of range';
  if (!inside(u32(56), u32(60))) return 'key/value data out of range';
  if (!inside(u64(64), u64(72))) return 'supercompression global data out of range';
  for (let i = 0; i < n; i++) {
    const off = u64(HEADER_BYTES + i * 24), len = u64(HEADER_BYTES + 8 + i * 24);
    if (len === 0 || !inside(off, len)) return `mip level ${i} out of range (offset ${off}, length ${len}, file ${data.length})`;
  }
  return null;
}
