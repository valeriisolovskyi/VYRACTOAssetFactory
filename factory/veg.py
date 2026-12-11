"""Vegetation Factory CLI.

    python factory/veg.py species list | check [species ...]
    python factory/veg.py resolve  <target ...>            variant recipes -> work/<asset>/recipe.json
    python factory/veg.py textures <target ...>            material stage only (atlas + bark sets)
    python factory/veg.py build    <target ...> [--no-preview]   Blender stage: geometry, LODs, GLB, previews
    python factory/veg.py optimize|validate|package <target ...> Node stages (Meshopt + KTX2, QA, catalog)
    python factory/veg.py repro    <target ...>            rebuild into a temp dir and compare GLB hashes
    python factory/veg.py run      <target ...> [--no-preview] [--browser]   every stage in order
    python factory/veg.py report   [--batch demo]          vegetation catalog report (dist/runtime/vegetation-report.*)

<target> is a species id (all its variants), an asset id (veg.<group>.<species>.vNN) or
--batch <name|path> (vegetation/batches/<name>.json). Exit code 1 if any asset fails a stage.
Run under Blender too: blender -b --factory-startup --python factory/veg.py -- run --batch demo
"""
from __future__ import annotations

import argparse
import json
import logging
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from factory.vegetation import species as vspecies  # noqa: E402

log = logging.getLogger("factory.vegetation")


def targets(args) -> list[str]:
    ids = []
    if getattr(args, "batch", None):
        p = Path(args.batch)
        if not p.exists():
            p = ROOT / "vegetation" / "batches" / f"{args.batch}.json"
        ids += vspecies.expand_batch(json.loads(p.read_text()))
    for t in getattr(args, "targets", []) or []:
        if t.startswith("veg."):
            ids.append(t)
        else:
            spec = vspecies.load_species(t)
            ids += [vspecies.asset_id(spec, i) for i in range(1, spec["variants"]["count"] + 1)]
    if not ids:
        raise SystemExit("no targets: give species ids, asset ids or --batch")
    return list(dict.fromkeys(ids))


def node(stage: str, ids: list[str]) -> bool:
    r = subprocess.run(["node", str(ROOT / "tools" / f"{stage}.mjs"), *ids], cwd=ROOT, capture_output=True, text=True)
    keep = [l for l in (r.stdout + r.stderr).splitlines() if not l.startswith(("Slice", "Total slices", "Encoding slice", "Mode:", "basis_", "prune:", "quantize:"))]
    print("\n".join(keep))
    return r.returncode == 0


def cmd_species(args):
    if args.action == "list":
        for sid in vspecies.list_species():
            s = vspecies.load_json(vspecies.species_path(sid))
            print(f"{sid:28s} {s['category']:18s} {s['strategy']['type']}/{s['strategy'].get('archetype', '-'):10s} variants={s['variants']['count']}  {s['display_name']}")
        return 0
    bad = 0
    for sid in args.targets or vspecies.list_species():
        probs = vspecies.validate_species(vspecies.load_json(vspecies.species_path(sid)))
        print(f"{sid}: {'OK' if not probs else 'INVALID'}")
        for p in probs:
            print(f"  - {p}")
        bad += bool(probs)
    return 1 if bad else 0


def cmd_resolve(args):
    for aid in targets(args):
        sid, idx = vspecies.parse_asset_id(aid)
        r = vspecies.resolve(sid, idx)
        work = ROOT / "work" / aid
        work.mkdir(parents=True, exist_ok=True)
        (work / "recipe.json").write_text(json.dumps(r, indent=2) + "\n")
        print(f"{aid}: seed {r['seed']} {json.dumps(r['vegetation']['variation'])}")
    return 0


def cmd_textures(args):
    from factory.vegetation import materials as vmat
    for aid in targets(args):
        sid, idx = vspecies.parse_asset_id(aid)
        r = vspecies.resolve(sid, idx)
        out = vmat.make_textures(r, ROOT / "work" / aid / "textures", log)
        print(f"{aid}: " + ", ".join(f"{k} -> {v['record']['files']['base']}" for k, v in out.items()))
    return 0


def cmd_build(args, ids=None):
    from factory.vegetation import build as vbuild
    failed = []
    for aid in ids or targets(args):
        try:
            rec = vbuild.build_asset(aid, not args.no_preview)
            print(f"{aid}: built in {rec['seconds']}s; " + ", ".join(f"LOD{k} {v['triangles']} tris" for k, v in rec["lods"].items()))
        except Exception as e:
            log.exception("build %s failed: %s", aid, e)
            failed.append(aid)
    if failed:
        print("FAILED: " + ", ".join(failed))
    return 1 if failed else 0


def cmd_repro(args):
    """Export reproducibility: rebuild each asset (no previews) into a temp dir and compare the
    GLB bytes of every LOD with work/<id>/. Result in work/<id>/repro.json (read by validate.mjs)."""
    from factory.vegetation import build as vbuild
    bad = 0
    for aid in targets(args):
        ref = json.loads((ROOT / "work" / aid / "build.json").read_text())
        with tempfile.TemporaryDirectory() as td:
            rec = vbuild.build_asset(aid, False, out_dir=Path(td))
            # build_asset rewrote work/<id>/recipe.json identically (deterministic resolve)
            res = {str(l): {"reference": ref["lods"][str(l)]["sha256"], "rebuild": v["sha256"],
                            "identical": ref["lods"][str(l)]["sha256"] == v["sha256"]} for l, v in rec["lods"].items()}
        ok = all(r["identical"] for r in res.values())
        (ROOT / "work" / aid / "repro.json").write_text(json.dumps({"asset_id": aid, "identical": ok, "lods": res,
                                                                    "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, indent=2) + "\n")
        print(f"{aid}: reproducible={ok}")
        bad += not ok
    return 1 if bad else 0


def cmd_run(args):
    ids = targets(args)
    rc = cmd_build(args, ids)
    ok_ids = [a for a in ids if (ROOT / "work" / a / "build.json").exists()]
    rc |= 0 if node("optimize", ok_ids) else 1
    rc |= 0 if node("validate", ok_ids) else 1
    passed = [a for a in ok_ids if json.loads((ROOT / "work" / a / "validation.json").read_text())["status"] == "pass"]
    if passed:
        rc |= 0 if node("package", passed) else 1
    if args.browser and passed:
        rc |= 0 if node("browser-check", passed) else 1
    from factory.vegetation import report
    report.write(ids)
    return rc


def cmd_report(args):
    from factory.vegetation import report
    ids = targets(args) if (args.batch or args.targets) else None
    p = report.write(ids)
    print(f"wrote {p}")
    return 0


def main(argv=None):
    if argv is None:
        argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(prog="factory/veg.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("species")
    s.add_argument("action", choices=["list", "check"])
    s.add_argument("targets", nargs="*")
    for name in ("resolve", "textures", "build", "optimize", "validate", "package", "repro", "run", "report"):
        p = sub.add_parser(name)
        p.add_argument("targets", nargs="*")
        p.add_argument("--batch")
        p.add_argument("--no-preview", action="store_true")
        p.add_argument("--browser", action="store_true", help="run: also load every package in three.js (tools/browser-check.mjs)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("bpy").setLevel(logging.WARNING)
    fn = {"species": cmd_species, "resolve": cmd_resolve, "textures": cmd_textures, "build": cmd_build, "repro": cmd_repro,
          "run": cmd_run, "report": cmd_report}.get(args.cmd)
    if fn is None:
        return 0 if node(args.cmd, targets(args)) else 1
    return fn(args)


if __name__ == "__main__":
    sys.exit(main())
