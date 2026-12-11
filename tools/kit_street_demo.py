"""Demo street (Boston/NY) composed from Megascans kits for tools/kit-demo.mjs.

Usage: python3 tools/kit_street_demo.py out.json [sidewalk_surface] [curb_kit] [curb_step_m]
       node tools/kit-demo.mjs compose out.json /tmp/street
"""
import json,sys,math

P='kit.bld.ne.ms_mb_'
place=[]; boxes=[]
SW=0.15  # sidewalk top
def tr(x,z,rot,ox,oz):
    # rotate local (x,z) about origin by rot deg (Y axis), then offset
    r=math.radians(rot); c,s=math.cos(r),math.sin(r)
    return ox + c*x + s*z, oz - s*x + c*z
def building(ox,oz,rot,floors,bays,w,sep_w=0.5,depth=12,wall="#8f8479"):
    y=SW; x=0
    for kit,bmap,sep,h in floors:
        x=0
        for b in bays:
            if sep is not None:
                px,pz=tr(x,0,rot,ox,oz); place.append({"kit":P+kit,"piece":sep,"pos":[px,y,pz],"rotY":rot}); x+=sep_w
            px,pz=tr(x,0,rot,ox,oz); place.append({"kit":P+kit,"piece":bmap[b],"pos":[px,y,pz],"rotY":rot}); x+=w[b]
        if sep is not None:
            px,pz=tr(x,0,rot,ox,oz); place.append({"kit":P+kit,"piece":sep,"pos":[px,y,pz],"rotY":rot}); x+=sep_w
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
    return W,H
A=lambda ox,oz,rot: building(ox,oz,rot,[("ground_floor_kit_a",{5:0,4:1},3,4.0),("2nd_floor_kit_a",{4:0,5:1},2,3.5),
        ("4th_floor_kit_c",{5:0,4:1},4,4.0),("4th_floor_kit_c",{5:0,4:1},4,4.0),("5th_floor_kit_a",{5:0,4:1},4,2.5)],[5,4,4,5],{5:5,4:4},wall="#b9b3a8")
B=lambda ox,oz,rot: building(ox,oz,rot,[("1st_floor_kit_a",{'a':0,'b':1},4,3.5),("2nd_floor_kit_b",{'a':0,'b':1},4,3.5),("2nd_floor_kit_b",{'a':1,'b':0},4,3.5),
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
S='kit.street.ms_'
def prop(k,x,z,rot=0,y=SW): place.append({"kit":S+k,"piece":0,"pos":[x,y,z],"rotY":rot})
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
    place.append({"kit":CURB,"piece":0,"pos":[cx,0,5.0],"rotY":0}); 
    place.append({"kit":CURB,"piece":0,"pos":[cx+STEP,0,15.0],"rotY":180}); cx+=STEP
views=[{"name":"hero","pos":[20,1.75,4.6],"target":[60,6.5,9.5],"fov":58},
       {"name":"high","pos":[-10,14,10],"target":[45,4,10],"fov":50},
       {"name":"props","pos":[30.5,1.4,7.6],"target":[36,0.6,3.6],"fov":50},{"name":"ped","pos":[3,1.7,4.2],"target":[30,7,8],"fov":60},
       {"name":"road","pos":[-6,4.5,10],"target":[30,7,7],"fov":55},
       {"name":"brick","pos":[34,2.2,13],"target":[38,6,0],"fov":60},
       {"name":"curb","pos":[10,1.2,9],"target":[14,0,4],"fov":50}]
L={"width":1920,"height":1080,"sun":[0.62,0.55,0.55],"ground":"#3d3c3b","extent":140,"place":place,"boxes":boxes,"views":views}
json.dump(L,open(sys.argv[1],'w')); print(len(place),'pieces', north, L0)
