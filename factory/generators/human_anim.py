"""Procedural, loopable locomotion clips for the game_engine skeleton: 'walk' (in place, with the
forward speed recorded in the GLB extras so the engine moves the root) and 'idle'.

Motion is described as absolute armature-space rotation deltas per bone (W_b, relative to the
rest pose); legs are solved with analytic two-bone IK against foot trajectories, so planted feet
do not slide when the character moves at the recorded speed. Basis rotations are then
q_basis = R_b^-1 * W_parent^-1 * W_b * R_b  (R_b = rest orientation of the bone).
Character faces -Y in Blender (glTF +Z).
"""
from __future__ import annotations

import math

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

FPS = 30
FWD = Vector((0, -1, 0))
UP = Vector((0, 0, 1))


def rot_between(a: Vector, b: Vector) -> Quaternion:
    a, b = a.normalized(), b.normalized()
    return a.rotation_difference(b)


def axis_angle(axis, ang) -> Quaternion:
    return Quaternion(Vector(axis).normalized(), ang)


class Skeleton:
    def __init__(self, rig):
        self.rig = rig
        self.bones = rig.data.bones
        self.rest = {b.name: b.matrix_local.copy() for b in self.bones}
        self.R = {n: m.to_quaternion() for n, m in self.rest.items()}
        self.head = {n: m.translation.copy() for n, m in self.rest.items()}
        self.tail = {b.name: b.tail_local.copy() for b in self.bones}
        self.parent = {b.name: (b.parent.name if b.parent else None) for b in self.bones}
        self.dir = {n: (self.tail[n] - self.head[n]).normalized() for n in self.head}
        self.len = {n: (self.tail[n] - self.head[n]).length for n in self.head}
        self.order = [b.name for b in self.bones]  # parents come before children

    def basis(self, W: dict) -> dict:
        out = {}
        for n in self.order:
            wb = W.get(n, None)
            p = self.parent[n]
            wp = self._abs(W, p)
            wb = wb if wb is not None else wp
            out[n] = self.R[n].inverted() @ wp.inverted() @ wb @ self.R[n]
        return out

    def _abs(self, W, n):
        while n is not None:
            if n in W:
                return W[n]
            n = self.parent[n]
        return Quaternion()


def two_bone(H: Vector, T: Vector, l1: float, l2: float, pole: Vector) -> tuple[Vector, Vector]:
    """Knee position for hip H, ankle target T; returns (knee, clamped ankle)."""
    d = T - H
    dist = min(d.length, (l1 + l2) * 0.999)
    dist = max(dist, abs(l1 - l2) + 1e-4)
    u = d.normalized()
    T = H + u * dist
    a = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
    a = max(-1.0, min(1.0, a))
    ang = math.acos(a)
    pn = (pole - u * pole.dot(u)).normalized()
    K = H + (u * math.cos(ang) + pn * math.sin(ang)) * l1
    return K, T


