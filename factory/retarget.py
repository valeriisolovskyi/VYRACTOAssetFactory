"""Retarget Quaternius Universal Animation Library clips (CC0) onto the factory's game_engine rig.

Source: UAL1_Standard.glb / UAL2_Standard.glb (Quaternius, CC0 1.0), fetched into
work/third_party/quaternius/ (see tools/third_party/SOURCES.md). Both rigs use UE-style bone names.

Method (per bone, world space, after a global orientation fix G):
    T_f = S_f * S_r^-1 * A^-1 * T_r
S_r / S_f: source rest / frame rotation, T_r: target rest, A: minimal rotation taking the source rest
bone direction onto the target rest bone direction (absorbs A-pose vs T-pose differences).
Pelvis translation is scaled by the hip-height ratio. Results are written as local quaternions.
"""
from __future__ import annotations

from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

ROOT = Path(__file__).resolve().parents[1]
UAL_DIR = ROOT / "work" / "third_party" / "quaternius"
NAME_MAP = {"Head": "head"}

LEGS_HALF = {f"{b}_{s}": 0.45 for b in ("thigh", "calf", "foot") for s in ("l", "r")}

# clip name in our runtime -> (source file, source action)
DEFAULT_CLIPS = {
    # relaxed standing idle (UAL Idle_Loop is a wide game stance); its head shake is damped
    # relaxed standing idle: UAL idles share a wide, knee-bent game stance, so the legs and the
    # pelvis drop are blended halfway back to the rest stance; the head shake of Idle_No is damped
    "idle": ("UAL2_Standard.glb", "Idle_No_Loop", {"damp": {"neck_01": 0.15, "head": 0.1, **LEGS_HALF}, "pelvis_drop": 0.4}),
    "idle_game": ("UAL1_Standard.glb", "Idle_Loop"),
    "walk": ("UAL1_Standard.glb", "Walk_Formal_Loop"),
    "walk_casual": ("UAL1_Standard.glb", "Walk_Loop"),
    "run": ("UAL1_Standard.glb", "Jog_Fwd_Loop"),
    "talk": ("UAL1_Standard.glb", "Idle_Talking_Loop"),
    "phone": ("UAL2_Standard.glb", "Idle_TalkingPhone_Loop"),
    "fold_arms": ("UAL2_Standard.glb", "Idle_FoldArms_Loop"),
    "sit": ("UAL1_Standard.glb", "Sitting_Idle_Loop"),
    "dance": ("UAL1_Standard.glb", "Dance_Loop"),
}

_SRC_CACHE: dict = {}


def _import_source(fname: str):
    if fname in _SRC_CACHE and _SRC_CACHE[fname][0].name in bpy.data.objects:
        return _SRC_CACHE[fname]
    before = set(bpy.data.objects)
    acts_before = set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=str(UAL_DIR / fname))
    new = [o for o in bpy.data.objects if o not in before]
    arm = next(o for o in new if o.type == "ARMATURE")
    for o in new:
        if o.type == "MESH":
            o.hide_render = True
    acts = {a.name: a for a in bpy.data.actions if a not in acts_before}
    for a in acts.values():
        a.use_fake_user = False
    _SRC_CACHE[fname] = (arm, acts, new)
    return _SRC_CACHE[fname]


def _world_rot(obj, pb=None, rest=False):
    if pb is None:
        return obj.matrix_world.to_quaternion()
    m = pb.bone.matrix_local if rest else pb.matrix
    return (obj.matrix_world @ m).to_quaternion()


def _world_head(obj, pb, rest=False):
    m = pb.bone.matrix_local if rest else pb.matrix
    return obj.matrix_world @ m.to_translation()


def _frame_axes(obj, bones, rest):
    """(right, up, forward) of a skeleton from hips and spine."""
    hl = _world_head(obj, bones["thigh_l"], rest)
    hr = _world_head(obj, bones["thigh_r"], rest)
    pel = _world_head(obj, bones["pelvis"], rest)
    neck = _world_head(obj, bones["neck_01"], rest)
    x = (hl - hr).normalized()            # towards character's left
    up = (neck - pel)
    up = (up - x * up.dot(x)).normalized()
    fwd = up.cross(x).normalized()
    return Matrix((x, up, fwd)).transposed()


CHILD = {"pelvis": "spine_01", "spine_01": "spine_02", "spine_02": "spine_03", "spine_03": "neck_01",
         "neck_01": ("Head", "head"), "clavicle": "upperarm", "upperarm": "lowerarm", "lowerarm": "hand",
         "hand": "middle_01", "thigh": "calf", "calf": "foot", "foot": "ball"}


def _bone_dir(obj, bones, name, G):
    """Rest direction of a bone from its own head to its main child's head (world space), so that
    importer bone-axis conventions do not matter. Falls back to the bone's Y axis."""
    base, side = (name[:-2], name[-2:]) if name[-2:] in ("_l", "_r") else (name, "")
    child = CHILD.get(base)
    for c in ((child,) if isinstance(child, str) else (child or ())):
        cn = c + side
        if cn in bones:
            d = obj.matrix_world.to_3x3() @ (bones[cn].bone.head_local - bones[name].bone.head_local)
            break
    else:
        if base.split("_")[0] in ("index", "middle", "ring", "pinky", "thumb"):
            num = int(base.split("_")[1])
            cn = f"{base.split('_')[0]}_{num + 1:02d}{side}"
            if cn in bones:
                d = obj.matrix_world.to_3x3() @ (bones[cn].bone.head_local - bones[name].bone.head_local)
            else:
                d = obj.matrix_world.to_3x3() @ (bones[name].bone.matrix_local.to_3x3() @ Vector((0, 1, 0)))
        else:
            d = obj.matrix_world.to_3x3() @ (bones[name].bone.matrix_local.to_3x3() @ Vector((0, 1, 0)))
    if G is not None:
        d = G @ d
    return d.normalized()


