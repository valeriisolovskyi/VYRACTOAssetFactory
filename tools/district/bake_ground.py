"""Bake the district demo's ground texture sets from the shared material library (factory/textures.py).

Writes <out>/<set>_{base,orm,normal}.png plus ground.json (tile sizes in metres) for apps/district-demo.
Usage: python3 tools/district/bake_ground.py <out dir> [--size 1024]
"""
import argparse, json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from factory import textures as T  # noqa: E402

SETS = {
    # name: (generator, kwargs)
    "asphalt": (T.asphalt, {"seed": 51}),
    "sidewalk": (T.concrete_sidewalk, {"seed": 43}),
    "curb": (T.granite_curb, {"seed": 47}),
    "paving": (T.limestone_paving, {"seed": 41}),
    "setts": (T.cobble_fan, {"seed": 45}),
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--size", type=int, default=1024)
    a = ap.parse_args()
    out = Path(a.out)
    meta = {}
    for name, (fn, kw) in SETS.items():
        n = 512 if name == "curb" else a.size
        ts = fn(n=n, **kw)
        ts.name = name
        ts.save(out)
        meta[name] = {"size_m": ts.size_m, "generator": fn.__name__, "seed": kw["seed"], "source": "procedural, factory/textures.py"}
        print(name, ts.size_m, flush=True)
    (out / "ground.json").write_text(json.dumps(meta, indent=1))

if __name__ == "__main__":
    main()
