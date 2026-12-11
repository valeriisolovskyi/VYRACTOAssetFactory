// Licence / distribution policy: which recipe licences may go into which package target.
// One module, used by tools/package.mjs (factory runtime package) and by the district demo packer
// (apps/district-demo/tools/pack.mjs). Rules and open questions: docs/LICENSE-POLICY.md.
//
// Fail-closed rules:
//  - Only licences listed in LICENSES are known. Anything else (missing spdx, typos, CC-BY-SA, GPL,
//    "UE-Only", Fab Personal-only listings without a Fab Standard id, ...) is UNKNOWN and is rejected
//    for every target. Unknown is never treated as permissive.
//  - A recipe's licence is the set of its own `license.spdx` and every `license.third_party[].license`.
//    The most restrictive component decides.
//  - A recipe that is built from third-party sources (fab_import generator, a scan texture, a
//    source.type mentioning fab/scan/third_party, source.redistributable === false) but declares no
//    third-party licence is INCOMPLETE and rejected. The declaration must be explicit: at least one
//    license.third_party entry whose licence is a third-party class (permissive, attribution or
//    restricted). The recipe's own license.spdx is never such a declaration, whatever its class.
//  - A license.third_party entry may not carry the `own` class (VYRACTO-Proprietary): a third-party
//    component is by definition not made in this repository.
//  - CC-BY components need a non-empty attribution (recipe license.attribution or the component's own
//    attribution); the packager writes it into the package's ATTRIBUTION file and catalog.
//  - Fab Standard ("LicenseRef-Fab-Standard"): allowed only in the `internal` target (on the owner's
//    own machine, never published). `game` is BLOCKED until the open question Q1 in
//    docs/LICENSE-POLICY.md is decided; `public` is always rejected (standalone redistribution).

export const LICENSE_POLICY_ID = 'license-distribution/v1';

/** Package targets, from most to least restricted audience. */
export const TARGETS = Object.freeze({
  internal: 'Preview on the owner\'s own machine or private project storage; never published, never shared outside the project.',
  game: 'Runtime package shipped inside the VYRACTO game build (City Engine dist/runtime).',
  public: 'Anything publicly reachable: public repo, public demo bundles, public artifacts, standalone GLB bundles.',
});

/** Known licences. class: own | permissive | attribution | restricted */
export const LICENSES = Object.freeze({
  'LicenseRef-VYRACTO-Proprietary': { class: 'own', label: 'VYRACTO proprietary (made in this repository)' },
  'CC0-1.0': { class: 'permissive', label: 'CC0 1.0' },
  'CC-BY-4.0': { class: 'attribution', label: 'CC BY 4.0' },
  'CC-BY-3.0': { class: 'attribution', label: 'CC BY 3.0' },
  'LicenseRef-Fab-Standard': { class: 'restricted', label: 'Fab Standard License (no standalone redistribution)' },
});

/** class -> target -> decision. 'blocked' = not allowed until an open question is decided. */
const MATRIX = Object.freeze({
  own: { internal: 'allow', game: 'allow', public: 'allow' },
  permissive: { internal: 'allow', game: 'allow', public: 'allow' },
  attribution: { internal: 'allow', game: 'allow', public: 'allow' },
  restricted: { internal: 'allow', game: 'blocked', public: 'reject' },
});

export const OPEN_QUESTIONS = Object.freeze({
  Q1: 'Fab Standard in a web game: the game serves each GLB as a separate file to every browser. Whether that is "incorporated into a product" (allowed) or standalone redistribution (not allowed) is not settled; needs the owner\'s / legal decision (docs/LICENSE-POLICY.md Q1).',
});

const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;

function usesThirdPartySources(recipe) {
  const why = [];
  if (recipe?.generator === 'fab_import') why.push('generator fab_import');
  if (recipe?.source?.redistributable === false) why.push('source.redistributable false');
  if (/fab|scan|third|megascans|sketchfab/i.test(String(recipe?.source?.type ?? ''))) why.push(`source.type ${recipe.source.type}`);
  const tp = recipe?.texture_params ?? recipe?.params?.texture_params ?? {};
  for (const [k, v] of Object.entries(tp)) if (v && typeof v === 'object' && 'scan' in v) why.push(`texture_params.${k}.scan`);
  if (recipe?.params?.source_dir !== undefined) why.push('params.source_dir');
  return why;
}

/**
 * Decide whether a recipe (assets/<id>/asset.json shape) may be packaged for a target.
 * Never throws for bad metadata: returns { allowed:false, reasons }.
 * @returns {{ id, target, allowed: boolean, decision: 'allow'|'reject'|'blocked', policy: string,
 *   components: {license:string, from:string, class:string, attribution:string|null}[],
 *   attribution: string[], restricted: boolean, reasons: string[] }}
 */
