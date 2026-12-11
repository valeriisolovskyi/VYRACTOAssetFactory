#!/bin/bash
# usage: tools/kits/repro.sh <out.json> <kit_id> [...]
# Rebuilds each kit with the same pipeline (tools/kits/pipeline.sh) and compares the sha256 of every
# optimised LOD with the hashes recorded before the rebuild. Writes {checked_at, kits:{id:{identical,first,second}}}.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; out=$1; shift
hashes() { (cd "$ROOT/work/$1/opt" 2>/dev/null && sha256sum *.glb | sort -k2) ; }
tmp=$(mktemp -d)
for id in "$@"; do
  hashes "$id" > "$tmp/$id.1"
  KIT_LOGS="$tmp/logs" "$ROOT/tools/kits/pipeline.sh" "$id" >/dev/null
  hashes "$id" > "$tmp/$id.2"
done
python3 - "$out" "$tmp" "$@" <<'P'
import json, sys, datetime, pathlib
out, tmp, ids = sys.argv[1], pathlib.Path(sys.argv[2]), sys.argv[3:]
parse = lambda p: {l.split()[1]: l.split()[0] for l in p.read_text().splitlines() if l.strip()}
kits = {}
for i in ids:
    a, b = parse(tmp / f'{i}.1'), parse(tmp / f'{i}.2')
    exit_ok = (tmp / 'logs' / f'{i}.log').read_text().strip().endswith('EXIT 0')
    kits[i] = {'identical': bool(a) and a == b and exit_ok, 'first': a, 'second': b, 'rebuild_exit_ok': exit_ok}
json.dump({'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'method': 'rebuild with tools/kits/pipeline.sh, compare sha256 of every work/<id>/opt LOD', 'kits': kits}, open(out, 'w'), indent=1)
print(json.dumps({k: v['identical'] for k, v in kits.items()}))
P
