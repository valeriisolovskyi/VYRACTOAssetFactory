"""Build-time provenance check (factory/provenance.py). Run: python -m unittest tests.test_provenance -v

The JavaScript packaging gate (tools/lib/license-policy.mjs) is authoritative. Besides unit cases,
TestParityWithJavaScriptGate runs every fixture through that module with Node and checks, for all
three package targets, that Python and JavaScript agree:
  provenance.problems(r) == []  <=>  evaluateLicense(r, 'internal').decision == 'allow'
  provenance.problems(r) != []  =>   evaluateLicense(r, t).decision == 'reject' for every target t
(internal allows every known, complete licence, so it is the target where only metadata decides.)
"""
from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
import unittest
from pathlib import Path

from factory import provenance

ROOT = Path(__file__).resolve().parent.parent
TARGETS = ("internal", "game", "public")

FAB = {"id": "1", "name": "Red Brick Wall", "url": "https://www.fab.com/listings/1", "license": "LicenseRef-Fab-Standard"}
CC0 = {"id": "c", "name": "CC0 thing", "url": "https://example.org/c", "license": "CC0-1.0"}
CCBY = {"id": "b", "name": "Palm", "url": "https://www.fab.com/listings/b", "license": "CC-BY-4.0", "attribution": '"Palm" by A, CC BY 4.0'}
OWN = {"id": "bld.x", "generator": "midrise", "source": {"type": "procedural", "origin": "test"},
       "license": {"spdx": "LicenseRef-VYRACTO-Proprietary", "attribution": None, "third_party": []}}

# Every third-party source signal of usesThirdPartySources() in license-policy.mjs, one at a time.
SIGNALS = {
    "generator fab_import": {"generator": "fab_import"},
    "params.source_dir": {"params": {"source_dir": "fab/x"}},
    "params.source_dir null": {"params": {"source_dir": None}},
    "texture_params.*.scan": {"texture_params": {"brick": {"scan": "red_brick"}}},
    "params.texture_params.*.scan": {"params": {"texture_params": {"brick": {"scan": "red_brick"}}}},
    "source.type fab": {"source": {"type": "fab", "origin": "x"}},
    "source.type FAB (case)": {"source": {"type": "FAB", "origin": "x"}},
    "source.type procedural+scan": {"source": {"type": "procedural+scan", "origin": "x"}},
    "source.type third_party": {"source": {"type": "third_party", "origin": "x"}},
    "source.type Megascans": {"source": {"type": "Megascans", "origin": "x"}},
    "source.type sketchfab": {"source": {"type": "sketchfab", "origin": "x"}},
    "source.redistributable false": {"source": {"type": "procedural", "origin": "x", "redistributable": False}},
}
MALFORMED_THIRD_PARTY = [None, "LicenseRef-Fab-Standard", {}, FAB, True, False, 0, 3.5]


def recipe(signal: dict | None = None, **lic) -> dict:
    r = copy.deepcopy(OWN)
    r["license"] = {"spdx": "LicenseRef-VYRACTO-Proprietary", "attribution": None}
    r["license"].update(lic)
    if signal:
        sig = copy.deepcopy(signal)
        if "source" in sig:
            r["source"] = sig.pop("source")
        r.update(sig)
    return r


