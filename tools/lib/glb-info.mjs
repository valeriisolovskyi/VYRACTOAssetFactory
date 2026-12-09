// Reads facts straight from a GLB's JSON chunk without decoding geometry or textures
// (so it works on Meshopt/KTX2 files without decoders).
const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"

/** Returns the parsed glTF JSON of a GLB buffer; throws on anything that is not a GLB 2.0. */
export function readGlbJson(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not a GLB file');
  if (view.getUint32(4, true) !== 2) throw new Error(`unsupported GLB version ${view.getUint32(4, true)}`);
  const length = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_JSON || 20 + length > bytes.byteLength) throw new Error('GLB has no JSON chunk');
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

/**
 * Animation clips declared in the glTF JSON: name and duration (the largest sampler input max,
 * which glTF requires accessors to declare). Unnamed clips are reported as "animation_<index>".
 */
export function glbAnimations(json) {
  const accessors = json.accessors ?? [];
  return (json.animations ?? []).map((a, i) => {
    let end = 0;
    for (const s of a.samplers ?? []) end = Math.max(end, accessors[s.input]?.max?.[0] ?? 0);
    return { name: a.name || `animation_${i}`, duration_s: Math.round(end * 1000) / 1000, channels: (a.channels ?? []).length };
  });
}
