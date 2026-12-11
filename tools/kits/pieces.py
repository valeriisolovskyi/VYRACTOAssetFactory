"""Print piece sizes of built kits: python3 tools/kits/pieces.py <kit id or mb_ suffix> ...  (run from repo root)"""
import json,sys,os
for k in sys.argv[1:]:
    id='kit.bld.ne.ms_mb_'+k if not k.startswith('kit.') else k
    p='work/%s/build.json'%id
    if not os.path.exists(p): print(k,'NOT BUILT'); continue
    b=json.load(open(p))
    def find(d):
        if isinstance(d,dict):
            if 'pieces' in d: return d['pieces']
            for v in d.values():
                r=find(v)
                if r: return r
    print(k,[(i,[round(x,2) for x in q['size_m']],[round(x,2) for x in q['min_m']]) for i,q in enumerate(find(b))])
