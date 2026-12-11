# Generate one fab_import recipe per Megascans plant variant (VarA..), picking LOD0/LOD1 meshes inside the plant budget.
# usage: python3 gen_ms_recipes.py <map.json>  map: {source_dir: [slug, title, listing_id, biome]}
import json,glob,re,copy,os,sys
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
sys.path.insert(0, os.getcwd())
from factory import fab_paths  # same path-safety policy as the importer
T=json.load(open("assets/veg.plant.ms_lady_palm_a/asset.json"))
M=json.load(open(sys.argv[1])); made=[]
for d,(slug,title,lid,biome) in M.items():
    src=fab_paths.source_dir(d)
    g=[str(p) for p in (fab_paths.source_glob(src,"standard/*_nonUE.gltf",recursive=False) or fab_paths.source_glob(src,"*.gltf",recursive=False))]
    if not g: print("NO GLTF",d); continue
    rel=os.path.relpath(g[0],str(src))
    G=json.load(open(g[0])); acc=G["accessors"]; tris={}
    for n in G["nodes"]:
        if "mesh" in n: tris[n.get("name","")]=sum(acc[q["indices"]]["count"]//3 for q in G["meshes"][n["mesh"]]["primitives"] if "indices" in q)
    groups={}
    for k,t in tris.items():
        m=re.search(r"_Var([A-Z]+)(_LOD\d)?$",k)
        groups.setdefault(m.group(1) if m else "_",[]).append((k,t))
    for v,chain in sorted(groups.items()):
        chain.sort(key=lambda x:-x[1])
        l0=[c for c in chain if 150<=c[1]<=12000]
        if not l0: continue
        k0,t0=l0[0]; rest=[c for c in chain if c[1]<t0 and c[1]>=60]
        k1,t1=(rest[0] if rest else (k0,t0)); dec=round(2900/t1,3) if t1>3000 else None
        nid=f"veg.plant.ms_{slug}_" + ("a" if v=="_" else "var"+v.lower())
        q=copy.deepcopy(T); q.pop("preview",None)
        q.update(id=nid,file_stem=nid.replace(".","_"),name=f"{title} variant {v} (Megascans)",description=f"Scanned {title}, variant {v}.",
                 district={"coastal":"D02","northeast":"NE"}.get(biome,"ALL"),tags={"biome":{"coastal":"coastal_subtropical","northeast":"temperate_northeast"}.get(biome,"coastal_subtropical+temperate_northeast")})
        esc=lambda k: re.escape(k)+"$"
        q["params"]={"kind":"model","source_dir":d,"model_glob":rel,"material":"source","select":{"0":"^"+esc(k0),"1":"^"+esc(k1)}}
        if dec: q["params"]["decimate"]={"1":dec}
        q["source"].update(origin=f"https://www.fab.com/listings/{lid}",title=title,local_dir=f"third_party/fab/{d}")
        q["license"]["third_party"][0].update(id=lid,name=title,url=f"https://www.fab.com/listings/{lid}")
        os.makedirs(f"assets/{nid}",exist_ok=True); json.dump(q,open(f"assets/{nid}/asset.json","w"),indent=2); made.append(nid)
print(len(made)); open("/tmp/new_var_ids","w").write(" ".join(made))
