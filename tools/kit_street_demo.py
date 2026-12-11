"""Demo street (Boston/NY) composed from Megascans kits for tools/kit-demo.mjs.

Usage: python3 tools/kit_street_demo.py out.json [sidewalk_surface] [curb_kit] [curb_step_m]
       node tools/kit-demo.mjs compose out.json /tmp/street
"""
import json,sys,math

P='kit.bld.ne.ms_mb_'
place=[]; boxes=[]; slots=[]; BUILD=[]; BID_SCREEN={}
import os
ANCH=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','factory','data','kit_slots.json')))['pieces']
STREET='ne_demo_st'
PALETTE=[('#1d3557','#f1faee'),('#7f1d1d','#fde68a'),('#14532d','#ecfccb'),('#3b0764','#fae8ff'),('#7c2d12','#ffedd5'),('#0c4a6e','#e0f2fe')]
BID=[0]
def add_slot(id,type,pos,rot,size,content,**kw):
    d={"id":id,"type":type,"pos":[round(v,3) for v in pos],"rotY":rot,"size":[round(v,3) for v in size],"content":content}; d.update(kw); slots.append(d)

SW=0.15  # sidewalk top
def tr(x,z,rot,ox,oz):
    # rotate local (x,z) about origin by rot deg (Y axis), then offset
    r=math.radians(rot); c,s=math.cos(r),math.sin(r)
    return ox + c*x + s*z, oz - s*x + c*z
def building(ox,oz,rot,floors,bays,w,sep_w=0.5,depth=12,wall="#8f8479",shops=True):
    BID[0]+=1; bid="b%02d"%BID[0]; nshop=0
    y=SW; x=0
    for kit,bmap,sep,h in floors:
        x=0
        for b in bays:
            if sep is not None:
                px,pz=tr(x,0,rot,ox,oz); place.append({"kit":P+kit,"piece":sep,"pos":[px,y,pz],"rotY":rot,"g":"b%02d"%BID[0]}); x+=sep_w
            px,pz=tr(x,0,rot,ox,oz); place.append({"kit":P+kit,"piece":bmap[b],"pos":[px,y,pz],"rotY":rot,"g":"b%02d"%BID[0]})
            a=ANCH.get("%s%s#%d"%(P,kit,bmap[b]),{}).get("storefront")
            if a and shops:
                nshop+=1; sid="%s.%s.shop%d"%(STREET,bid,nshop); bg,fg=PALETTE[(BID[0]*3+nshop)%len(PALETTE)]
                for kind,v in a.items():
                    if kind=="awning":
                        x0a,x1a=v["x"]; px2,pz2=tr(x+(x0a+x1a)/2,0.06,rot,ox,oz)
                        add_slot(sid+".awning","awning",[px2,y+v["y"],pz2],rot,[x1a-x0a,v["depth"]],{"bg":bg,"fg":"#f5f5f4"},depth=v["depth"],drop=v["drop"])
                    else:
                        cx_,cy_,cz_=v["center"]; px2,pz2=tr(x+cx_,cz_,rot,ox,oz)
                        t={"sign":("SHOP %s-%d"%(bid.upper(),nshop),"STOREFRONT FOR SALE",sid),"display":("YOUR","WINDOW DISPLAY","HERE")}[kind]
                        add_slot(sid+"."+kind,kind,[px2,y+cy_,pz2],rot,v["size"],{"bg":bg,"fg":fg,"title":t[0],"sub":t[1],"foot":t[2]})
            x+=w[b]
        if sep is not None:
            px,pz=tr(x,0,rot,ox,oz); place.append({"kit":P+kit,"piece":sep,"pos":[px,y,pz],"rotY":rot,"g":"b%02d"%BID[0]}); x+=sep_w
        y+=h
    W=x; H=y-SW
    def box(cx,cz,sx,sy,sz,cy,color):
        px,pz=tr(cx,cz,rot,ox,oz)
        if rot%180: sx,sz=sz,sx
        boxes.append({"size":[sx,sy,sz],"pos":[px,cy,pz],"color":color,"rough":1})
    box(W/2,-1.0-depth/2,W-0.4,H-0.1,depth,SW+H/2,"#141518")           # dark interior
    box(0.15,-0.9-depth/2,0.3,H,depth+0.6,SW+H/2,wall)                 # party walls
    box(W-0.15,-0.9-depth/2,0.3,H,depth+0.6,SW+H/2,wall)
    box(W/2,-0.4-depth/2,W,0.3,depth+0.8,SW+H+0.15,"#3b3835")          # roof slab
    BUILD.append((bid,ox,oz,rot,W,H))
    return W,H
