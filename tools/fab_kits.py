"""Write fab_import kit recipes (assets/kit.*) from a Megascans manifest.

Usage: python3 tools/fab_kits.py factory/data/megascans_kits_manifest.json
Manifest: json list of {uid,title,zip,size} (zip = Fab gltf *_ue_mid.zip name).
"""
import json, re, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
man = json.load(open(sys.argv[1]))
for m in man:
    m.setdefault('src_dir', m['zip'].replace('_ue_mid.zip', ''))
AUTH = re.compile(r'Modular|Curb|Median|Sidewalk|Stairs|Fence|Barrier|Foundation|Wall|Trim|Roof|Gable|Floor|Balcony|Entrance|Window|Door|Corner|Detail|Pillar', re.I)
BLD = re.compile(r'Modular Building|Urban Modular Building', re.I)
def slug(t):
    t = re.sub(r'^Urban Modular Building ', 'umb ', t)
    t = re.sub(r'^Modular Building ', 'mb ', t)
    return re.sub(r'[^a-z0-9]+', '_', t.lower()).strip('_')
seen = {}
out = []
for m in man:
    base = slug(m['title'])
    seen[base] = seen.get(base, 0) + 1
    idx = chr(ord('a') + seen[base] - 1)
    bld = bool(BLD.search(m['title']))
    aid = f"{'kit.bld.ne' if bld else 'kit.street'}.ms_{base}_{idx}"
    pivot = 'authored' if AUTH.search(m['title']) else 'base_centre'
    rec = {
        "id": aid, "name": f"{m['title']} ({idx.upper()}, Megascans kit)",
        "category": "kit/building" if bld else "kit/street", "district": "NE" if bld else "ALL",
        "version": "0.1.0", "generator": "fab_import", "seed": 0, "file_stem": aid.replace('.', '_'),
        "lods": [0, 1, 2] if bld else [0, 1],
        "params": {"kind": "kit", "source_dir": m['src_dir'], "model_glob": "*_tier_2.gltf",
                   "piece_pivot": pivot, "gap_m": 0.5, **({"texture_px": 1024} if pivot == "base_centre" else {}),
                   # integrated-GPU budget (docs/PERF.md): LOD1 ~30 %, LOD2 ~8 % of the scan's triangles
                   "decimate": {"1": 0.3, "2": 0.08} if bld else {"1": 0.25}},
        "budget_class": "building_kit" if bld else "street_kit",
        "pivot": "kit", "front": "+Z", "texture_max_px": 1024, "normal_max_px": 1024,
        "lod_texture_max_px": {"1": 512, "2": 256} if bld else {"1": 256},
        "source": {"type": "fab", "origin": f"https://www.fab.com/listings/{m['uid']}", "title": m['title'],
                   "local_dir": f"third_party/fab/{m['src_dir']}", "redistributable": False},
        "license": {"spdx": "LicenseRef-Fab-Standard", "attribution": None, "third_party": [{
            "id": m['uid'], "name": m['title'], "url": f"https://www.fab.com/listings/{m['uid']}",
            "license": "LicenseRef-Fab-Standard", "tier": "professional",
            "notes": "Not redistributable standalone; never commit source or built GLB (docs/FAB.md)."}]},
        "engine": {"suggested_id": None, "replaces": None, "notes": "Modular kit: one node per piece; node translation is preview layout only."},
        "description": f"Megascans {m['title']}: scanned modular pieces, {('snapping origin kept' if pivot=='authored' else 'each piece base-centred')}.",
        "tags": {"biome": "temperate_northeast" if bld else "any_urban"},
    }
    d = ROOT / 'assets' / aid
    d.mkdir(parents=True, exist_ok=True)
    (d / 'asset.json').write_text(json.dumps(rec, indent=2) + '\n')
    out.append(aid)
print('\n'.join(out))
