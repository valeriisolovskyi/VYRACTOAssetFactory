#!/usr/bin/env bash
# Fill public/ with the district demo's runtime data and build a static demo (dist/).
#   tools/pack.sh <asset dir>... 
# Each asset dir holds <id>/ folders with one LOD0 GLB (optimized: <id>/opt/*_LOD0.glb preferred),
# e.g. the showroom fab_update batch and a factory work/ dir. Only ids named in src/kits.ts are copied.
# Ground textures: python3 tools/district/bake_ground.py public/ground (run from the repo root).
# Wardrobe: not copied; the demo reads ../editor/wardrobe/ (the avatar editor demo next to it) or
# public/wardrobe/ (tools/pack-demo.sh output of the editor).
# Fab / Megascans GLBs are internal-only: public/models/ is git-ignored, never commit it.
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -ge 1 ] || { echo "usage: tools/pack.sh <asset dir>..." >&2; exit 2; }
mkdir -p public/models
ids=$(grep -oE "'(bld|veg|prop)\.[a-z0-9_.]+'" src/kits.ts | tr -d "'" | sort -u)
missing=0
for id in $ids; do
  found=""
  for d in "$@"; do
    for cand in "$d/$id"/opt/*_LOD0.glb "$d/$id"/*_LOD0*.glb; do
      [ -f "$cand" ] && { found="$cand"; break 2; }
    done
  done
  if [ -n "$found" ]; then cp "$found" "public/models/$id.glb"; else echo "missing: $id"; missing=$((missing+1)); fi
done
echo "assets: $(ls public/models | wc -l) copied, $missing missing"
[ -f public/ground/ground.json ] || python3 ../../tools/district/bake_ground.py public/ground
npm run build
du -sh dist
