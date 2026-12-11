"""Geometry tests for factory/generators/kit.py chamfer_box (PR #8 review fix C).

Run from the repo root:  python -m unittest discover -s tests -v
MeshBuilder stores every polygon with its own vertices, so topology is checked on positions welded
to 1e-6 m.
"""
from __future__ import annotations

import unittest
import math
from collections import Counter

import numpy as np

from factory.bl import MatSpec, MeshBuilder
from factory.generators import kit

LO, HI, R = (-0.4, -0.25, 0.1), (0.4, 0.25, 0.6), 0.03


def build(skip_bottom: bool, r: float = R, lo=LO, hi=HI) -> MeshBuilder:
    mb = MeshBuilder(mats={"m": MatSpec("m")})
    kit.chamfer_box(mb, lo, hi, r, "m", skip_bottom=skip_bottom)
    return mb


def key(p) -> tuple:
    return tuple(np.round(np.asarray(p, float), 6))


def edges(mb: MeshBuilder) -> Counter:
    """Undirected welded edge -> number of faces using it."""
    cnt = Counter()
    for f in mb.faces:
        ks = [key(mb.verts[i]) for i in f]
        for a, b in zip(ks, ks[1:] + ks[:1]):
            cnt[tuple(sorted((a, b)))] += 1
    return cnt


def directed(mb: MeshBuilder) -> Counter:
    cnt = Counter()
    for f in mb.faces:
        ks = [key(mb.verts[i]) for i in f]
        for a, b in zip(ks, ks[1:] + ks[:1]):
            cnt[(a, b)] += 1
    return cnt


def face_normal(mb: MeshBuilder, f) -> np.ndarray:
    p = [np.asarray(mb.verts[i], float) for i in f]
    n = sum(np.cross(p[k] - p[0], p[k + 1] - p[0]) for k in range(1, len(p) - 1))
    return n / np.linalg.norm(n)


class ChamferBoxClosed(unittest.TestCase):
    def setUp(self):
        self.mb = build(False)

    def test_face_count(self):
        self.assertEqual(len(self.mb.faces), 6 + 12 + 8)

    def test_watertight_and_manifold(self):
        e = edges(self.mb)
        bad = {k: v for k, v in e.items() if v != 2}
        self.assertEqual(bad, {}, "every edge of a closed box is shared by exactly two faces")

    def test_consistent_winding(self):
        # each directed edge appears once: neighbouring faces wind in opposite directions along it
        self.assertTrue(all(v == 1 for v in directed(self.mb).values()))

    def test_normals_point_outward(self):
        c = (np.array(LO) + np.array(HI)) / 2
        for f in self.mb.faces:
            centre = np.mean([self.mb.verts[i] for i in f], axis=0)
            self.assertGreater(float(np.dot(face_normal(self.mb, f), centre - c)), 0)

    def test_extent_unchanged(self):
        v = np.array(self.mb.verts)
        np.testing.assert_allclose(v.min(0), LO, atol=1e-9)
        np.testing.assert_allclose(v.max(0), HI, atol=1e-9)

    def test_enclosed_volume(self):
        # divergence theorem; a chamfered box is the full box minus the edge/corner wedges
        vol = 0.0
        for f in self.mb.faces:
            p = [np.asarray(self.mb.verts[i], float) for i in f]
            for k in range(1, len(p) - 1):
                vol += float(np.dot(p[0], np.cross(p[k], p[k + 1]))) / 6
        size = np.array(HI) - np.array(LO)
        self.assertLess(vol, float(np.prod(size)))
        self.assertGreater(vol, float(np.prod(size)) * 0.95)