def fixtures() -> dict[str, dict]:
    """Named fixtures shared by the unit tests and the parity test."""
    f: dict[str, dict] = {
        "own procedural, third_party []": recipe(third_party=[]),
        "own procedural, third_party absent": recipe(),
        "own procedural with a CC0 component": recipe(third_party=[CC0]),
        "no license block": {**OWN, "license": None},
        "license is a string": {**OWN, "license": "CC0-1.0"},
    }
    for spdx in (None, "", "CC-BY-SA-4.0", "proprietary", 5, "cc0"):
        f[f"unknown spdx {spdx!r}"] = recipe(spdx=spdx, third_party=[])
    f["top-level CC-BY without attribution"] = recipe(spdx="CC-BY-4.0", third_party=[])
    f["top-level CC-BY with blank attribution"] = recipe(spdx="CC-BY-4.0", attribution="  ", third_party=[])
    for name, sig in SIGNALS.items():
        f[f"{name}: third_party absent"] = recipe(sig)
        f[f"{name}: third_party []"] = recipe(sig, third_party=[])
        for spdx, extra in (("CC0-1.0", {}), ("CC-BY-4.0", {"attribution": "x"}), ("LicenseRef-Fab-Standard", {})):
            f[f"{name}: top-level {spdx} only"] = recipe(sig, spdx=spdx, third_party=[], **extra)
        f[f"{name}: Fab declared"] = recipe(sig, third_party=[FAB])
        f[f"{name}: Fab declared, top-level Fab"] = recipe(sig, spdx="LicenseRef-Fab-Standard", third_party=[FAB])
        f[f"{name}: CC0 declared"] = recipe(sig, spdx="CC0-1.0", third_party=[CC0])
        f[f"{name}: CC-BY declared with own attribution"] = recipe(sig, third_party=[CCBY])
        f[f"{name}: CC-BY declared, recipe attribution"] = recipe(sig, spdx="CC-BY-4.0", attribution="Palm by A", third_party=[{**CCBY, "attribution": None}])
        f[f"{name}: CC-BY declared without attribution"] = recipe(sig, third_party=[{**CCBY, "attribution": ""}])
        f[f"{name}: own-licence entry"] = recipe(sig, third_party=[{**FAB, "license": "LicenseRef-VYRACTO-Proprietary"}])
        f[f"{name}: mixed CC0 + CC-BY + Fab"] = recipe(sig, third_party=[CC0, CCBY, FAB])
    for i, bad in enumerate(MALFORMED_THIRD_PARTY):
        f[f"malformed third_party #{i} {bad!r}"[:80]] = recipe(SIGNALS["generator fab_import"], third_party=bad)
        f[f"malformed third_party #{i} on own procedural"] = recipe(third_party=bad)
    for name, entry in {
        "entry licence missing": {**FAB, "license": None},
        "entry licence unknown": {**FAB, "license": "LicenseRef-UE-Only"},
        "entry licence number": {**FAB, "license": 42},
        "entry licence own": {**FAB, "license": "LicenseRef-VYRACTO-Proprietary"},
        "entry url missing": {k: v for k, v in FAB.items() if k != "url"},
        "entry url blank": {**FAB, "url": "  "},
        "entry url not a string": {**FAB, "url": 7},
        "entry id and name missing": {"url": FAB["url"], "license": FAB["license"]},
        "entry id and name blank": {**FAB, "id": "", "name": " "},
        "entry name only": {"name": "x", "url": FAB["url"], "license": FAB["license"]},
        "entry is null": None,
        "entry is a string": "LicenseRef-Fab-Standard",
        "entry is a list": [FAB],
    }.items():
        f[name] = recipe(SIGNALS["generator fab_import"], third_party=[entry])
        f[f"{name}, next to a valid Fab entry"] = recipe(SIGNALS["generator fab_import"], third_party=[FAB, entry])
    f["mixed components, one CC-BY uncredited"] = recipe(SIGNALS["source.type fab"], third_party=[CC0, FAB, {**CCBY, "attribution": None}])
    return f


def has(problems: list[str], text: str) -> bool:
    return any(text in p for p in problems)


class TestProvenance(unittest.TestCase):
    def test_procedural_ok(self):
        for name in ("own procedural, third_party []", "own procedural, third_party absent", "own procedural with a CC0 component"):
            self.assertEqual(provenance.problems(fixtures()[name]), [], name)

    def test_each_signal_detected_independently(self):
        for name, sig in SIGNALS.items():
            uses = provenance.third_party_uses(recipe(sig))
            self.assertEqual(len(uses), 1, (name, uses))
        self.assertEqual(provenance.third_party_uses(OWN), [])
        # look-alikes that are not signals in the JS gate either
        for sig in ({"generator": "fab_importer"}, {"source": {"type": "procedural", "redistributable": None}},
                    {"source": {"type": "procedural", "redistributable": 0}}, {"texture_params": {"brick": {"tile_to_m": 1}}},
                    {"texture_params": {"brick": ["scan"]}}, {"params": {"sourcedir": "x"}}, {"source": "fab"}):
            self.assertEqual(provenance.third_party_uses(recipe(sig)), [], sig)

    def test_signal_without_declaration_refused(self):
        for name, sig in SIGNALS.items():
            for r in (recipe(sig), recipe(sig, third_party=[])):
                self.assertTrue(has(provenance.problems(r), "declares no third-party licence"), name)
                with self.assertRaises(provenance.ProvenanceError):
                    provenance.check(r)

    def test_top_level_spdx_is_not_a_third_party_declaration(self):
        for name, sig in SIGNALS.items():
            for spdx, extra in (("CC0-1.0", {}), ("CC-BY-4.0", {"attribution": "x"}), ("LicenseRef-Fab-Standard", {})):
                for tp in ([], None):
                    r = recipe(sig, spdx=spdx, **extra, **({"third_party": tp} if tp is not None else {}))
                    self.assertTrue(has(provenance.problems(r), "declares no third-party licence"), (name, spdx, tp))

    def test_malformed_third_party_is_not_empty(self):
        for bad in MALFORMED_THIRD_PARTY:
            for r in (recipe(third_party=bad), recipe(SIGNALS["generator fab_import"], third_party=bad)):
                self.assertTrue(has(provenance.problems(r), "license.third_party must be a list"), bad)

    def test_invalid_entries(self):
        f = fixtures()
        self.assertTrue(has(provenance.problems(f["entry licence missing"]), "unknown licence"))
        self.assertTrue(has(provenance.problems(f["entry licence unknown"]), "unknown licence"))
        self.assertTrue(has(provenance.problems(f["entry licence number"]), "unknown licence"))
        self.assertTrue(has(provenance.problems(f["entry licence own"]), "not a third-party licence"))
        for name in ("entry url missing", "entry url blank", "entry url not a string"):
            self.assertTrue(has(provenance.problems(f[name]), "has no url"), name)
        for name in ("entry id and name missing", "entry id and name blank"):
            self.assertTrue(has(provenance.problems(f[name]), "has no id or name"), name)
        self.assertEqual(provenance.problems(f["entry name only"]), [])
        for name in ("entry is null", "entry is a string", "entry is a list"):
            self.assertTrue(has(provenance.problems(f[name]), "must be an object"), name)
        # an invalid entry next to a valid one still fails
        for name in [n for n in f if n.endswith(", next to a valid Fab entry") and not n.startswith("entry name only")]:
            self.assertNotEqual(provenance.problems(f[name]), [], name)

    def test_cc_by_attribution(self):
        f = fixtures()
        self.assertTrue(has(provenance.problems(f["top-level CC-BY without attribution"]), "requires license.attribution"))
        self.assertTrue(has(provenance.problems(f["top-level CC-BY with blank attribution"]), "requires license.attribution"))
        self.assertTrue(has(provenance.problems(f["generator fab_import: CC-BY declared without attribution"]), "no attribution is recorded"))
        self.assertTrue(has(provenance.problems(f["mixed components, one CC-BY uncredited"]), "no attribution is recorded"))
        self.assertEqual(provenance.problems(f["generator fab_import: CC-BY declared with own attribution"]), [])
        self.assertEqual(provenance.problems(f["generator fab_import: CC-BY declared, recipe attribution"]), [])

    def test_valid_declarations(self):
        for name in SIGNALS:
            for kind in ("Fab declared", "Fab declared, top-level Fab", "CC0 declared", "CC-BY declared with own attribution", "mixed CC0 + CC-BY + Fab"):
                self.assertEqual(provenance.problems(fixtures()[f"{name}: {kind}"]), [], (name, kind))

    def test_unknown_spdx_and_missing_licence(self):
        f = fixtures()
        for name in [n for n in f if n.startswith("unknown spdx")] + ["no license block", "license is a string"]:
            self.assertNotEqual(provenance.problems(f[name]), [], name)

    def test_every_recipe_in_repo_passes(self):
        bad = []
        for p in sorted((ROOT / "assets").glob("*/asset.json")):
            r = json.loads(p.read_text(encoding="utf-8"))
            bad += provenance.problems(r)
        self.assertEqual(bad, [])


