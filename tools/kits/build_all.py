"""Unzip staged Megascans kit zips into third_party/fab/ and build every kit not built yet.

Usage: python3 tools/kits/build_all.py <zip_dir> [workers] [--loop]
  zip_dir: folder with the *_ue_mid.zip downloads (e.g. staged from the laptop's Downloads)
  Kits in tools/kits/priority.txt (optional) go first. Logs: work/kitlogs/<id>.log (EXIT n).
  --loop: repeat every 90 s until every manifest entry has a log (for zips that arrive later).
"""
import json, subprocess, sys, time, zipfile
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
MAN = ROOT / 'factory/data/megascans_kits_manifest.json'
LOGS = ROOT / 'work/kitlogs'
sys.path.insert(0, str(ROOT / 'tools'))

def ids():
    # fab_kits writes recipes and prints ids in manifest order
    out = subprocess.run([sys.executable, str(ROOT / 'tools/fab_kits.py'), str(MAN)], capture_output=True, text=True, check=True).stdout.split()
    return out

def once(up: Path, workers: str):
    man = json.load(open(MAN)); aids = ids(); LOGS.mkdir(parents=True, exist_ok=True)
    todo = []
    for m, aid in zip(man, aids):
        z = up / m['zip']; d = ROOT / 'third_party/fab' / m['zip'].replace('_ue_mid.zip', '')
        if (LOGS / f'{aid}.log').exists() or not z.exists() or z.stat().st_size != m['size']:
            continue
        if not d.exists():
            zipfile.ZipFile(z).extractall(d)
        todo.append(aid)
    pf = Path(__file__).with_name('priority.txt')
    pri = [l.strip() for l in pf.read_text().splitlines() if l.strip()] if pf.exists() else []
    todo.sort(key=lambda a: pri.index(a) if a in pri else len(pri))
    print(len(todo), 'to build', flush=True)
    subprocess.run(['xargs', '-P', workers, '-n', '1', str(Path(__file__).with_name('pipeline.sh'))], input='\n'.join(todo).encode())
    return len(man), len(list(LOGS.glob('*.log')))

if __name__ == '__main__':
    up = Path(sys.argv[1]); workers = next((a for a in sys.argv[2:] if a.isdigit()), '4')
    while True:
        total, done = once(up, workers)
        if '--loop' not in sys.argv or done >= total:
            break
        time.sleep(90)
