"""Cycles concept render of a factory avatar (built in this session from its recipe id) (offline look-dev, not the runtime look).

python tools/render_concept.py <asset_id> <out_dir> [clip] [frame]
Adds subsurface scattering to the skin, soft studio lighting and depth of field.
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

glb, out = sys.argv[1], Path(sys.argv[2])
clip = sys.argv[3] if len(sys.argv) > 3 else "idle"
frame = int(sys.argv[4]) if len(sys.argv) > 4 else 20
out.mkdir(parents=True, exist_ok=True)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from factory import run as frun  # noqa: E402
asset_id = str(glb)            # here: an asset id, built in this Blender session
frun.build(asset_id, False)
scn = bpy.context.scene
arm = next(o for o in scn.objects if o.type == "ARMATURE")
act = bpy.data.actions.get(clip)
arm.animation_data.action = act
if hasattr(arm.animation_data, "action_slot") and len(getattr(act, "slots", [])):
    arm.animation_data.action_slot = act.slots[0]
scn.frame_set(frame)

# skin: subsurface + slightly softer spec
for o in scn.objects:
    if o.type != "MESH":
        continue
    for m in o.data.materials:
        if m is None or not m.use_nodes:
            continue
        b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if b is None:
            continue
        if o.name.endswith("LOD0") and "strands" not in m.name and "tee" not in m.name:
            b.inputs["Subsurface Weight"].default_value = 0.35
            b.inputs["Subsurface Radius"].default_value = (1.0, 0.4, 0.22)
            b.inputs["Subsurface Scale"].default_value = 0.008
        if "strands" in m.name:
            b.inputs["Roughness"].default_value = 0.45
            if "Coat Weight" in b.inputs:
                pass

# world + lights
w = bpy.data.worlds.new("w")
scn.world = w
w.use_nodes = True
bg = w.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = (0.55, 0.62, 0.7, 1)
bg.inputs["Strength"].default_value = 0.45


def area(name, loc, energy, size, color, target=(0, 0, 1.45)):
    ld = bpy.data.lights.new(name, "AREA")
    ld.energy = energy
    ld.size = size
    ld.color = color
    lo = bpy.data.objects.new(name, ld)
    scn.collection.objects.link(lo)
    lo.location = loc
    d = Vector(target) - Vector(loc)
    lo.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


# figure faces -Y in Blender after glTF import? glTF +Z forward -> Blender -Y. Character front = -Y.
area("key", (-1.4, -2.2, 2.4), 260, 1.8, (1.0, 0.93, 0.85))
area("fill", (2.0, -1.8, 1.6), 90, 2.5, (0.85, 0.9, 1.0))
area("rim", (0.8, 2.2, 2.4), 300, 1.2, (1.0, 0.95, 0.9))

# backdrop: curved floor
bpy.ops.mesh.primitive_plane_add(size=30, location=(0, 0, 0))
floor = bpy.context.active_object
fm = bpy.data.materials.new("floor")
fm.use_nodes = True
fm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.32, 0.31, 0.3, 1)
fm.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
floor.data.materials.append(fm)

scn.render.engine = "CYCLES"
scn.cycles.device = "CPU"
scn.cycles.samples = 96
scn.cycles.use_denoising = True
scn.view_settings.view_transform = "Standard"
scn.view_settings.exposure = -0.2


# head position from the armature
hb = arm.pose.bones.get("head")
head = arm.matrix_world @ hb.head if hb else Vector((0, 0, 1.6))
eye = head + Vector((0, -0.06, 0.1))


def shoot(name, cam_loc, target, lens, w, h, fstop=None):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    co = bpy.data.objects.new(name, cd)
    scn.collection.objects.link(co)
    co.location = cam_loc
    co.rotation_euler = (Vector(target) - Vector(cam_loc)).to_track_quat("-Z", "Y").to_euler()
    if fstop:
        cd.dof.use_dof = True
        cd.dof.focus_distance = (Vector(target) - Vector(cam_loc)).length
        cd.dof.aperture_fstop = fstop
    scn.camera = co
    scn.render.resolution_x, scn.render.resolution_y = w, h
    scn.render.filepath = str(out / f"{name}.png")
    bpy.ops.render.render(write_still=True)


shoot("portrait_34", eye + Vector((-0.45, -1.05, 0.03)) + Vector((0, 0, -0.04)), eye + Vector((0, 0, -0.04)), 85, 900, 1100, 4.0)
shoot("full_body", Vector((-1.1, -3.6, 1.15)), Vector((0, 0, 0.92)), 50, 900, 1300, 5.6)
