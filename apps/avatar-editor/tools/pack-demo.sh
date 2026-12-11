#!/usr/bin/env bash
# Static demo of the editor: vite build + wardrobe GLBs (KTX2 files copied as they are; PNG ones get WebP textures, geometry untouched, so the
# _ZONE attribute stays exact). Output: dist/ (serve it with any static server, e.g. under /editor/).
#   tools/pack-demo.sh <factory glb dir with index.json>
set -euo pipefail
SRC="${1:?usage: pack-demo.sh <glb dir>}"
cd "$(dirname "$0")/.."
rm -rf public/wardrobe && mkdir -p public/wardrobe/glb
for f in "$SRC"/*.glb; do
  if grep -q KHR_texture_basisu <(head -c 65536 "$f"); then
    cp "$f" public/wardrobe/glb/   # already meshopt + KTX2 (glb_opt)
  else
    npx --yes @gltf-transform/cli@4.5.1 webp "$f" "public/wardrobe/glb/$(basename "$f")" --quality 88 >/dev/null
  fi
done
node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
d.items = d.items.filter((i) => fs.existsSync("public/wardrobe/glb/" + i.file.replace(/^.*\//, "")));
for (const i of d.items) i.file = "glb/" + i.file.replace(/^.*\//, "");
console.log("index entries with a GLB:", d.items.length);
fs.writeFileSync("public/wardrobe/index.json", JSON.stringify(d, null, 1));
' "$SRC/index.json"
npm run build
du -sh dist