class Motion:
    def __init__(self, sk: Skeleton, male: bool, style: dict | None = None):
        self.sk = sk
        self.male = male
        self.st = style or {}
        s = sk
        self.l_thigh = {x: s.len[f"thigh_{x}"] for x in "lr"}
        self.l_calf = {x: s.len[f"calf_{x}"] for x in "lr"}
        self.ank = {x: s.head[f"foot_{x}"] for x in "lr"}
        self.ball = {x: s.head[f"ball_{x}"] for x in "lr"}
        self.hip = {x: s.head[f"thigh_{x}"] for x in "lr"}
        self.leg_len = sum(self.l_thigh.values()) / 2 + sum(self.l_calf.values()) / 2

    # ---------------- shared pieces
    def legs(self, W, pelvis_off: Vector, Wp: Quaternion, feet: dict):
        """feet[x] = (ball_pos, pitch, toe_bend): pitch>0 heel up around the ball, <0 toe up around the heel."""
        sk = self.sk
        for x in "lr":
            ball_target, pitch, toe = feet[x]
            ank_rest, ball_rest = self.ank[x], self.ball[x]
            r = ank_rest - ball_rest
            heel = Vector((ank_rest.x, ank_rest.y + 0.045, ball_rest.z))
            if pitch >= 0:
                A = ball_target + axis_angle((1, 0, 0), pitch) @ r
            else:
                heel_t = ball_target + (heel - ball_rest)
                A = heel_t + axis_angle((1, 0, 0), pitch) @ (ank_rest - heel)
            pelvis_rest = sk.head["pelvis"]
            H = pelvis_rest + pelvis_off + Wp @ (self.hip[x] - pelvis_rest)
            pole = (FWD + Vector((0.12 if x == "l" else -0.12, 0, 0))).normalized()
            K, A2 = two_bone(H, A, self.l_thigh[x], self.l_calf[x], pole)
            Wt = rot_between(Wp @ sk.dir[f"thigh_{x}"], K - H) @ Wp
            Wc = rot_between(Wt @ sk.dir[f"calf_{x}"], A2 - K) @ Wt
            W[f"thigh_{x}"] = Wt
            W[f"calf_{x}"] = Wc
            # keep the feet's rest toe-out, pitch them about the lateral axis
            yaw_fix = rot_between(Vector((sk.dir[f"foot_{x}"].x, sk.dir[f"foot_{x}"].y, 0)), Vector((0.12 if x == "l" else -0.12, -1, 0)))
            Wf = axis_angle((1, 0, 0), pitch) @ yaw_fix
            W[f"foot_{x}"] = Wf
            W[f"ball_{x}"] = (axis_angle((1, 0, 0), toe) @ yaw_fix) if pitch > 0 else Wf

    def arms(self, W, chest: Quaternion, swing: dict, flex: dict, spread=0.16, hand_curl=0.35):
        sk = self.sk
        for x in "lr":
            sgn = 1 if x == "l" else -1
            W[f"clavicle_{x}"] = chest @ axis_angle((0, 1, 0), sgn * math.radians(-4))
            Wc = W[f"clavicle_{x}"]
            hang = Vector((sgn * spread, 0.02, -1)).normalized()
            d_up = axis_angle((1, 0, 0), -swing[x]) @ (chest @ hang)
            Wu = rot_between(Wc @ sk.dir[f"upperarm_{x}"], d_up) @ Wc
            # twist so the elbow points backwards / palm faces the thigh
            Wu = axis_angle(d_up, sgn * math.radians(self.st.get("arm_twist", -35))) @ Wu
            W[f"upperarm_{x}"] = Wu
            k = d_up.cross(FWD).normalized()
            d_lo = axis_angle(k, flex[x]) @ d_up
            Wl = rot_between(Wu @ sk.dir[f"lowerarm_{x}"], d_lo) @ Wu
            W[f"lowerarm_{x}"] = Wl
            W[f"hand_{x}"] = Wl
            self.fingers(W, x, Wl, hand_curl)

    def fingers(self, W, x, Wh, curl):
        sk = self.sk
        # palm normal from the rest hand: across the knuckles x finger direction
        across = (sk.head[f"index_01_{x}"] - sk.head[f"pinky_01_{x}"]).normalized()
        fdir = sk.dir[f"middle_01_{x}"]
        palm = fdir.cross(across).normalized()
        if x == "r":
            palm = -palm
        for fng, amt in (("index", 0.8), ("middle", 1.0), ("ring", 1.1), ("pinky", 1.25), ("thumb", 0.35)):
            parent_w = Wh
            for seg in (1, 2, 3):
                b = f"{fng}_0{seg}_{x}"
                d = parent_w @ sk.dir[b]
                pn = parent_w @ palm
                axis = d.cross(pn).normalized()
                a = curl * amt * (0.6 if seg == 1 else 1.0)
                Wb = axis_angle(axis, a) @ parent_w
                W[b] = Wb
                parent_w = Wb

    def spine(self, W, Wp, yaw, pitch, roll, head_yaw=0.0, head_pitch=0.0, breath=0.0):
        cur = Wp
        for i, b in enumerate(("spine_01", "spine_02", "spine_03")):
            cur = axis_angle((0, 0, 1), yaw / 3) @ axis_angle((1, 0, 0), pitch / 3 + (breath if i == 2 else 0)) @ axis_angle((0, 1, 0), roll / 3) @ cur
            W[b] = cur
        neck = axis_angle((0, 0, 1), head_yaw * 0.4) @ axis_angle((1, 0, 0), head_pitch * 0.4) @ cur
        W["neck_01"] = neck
        # head: cancel most of the torso yaw/roll so the gaze stays forward
        W["head"] = axis_angle((0, 0, 1), head_yaw) @ axis_angle((1, 0, 0), head_pitch)
        return cur

    # ---------------- clips
    def walk_frame(self, p: float, stride: float, duty=0.62):
        """p in [0,1): one full cycle (two steps). Returns (W, pelvis_offset)."""
        sk = self.sk
        male = self.male
        W = {}
        tau = 2 * math.pi
        bob = self.st.get("bob", 0.018)
        dz = -0.025 - bob * 0.5 * (1 + math.cos(2 * tau * p)) + bob
        sway = self.st.get("sway", 0.018 if not male else 0.014)
        dx = sway * math.sin(tau * p)
        off = Vector((dx, 0, dz))
        yaw = math.radians(self.st.get("pelvis_yaw", 5 if male else 6)) * math.sin(tau * p + math.pi / 2)
        roll = math.radians(self.st.get("pelvis_roll", 2.5 if male else 4)) * math.sin(tau * p)
        Wp = axis_angle((0, 0, 1), yaw) @ axis_angle((0, 1, 0), roll) @ axis_angle((1, 0, 0), math.radians(-3))
        W["pelvis"] = Wp
        feet = {}
        for x, ph in (("l", 0.0), ("r", 0.5)):
            q = (p + ph) % 1.0
            lat = self.ank[x].x * 0.55 + (0.02 if x == "l" else -0.02)
            ball_rest = self.ball[x]
            half = stride * duty / 2
            if q < duty:
                s = q / duty
                y = -half + 2 * half * s
                z = 0.0
                pitch = 0.0
                if s < 0.12:
                    pitch = -math.radians(16) * (1 - s / 0.12) ** 2
                if s > 0.62:
                    pitch = math.radians(38) * ((s - 0.62) / 0.38) ** 1.6
                toe = 0.0
            else:
                s = (q - duty) / (1 - duty)
                e = 0.5 - 0.5 * math.cos(math.pi * s)
                y = half - 2 * half * e
                z = 0.075 * math.sin(math.pi * min(s * 1.15, 1)) ** 1.3
                pitch = math.radians(38) * (1 - s) ** 2 - math.radians(16) * smooth01((s - 0.55) / 0.45)
                toe = 0.0
            bt = Vector((lat + (ball_rest.x - self.ank[x].x), ball_rest.y + y, ball_rest.z + z))
            feet[x] = (bt, pitch, toe)
        self.legs(W, off, Wp, feet)
        chest = self.spine(W, Wp, -yaw * 1.9, math.radians(self.st.get("lean", 4)), -roll * 1.4,
                           head_yaw=0.0, head_pitch=math.radians(-2))
        amp = math.radians(self.st.get("arm_swing", 16 if male else 13))
        sw_l = amp * math.sin(tau * p + math.pi / 2)   # left arm forward when right leg forward
        swing = {"l": -sw_l, "r": sw_l}
        base_flex = math.radians(14 if male else 18)
        flex = {x: base_flex + max(0.0, swing[x]) * 0.6 for x in "lr"}
        self.arms(W, chest, swing, flex, spread=self.st.get("arm_spread", 0.17 if male else 0.12))
        return W, off

    def idle_frame(self, t: float, T: float):
        W = {}
        tau = 2 * math.pi
        ph = tau * t / T
        shift = 0.022 * math.sin(ph)                      # weight shift between the legs
        off = Vector((shift, 0, -0.018 - 0.004 * (1 - math.cos(2 * ph)) / 2))
        Wp = axis_angle((0, 1, 0), math.radians(-2.2) * math.sin(ph)) @ axis_angle((0, 0, 1), math.radians(2.0) * math.sin(ph + 0.7))
        W["pelvis"] = Wp
        feet = {}
        for x in "lr":
            b = self.ball[x]
            lat = self.ank[x].x * 0.6 + (b.x - self.ank[x].x)
            feet[x] = (Vector((lat, b.y + (0.04 if x == "r" else -0.02), b.z)), 0.0, 0.0)
        self.legs(W, off, Wp, feet)
        breath = math.radians(1.4) * math.sin(tau * t / (T / 2))
        chest = self.spine(W, Wp, math.radians(-2.0) * math.sin(ph + 0.7), math.radians(3), math.radians(2.5) * math.sin(ph),
                           head_yaw=math.radians(9) * math.sin(ph * 2 + 1.3) * math.sin(ph), head_pitch=math.radians(-3 + 2 * math.sin(ph * 3)),
                           breath=breath)
        s = math.radians(2.0) * math.sin(ph)
        self.arms(W, chest, {"l": s, "r": -s * 0.5}, {"l": math.radians(12), "r": math.radians(16)},
                  spread=self.st.get("arm_spread", 0.17 if self.male else 0.12), hand_curl=0.4)
        return W, off