def retarget(rig, clips: dict | None = None, fps: int = 30) -> dict:
    clips = clips or DEFAULT_CLIPS
    scn = bpy.context.scene
    scn.render.fps = fps
    tb = rig.pose.bones
    out = {"actions": []}
    rig.animation_data_create()
    for pb in tb:
        pb.rotation_mode = "QUATERNION"
    for clip, spec in clips.items():
        fname, src_name = spec[0], spec[1]
        opts = spec[2] if len(spec) > 2 else {}
        damp = opts.get("damp", {})
        src, acts, _ = _import_source(fname)
        if src_name not in acts:
            continue
        sb = src.pose.bones
        src.animation_data_create()
        # rest frames of both skeletons (rest pose = armature rest, independent of the action)
        G = _frame_axes(rig, tb, True) @ _frame_axes(src, sb, True).inverted()
        Gq = G.to_quaternion()
        pairs = []
        for s in sb:
            t = NAME_MAP.get(s.name, s.name)
            if t in tb and "leaf" not in s.name:
                pairs.append((s, tb[t]))
        info = {}
        for s, t in pairs:
            S_r = Gq @ _world_rot(src, s, True)
            T_r = _world_rot(rig, t, True)
            sd = _bone_dir(src, sb, s.name, G)
            td = _bone_dir(rig, tb, t.name, None)
            A = sd.rotation_difference(td)
            info[t.name] = (S_r, T_r, A)
        hip_s = (_world_head(src, sb["pelvis"], True) - src.matrix_world.to_translation()).z
        hip_t = (_world_head(rig, tb["pelvis"], True) - rig.matrix_world.to_translation()).z
        scale = hip_t / hip_s if hip_s > 1e-6 else 1.0
        pel_rest_s = _world_head(src, sb["pelvis"], True)
        pel_rest_t = _world_head(rig, tb["pelvis"], True)

        action = acts[src_name]
        for tr in list(src.animation_data.nla_tracks):
            src.animation_data.nla_tracks.remove(tr)
        src.animation_data.action = action
        if hasattr(src.animation_data, "action_slot") and len(getattr(action, "slots", [])):
            src.animation_data.action_slot = action.slots[0]
        f0, f1 = (int(round(v)) for v in action.frame_range)
        act = bpy.data.actions.new(clip)
        act.use_fake_user = True
        rig.animation_data.action = act
        if hasattr(rig.animation_data, "action_slot") and len(getattr(act, "slots", [])):
            rig.animation_data.action_slot = act.slots[0]
        order = [pb for pb in tb if pb.name in info]
        order.sort(key=lambda pb: len(pb.parent_recursive))
        for k, f in enumerate(range(f0, f1 + 1)):
            scn.frame_set(f)
            desired = {}
            for s, t in pairs:
                S_r, T_r, A = info[t.name]
                S_f = Gq @ _world_rot(src, s)
                desired[t.name] = S_f @ S_r.inverted() @ A.inverted() @ T_r
            rw = rig.matrix_world.to_quaternion()
            for pb in order:
                Rr_b = pb.bone.matrix_local.to_quaternion()
                R_b = rw.inverted() @ desired[pb.name]                 # armature space
                if pb.parent is not None:
                    par = pb.parent
                    Rr_p = par.bone.matrix_local.to_quaternion()
                    R_p = rw.inverted() @ desired[par.name] if par.name in desired else Rr_p
                    q = (Rr_p.inverted() @ Rr_b).inverted() @ R_p.inverted() @ R_b
                else:
                    q = Rr_b.inverted() @ R_b
                if pb.name in damp:
                    q = Quaternion().slerp(q.normalized(), damp[pb.name])
                pb.rotation_quaternion = q.normalized()
                pb.keyframe_insert("rotation_quaternion", frame=k + 1, group=pb.name)
            # pelvis translation (armature space offset -> pelvis bone local)
            d = G @ (_world_head(src, sb["pelvis"]) - pel_rest_s) * scale
            if "pelvis_drop" in opts:
                d.z *= opts["pelvis_drop"]
            d_arm = rig.matrix_world.to_3x3().inverted() @ d
            pel = tb["pelvis"]
            par_r = pel.parent.bone.matrix_local.to_quaternion() if pel.parent else Quaternion()
            pel.location = pel.bone.matrix_local.to_quaternion().inverted() @ d_arm if not pel.parent else \
                (pel.bone.matrix_local.to_3x3().inverted() @ d_arm)
            pel.keyframe_insert("location", frame=k + 1, group="pelvis")
        n = f1 - f0 + 1
        out[clip] = {"frames": n, "seconds": round((n - 1) / fps, 3), "source": f"Quaternius UAL {fname} :: {src_name} (CC0)"}
        out["actions"].append(act)
        rig.animation_data.action = None
    # drop source rigs
    for fname, (arm, acts, objs) in list(_SRC_CACHE.items()):
        for o in objs:
            if o.name in bpy.data.objects:
                bpy.data.objects.remove(o, do_unlink=True)
        for a in acts.values():
            if a.users == 0:
                bpy.data.actions.remove(a)
    _SRC_CACHE.clear()
    out["fps"] = fps
    return out
