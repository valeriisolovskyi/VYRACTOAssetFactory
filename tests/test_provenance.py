"""Build-time provenance check (factory/provenance.py). Run: python -m unittest tests.test_provenance -v"""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from factory import provenance

ROOT = Path(__file__).resolve().parent.parent
FAB = {"id": "1", "name": "Red Brick Wall", "url": "https://www.fab.com/listings/1", "license": "LicenseRef-Fab-Standard"}
OWN = {"id": "bld.x", "generator": "midrise", "license": {"spdx": "LicenseRef-VYRACTO-Proprietary", "attribution": None, "third_party": []}}


class TestProvenance(unittest.TestCase):
    def test_procedural_ok(self):
        self.assertEqual(provenance.problems(OWN), [])

    def test_scan_without_third_party_refused(self):
        r = {**OWN, "texture_params": {"brick": {"scan": "red_brick"}}}
        self.assertTrue(any("license.third_party is empty" in p for p in provenance.problems(r)))
        with self.assertRaises(provenance.ProvenanceError):
            provenance.check(r)

    def test_scan_with_fab_entry_ok(self):
        r = {**OWN, "texture_params": {"brick": {"scan": "red_brick"}}, "license": {**OWN["license"], "third_party": [FAB]}}
        self.assertEqual(provenance.problems(r), [])

    def test_fab_import_needs_url_and_known_licence(self):
        r = {"id": "veg.x", "generator": "fab_import", "params": {"source_dir": "x"},
             "license": {"spdx": "LicenseRef-Fab-Standard", "third_party": [{**FAB, "url": ""}]}}
        self.assertTrue(any("no url" in p for p in provenance.problems(r)))
        r["license"]["third_party"] = [{**FAB, "license": "Fab-ish"}]
        self.assertTrue(any("unknown licence" in p for p in provenance.problems(r)))

    def test_unknown_spdx(self):
        for spdx in (None, "", "CC-BY-SA-4.0", "proprietary"):
            self.assertTrue(provenance.problems({**OWN, "license": {"spdx": spdx, "third_party": []}}), spdx)
        self.assertTrue(provenance.problems({**OWN, "license": None}))

    def test_cc_by_needs_attribution(self):
        r = {"id": "veg.p", "generator": "fab_import", "license": {"spdx": "CC-BY-4.0", "attribution": "", "third_party": []}}
        self.assertTrue(any("requires license.attribution" in p for p in provenance.problems(r)))
        r["license"]["attribution"] = '"Palm" by X, CC-BY 4.0'
        # PR #16 audit: a credited top-level CC-BY spdx is not a declaration of the source
        self.assertTrue(any("license.third_party is empty" in p for p in provenance.problems(r)))
        r["license"]["third_party"] = [{"id": "p", "url": "https://www.fab.com/listings/p", "license": "CC-BY-4.0"}]
        self.assertEqual(provenance.problems(r), [])

    def test_top_level_spdx_is_not_a_third_party_declaration(self):
        # Same rule as tools/lib/license-policy.mjs: only license.third_party entries declare sources.
        for spdx, extra in (("CC0-1.0", {}), ("CC-BY-4.0", {"attribution": "x"}), ("LicenseRef-Fab-Standard", {})):
            for use in ({"generator": "fab_import"}, {"params": {"source_dir": "x"}}, {"texture_params": {"brick": {"scan": "red_brick"}}}):
                for tp in ([], None):
                    lic = {"spdx": spdx, **extra, **({"third_party": tp} if tp is not None else {})}
                    r = {"id": "x", **use, "license": lic}
                    self.assertTrue(any("license.third_party is empty" in p for p in provenance.problems(r)), (spdx, use, tp))

    def test_third_party_entry_cannot_be_own_licence(self):
        r = {**OWN, "generator": "fab_import", "license": {**OWN["license"], "third_party": [{**FAB, "license": "LicenseRef-VYRACTO-Proprietary"}]}}
        self.assertTrue(any("unknown licence" in p for p in provenance.problems(r)))

    def test_every_recipe_in_repo_passes(self):
        bad = []
        for p in sorted((ROOT / "assets").glob("*/asset.json")):
            r = json.loads(p.read_text(encoding="utf-8"))
            bad += provenance.problems(r)
        self.assertEqual(bad, [])


if __name__ == "__main__":
    unittest.main()
