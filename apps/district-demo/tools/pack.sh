#!/usr/bin/env bash
# Pack the district demo's assets and build the static demo (dist/).
#   tools/pack.sh --target internal|public [--recipes <dir>]... <asset dir>...
# Asset gating, required/optional lists and the report: tools/pack.mjs (docs: README "Packaging").
# A missing or rejected REQUIRED asset stops here with a non-zero exit, before anything is built.
# --target internal = Val's own machine only (Fab Standard content allowed, never publish the result);
# --target public  = anything published (Fab Standard content is rejected).
# Ground textures: tools/district/bake_ground.py (procedural, own licence). Wardrobe: read from the
# avatar editor demo next to it (../editor/wardrobe/), not copied.
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/pack.mjs "$@"
[ -f public/ground/ground.json ] || python3 ../../tools/district/bake_ground.py public/ground
rm -rf dist
npm run build
if [ -f public/models/INTERNAL-ONLY.txt ]; then
  echo "dist/ is an INTERNAL build (Fab Standard content): do not publish it." >&2
fi
du -sh dist