NODE = shutil.which("node")
JS_EVAL = r"""
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.argv[1]).href);
const input = JSON.parse(readFileSync(0, 'utf8'));
const out = {
  licences: Object.fromEntries(Object.entries(mod.LICENSES).map(([k, v]) => [k, v.class])),
  decisions: {},
};
for (const [name, r] of Object.entries(input)) out.decisions[name] = Object.fromEntries(['internal', 'game', 'public'].map((t) => [t, mod.evaluateLicense(r, t).decision]));
process.stdout.write(JSON.stringify(out));
"""


def js_decisions(recipes: dict[str, dict]) -> dict:
    proc = subprocess.run([NODE, "--input-type=module", "-e", JS_EVAL, str(ROOT / "tools" / "lib" / "license-policy.mjs")],
                          input=json.dumps(recipes), capture_output=True, text=True, check=True)
    return json.loads(proc.stdout)


@unittest.skipIf(NODE is None and not os.environ.get("CI"), "node not installed (required in CI)")
class TestParityWithJavaScriptGate(unittest.TestCase):
    def test_licence_tables_match(self):
        self.assertEqual(js_decisions({})["licences"], provenance.KNOWN_LICENCES)

    def assert_parity(self, recipes: dict[str, dict]):
        js = js_decisions(recipes)["decisions"]
        mismatches = []
        for name, r in recipes.items():
            py = provenance.problems(r)
            d = js[name]
            if (py == []) != (d["internal"] == "allow"):
                mismatches.append(f"{name}: python {py or 'ok'} vs js internal {d['internal']}")
            if py and any(d[t] != "reject" for t in TARGETS):
                mismatches.append(f"{name}: python refuses but js says {d}")
        self.assertEqual(mismatches, [])
        return js

    def test_fixtures_agree_for_all_targets(self):
        js = self.assert_parity(fixtures())
        # the distribution matrix itself is the packager's and is unchanged: Fab internal/game/public
        for name in SIGNALS:
            self.assertEqual(js[f"{name}: Fab declared"], {"internal": "allow", "game": "blocked", "public": "reject"}, name)
            self.assertEqual(js[f"{name}: mixed CC0 + CC-BY + Fab"], {"internal": "allow", "game": "blocked", "public": "reject"}, name)
        self.assertEqual(js["own procedural, third_party []"], {"internal": "allow", "game": "allow", "public": "allow"})

    def test_repository_recipes_agree(self):
        recipes = {p.parent.name: {**json.loads(p.read_text(encoding="utf-8")), "id": p.parent.name}
                   for p in sorted((ROOT / "assets").glob("*/asset.json"))}
        js = self.assert_parity(recipes)
        self.assertTrue(all(d["internal"] == "allow" for d in js.values()))


if __name__ == "__main__":
    unittest.main()
