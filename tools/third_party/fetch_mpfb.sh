#!/usr/bin/env bash
# Fetches the CC0 MakeHuman/MPFB2 data (base mesh hm08, shape targets, rigs, weights, skin masks)
# into work/third_party/mpfb2 at a pinned commit. Only files under src/mpfb/data are used, all
# released as CC0 (LICENSE.ASSETS.md in that repository). MPFB2's Python code is GPL and is NOT
# imported by the factory; factory/mh.py is an independent loader for the data formats.
set -euo pipefail
REPO=https://github.com/makehumancommunity/mpfb2
COMMIT=3dd4b202ab5c2f1ac47e391d89302e0258ca3803
DEST="$(cd "$(dirname "$0")/../.." && pwd)/work/third_party/mpfb2"
if [ -f "$DEST/.commit" ] && [ "$(cat "$DEST/.commit")" = "$COMMIT" ]; then echo "mpfb2 data present ($COMMIT)"; exit 0; fi
rm -rf "$DEST" && mkdir -p "$DEST"
git -C "$DEST" init -q
git -C "$DEST" remote add origin "$REPO"
git -C "$DEST" fetch -q --depth 1 origin "$COMMIT"
git -C "$DEST" checkout -q FETCH_HEAD
echo "$COMMIT" > "$DEST/.commit"
echo "fetched mpfb2 data $COMMIT -> $DEST"