A=lambda ox,oz,rot: building(ox,oz,rot,[("ground_floor_kit_a",{5:0,4:1},3,4.0),("2nd_floor_kit_a",{4:0,5:1},2,3.5),
        ("4th_floor_kit_c",{5:0,4:1},4,4.0),("4th_floor_kit_c",{5:0,4:1},4,4.0),("5th_floor_kit_a",{5:0,4:1},4,2.5)],[5,4,4,5],{5:5,4:4},wall="#b9b3a8")
B=lambda ox,oz,rot: building(ox,oz,rot,[("ground_floor_kit_b",{'a':0,'b':0},4,3.5),("2nd_floor_kit_b",{'a':0,'b':1},4,3.5),("2nd_floor_kit_b",{'a':1,'b':0},4,3.5),
        ("3rd_floor_kit_e",{'a':0,'b':0},1,3.5)],['a','b','a','b','a','b'],{'a':2,'b':2},wall="#a77f5f")
C=lambda ox,oz,rot: building(ox,oz,rot,[("base_kit_b",{'a':0,'b':2,'c':3},1,4.0),("1st_floor_kit_f",{'a':1,'b':2,'c':3},0,3.0),("1st_floor_kit_f",{'a':2,'b':3,'c':2},0,3.0),
        ("4th_floor_trim_kit_a",{'a':0,'b':0,'c':0},1,0.75)],['a','b','c'],{'a':4,'b':4,'c':4},wall="#9c6f58")
D=lambda ox,oz,rot: building(ox,oz,rot,[("foundation_kit_a",{'a':0,'b':1,'c':2},3,2.5),("1st_floor_kit_e",{'a':3,'b':3,'c':3},2,4.07),
        ("1st_floor_trim_kit_a",{'a':0,'b':0,'c':0},1,1.0),("2nd_floor_kit_c",{'a':0,'b':0,'c':0},1,3.11),("2nd_floor_kit_c",{'a':0,'b':0,'c':0},1,3.11),
        ("4th_floor_kit_b",{'a':0,'b':0,'c':0},3,3.5)],['a','b','c','a'],{'a':3,'b':3,'c':3},wall="#a9a39a")
x=0
for f in (A,B,C,D,B,A,D,C): w,_=f(x,0,0); x+=w
north=x
x=north
for f in (C,A,D,B,C,D,A,B): w,_=f(x,20,180); x-=w
L0=min(0,x)
A(north+5.2,-0.25,-90)   # closes the street view
# --- ad slots (placeholder content, no brands) ---
AD={"bg":"#111827","fg":"#facc15"}
nad=[0]
def ad(type,bid,pos,rot,size,**kw):
    nad[0]+=1; aid="%s.%s.ad%d"%(STREET,bid,nad[0])
    lab={"billboard":"BILLBOARD 2:1","poster":"POSTER 2:3","bus_panel":"BUS STOP 2:3","screen":"SCREEN 16:9"}[type]
    add_slot(aid,type,pos,rot,size,dict(AD,title="AD SPACE",sub=lab+" - AVAILABLE",foot=aid),**kw)
for bid,ox,oz,rot,W,H in BUILD:
    if rot not in (0,180): continue
    if H<12:   # low warehouse (C): rooftop billboard + posters on the blank bay
        px,pz=tr(W/2,-3.0,rot,ox,oz); ad("billboard",bid,[px,SW+H+0.3+2.2+1.5,pz],rot,[6.0,3.0],post=2.2)
        px,pz=tr(2.5,0.22,rot,ox,oz); ad("poster",bid,[px,SW+1.75,pz],rot,[1.2,1.8])
    elif W>20 and BID_SCREEN.setdefault(rot,bid)==bid:   # first big plaster block per side: blade screen
        px,pz=tr(10.25,1.85,rot,ox,oz); ad("screen",bid,[px,SW+6.2,pz],rot+90,[3.2,1.8])
# bus shelter (boxes) with an ad panel at its end
def shelter(x0,z0):
    boxes.append({"size":[4.2,0.08,1.5],"pos":[x0+2.1,SW+2.45,z0],"color":"#2b2e33","rough":0.5})
    boxes.append({"size":[4.2,2.2,0.03],"pos":[x0+2.1,SW+1.3,z0-0.72],"color":"#9fb4c2","rough":0.1})
    for xx in (x0+0.05,x0+4.15):
        for zz in (z0-0.7,z0+0.7): boxes.append({"size":[0.08,2.45,0.08],"pos":[xx,SW+1.22,zz],"color":"#2b2e33","rough":0.5})
    boxes.append({"size":[2.0,0.08,0.4],"pos":[x0+2.1,SW+0.45,z0-0.45],"color":"#4b5563","rough":0.6})
    ad("bus_panel","street",[x0-0.06,SW+1.35,z0],-90,[1.2,1.8])
