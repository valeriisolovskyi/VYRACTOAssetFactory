// Captures REAL gltf-validator output for the regression scenarios and writes it, with the GLB it was
// produced from, to tools/test/validator-output/<scenario>.{glb,json}. The JSON holds the validator's
// `issues` exactly as returned (no edits) plus the validator version that produced it.
//
//   node tools/test/capture-validator-output.mjs      (re-run only when the pinned validator changes)
//
// Tests that need an altered diagnostic (changed text, severity, pointer) derive it from these files
// in the test itself and say so; nothing in validator-output/ is hand-written.
import { writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import validator from 'gltf-validator';
import { boxGlb, corruptBasisPayload, realKtx2, rewriteGlbJson, TRUNCATED_PNG, CORRUPT_JPEG, GARBAGE } from './fixtures.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'validator-output');

export async function scenarios() {
  const k = await realKtx2();
  const badId = k.slice(); badId[11] = 0x00; // last identifier byte wrong
  return {
    ktx2_valid: { images: ['ktx2'] },
    ktx2_corrupt_payload: { images: [{ mime: 'image/ktx2', bytes: corruptBasisPayload(k, 'levels') }] },
    ktx2_truncated: { images: [{ mime: 'image/ktx2', bytes: k.slice(0, 60) }] },
    ktx2_bad_identifier: { images: [{ mime: 'image/ktx2', bytes: badId }] },
    ktx2_mime_over_garbage: { images: [{ mime: 'image/ktx2', bytes: GARBAGE }] },
    ktx2_bytes_declared_png: { images: [{ mime: 'image/png', bytes: k }] },
    png_garbage: { images: [{ mime: 'image/png', bytes: GARBAGE }] },
    png_truncated: { images: [{ mime: 'image/png', bytes: TRUNCATED_PNG }] },
    jpeg_corrupt: { images: [{ mime: 'image/jpeg', bytes: CORRUPT_JPEG }] },
    mixed_one_ktx2: { images: ['ktx2', { mime: 'image/png', bytes: GARBAGE }, { mime: 'image/png', bytes: TRUNCATED_PNG }] },
    ktx2_with_real_error: { images: ['ktx2'], edit: (j) => { j.scenes[0].nodes = [0, 7]; return j; } },
  };
}

export async function capture(name, spec) {
  let glb = await boxGlb({ images: spec.images });
  if (spec.edit) glb = rewriteGlbJson(glb, spec.edit);
  const rep = await validator.validateBytes(new Uint8Array(glb), { maxIssues: 0, externalResourceFunction: () => Promise.reject(new Error('no external resources')) });
  return { glb, json: { scenario: name, validatorVersion: rep.validatorVersion, generated_by: 'tools/test/capture-validator-output.mjs', issues: rep.issues } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mkdir(OUT, { recursive: true });
  for (const [name, spec] of Object.entries(await scenarios())) {
    const { glb, json } = await capture(name, spec);
    await writeFile(join(OUT, `${name}.glb`), glb);
    await writeFile(join(OUT, `${name}.json`), JSON.stringify(json, null, 2) + '\n');
    console.log(`${name}: ${json.issues.messages.map((m) => `${m.code}@${m.pointer}#${m.severity}`).join(', ')}`);
  }
}