export function evaluateLicense(recipe, target) {
  const id = recipe?.id ?? '(unknown id)';
  const out = { id, target, allowed: false, decision: 'reject', policy: LICENSE_POLICY_ID, components: [], attribution: [], restricted: false, reasons: [] };
  if (!(target in TARGETS)) {
    out.reasons.push(`unknown package target ${JSON.stringify(target)}; use one of ${Object.keys(TARGETS).join(', ')}`);
    return out;
  }
  const lic = recipe?.license;
  if (!lic || typeof lic !== 'object') {
    out.reasons.push(`${id}: no license block in the recipe (unknown licence fails closed)`);
    return out;
  }
  const comps = [];
  comps.push({ license: lic.spdx, from: 'license.spdx', attribution: nonEmpty(lic.attribution) ? lic.attribution.trim() : null, url: recipe?.source?.origin ?? null });
  if (lic.third_party !== undefined && !Array.isArray(lic.third_party)) out.reasons.push(`${id}: license.third_party is not a list`);
  for (const [i, tp] of (Array.isArray(lic.third_party) ? lic.third_party : []).entries()) {
    comps.push({ license: tp?.license, from: `license.third_party[${i}]${tp?.id ? ` (${tp.id})` : ''}`, attribution: nonEmpty(tp?.attribution) ? tp.attribution.trim() : null, url: tp?.url ?? null, name: tp?.name ?? null });
    if (!nonEmpty(tp?.url)) out.reasons.push(`${id}: license.third_party[${i}] has no url (source identity is required)`);
    if (!nonEmpty(tp?.id) && !nonEmpty(tp?.name)) out.reasons.push(`${id}: license.third_party[${i}] has no id or name`);
    if (typeof tp?.license === 'string' && LICENSES[tp.license]?.class === 'own') out.reasons.push(`${id}: license.third_party[${i}] is ${tp.license}, which is not a third-party licence (third-party components cannot be VYRACTO-Proprietary)`);
  }
  let worst = 'allow';
  let blockedReasons = 0;   // reasons that only say "blocked pending a decision"; every other reason is a problem
  const rank = { allow: 0, blocked: 1, reject: 2 };
  // Only explicit license.third_party entries with a third-party licence class count as a declaration;
  // the recipe's own license.spdx does not (it previously did, which let an undeclared Fab/scan source
  // through whenever the top-level spdx was CC0 / CC-BY / Fab Standard).
  const THIRD_PARTY_CLASSES = ['permissive', 'attribution', 'restricted'];
  const thirdPartyDeclared = comps.slice(1).some((c) => typeof c.license === 'string' && THIRD_PARTY_CLASSES.includes(LICENSES[c.license]?.class));
  for (const c of comps) {
    const known = typeof c.license === 'string' ? LICENSES[c.license] : undefined;
    if (!known) {
      out.reasons.push(`${id}: ${c.from}: unknown licence ${JSON.stringify(c.license ?? null)} (only ${Object.keys(LICENSES).join(', ')} are known; unknown fails closed)`);
      worst = 'reject';
      out.components.push({ ...c, class: 'unknown' });
      continue;
    }
    out.components.push({ ...c, class: known.class });
    if (known.class === 'restricted') out.restricted = true;
    if (known.class === 'attribution') {
      const credit = c.attribution ?? (nonEmpty(lic.attribution) ? lic.attribution.trim() : null);
      if (!credit) {
        out.reasons.push(`${id}: ${c.from}: ${c.license} requires attribution but none is recorded (license.attribution)`);
        worst = 'reject';
      } else if (!out.attribution.includes(credit)) out.attribution.push(credit);
    }
    const d = MATRIX[known.class][target];
    if (d === 'reject') out.reasons.push(`${id}: ${c.from}: ${known.label} may not go into target "${target}"`);
    if (d === 'blocked') blockedReasons++, out.reasons.push(`${id}: ${c.from}: ${known.label} in target "${target}" is blocked pending a decision: ${OPEN_QUESTIONS.Q1}`);
    if (rank[d] > rank[worst]) worst = d;
  }
  const tpWhy = usesThirdPartySources(recipe);
  if (tpWhy.length && !thirdPartyDeclared) {
    out.reasons.push(`${id}: built from third-party sources (${tpWhy.join(', ')}) but declares no third-party licence in license.third_party: incomplete metadata fails closed`);
    worst = 'reject';
  }
  if (recipe?.source?.redistributable === false && target === 'public' && rank[worst] < rank.reject) {
    out.reasons.push(`${id}: source.redistributable is false: not allowed in target "public"`);
    worst = 'reject';
  }
  // Any recorded problem fails closed as 'reject' (not merely 'blocked'), so incomplete metadata on a
  // Fab component stays rejected even if the Q1 decision later unblocks Fab Standard for game.
  if (out.reasons.length > blockedReasons) worst = 'reject';
  out.decision = worst;
  out.allowed = worst === 'allow';
  return out;
}

/** ATTRIBUTION.md text for the packaged assets (CC-BY credits + Fab notices). */
export function attributionText(decisions, { title = 'Third-party asset attribution' } = {}) {
  const lines = [`# ${title}`, '', `Policy: ${LICENSE_POLICY_ID}. Generated; do not edit by hand.`, ''];
  const credited = decisions.filter((d) => d.attribution.length);
  if (credited.length) {
    lines.push('## Credits (CC BY)', '');
    for (const d of credited) for (const a of d.attribution) lines.push(`- \`${d.id}\`: ${a}`);
    lines.push('');
  }
  const restricted = decisions.filter((d) => d.restricted);
  if (restricted.length) {
    lines.push('## Fab Standard License content (internal only, not redistributable)', '');
    for (const d of restricted) {
      const urls = d.components.filter((c) => c.class === 'restricted').map((c) => c.url).filter(Boolean);
      lines.push(`- \`${d.id}\`: ${[...new Set(urls)].join(', ') || 'Fab listing'}`);
    }
    lines.push('');
  }
  if (!credited.length && !restricted.length) lines.push('No third-party content requiring attribution.', '');
  return lines.join('\n');
}

export class LicenseGateError extends Error {}

/** Throwing variant for packagers. */
export function licenseGate(recipe, target) {
  const d = evaluateLicense(recipe, target);
  if (!d.allowed) throw new LicenseGateError(`${d.id}: licence policy ${d.decision} for target "${target}": ${d.reasons.join('; ')}. Not packaged`);
  return d;
}