shelter(44,3.4)
S='kit.street.ms_'
def prop(k,x,z,rot=0,y=SW): place.append({"kit":S+k,"piece":0,"pos":[x,y,z],"rotY":rot,"g":"props"})
for side,zc,r in ((0,4.25,0),(1,15.75,180)):
    for i,xx in enumerate(range(4,int(north)-4,7)):
        xs=xx+(3 if side else 0)
        if i%3==0: prop('parking_meter_a' if i%2 else 'parking_meter_b',xs,zc,r)
        if i%4==1: prop('fire_hydrant_b' if side else 'fire_hydrant_a',xs,zc+(-0.1 if side else 0.1),r)
        if i%4==2: prop('trash_can_a' if i%8==2 else 'trash_can_b',xs,zc+(0.3 if side else -0.3),r)
        if i%5==3: prop('metal_bollard_b',xs,zc+(0.2 if side else -0.2),r); prop('metal_bollard_b',xs+1.4,zc+(0.2 if side else -0.2),r)
        if i%6==4: prop('urban_european_park_bench_wood_large_02_a',xs,(15.2 if side else 4.8)-(-1 if side else 1)*0.9,r)
for xx in range(9,int(north),23): prop('metal_manhole_cover_a',xx,7.5+(xx%3),0,y=0.012)

# sidewalks + road
SURF=sys.argv[2] if len(sys.argv)>2 else 'concrete_sidewalk_uhrofcig'
boxes.append({"size":[north-L0+40,SW,5],"pos":[(north+L0)/2,SW/2,2.5],"surf":SURF,"tile":2,"tint":"#c9c4bc"})
boxes.append({"size":[north-L0+40,SW,5],"pos":[(north+L0)/2,SW/2,17.5],"surf":SURF,"tile":2,"tint":"#c9c4bc"})
boxes.append({"size":[north-L0+40,0.02,10.6],"pos":[(north+L0)/2,0.0,10],"surf":"asphalt_road_tiggcjdo","tile":3})
CURB=sys.argv[3] if len(sys.argv)>3 else 'kit.street.ms_modular_curb_b'
STEP=float(sys.argv[4]) if len(sys.argv)>4 else 6
cx=L0-20
while cx<north+20:
    place.append({"kit":CURB,"piece":0,"pos":[cx,0,5.0],"rotY":0,"g":"curb"}); 
    place.append({"kit":CURB,"piece":0,"pos":[cx+STEP,0,15.0],"rotY":180,"g":"curb"}); cx+=STEP
views=[{"name":"bshops","pos":[25.5,1.7,8.5],"target":[30,2.4,0],"fov":60},{"name":"billboard","pos":[36,2.5,14],"target":[44,10,-2],"fov":60},{"name":"slots","pos":[33,2.0,8.5],"target":[46,3.2,1.5],"fov":62},{"name":"shops","pos":[8,1.8,9.5],"target":[14,2.6,0],"fov":62},{"name":"hero","pos":[20,1.75,4.6],"target":[60,6.5,9.5],"fov":58},
       {"name":"high","pos":[-10,14,10],"target":[45,4,10],"fov":50},
       {"name":"props","pos":[30.5,1.4,7.6],"target":[36,0.6,3.6],"fov":50},{"name":"ped","pos":[3,1.7,4.2],"target":[30,7,8],"fov":60},
       {"name":"road","pos":[-6,4.5,10],"target":[30,7,7],"fov":55},
       {"name":"brick","pos":[34,2.2,13],"target":[38,6,0],"fov":60},
       {"name":"curb","pos":[10,1.2,9],"target":[14,0,4],"fov":50}]
L={"width":1920,"height":1080,"sun":[0.62,0.55,0.55],"ground":"#3d3c3b","extent":140,"place":place,"boxes":boxes,"views":views,"slots":slots,"optimize":os.environ.get("KIT_OPT","1")=="1","lod_dist":[0,25,80],"slot_cull_m":60,"tier":os.environ.get("KIT_TIER","high")}
json.dump(L,open(sys.argv[1],'w'))
# engine-facing slot manifest: what can be bought, where, at which size
man={"version":1,"street":STREET,"slots":[{k:v for k,v in sl.items() if k!="content"} | {"aspect":round(sl["size"][0]/sl["size"][1],3),"group":sl["id"].rsplit(".",1)[0]} for sl in slots]}
json.dump(man,open(os.path.splitext(sys.argv[1])[0]+'.slots.json','w'),indent=1); print(len(place),'pieces', north, L0)