class ChamferBoxOpenBottom(unittest.TestCase):
    def setUp(self):
        self.mb = build(True)
        self.z0 = LO[2]

    def test_face_count(self):
        # 5 faces, 8 edge strips (4 top + 4 vertical), 4 top corner tris
        self.assertEqual(len(self.mb.faces), 5 + 8 + 4)

    def test_only_boundary_is_bottom_rim(self):
        e = edges(self.mb)
        self.assertTrue(all(v in (1, 2) for v in e.values()), "no edge used by more than two faces")
        boundary = [k for k, v in e.items() if v == 1]
        self.assertEqual(len(boundary), 8, "4 side bottoms + 4 vertical chamfer bottoms")
        for a, b in boundary:
            self.assertAlmostEqual(a[2], self.z0, places=6)
            self.assertAlmostEqual(b[2], self.z0, places=6)

    def test_rim_is_one_closed_loop(self):
        boundary = [k for k, v in edges(self.mb).items() if v == 1]
        deg = Counter(p for e in boundary for p in e)
        self.assertTrue(all(d == 2 for d in deg.values()))
        adj = {}
        for a, b in boundary:
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)
        start = boundary[0][0]
        seen, prev, cur = {start}, None, start
        while True:
            nxt = [n for n in adj[cur] if n != prev][0]
            if nxt == start:
                break
            seen.add(nxt)
            prev, cur = cur, nxt
        self.assertEqual(len(seen), 8)

    def test_no_face_below_or_at_bottom_facing_down(self):
        for f in self.mb.faces:
            self.assertGreater(face_normal(self.mb, f)[2], -1e-9, "no downward-facing polygon")

    def test_consistent_winding_and_outward_normals(self):
        self.assertTrue(all(v == 1 for v in directed(self.mb).values()))
        c = (np.array(LO) + np.array(HI)) / 2
        for f in self.mb.faces:
            centre = np.mean([self.mb.verts[i] for i in f], axis=0)
            self.assertGreater(float(np.dot(face_normal(self.mb, f), centre - c)), 0)

    def test_sides_reach_the_bottom(self):
        v = np.array(self.mb.verts)
        np.testing.assert_allclose(v.min(0), LO, atol=1e-9)
        np.testing.assert_allclose(v.max(0), HI, atol=1e-9)
        for f in self.mb.faces:
            n = face_normal(self.mb, f)
            if abs(n[2]) < 1e-9:  # sides and vertical chamfers
                zs = [self.mb.verts[i][2] for i in f]
                self.assertAlmostEqual(min(zs), self.z0, places=9)

    def test_top_chamfers_kept(self):
        top = [f for f in self.mb.faces if face_normal(self.mb, f)[2] > 0.99]
        self.assertEqual(len(top), 1)
        zs = {round(self.mb.verts[i][2], 9) for i in top[0]}
        self.assertEqual(zs, {HI[2]})
        xs = [self.mb.verts[i][0] for i in top[0]]
        self.assertAlmostEqual(max(xs), HI[0] - R, places=9)  # top face inset by r
        slanted = [f for f in self.mb.faces if 0.1 < face_normal(self.mb, f)[2] < 0.99]
        self.assertEqual(len(slanted), 4 + 4, "4 top edge chamfers + 4 top corner tris")

    def test_matches_closed_box_above_the_bottom_chamfer(self):
        closed = build(False)
        top_closed = sorted(key(p) for p in closed.verts if p[2] > LO[2] + R + 1e-6)
        top_open = sorted(key(p) for p in self.mb.verts if p[2] > LO[2] + R + 1e-6)
        self.assertEqual(top_closed, top_open)


class ChamferBoxEdgeCases(unittest.TestCase):
    def test_zero_radius_is_a_plain_box(self):
        mb = build(False, r=0.0)
        self.assertEqual(len(mb.faces), 6)  # degenerate strips and corners are dropped by MeshBuilder
        self.assertTrue(all(v == 2 for v in edges(mb).values()))
        mb = build(True, r=0.0)
        self.assertEqual(len(mb.faces), 5)
        self.assertEqual(sum(1 for v in edges(mb).values() if v == 1), 4)

    def test_radius_is_clamped_on_thin_boxes(self):
        mb = build(True, r=0.5, lo=(0, 0, 0), hi=(1.0, 1.0, 0.026))  # drain grate proportions
        v = np.array(mb.verts)
        self.assertAlmostEqual(v[:, 2].min(), 0.0)
        self.assertTrue(all(c in (1, 2) for c in edges(mb).values()))


def assert_valid_mesh(tc: unittest.TestCase, mb: MeshBuilder, planar_tol: float = 1e-9):
    """Every polygon planar-ish, non-degenerate, with a finite unit normal; no duplicate faces."""
    seen = set()
    for f in mb.faces:
        p = [np.asarray(mb.verts[i], float) for i in f]
        tc.assertTrue(all(np.isfinite(q).all() for q in p))
        n = sum(np.cross(p[k] - p[0], p[k + 1] - p[0]) for k in range(1, len(p) - 1))
        area = float(np.linalg.norm(n)) / 2
        tc.assertGreater(area, 1e-8, "degenerate polygon")
        nn = n / np.linalg.norm(n)
        tc.assertTrue(np.isfinite(nn).all())
        for q in p:  # planar: every vertex on the face plane
            tc.assertLess(abs(float(np.dot(q - p[0], nn))), planar_tol, "non-planar polygon")
        for k in range(len(p)):  # no zero-length edges
            tc.assertGreater(float(np.linalg.norm(p[(k + 1) % len(p)] - p[k])), 1e-9)
        sig = frozenset(key(q) for q in p)
        tc.assertNotIn(sig, seen, "duplicate face")
        seen.add(sig)


