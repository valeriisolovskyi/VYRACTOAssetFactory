// The one authoritative policy for which Khronos glTF-Validator diagnostics may be excused.
//
// gltf-validator 2.0.0-dev.3.10 (pinned in package-lock.json) predates KHR_texture_basisu. For every
// embedded KTX2 image it emits two compatibility warnings that say nothing about the asset's
// quality. Those, and only those, are excused, and only when EVERY condition below holds:
//
//   1. the report comes from exactly the pinned validator version (report.validatorVersion);
//   2. the diagnostic code is exactly one of the two in KTX2_COMPAT_NOTICES;
//   3. its severity is exactly the one that version emits (1 = warning);
//   4. its JSON pointer has exactly the expected shape (/images/N/mimeType or /images/N, N canonical);
//   5. its message equals, character for character, the message that version emits;
//   6. images[N] exists in the GLB;
//   7. images[N] declares mimeType "image/ktx2";
//   8. images[N]'s payload starts with the complete 12-byte KTX2 identifier;
//   9. images[N]'s KTX2 container is structurally sound and its Basis payload fully decodes with the
//      runtime transcoder (every level, layer and face).
//
// Everything else is kept and counted: corrupt or truncated KTX2, wrong MIME types, PNG/JPEG image
// errors, out-of-range image references, other codes, other severities, altered messages.
// summarizeIssues() never mutates its input and recounts every severity from the kept list.

import { parseGlb } from './glb-container.mjs';
import { hasKtx2Identifier, ktx2Size, ktx2Structure } from './ktx2.mjs';
import { decodeKtx2 } from './ktx2-decode.mjs';

export const PINNED_VALIDATOR_VERSION = '2.0.0-dev.3.10';
export const POLICY_ID = 'ktx2-compat-notices/v1';

// Index part of a pointer: a canonical non-negative integer (no leading zeros, no sign).
const N = '(0|[1-9][0-9]*)';

export const KTX2_COMPAT_NOTICES = Object.freeze([
  Object.freeze({
    code: 'VALUE_NOT_IN_LIST',
    severity: 1,
    pointer: new RegExp(`^/images/${N}/mimeType$`),
    message: "Invalid value 'image/ktx2'. Valid values are ('image/jpeg', 'image/png').",
  }),
  Object.freeze({
    code: 'IMAGE_UNRECOGNIZED_FORMAT',
    severity: 1,
    pointer: new RegExp(`^/images/${N}$`),
    message: 'Image format not recognized.',
  }),
]);

/**
 * Facts about every embedded image of a GLB, in images[] order, decoded with the runtime Basis
 * transcoder where the container is KTX2. Never throws.
 *   { index, name, mimeType, bytes, payloadProblem, ktx2Identifier, ktx2Problem, ktx2Size,
 *     ktx2Decode: { ok, problem | width, height, levels, layers, faces, format } | null, ktx2Decoded }
 */
export async function describeImages(bytes) {
  const glb = parseGlb(bytes);
  if (!glb.ok) return [];
  const out = [];
  for (const img of glb.images) {
    const data = img.data;
    const ktx2Identifier = hasKtx2Identifier(data);
    const ktx2Problem = data ? ktx2Structure(data) : img.problem;
    const info = {
      index: img.index, name: img.name, mimeType: img.mimeType, bytes: data?.byteLength ?? 0, payloadProblem: img.problem,
      ktx2Identifier, ktx2Problem, ktx2Size: ktx2Size(data), ktx2Decode: null, ktx2Decoded: false,
    };
    if (img.mimeType === 'image/ktx2') {
      info.ktx2Decode = ktx2Identifier && ktx2Problem === null
        ? await decodeKtx2(data)
        : { ok: false, problem: `not decoded: ${ktx2Problem ?? 'no payload'}` };
      info.ktx2Decoded = info.ktx2Decode.ok === true;
    }
    out.push(Object.freeze(info));
  }
  return out;
}

/** True only for an allow-listed notice on a demonstrably sound, decodable KTX2 image (rules 2-9). */
export function isKtx2Notice(m, images) {
  if (!m || typeof m !== 'object' || !Array.isArray(images)) return false;
  const rule = KTX2_COMPAT_NOTICES.find((r) => r.code === m.code);
  if (!rule) return false;
  if (m.severity !== rule.severity) return false;
  if (typeof m.pointer !== 'string' || typeof m.message !== 'string') return false;
  const hit = rule.pointer.exec(m.pointer);
  if (!hit) return false;
  if (m.message !== rule.message) return false;
  const i = Number(hit[1]);
  if (!Number.isSafeInteger(i) || i >= images.length) return false;
  const img = images[i];
  return !!img && img.index === i && img.mimeType === 'image/ktx2' && img.ktx2Identifier === true
    && img.ktx2Problem === null && img.ktx2Decoded === true;
}

/**
 * Applies the policy to a gltf-validator `issues` object. Returns a NEW object; the input and its
 * message objects are never modified. `validatorVersion` must equal PINNED_VALIDATOR_VERSION or
 * nothing is excused (rule 1).
 *   { messages, excused, numErrors, numWarnings, numInfos, numHints, numOther, policy }
 * numOther counts messages whose severity is not 0-3; such messages are never excused.
 */
export function summarizeIssues(issues, images, { validatorVersion } = {}) {
  const all = Array.isArray(issues?.messages) ? issues.messages : [];
  const versionOk = validatorVersion === PINNED_VALIDATOR_VERSION;
  const messages = [], excused = [];
  for (const m of all) (versionOk && isKtx2Notice(m, images) ? excused : messages).push(structuredClone(m));
  const count = (sev) => messages.filter((m) => m.severity === sev).length;
  const numOther = messages.filter((m) => ![0, 1, 2, 3].includes(m.severity)).length;
  return {
    messages, excused,
    numErrors: count(0), numWarnings: count(1), numInfos: count(2), numHints: count(3), numOther,
    truncated: issues?.truncated ?? false,
    policy: { id: POLICY_ID, pinnedValidator: PINNED_VALIDATOR_VERSION, validatorVersion: validatorVersion ?? null, applied: versionOk },
  };
}
