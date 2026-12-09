"""Processing report for vegetation assets: dist/runtime/vegetation-report.{json,md}.

Collects, per asset, the species, strategy, variation, measured dimensions, triangles / draw calls
/ bytes per LOD, texture sizes, validation status, reproducibility and preview paths from the
per-stage records in work/<id>/. Plain Python (no bpy).
"""
from __future__ import annotations

import json
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _j(p: Path):
    try:
        return json.loads(p.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def collect(ids=None) -> list[dict]:
    if ids is None:
        ids = sorted(p.name for p in (ROOT / "work").glob("veg.*") if (p / "build.json").exists())
    rows = []
    for aid in ids:
        w = ROOT / "work" / aid
        rec, build, opt, val, rep = (_j(w / n) for n in ("recipe.json", "build.json", "optimize.json", "validation.json", "repro.json"))
        if not rec or not build:
            rows.append({"asset_id": aid, "status": "not built"})
            continue
        veg = rec["vegetation"]
        lods = []
        for l in (val or {}).get("lods", []):
            o = next((f for f in (opt or {}).get("files", []) if f["output"].endswith(l["file"])), {})
            lods.append({"lod": l["lod"], "triangles": l["triangles"], "draw_calls": l["primitives"], "bytes": l["bytes"],
                         "textures": [f"{t['name'].split('_')[-1]}:{t['outPx'][0]}px {t['mode']}" for t in o.get("textures", [])]})
        size = (val or {}).get("lods", [{}])[0].get("size_m") if val else None
        rows.append({
            "asset_id": aid, "species": veg["species_id"], "botanical_name": veg["botanical_name"], "category": veg["category"],
            "strategy": f"{veg['strategy']['type']}/{veg['strategy'].get('archetype') or veg['strategy'].get('source_id')}",
            "seed": rec["seed"], "variation": veg["variation"], "size_m": size,
            "build_seconds": build["seconds"], "lods": lods,
            "validation": {"status": val["status"], "errors": val["errors"], "warnings": val["warnings"]} if val else None,
            "reproducible": rep["identical"] if rep else None,
            "previews": build.get("previews", []),
            "browser": f"dist/runtime/browser-check/{aid}.png" if (ROOT / "dist/runtime/browser-check" / f"{aid}.png").exists() else None,
        })
    return rows


def write(ids=None) -> Path:
    rows = collect(ids)
    out = ROOT / "dist" / "runtime"
    out.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    (out / "vegetation-report.json").write_text(json.dumps({"generatedAt": stamp, "assets": rows}, indent=2) + "\n")
    md = [f"# Vegetation factory report ({stamp})", "",
          "| asset | strategy | size w x h x d (m) | LOD0 / LOD1 / LOD2 triangles | LOD0 / LOD1 / LOD2 MB | draw calls | validation | reproducible |",
          "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        if "lods" not in r:
            md.append(f"| {r['asset_id']} | {r['status']} |||||||")
            continue
        tri = " / ".join(str(l["triangles"]) for l in r["lods"])
        mb = " / ".join(f"{l['bytes'] / 1e6:.2f}" for l in r["lods"])
        dc = r["lods"][0]["draw_calls"] if r["lods"] else "-"
        size = " x ".join(f"{v:.1f}" for v in r["size_m"]) if r["size_m"] else "-"
        v = r["validation"]
        vs = f"{v['status']} ({v['errors']} err, {v['warnings']} warn)" if v else "-"
        md.append(f"| {r['asset_id']} | {r['strategy']} | {size} | {tri} | {mb} | {dc} | {vs} | {r['reproducible']} |")
    md += ["", "Technical validation only; visual approval is a separate human review (see previews)."]
    (out / "vegetation-report.md").write_text("\n".join(md) + "\n")
    return out / "vegetation-report.md"
