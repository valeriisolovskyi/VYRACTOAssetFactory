"""Independent loader for the CC0 MakeHuman / MPFB2 data (base mesh hm08, shape targets, rigs,
skin weights). Fetch the data with tools/third_party/fetch_mpfb.sh. No MPFB2 (GPL) code is
imported; the file formats are read directly:

  base.obj      decimetres, +Y up, 'g <group>' face groups (body, helper-*, joint-* cubes)
  *.target.gz   lines 'index dx dy dz' (obj space deltas)
  rig.*.json    bone -> head/tail {strategy CUBE|MEAN, cube_name|vertex_indices}, parent, roll
  weights.*.json {"weights": {bone: [[vertex, weight], ...]}}

Blender space here: metres, Z up, character faces -Y (glTF +Z after export).
"""
from __future__ import annotations

import gzip
import json
from functools import lru_cache
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "work" / "third_party" / "mpfb2" / "src" / "mpfb" / "data"
COMMIT_FILE = ROOT / "work" / "third_party" / "mpfb2" / ".commit"
SOURCE = {
    "name": "MakeHuman / MPFB2 data (base mesh hm08, targets, game_engine rig and weights, skin masks)",
    "url": "https://github.com/makehumancommunity/mpfb2",
    "license": "CC0-1.0",
    "license_file": "LICENSE.ASSETS.md",
}


def _need():
    if not DATA.exists():
        raise SystemExit("MakeHuman data missing: run tools/third_party/fetch_mpfb.sh")


def source_record() -> dict:
    return {**SOURCE, "commit": COMMIT_FILE.read_text().strip() if COMMIT_FILE.exists() else None}


def _obj_to_blender(a: np.ndarray) -> np.ndarray:
    """obj (x, y-up, z) decimetres -> blender (x, -z, y) metres."""
    return np.stack([a[:, 0], -a[:, 2], a[:, 1]], axis=1) * 0.1


class BaseMesh:
    def __init__(self):
        _need()
        verts, uvs, faces, fuv, fgroup, groups = [], [], [], [], [], []
        gidx = {}
        cur = -1
        for line in (DATA / "3dobjs" / "base.obj").read_text().splitlines():
            if line.startswith("v "):
                verts.append([float(x) for x in line.split()[1:4]])
            elif line.startswith("vt "):
                uvs.append([float(x) for x in line.split()[1:3]])
            elif line.startswith("g "):
                name = line.split()[1]
                if name not in gidx:
                    gidx[name] = len(groups)
                    groups.append(name)
                cur = gidx[name]
            elif line.startswith("f "):
                vs, ts = [], []
                for tok in line.split()[1:]:
                    p = tok.split("/")
                    vs.append(int(p[0]) - 1)
                    ts.append(int(p[1]) - 1 if len(p) > 1 and p[1] else -1)
                faces.append(vs)
                fuv.append(ts)
                fgroup.append(cur)
        self.verts = _obj_to_blender(np.array(verts, dtype=np.float64))
        self.uvs = np.array(uvs, dtype=np.float64)
        self.faces = faces
        self.face_uvs = fuv
        self.face_group = np.array(fgroup)
        self.groups = groups
        self.group_index = gidx

    def faces_in(self, *names: str) -> np.ndarray:
        ids = [self.group_index[n] for n in names if n in self.group_index]
        return np.nonzero(np.isin(self.face_group, ids))[0]

    def group_vertices(self, name: str) -> np.ndarray:
        fs = self.faces_in(name)
        return np.unique(np.concatenate([self.faces[i] for i in fs])) if len(fs) else np.array([], int)


@lru_cache(maxsize=1)
def basemesh() -> BaseMesh:
    return BaseMesh()


@lru_cache(maxsize=4096)
def load_target(rel: str) -> tuple[np.ndarray, np.ndarray]:
    p = DATA / "targets" / (rel if rel.endswith(".target.gz") else rel + ".target.gz")
    idx, d = [], []
    with gzip.open(p, "rt") as fh:
        for line in fh:
            line = line.strip()
            if not line or line[0] in "#\"":
                continue
            parts = line.split()
            idx.append(int(parts[0]))
            d.append([float(parts[1]), float(parts[2]), float(parts[3])])
    if not idx:
        return np.zeros(0, int), np.zeros((0, 3))
    return np.array(idx), _obj_to_blender(np.array(d))


@lru_cache(maxsize=1)
def _macro_config() -> dict:
    return json.loads((DATA / "targets" / "macrodetails" / "macro.json").read_text())["macrotargets"]