def smooth01(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def bake_clip(rig, motion: Motion, name: str, frames: int, frame_fn) -> bpy.types.Action:
    sk = motion.sk
    rig.animation_data_create()
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    rig.animation_data.action = act
    pbs = rig.pose.bones
    for pb in pbs:
        pb.rotation_mode = "QUATERNION"
    pelvis_R = sk.R["pelvis"]
    for f in range(frames + 1):
        W, off = frame_fn(f % frames)
        B = sk.basis(W)
        for n, q in B.items():
            if n == "Root":
                continue
            pb = pbs[n]
            pb.rotation_quaternion = q
            pb.keyframe_insert("rotation_quaternion", frame=f + 1, group=n)
        # pelvis translation: armature-space offset -> bone-local (parent Root has no rotation)
        pbs["pelvis"].location = pelvis_R.inverted() @ off
        pbs["pelvis"].keyframe_insert("location", frame=f + 1, group="pelvis")
    rig.animation_data.action = None
    return act


def make_clips(rig, male: bool, style: dict | None = None) -> dict:
    sk = Skeleton(rig)
    mo = Motion(sk, male, style)
    st = style or {}
    leg = mo.leg_len
    stride = st.get("stride", (1.46 if male else 1.34) * leg / 0.86)  # two steps, metres
    period = st.get("period", 1.08 if male else 1.0)
    frames = int(round(period * FPS))
    walk = bake_clip(rig, mo, "walk", frames, lambda f: mo.walk_frame(f / frames, stride))
    T = st.get("idle_period", 4.0)
    iframes = int(round(T * FPS))
    idle = bake_clip(rig, mo, "idle", iframes, lambda f: mo.idle_frame(f / FPS, T))
    speed = stride / period
    return {"walk": {"frames": frames, "seconds": round(frames / FPS, 3), "speed_mps": round(speed, 3), "stride_m": round(stride, 3)},
            "idle": {"frames": iframes, "seconds": round(iframes / FPS, 3)}, "fps": FPS, "actions": [walk, idle]}
