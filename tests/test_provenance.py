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
        self.assertEqual(provenance.problems(r), [])

    def test_every_recipe_in_repo_passes(self):
        bad = []
        for p in sorted((ROOT / "assets").glob("*/asset.json")):
            r = json.loads(p.read_text(encoding="utf-8"))
            bad += provenance.problems(r)
        self.assertEqual(bad, [])


if __name__ == "__main__":
    unittest.main()