def _components(name: str, value: float) -> list[tuple[str, float]]:
    out = []
    for part in _macro_config()[name]["parts"]:
        lo, hi = part["lowest"], part["highest"]
        if lo < value < hi:
            t = (value - lo) / (hi - lo)
            if part["low"]:
                out.append((part["low"], round(1 - t, 4)))
            if part["high"]:
                out.append((part["high"], round(t, 4)))
    return out


DEFAULT_MACRO = {"gender": 0.5, "age": 0.5, "muscle": 0.5, "weight": 0.5, "proportions": 0.5, "height": 0.5,
                 "cupsize": 0.5, "firmness": 0.5, "race": {"african": 1 / 3, "asian": 1 / 3, "caucasian": 1 / 3}}


def macro_targets(macro: dict, cutoff: float = 0.01) -> list[tuple[str, float]]:
    """Same interpolation scheme as MakeHuman's macro modifiers (macro.json)."""
    m = {**DEFAULT_MACRO, **macro}
    c = {k: _components(k, m[k]) for k in ("gender", "age", "muscle", "weight", "proportions", "height", "cupsize", "firmness")}
    out = []
    for race, rw in m["race"].items():
        if rw <= 1e-4:
            continue
        for a, aw in c["age"]:
            for g, gw in c["gender"]:
                w = rw * gw * aw
                if w > cutoff:
                    out.append((f"macrodetails/{race}-{g}-{a}", w))
    for g, gw in c["gender"]:
        for a, aw in c["age"]:
            for mu, muw in c["muscle"]:
                for we, wew in c["weight"]:
                    w = gw * aw * muw * wew
                    if w > cutoff:
                        out.append((f"macrodetails/universal-{g}-{a}-{mu}-{we}", w))
                    for h, hw in c["height"]:
                        if w * hw > cutoff:
                            out.append((f"macrodetails/height/{g}-{a}-{mu}-{we}-{h}", w * hw))
                    for p, pw in c["proportions"]:
                        if w * pw > cutoff and a != "baby":
                            out.append((f"macrodetails/proportions/{g}-{a}-{mu}-{we}-{p}", w * pw))
                    if g == "female" and a != "baby":
                        for cu, cuw in c["cupsize"]:
                            for f, fw in c["firmness"]:
                                ww = aw * muw * wew * cuw * fw
                                if ww > cutoff and not (cu == "averagecup" and f == "averagefirmness"):
                                    out.append((f"breast/female-{a}-{mu}-{we}-{cu}-{f}", ww))
    return out


def shaped_vertices(macro: dict, details: dict | None = None) -> np.ndarray:
    """Base mesh vertices after macro targets and detail targets {'nose/nose-volume-incr': 0.4}."""
    bm = basemesh()
    v = bm.verts.copy()
    stack = macro_targets(macro) + list((details or {}).items())
    for rel, w in stack:
        p = DATA / "targets" / (rel + ".target.gz")
        if not p.exists():
            continue
        idx, d = load_target(rel)
        if len(idx):
            v[idx] += d * w
    return v


# ---------------------------------------------------------------- rig

@lru_cache(maxsize=4)
def rig_definition(name: str = "game_engine") -> dict:
    _need()
    return json.loads((DATA / "rigs" / "standard" / f"rig.{name}.json").read_text())


@lru_cache(maxsize=4)
def rig_weights(name: str = "game_engine") -> dict:
    return json.loads((DATA / "rigs" / "standard" / f"weights.{name}.json").read_text())["weights"]


def joint_positions(verts: np.ndarray) -> dict[str, np.ndarray]:
    bm = basemesh()
    return {g: verts[bm.group_vertices(g)].mean(0) for g in bm.groups if g.startswith("joint-")}


def bone_layout(verts: np.ndarray, rig: str = "game_engine") -> dict[str, dict]:
    """bone -> {head, tail, roll, parent} in Blender space for the shaped mesh."""
    joints = joint_positions(verts)
    out = {}

    def where(end):
        if end["strategy"] == "CUBE":
            return joints.get(end["cube_name"], np.array(end["default_position"]))
        if end["strategy"] in ("MEAN", "VERTEX"):
            ids = end.get("vertex_indices") or [end["vertex_index"]]
            return verts[ids].mean(0)
        return np.array(end["default_position"])

    for name, b in rig_definition(rig).items():
        out[name] = {"head": where(b["head"]), "tail": where(b["tail"]), "roll": b.get("roll", 0.0), "parent": b.get("parent") or None}
    return out
