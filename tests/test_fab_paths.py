"""Path-safety policy for Fab sources (factory/fab_paths.py) and its use by the model importer
(factory/generators/fab_import.py) and the scan texture loader (factory/textures.py:scan).

Run from the repo root:  python -m unittest tests.test_fab_paths -v
Every test builds its own temporary third_party/fab root; nothing under the real third_party/ is read.
The fab_import tests need bpy (requirements.txt); set REQUIRE_BPY=1 (CI does) to make its absence a failure.
"""
from __future__ import annotations

import os
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

from factory import fab_paths
from factory.fab_paths import FabPathError, FabSourceMissing

try:
    import bpy  # noqa: F401
    HAVE_BPY = True
except ImportError:
    HAVE_BPY = False
if os.environ.get("REQUIRE_BPY") == "1" and not HAVE_BPY:
    raise RuntimeError("REQUIRE_BPY=1 but bpy is not importable (pip install -r requirements.txt)")


def _png(path: Path, color=(128, 128, 128)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.full((8, 8, 3), color, np.uint8), "RGB").save(path)


class FabRoot(unittest.TestCase):
    """A temp dir with <tmp>/fab (the root), <tmp>/outside (secrets next to it)."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="fabpaths-"))
        self.root = self.tmp / "fab"
        self.root.mkdir()
        self.outside = self.tmp / "outside"
        self.outside.mkdir()
        (self.outside / "secret.png").write_bytes(b"not yours")
        # valid sources
        (self.root / "stucco_wall_abc" / "Textures").mkdir(parents=True)
        (self.root / "kits" / "brick set" / "Textures").mkdir(parents=True)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def link(self, at: Path, to: Path, is_dir: bool):
        try:
            at.symlink_to(to, target_is_directory=is_dir)
        except (OSError, NotImplementedError) as e:   # e.g. Windows without symlink privilege
            self.skipTest(f"cannot create symlinks here: {e}")


class TestSyntax(unittest.TestCase):
    def rejects(self, value, fragment):
        with self.assertRaises(FabPathError) as cm:
            fab_paths.validate_relative(value)
        self.assertIn(fragment, str(cm.exception))
        self.assertIn("third_party/fab", str(cm.exception), "message must say how to fix it")

    def test_empty(self):
        self.rejects("", "empty path")
        self.rejects("   ", "empty path")

    def test_not_a_string(self):
        self.rejects(None, "must be a string")
        self.rejects(["a"], "must be a string")

    def test_absolute_unix(self):
        self.rejects("/etc/passwd", "absolute path")
        self.rejects("/home/user/repo/third_party/fab/x", "absolute path")

    def test_windows_absolute_and_drive(self):
        self.rejects("C:\\Users\\Vsol\\Downloads", "absolute Windows path")
        self.rejects("C:/Users/Vsol", "Windows drive prefix")
        self.rejects("c:relative", "Windows drive prefix")
        self.rejects("\\\\server\\share\\x", "absolute Windows path")
        self.rejects("\\x", "absolute Windows path")
        self.rejects("a\\..\\b", "backslash")

    def test_traversal(self):
        self.rejects("../outside", "'..' traversal")
        self.rejects("..", "'..' traversal")

    def test_nested_traversal(self):
        self.rejects("stucco/../../outside", "'..' traversal")
        self.rejects("a/b/../../../etc", "'..' traversal")
        self.rejects("a/./b", "'.' segment")
        self.rejects("a//b", "empty path segment")

    def test_control_and_home(self):
        self.rejects("a\x00b", "control characters")
        self.rejects("~/fab", "home-directory")

    def test_glob_only_where_allowed(self):
        self.rejects("stucco*", "glob characters")
        self.assertEqual(str(fab_paths.validate_relative("standard/*_nonUE.gltf", "model_glob", allow_glob=True)), "standard/*_nonUE.gltf")
        with self.assertRaises(FabPathError):
            fab_paths.validate_relative("../*.gltf", "model_glob", allow_glob=True)

    def test_valid(self):
        self.assertEqual(str(fab_paths.validate_relative("kits/brick set")), "kits/brick set")
        self.assertEqual(str(fab_paths.validate_relative("stucco_wall_abc/")), "stucco_wall_abc")


class TestResolve(FabRoot):
    def test_valid_nested_source_dir(self):
        d = fab_paths.source_dir("kits/brick set", self.root)
        self.assertEqual(d, (self.root / "kits" / "brick set").resolve())

    def test_valid_path_with_spaces(self):
        _png(self.root / "kits" / "brick set" / "Textures" / "T_x_2K_B.png")
        d = fab_paths.source_dir("kits/brick set", self.root)
        files = fab_paths.source_files(d, self.root)
        self.assertEqual([p.name for p in files], ["T_x_2K_B.png"])

    def test_nonexistent(self):
        with self.assertRaises(FabSourceMissing) as cm:
            fab_paths.source_dir("not_downloaded_yet", self.root)
        self.assertIn("not found", str(cm.exception))
        self.assertIn("docs/FAB.md", str(cm.exception))

    def test_missing_root(self):
        with self.assertRaises(FabSourceMissing):
            fab_paths.source_dir("stucco_wall_abc", self.tmp / "nope")

    def test_root_itself(self):
        with self.assertRaises(FabPathError):
            fab_paths.source_dir(".", self.root)

    def test_file_not_dir(self):
        (self.root / "afile").write_bytes(b"x")
        with self.assertRaises(FabPathError) as cm:
            fab_paths.source_dir("afile", self.root)
        self.assertIn("not a directory", str(cm.exception))

    def test_symlink_source_dir_outside(self):
        self.link(self.root / "evil", self.outside, True)
        with self.assertRaises(FabPathError) as cm:
            fab_paths.source_dir("evil", self.root)
        self.assertIn("resolves outside", str(cm.exception))

    def test_nested_symlink_dir_outside(self):
        self.link(self.root / "stucco_wall_abc" / "Textures" / "more", self.outside, True)
        with self.assertRaises(FabPathError) as cm:
            fab_paths.source_dir("stucco_wall_abc", self.root)
        self.assertIn("nested link Textures/more", str(cm.exception))

    def test_nested_symlink_file_outside(self):
        self.link(self.root / "stucco_wall_abc" / "Textures" / "T_x_2K_B.png", self.outside / "secret.png", False)
        with self.assertRaises(FabPathError):
            fab_paths.source_dir("stucco_wall_abc", self.root)

    def test_alias_dir_to_another_listing_rejected(self):
        # isolation: a source path that goes through a symlink would record the wrong source
        self.link(self.root / "alias", self.root / "kits" / "brick set", True)
        with self.assertRaises(FabPathError) as cm:
            fab_paths.source_dir("alias", self.root)
        self.assertIn("goes through a symlink", str(cm.exception))
        self.link(self.root / "kits_link", self.root / "kits", True)
        with self.assertRaises(FabPathError):
            fab_paths.source_dir("kits_link/brick set", self.root)

    def test_sibling_listing_symlink_dir_rejected(self):
        # nested link in listing A pointing into listing B (inside the root, but not inside A)
        self.link(self.root / "stucco_wall_abc" / "Textures" / "borrowed", self.root / "kits" / "brick set" / "Textures", True)
        with self.assertRaises(FabPathError) as cm:
            fab_paths.source_dir("stucco_wall_abc", self.root)
        self.assertIn("resolves into another source", str(cm.exception))

    def test_sibling_listing_symlink_file_rejected(self):
        _png(self.root / "kits" / "brick set" / "Textures" / "T_b_2K_B.png")
        self.link(self.root / "stucco_wall_abc" / "Textures" / "T_x_2K_B.png", self.root / "kits" / "brick set" / "Textures" / "T_b_2K_B.png", False)
        with self.assertRaises(FabPathError):
            fab_paths.source_dir("stucco_wall_abc", self.root)

    def test_link_within_same_source_allowed(self):
        src = self.root / "kits" / "brick set"
        _png(src / "Textures" / "T_x_2K_B.png")
        self.link(src / "T_x_2K_B.png", src / "Textures" / "T_x_2K_B.png", False)
        d = fab_paths.source_dir("kits/brick set", self.root)
        self.assertEqual(sorted(p.name for p in fab_paths.source_files(d, self.root)), ["T_x_2K_B.png", "T_x_2K_B.png"])

    def test_legit_nested_source_and_provenance(self):
        d = fab_paths.source_dir("kits/brick set", self.root)
        self.assertEqual(fab_paths.source_identity(d, self.root), "kits/brick set")

    def test_nested_symlink_loop_rejected(self):
        a = self.root / "stucco_wall_abc" / "Textures" / "a"
        self.link(a, self.root / "stucco_wall_abc" / "Textures" / "b", True)
        self.link(self.root / "stucco_wall_abc" / "Textures" / "b", a, True)
        with self.assertRaises(FabPathError):
            fab_paths.source_dir("stucco_wall_abc", self.root)

    def test_symlink_loop_fails_closed(self):
        self.link(self.root / "loop", self.root / "loop", True)
        with self.assertRaises(FabPathError):
            fab_paths.source_dir("loop", self.root)

    def test_root_reached_through_symlink(self):
        # third_party/fab may itself be a link (e.g. to a big data disk): canonical root is the target
        real = self.tmp / "disk"
        real.mkdir()
        (real / "src_a").mkdir()
        link = self.tmp / "fab_link"
        self.link(link, real, True)
        self.assertEqual(fab_paths.source_dir("src_a", link), (real / "src_a").resolve())

    def test_source_file_rules(self):
        src = fab_paths.source_dir("stucco_wall_abc", self.root)
        _png(src / "Textures" / "a_basecolor.png")
        self.assertTrue(fab_paths.source_file(src, "Textures/a_basecolor.png", self.root).is_file())
        # a map path through a link into a sibling listing is refused
        _png(self.root / "kits" / "brick set" / "x.png")
        self.link(src / "sib.png", self.root / "kits" / "brick set" / "x.png", False)
        with self.assertRaises(FabPathError):
            fab_paths.source_file(src, "sib.png", self.root)
        for bad in ("../kits/brick set/x.png", "/etc/passwd", "C:\\x.png", ""):
            with self.assertRaises(FabPathError):
                fab_paths.source_file(src, bad, self.root)
        with self.assertRaises(FabSourceMissing):
            fab_paths.source_file(src, "Textures/missing.png", self.root)

    def test_glob_skips_nothing_silently(self):
        src = fab_paths.source_dir("stucco_wall_abc", self.root)
        (src / "standard").mkdir()
        (src / "standard" / "m.gltf").write_text("{}")
        self.assertEqual(len(fab_paths.source_glob(src, "standard/*.gltf", self.root)), 1)
        # a link created after the directory check is still caught by the glob itself
        self.link(src / "standard" / "x.gltf", self.outside / "secret.png", False)
        with self.assertRaises(FabPathError):
            fab_paths.source_glob(src, "standard/*.gltf", self.root)


class TestScan(FabRoot):
    """factory/textures.py:scan() uses the same policy."""

    def setUp(self):
        super().setUp()
        from factory import textures
        self.textures = textures
        self._orig = textures.FAB_DIR
        textures.FAB_DIR = self.root
        t = self.root / "kits" / "brick set" / "Textures"
        for suf, c in (("B", (150, 80, 60)), ("ORM", (255, 200, 0)), ("N", (128, 128, 255))):
            _png(t / f"T_brick_2K_{suf}.png", c)

    def tearDown(self):
        self.textures.FAB_DIR = self._orig
        super().tearDown()

    def test_valid_scan_with_spaces(self):
        ts = self.textures.scan("kits/brick set", "brick", n=8)
        self.assertEqual(ts.base.shape, (8, 8, 3))
        self.assertEqual(ts.params["scan_source"], "kits/brick set")

    def test_scan_rejects_sibling_listing_link(self):
        _png(self.root / "stucco_wall_abc" / "Textures" / "T_s_8K_B.png")
        self.link(self.root / "kits" / "brick set" / "Textures" / "T_s_8K_B.png", self.root / "stucco_wall_abc" / "Textures" / "T_s_8K_B.png", False)
        with self.assertRaises(FabPathError):
            self.textures.scan("kits/brick set", "x", n=8)

    def test_scan_rejects(self):
        for bad in ("../outside", "/etc", "C:\\fab", "", "kits/../../outside"):
            with self.assertRaises(FabPathError, msg=bad):
                self.textures.scan(bad, "x", n=8)
        with self.assertRaises(FabSourceMissing):
            self.textures.scan("nope", "x", n=8)

    def test_scan_rejects_nested_symlink(self):
        self.link(self.root / "kits" / "brick set" / "Textures" / "T_evil_8K_B.png", self.outside / "secret.png", False)
        with self.assertRaises(FabPathError):
            self.textures.scan("kits/brick set", "x", n=8)


@unittest.skipUnless(HAVE_BPY, "bpy not installed (pip install -r requirements.txt); CI runs this with REQUIRE_BPY=1")
class TestFabImport(FabRoot):
    """factory/generators/fab_import.py: source_dir(), find_maps(), materials map paths."""

    def setUp(self):
        super().setUp()
        from factory.generators import fab_import
        self.fi = fab_import
        self._orig = fab_import.FAB
        fab_import.FAB = self.root

    def tearDown(self):
        self.fi.FAB = self._orig
        super().tearDown()

    def test_source_dir_valid(self):
        self.assertEqual(self.fi.source_dir({"source_dir": "kits/brick set"}), (self.root / "kits" / "brick set").resolve())

    def test_source_dir_rejects(self):
        for bad in (None, "", "/etc", "C:\\x", "C:x", "../outside", "kits/../../outside"):
            with self.assertRaises(FabPathError, msg=repr(bad)):
                self.fi.source_dir({"source_dir": bad} if bad is not None else {})
        with self.assertRaises(FabSourceMissing):
            self.fi.source_dir({"source_dir": "nope"})

    def test_source_dir_symlink_escape(self):
        self.link(self.root / "evil", self.outside, True)
        with self.assertRaises(FabPathError):
            self.fi.source_dir({"source_dir": "evil"})

    def test_find_maps_valid_and_nested_link(self):
        src = self.root / "stucco_wall_abc"
        _png(src / "Textures" / "abc_2K_BaseColor.png")
        _png(src / "Textures" / "abc_2K_Normal.png")
        maps = self.fi.find_maps(self.fi.source_dir({"source_dir": "stucco_wall_abc"}))
        self.assertEqual(sorted(maps), ["base", "normal"])
        self.link(src / "Textures" / "zz_8K_Roughness.png", self.outside / "secret.png", False)
        with self.assertRaises(FabPathError):
            self.fi.find_maps(src)

    def test_import_model_glob_rejects_traversal(self):
        src = self.fi.source_dir({"source_dir": "stucco_wall_abc"})
        with self.assertRaises(FabPathError):
            self.fi._import_model(src, "../../outside/*.gltf")
        with self.assertRaises(SystemExit):   # no match: still an error, never a silent empty import
            self.fi._import_model(src, "*.gltf")

    def test_end_to_end_import_still_works(self):
        """Regression: a real (tiny) glTF + Megascans-named maps in a folder with a space imports."""
        import bpy
        from factory import bl
        src = self.root / "kits" / "brick set"
        bl.reset_scene()
        bpy.ops.mesh.primitive_cube_add(size=1.0)
        bpy.ops.export_scene.gltf(filepath=str(src / "standard" / "cube_nonUE.gltf"), export_format="GLTF_SEPARATE")
        _png(src / "Textures" / "cube_2K_BaseColor.png", (200, 100, 50))
        _png(src / "Textures" / "cube_2K_Roughness.png", (180, 180, 180))
        bl.reset_scene()
        work = self.tmp / "work"
        objs, info = self.fi.build_model({"kind": "model", "source_dir": "kits/brick set", "model_glob": "standard/*.gltf"}, 0, "t_LOD0", work)
        self.assertEqual(len(objs), 1)
        self.assertEqual(sorted(info["maps"]), ["base", "roughness"])
        self.assertTrue(info["maps"]["base"].startswith("kits/brick set/Textures/"))
        self.assertTrue((work / "textures" / "t_base.png").is_file())
        bl.reset_scene()
        objs, info = self.fi.build({"kind": "model", "source_dir": "kits/brick set", "model_glob": "standard/*.gltf", "name": "t_LOD0", "_work": str(work)}, {}, 0, 0)
        self.assertEqual(info["fab_source"], {"source_dir": "kits/brick set", "model_file": "kits/brick set/standard/cube_nonUE.gltf"})


if __name__ == "__main__":
    unittest.main()
