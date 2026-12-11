"""Build-time provenance check: a recipe that pulls in third-party sources must say so.

Mirrors the metadata rules of tools/lib/license-policy.mjs (the packaging gate, which stays
authoritative) so a recipe with missing or malformed licence data fails at build time already,
before any GLB exists. Distribution decisions (which licence may go into which package target:
internal / game / public) stay in the packager; see docs/LICENSE-POLICY.md.

Rules (each one is the same as in evaluateLicense()):
  - the recipe needs a license object, and license.spdx must be a known licence (KNOWN_LICENCES);
  - license.third_party, when present, must be a list (null, strings, objects, numbers, booleans
    are malformed, never "empty");
  - every license.third_party entry must be an object with a known third-party licence (CC0, CC-BY
    or Fab Standard; never LicenseRef-VYRACTO-Proprietary), a non-empty url and a non-empty id or
    name;
  - every CC-BY component (the recipe's own spdx or an entry) needs attribution text: the entry's
    own `attribution` or the recipe's license.attribution;
  - a recipe built from third-party sources (THIRD_PARTY_SIGNALS) must declare at least one
    license.third_party entry with a third-party licence. The recipe's own license.spdx is never such
    a declaration, whatever its value.
Python truthiness is not used for any of these checks: types are tested explicitly.
"""
from __future__ import annotations

import re

# Same table as LICENSES in tools/lib/license-policy.mjs (tests/test_provenance.py checks parity).
KNOWN_LICENCES = {
    "LicenseRef-VYRACTO-Proprietary": "own",
    "CC0-1.0": "permissive",
    "CC-BY-4.0": "attribution",
    "CC-BY-3.0": "attribution",
    "LicenseRef-Fab-Standard": "restricted",
}
THIRD_PARTY_CLASSES = {"permissive", "attribution", "restricted"}
KNOWN_SPDX = set(KNOWN_LICENCES)
THIRD_PARTY_SPDX = {k for k, c in KNOWN_LICENCES.items() if c in THIRD_PARTY_CLASSES}
ATTRIBUTION_SPDX = {k for k, c in KNOWN_LICENCES.items() if c == "attribution"}
# Same pattern as usesThirdPartySources() in license-policy.mjs (case-insensitive substring).
SOURCE_TYPE_PATTERN = re.compile(r"fab|scan|third|megascans|sketchfab", re.IGNORECASE)


class ProvenanceError(SystemExit):
    def __str__(self) -> str:
        return str(self.code)


def _non_empty(value) -> bool:
    return isinstance(value, str) and value.strip() != ""


def _js_string(value) -> str:
    """String(value ?? '') as the JS gate computes it for source.type."""
    if value is None:
        return ""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, dict):
        return "[object Object]"
    if isinstance(value, list):
        return ",".join("" if v is None else _js_string(v) for v in value)
    return str(value)


def third_party_uses(recipe: dict) -> list[str]:
    """Third-party source signals, identical to usesThirdPartySources() in license-policy.mjs."""
    why: list[str] = []
    if not isinstance(recipe, dict):
        return why
    params = recipe.get("params") if isinstance(recipe.get("params"), dict) else {}
    source = recipe.get("source") if isinstance(recipe.get("source"), dict) else {}
    if recipe.get("generator") == "fab_import":
        why.append("generator fab_import")
    if source.get("redistributable") is False:
        why.append("source.redistributable false")
    stype = _js_string(source.get("type"))
    if SOURCE_TYPE_PATTERN.search(stype):
        why.append(f"source.type {stype}")
    # recipe.texture_params ?? recipe.params.texture_params
    tp = recipe.get("texture_params")
    if tp is None:
        tp = params.get("texture_params")
    # Object.entries(): an object's keys, or a list's indices
    items = tp.items() if isinstance(tp, dict) else enumerate(tp) if isinstance(tp, list) else ()
    for k, v in items:
        if isinstance(v, dict) and "scan" in v:
            why.append(f"texture_params.{k}.scan")
    # JS: params.source_dir !== undefined, so a null source_dir counts too
    if "source_dir" in params:
        why.append("params.source_dir")
    return why


def problems(recipe: dict) -> list[str]:
    """Every metadata problem of the recipe; [] means build allowed (= JS decision 'allow' for internal)."""
    rid = recipe.get("id", "?") if isinstance(recipe, dict) else "?"
    lic = recipe.get("license") if isinstance(recipe, dict) else None
    if not isinstance(lic, dict):
        return [f"{rid}: no license block (unknown licence fails closed)"]
    out: list[str] = []
    spdx = lic.get("spdx")
    if not isinstance(spdx, str) or spdx not in KNOWN_SPDX:
        out.append(f"{rid}: license.spdx {spdx!r} is not a known licence ({', '.join(sorted(KNOWN_SPDX))})")
    elif spdx in ATTRIBUTION_SPDX and not _non_empty(lic.get("attribution")):
        out.append(f"{rid}: {spdx} requires license.attribution")

    declared = False
    if "third_party" in lic:
        tps = lic["third_party"]
        if not isinstance(tps, list):
            out.append(f"{rid}: license.third_party must be a list, got {type(tps).__name__} {tps!r}")
            tps = []
    else:
        tps = []
    for i, tp in enumerate(tps):
        if not isinstance(tp, dict):
            out.append(f"{rid}: license.third_party[{i}] must be an object, got {tp!r}")
            continue
        tlic = tp.get("license")
        if not isinstance(tlic, str) or tlic not in KNOWN_SPDX:
            out.append(f"{rid}: license.third_party[{i}] has unknown licence {tlic!r}")
        elif tlic not in THIRD_PARTY_SPDX:
            out.append(f"{rid}: license.third_party[{i}] is {tlic}, which is not a third-party licence")
        else:
            declared = True
            if tlic in ATTRIBUTION_SPDX and not (_non_empty(tp.get("attribution")) or _non_empty(lic.get("attribution"))):
                out.append(f"{rid}: license.third_party[{i}] is {tlic} but no attribution is recorded")
        if not _non_empty(tp.get("url")):
            out.append(f"{rid}: license.third_party[{i}] has no url (source identity)")
        if not (_non_empty(tp.get("id")) or _non_empty(tp.get("name"))):
            out.append(f"{rid}: license.third_party[{i}] has no id or name")

    uses = third_party_uses(recipe)
    if uses and not declared:
        out.append(f"{rid}: uses third-party sources ({', '.join(uses)}) but license.third_party declares no "
                   "third-party licence (the recipe's own license.spdx is not a declaration)")
    return out


def check(recipe: dict) -> None:
    p = problems(recipe)
    if p:
        raise ProvenanceError("licence/provenance metadata incomplete, build refused:\n  " + "\n  ".join(p)
                              + "\n  (docs/LICENSE-POLICY.md; record the source listing, licence and attribution in the recipe)")
