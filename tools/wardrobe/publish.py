"""Copy built wardrobe GLBs (bodies, items, hair) to a shared folder with index.json.

    python3 tools/wardrobe/publish.py /mnt/project-files/avatars/wardrobe/glb [--opt]

--opt takes work/<id>/opt/ (meshopt + KTX2) instead of the raw Blender LOD0 GLB.
"""
import glob
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
out = Path(sys.argv[1])
opt = "--opt" in sys.argv
out.mkdir(parents=True, exist_ok=True)
idx = []
for d in sorted((ROOT / "assets").iterdir()):
    f = d / "asset.json"
    if not f.exists():
        continue
    r = json.loads(f.read_text())
    p = r.get("params", {})
    role = p.get("role")
    if role not in ("body", "item"):
        continue
    g = glob.glob(str(ROOT / "work" / r["id"] / ("opt/" if opt else "") / "*_LOD0.glb"))
    if not g:
        print("not built:", r["id"])
        continue
    dst = out / f"{r['id']}.glb"
    if not dst.exists() or os.path.getmtime(g[0]) > os.path.getmtime(dst):
        shutil.copyfile(g[0], dst)
    it = p.get("item", {})
    idx.append({"id": r["id"], "role": role, "logical": r["id"].rsplit(".", 1)[0] if role == "item" else r["id"],
                "slot": it.get("slot"), "style": it.get("style"),
                "label": it.get("label") or p.get("wardrobe", {}).get("label"),
                "body": (it.get("fits") or [r["id"]])[0], "tint": it.get("tint"), "pose": (it.get("heels") and True) or None,
                "figure": p.get("wardrobe", {}).get("figure") if role == "body" else None,
                "base_body": p.get("wardrobe", {}).get("base") if role == "body" else None,
                "file": f"{r['id']}.glb"})
note = ("LOD0 GLBs, " + ("meshopt + KTX2" if opt else "raw (PNG textures)") +
        ". Contract: docs/WARDROBE.md on branch claude/project-thread-4xiu1v. Items with pose=true carry vyr_item.pose.")
(out / "index.json").write_text(json.dumps({"note": note, "items": idx}, indent=1, ensure_ascii=False))
print(f"{len(idx)} entries -> {out}")
