"""Build-time provenance check: a recipe that pulls in third-party sources must say so.

Mirrors the "incomplete metadata" rule of tools/lib/license-policy.mjs (the packaging gate) so a
recipe with missing licence data fails at build time already, before any GLB exists:
  - generator fab_import, params.source_dir, or any texture_params.<set>.scan  -> third-party source;
  - such a recipe must list at least one license.third_party entry with a third-party licence
    (CC0 / CC-BY / Fab Standard) and a url. The recipe's own license.spdx is not a declaration of its
    sources, whatever its value (same rule as the packaging gate);
  - every CC-BY component needs attribution text (recipe license.attribution or the entry's own).
Distribution decisions (which licence may go where) stay in the packager; docs/LICENSE-POLICY.md.
"""
from __future__ import annotations

THIRD_PARTY_SPDX = {"CC0-1.0", "CC-BY-4.0", "CC-BY-3.0", "LicenseRef-Fab-Standard"}
KNOWN_SPDX = THIRD_PARTY_SPDX | {"LicenseRef-VYRACTO-Proprietary"}
ATTRIBUTION_SPDX = {"CC-BY-4.0", "CC-BY-3.0"}


class ProvenanceError(SystemExit):
    def __str__(self) -> str:
        return str(self.code)


def third_party_uses(recipe: dict) -> list[str]:
    why = []
    if recipe.get("generator") == "fab_import":
        why.append("generator fab_import")
    if "source_dir" in (recipe.get("params") or {}):
        why.append("params.source_dir")
    for k, v in (recipe.get("texture_params") or {}).items():
        if isinstance(v, dict) and "scan" in v:
            why.append(f"texture_params.{k}.scan")
    return why


def problems(recipe: dict) -> list[str]:
    rid = recipe.get("id", "?")
    lic = recipe.get("license")
    if not isinstance(lic, dict):
        return [f"{rid}: no license block"]
    out = []
    spdx = lic.get("spdx")
    if spdx not in KNOWN_SPDX:
        out.append(f"{rid}: license.spdx {spdx!r} is not a known licence ({', '.join(sorted(KNOWN_SPDX))})")
    tps = lic.get("third_party") or []
    if not isinstance(tps, list):
        return out + [f"{rid}: license.third_party must be a list"]
    for i, tp in enumerate(tps):
        if not isinstance(tp, dict) or tp.get("license") not in THIRD_PARTY_SPDX:
            out.append(f"{rid}: license.third_party[{i}] has unknown licence {tp.get('license') if isinstance(tp, dict) else tp!r}")
            continue
        if not tp.get("url"):
            out.append(f"{rid}: license.third_party[{i}] has no url (source identity)")
        if tp["license"] in ATTRIBUTION_SPDX and not (tp.get("attribution") or lic.get("attribution")):
            out.append(f"{rid}: license.third_party[{i}] is {tp['license']} but no attribution is recorded")
    if spdx in ATTRIBUTION_SPDX and not (lic.get("attribution") or "").strip():
        out.append(f"{rid}: {spdx} requires license.attribution")
    uses = third_party_uses(recipe)
    if uses and not tps:
        out.append(f"{rid}: uses third-party sources ({', '.join(uses)}) but license.third_party is empty")
    return out


def check(recipe: dict) -> None:
    p = problems(recipe)
    if p:
        raise ProvenanceError("licence/provenance metadata incomplete, build refused:\n  " + "\n  ".join(p)
                              + "\n  (docs/LICENSE-POLICY.md; record the source listing, licence and attribution in the recipe)")
