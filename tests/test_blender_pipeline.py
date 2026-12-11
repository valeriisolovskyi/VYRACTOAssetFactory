"""Blender-stage integration tests (need the bpy module): procedural build, normalisation, LOD
consistency, export reproducibility, and the source / hybrid strategy on a registered mesh.

    python -m unittest tests.test_blender_pipeline -v
"""
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

try:
    import bpy  # noqa: F401
except ImportError:  # pragma: no cover
    bpy = None


@unittest.skipIf(bpy is None, "bpy not installed")
class ProceduralBuild(unittest.TestCase):
    AID = "veg.grass.festuca_glauca.v01"

    @classmethod
    def setUpClass(cls):
        from factory.vegetation import build
        cls.tmp = Path(tempfile.mkdtemp())
        cls.rec = build.build_asset(cls.AID, do_preview=False, out_dir=cls.tmp / "a")
        cls.rec2 = build.build_asset(cls.AID, do_preview=False, out_dir=cls.tmp / "b")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_lods_exported_and_decreasing(self):
        lods = self.rec["lods"]
        self.assertEqual(sorted(lods), [0, 1, 2])
        tris = [lods[i]["triangles"] for i in (0, 1, 2)]
        self.assertTrue(tris[0] > tris[1] > tris[2] > 0, tris)

    def test_normalised_to_variant_height_and_pivot(self):
        d = self.rec["lods"][0]
        self.assertAlmostEqual(d["dimensions_m"]["height_y"], self.rec["variation"]["height_m"], delta=0.01)
        self.assertAlmostEqual(d["bbox_min_gltf"][1], 0.0, delta=1e-3)

    def test_export_is_reproducible(self):
        for l in (0, 1, 2):
            self.assertEqual(self.rec["lods"][l]["sha256"], self.rec2["lods"][l]["sha256"], f"LOD{l}")

    def test_structured_log(self):
        lines = (self.tmp / "a" / "build.log.jsonl").read_text().splitlines()
        self.assertTrue(lines)
        self.assertTrue(all("msg" in json.loads(l) for l in lines))


@unittest.skipIf(bpy is None, "bpy not installed")
class SourceStrategy(unittest.TestCase):
    """Registers a GLB as an external 'licensed' source in a temporary registry and runs the
    source strategy on it: import, cleanup, inspection, slot remap, island-pruning LODs."""

    def test_source_species_builds(self):
        from factory.vegetation import build, species as vs
        tmp = Path(tempfile.mkdtemp())
        try:
            # 1. a source mesh: the procedural festuca LOD0 exported to GLB
            src = build.build_asset("veg.grass.festuca_glauca.v01", do_preview=False, out_dir=tmp / "src")
            glb = ROOT / src["lods"][0]["file"] if not Path(src["lods"][0]["file"]).is_absolute() else Path(src["lods"][0]["file"])
            (tmp / "sources" / "fixture").mkdir(parents=True)
            shutil.copy(glb, tmp / "sources" / "fixture" / "tuft.glb")
            reg = {"sources": {"fixture_tuft": {
                "title": "test tuft", "author": "test", "url": "https://example.invalid/tuft", "license": "CC0-1.0",
                "files": [{"path": "fixture/tuft.glb", "sha256": hashlib.sha256(glb.read_bytes()).hexdigest()}],
                "material_map": {"foliage": "foliage"}}}}
            (tmp / "sources" / "registry.json").write_text(json.dumps(reg))
            # 2. a species using it
            vegdir = tmp / "vegetation"
            shutil.copytree(ROOT / "vegetation", vegdir)
            spec = json.loads((vegdir / "species" / "festuca_glauca.json").read_text())
            spec["id"] = "test_source_tuft"
            spec["strategy"] = {"type": "source", "source_id": "fixture_tuft"}
            spec["license"] = {"spdx": "CC0-1.0", "attribution": None, "third_party": [{"id": "fixture_tuft", "license": "CC0-1.0", "url": "https://example.invalid/tuft"}]}
            (vegdir / "species" / "test_source_tuft.json").write_text(json.dumps(spec))
            os.environ["VYR_VEGETATION_DIR"], os.environ["VYR_SOURCES_DIR"] = str(vegdir), str(tmp / "sources")
            vs.VEG, vs.SOURCES = vegdir, tmp / "sources"
            self.assertEqual(vs.validate_species(spec), [])
            rec = build.build_asset("veg.grass.test_source_tuft.v01", do_preview=False, out_dir=tmp / "out")
            t = [rec["lods"][i]["triangles"] for i in (0, 1, 2)]
            self.assertTrue(t[0] > t[1] > t[2] > 0, t)
            info = rec["info"]["lod1_info"]
            self.assertGreater(info["pruned_islands"], 0)
            self.assertEqual(info["material_slots"], {"vyr_festuca_glauca_foliage": "foliage"})
        finally:
            for k in ("VYR_VEGETATION_DIR", "VYR_SOURCES_DIR"):
                os.environ.pop(k, None)
            vs.VEG, vs.SOURCES = ROOT / "vegetation", ROOT / "sources"
            shutil.rmtree(tmp, ignore_errors=True)
            shutil.rmtree(ROOT / "work" / "veg.grass.test_source_tuft.v01", ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
