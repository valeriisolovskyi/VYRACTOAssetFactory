#!/bin/bash
# usage: tools/kits/pipeline.sh <asset_id>   build -> optimize -> validate, log in $KIT_LOGS (default work/kitlogs)
id=$1; ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
LOGS="${KIT_LOGS:-$ROOT/work/kitlogs}"; mkdir -p "$LOGS"
{ python3 factory/run.py build "$id" --no-preview && node tools/optimize.mjs "$id" && node tools/validate.mjs "$id"; echo "EXIT $?"; } > "$LOGS/$id.log" 2>&1
tail -1 "$LOGS/$id.log" | sed "s/^/$id /"
