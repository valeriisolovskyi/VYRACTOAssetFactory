"""Vegetation quality spike: extra species directories (VYR_SPECIES_DIRS) and the spike species."""
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from factory.vegetation import species as vs  # noqa: E402

SPIKE = "spikes/vegetation-quality/species"


class SpikeSpeciesDirs(unittest.TestCase):
    def setUp(self):
        self._old = os.environ.get("VYR_SPECIES_DIRS")

    def tearDown(self):
        if self._old is None:
            os.environ.pop("VYR_SPECIES_DIRS", None)
        else:
            os.environ["VYR_SPECIES_DIRS"] = self._old

    def test_spike_species_hidden_by_default(self):
        os.environ.pop("VYR_SPECIES_DIRS", None)
        self.assertNotIn("spike_hero_plane", vs.list_species())
        with self.assertRaises(vs.SpeciesError):
            vs.load_species("spike_hero_plane")

    def test_spike_species_load_and_validate(self):
        os.environ["VYR_SPECIES_DIRS"] = SPIKE
        for sid in ("spike_hero_plane", "spike_jacaranda"):
            self.assertIn(sid, vs.list_species())
            spec = vs.load_species(sid)
            self.assertEqual(spec["budget_class"], "veg_tree_hero")
            self.assertEqual(vs.validate_species(spec), [])


if __name__ == "__main__":
    unittest.main()