class ChamferBoxValidity(unittest.TestCase):
    def test_closed_mesh_valid(self):
        assert_valid_mesh(self, build(False))

    def test_open_mesh_valid(self):
        assert_valid_mesh(self, build(True))

    def test_no_lower_edge_chamfers_or_corner_tris_when_open(self):
        mb = build(True)
        z_low = LO[2] + R  # where the bottom chamfers would start
        for f in mb.faces:
            n = face_normal(mb, f)
            self.assertGreaterEqual(n[2], -1e-9, "bottom face or lower chamfer/corner (normal points down)")
            if len(f) == 3:  # corner triangles must all be top corners
                self.assertTrue(all(mb.verts[i][2] > HI[2] - R - 1e-9 for i in f))
        # nothing between the floor and the start of the old lower chamfer other than vertical walls
        for f in mb.faces:
            zs = [mb.verts[i][2] for i in f]
            if min(zs) < z_low - 1e-9:
                self.assertAlmostEqual(face_normal(mb, f)[2], 0.0, places=9)

    def test_closed_has_lower_chamfers_and_corners(self):
        mb = build(False)
        down = [f for f in mb.faces if face_normal(mb, f)[2] < -1e-9]
        self.assertEqual(len(down), 1 + 4 + 4, "bottom face + 4 lower edge chamfers + 4 lower corners")
        self.assertEqual(sum(1 for f in mb.faces if len(f) == 3), 8)


class ClippedShrubCoverage(unittest.TestCase):
    """The planter shrub dome must have no hole: every direction over the upper hemisphere, the crown
    included, is covered by some leaf card (card centre within its own angular half-size)."""

    def cards(self, n):
        mb = MeshBuilder(mats={"leaf": MatSpec("leaf")})
        kit.clipped_shrub(mb, (0, 0, 0), 0.5, 0.75, np.random.default_rng(7), cards=n)
        out = []
        for f in mb.faces:
            p = np.array([mb.verts[i] for i in f])
            c = p.mean(0)
            d = c / np.array([0.5, 0.5, 0.75])
            half = np.linalg.norm(p[0] - p[2]) / 2 / np.linalg.norm(c)  # angular radius (rad), approx
            out.append((d / np.linalg.norm(d), half))
        return out

    def uncovered(self, n):
        cards = self.cards(n)
        dirs = np.array([c[0] for c in cards])
        half = np.array([c[1] for c in cards])
        miss = []
        for ph in np.radians(np.arange(0, 86, 5)):
            for th in np.radians(np.arange(0, 360, 10)):
                q = np.array([math.sin(ph) * math.cos(th), math.sin(ph) * math.sin(th), math.cos(ph)])
                ang = np.arccos(np.clip(dirs @ q, -1, 1))
                if not (ang < half).any():
                    miss.append((round(math.degrees(ph)), round(math.degrees(th))))
        return miss

    def test_crown_covered(self):
        cards = self.cards(160)
        top = max(c[0][2] for c in cards)
        self.assertGreater(top, math.cos(math.radians(6)), "a card sits on the pole")

    def test_lod0_dome_has_no_gaps(self):
        self.assertEqual(self.uncovered(160), [])

    def test_cards_face_outwards(self):
        mb = MeshBuilder(mats={"leaf": MatSpec("leaf")})
        kit.clipped_shrub(mb, (0, 0, 0), 0.5, 0.75, np.random.default_rng(7), cards=160)
        for f in mb.faces:
            c = np.mean([mb.verts[i] for i in f], axis=0)
            self.assertGreater(float(np.dot(face_normal(mb, f), c)), 0)


class TubeFrames(unittest.TestCase):
    """A swept tube must not twist where its path bends from vertical to horizontal (lamp mast arm)."""

    def test_no_twist_on_vertical_to_horizontal_bend(self):
        h = 6.0
        pts = [(0.0, -(1 - math.cos(a)) * 0.55, h - 0.55 + math.sin(a) * 0.5)
               for a in np.linspace(0, math.pi / 2, 9)] + [(0.0, -1.3, h - 0.05)]
        mb = MeshBuilder(mats={"m": MatSpec("m")})
        kit.tube(mb, pts, 0.032, 10, "m", cap_end=False)
        P = [np.array(p) for p in pts]
        sides = 10
        for i in range(len(P) - 1):
            seg = float(np.linalg.norm(P[i + 1] - P[i]))
            for s in range(sides):
                f = mb.faces[i * sides + s]
                q = [np.asarray(mb.verts[k]) for k in f]
                # the two longitudinal edges of a quad stay close to the centre-line segment length
                for e in (np.linalg.norm(q[3] - q[0]), np.linalg.norm(q[2] - q[1])):
                    self.assertLess(float(e), seg + 0.032 * 0.8, f"segment {i} side {s} twisted")
        # swept quads on a bend are slightly non-planar (triangulated on export); 0.1 mm is fine
        assert_valid_mesh(self, mb, planar_tol=1e-4)


if __name__ == "__main__":
    unittest.main()
