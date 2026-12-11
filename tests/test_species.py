"""Species definitions, variation engine, recipe resolution (no Blender needed).

    python -m unittest discover -s tests -v
"""
import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from factory.vegetation import species as vs, variation  # noqa: E402


class SpeciesDefinitions(unittest.TestCase):
    def test_all_species_valid(self):
        ids = vs.list_species()
        self.assertGreaterEqual(len(ids), 7)
        for sid in ids:
            with self.subTest(sid):
                self.assertEqual(vs.validate_species(vs.load_json(vs.species_path(sid))), [])

    def test_district_tags(self):
        ids = vs.expand_batch(vs.load_json(ROOT / "vegetation" / "batches" / "northeast.json"))
        self.assertEqual(len({vs.parse_asset_id(a)[0] for a in ids}), 6)
        for a in ids:
            r = vs.resolve(*vs.parse_asset_id(a))
            self.assertIn("temperate_northeast", r["tags"]["biome"].split("+"))
            self.assertEqual(r["vegetation"]["lod_profile"]["name"], "tree_street")
        jac = vs.resolve("jacaranda_mimosifolia", 1)
        self.assertEqual(jac["tags"]["biome"], "coastal_subtropical")

    def test_demo_batch_covers_brief(self):
        ids = vs.expand_batch(vs.load_json(ROOT / "vegetation" / "batches" / "demo.json"))
        cats = [vs.resolve(*vs.parse_asset_id(a))["vegetation"]["category"] for a in ids]
        self.assertEqual(cats.count("shrub"), 3)
        self.assertEqual(cats.count("flower"), 2)
        self.assertEqual(cats.count("ornamental_grass"), 2)
        self.assertIn("palm", cats)
        self.assertIn("mediterranean_tree", cats)
        self.assertTrue(any(a.split(".")[2] == "jacaranda_mimosifolia" for a in ids))

    def test_invalid_definitions_are_reported(self):
        good = vs.load_json(vs.species_path("festuca_glauca"))
        bad = copy.deepcopy(good)
        del bad["license"]
        self.assertTrue(any("license" in p for p in vs.validate_species(bad)))
        bad = copy.deepcopy(good)
        bad["variation"]["sparkle"] = {"dist": "uniform", "min": 0, "max": 1}
        self.assertTrue(any("unknown knob" in p for p in vs.validate_species(bad)))
        bad = copy.deepcopy(good)
        bad["strategy"] = {"type": "source", "source_id": "nope"}
        self.assertTrue(any("not in sources/registry.json" in p for p in vs.validate_species(bad)))
        bad = copy.deepcopy(good)
        bad["lod_profile"] = "missing"
        self.assertTrue(any("lod_profile" in p for p in vs.validate_species(bad)))


class Variation(unittest.TestCase):
    def test_resolution_is_deterministic(self):
        a = vs.resolve("pittosporum_tobira", 2)
        b = vs.resolve("pittosporum_tobira", 2)
        self.assertEqual(json.dumps(a, sort_keys=True), json.dumps(b, sort_keys=True))

    def test_variants_differ(self):
        a, b = vs.resolve("pittosporum_tobira", 1), vs.resolve("pittosporum_tobira", 2)
        self.assertNotEqual(a["seed"], b["seed"])
        self.assertNotEqual(a["vegetation"]["variation"], b["vegetation"]["variation"])

    def test_overrides_do_not_shift_other_knobs(self):
        spec = vs.load_species("pittosporum_tobira")
        free = variation.sample(spec, 123)
        fixed = variation.sample(spec, 123, {"height_m": 2.4})
        self.assertEqual(fixed["height_m"], 2.4)
        for k in free:
            if k != "height_m":
                self.assertEqual(free[k], fixed[k], k)

    def test_variation_stays_in_species_range(self):
        for sid in vs.list_species():
            spec = vs.load_species(sid)
            for seed in range(200):
                k = variation.sample(spec, seed)
                for dim in ("height_m", "crown_width_m"):
                    if dim in k:
                        lo, hi = spec["dimensions"][dim]
                        self.assertTrue(lo <= k[dim] <= hi, f"{sid} seed {seed} {dim}={k[dim]}")

    def test_asset_ids(self):
        spec = vs.load_species("olea_europaea")
        aid = vs.asset_id(spec, 1)
        self.assertEqual(aid, "veg.tree.olea_europaea.v01")
        self.assertEqual(vs.parse_asset_id(aid), ("olea_europaea", 1))
        with self.assertRaises(vs.SpeciesError):
            vs.parse_asset_id("prop.tree")


if __name__ == "__main__":
    unittest.main()
