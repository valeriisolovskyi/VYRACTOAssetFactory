"""Blender helpers shared by all generators: scene reset, PBR materials, a mesh builder with
world-scale UVs, glTF export, statistics and Cycles preview renders.

Coordinate convention: generators work in Blender space (Z up, metres). The glTF exporter
converts to glTF space (+Y up). glTF +Z ("front" in the VYRACTO asset guide) is Blender -Y,
so FRONT below is (0, -1, 0).
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix

FRONT = Vector((0, -1, 0))


# ---------------------------------------------------------------- scene

def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.objects, bpy.data.lights, bpy.data.cameras):
        for item in list(block):
            block.remove(item)


def collection(name: str) -> bpy.types.Collection:
    col = bpy.data.collections.get(name) or bpy.data.collections.new(name)
    if col.name not in bpy.context.scene.collection.children:
        bpy.context.scene.collection.children.link(col)
    return col


# ---------------------------------------------------------------- materials

@dataclass
class MatSpec:
    name: str
    color: tuple = (0.8, 0.8, 0.8, 1.0)
    rough: float = 0.8
    metal: float = 0.0
    tex: dict | None = None  # {"base": path, "orm": path, "normal": path}
    tile_m: float = 1.0      # world size of one texture tile (UV scale for box mapping)
    emissive: tuple | None = None
    emissive_strength: float = 1.0
    alpha_clip: bool = False
    double_sided: bool = False
    normal_strength: float = 1.0
    vertex_color: bool = False
    emissive_from_base: bool = False  # emissive texture = base colour texture (lit interiors)


def make_material(spec: MatSpec) -> bpy.types.Material:
    m = bpy.data.materials.new(spec.name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Base Color"].default_value = spec.color
    bsdf.inputs["Roughness"].default_value = spec.rough
    bsdf.inputs["Metallic"].default_value = spec.metal
    if spec.color[3] < 1.0:
        bsdf.inputs["Alpha"].default_value = spec.color[3]
        try:
            m.surface_render_method = "BLENDED"
        except AttributeError:
            pass
    if spec.emissive:
        bsdf.inputs["Emission Color"].default_value = (*spec.emissive, 1.0)
        bsdf.inputs["Emission Strength"].default_value = spec.emissive_strength
    if spec.tex:
        def img_node(path, non_color):
            img = bpy.data.images.load(str(path), check_existing=True)
            if non_color:
                img.colorspace_settings.name = "Non-Color"
            node = nt.nodes.new("ShaderNodeTexImage")
            node.image = img
            return node
        base = img_node(spec.tex["base"], False)
        if spec.color[:3] != (1.0, 1.0, 1.0) and spec.color != (0.8, 0.8, 0.8, 1.0):
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            nt.links.new(base.outputs["Color"], mix.inputs[6])
            mix.inputs[7].default_value = spec.color
            nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        elif spec.vertex_color:
            vc = nt.nodes.new("ShaderNodeVertexColor")
            vc.layer_name = "Color"
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            nt.links.new(base.outputs["Color"], mix.inputs[6])
            nt.links.new(vc.outputs["Color"], mix.inputs[7])
            nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        else:
            nt.links.new(base.outputs["Color"], bsdf.inputs["Base Color"])
        if spec.emissive_from_base:
            nt.links.new(base.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = spec.emissive_strength
        if spec.alpha_clip:
            # glTF exporter recognises Math(Round) on alpha as alphaMode MASK (cutoff 0.5).
            rnd = nt.nodes.new("ShaderNodeMath")
            rnd.operation = "ROUND"
            nt.links.new(base.outputs["Alpha"], rnd.inputs[0])
            nt.links.new(rnd.outputs[0], bsdf.inputs["Alpha"])
        if "orm" in spec.tex:
            orm = img_node(spec.tex["orm"], True)
            sep = nt.nodes.new("ShaderNodeSeparateColor")
            nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
            nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
            nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        if "normal" in spec.tex:
            nrm = img_node(spec.tex["normal"], True)
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nm.inputs["Strength"].default_value = spec.normal_strength
            nt.links.new(nrm.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    m.use_backface_culling = not spec.double_sided
    m["vyr_tile_m"] = spec.tile_m
    return m


# ---------------------------------------------------------------- mesh builder

def _v(p) -> np.ndarray:
    return np.asarray(p, dtype=np.float64)


@dataclass
class MeshBuilder:
    """Collects polygons per material; UVs are world-scale planar projections unless given."""
    mats: dict  # name -> MatSpec
    verts: list = field(default_factory=list)
    faces: list = field(default_factory=list)
    face_mat: list = field(default_factory=list)
    face_uv: list = field(default_factory=list)
    face_smooth: list = field(default_factory=list)
    custom_normals: dict = field(default_factory=dict)  # face index -> list of loop normals
    loop_colors: dict = field(default_factory=dict)     # face index -> list of RGB per loop (baked AO / tint)

    def _uv_auto(self, pts: list[np.ndarray], n: np.ndarray, mat: str) -> list[tuple]:
        s = 1.0 / max(self.mats[mat].tile_m, 1e-6)
        ax = int(np.argmax(np.abs(n)))
        out = []
        for p in pts:
            if ax == 2:
                out.append((p[0] * s, p[1] * s))
            elif ax == 1:
                out.append((p[0] * s * (1 if n[1] < 0 else -1), p[2] * s))
            else:
                out.append((p[1] * s * (1 if n[0] > 0 else -1), p[2] * s))
        return out

    def poly(self, pts, mat: str, normal=None, uv=None, smooth=False, loop_normals=None, colors=None) -> int:
        pts = [_v(p) for p in pts]
        n = np.cross(pts[1] - pts[0], pts[2] - pts[0])
        if len(pts) > 3:
            n = n + np.cross(pts[2] - pts[0], pts[3] - pts[0])
        if normal is not None and np.dot(n, _v(normal)) < 0:
            pts = pts[::-1]
            if uv is not None:
                uv = uv[::-1]
            if loop_normals is not None:
                loop_normals = loop_normals[::-1]
            if colors is not None:
                colors = colors[::-1]
            n = -n
        ln = np.linalg.norm(n)
        if ln < 1e-12:
            return -1
        n = n / ln
        base = len(self.verts)
        self.verts.extend(pts)
        self.faces.append(list(range(base, base + len(pts))))
        self.face_mat.append(mat)
        self.face_uv.append(uv if uv is not None else self._uv_auto(pts, n, mat))
        self.face_smooth.append(smooth)
        if loop_normals is not None:
            self.custom_normals[len(self.faces) - 1] = loop_normals
        if colors is not None:
            self.loop_colors[len(self.faces) - 1] = colors
        return len(self.faces) - 1

    def rect(self, origin, u, v, w, h, mat, normal=None, uv=None):
        o, u, v = _v(origin), _v(u), _v(v)
        return self.poly([o, o + u * w, o + u * w + v * h, o + v * h], mat, normal if normal is not None else np.cross(u, v), uv)

    def box(self, lo, hi, mat, skip=(), mat_faces: dict | None = None):
        """Axis-aligned box; skip any of '+x','-x','+y','-y','+z','-z'."""
        x0, y0, z0 = lo
        x1, y1, z1 = hi
        f = {
            "+x": ([(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)], (1, 0, 0)),
            "-x": ([(x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1)], (-1, 0, 0)),
            "+y": ([(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)], (0, 1, 0)),
            "-y": ([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], (0, -1, 0)),
            "+z": ([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], (0, 0, 1)),
            "-z": ([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)], (0, 0, -1)),
        }
        for k, (pts, n) in f.items():
            if k in skip:
                continue
            self.poly(pts, (mat_faces or {}).get(k, mat), normal=n)

    def cylinder(self, base, height, r0, r1, sides, mat, caps=True, uv_scale=1.0):
        bx, by, bz = base
        circ = 2 * math.pi * max(r0, r1)
        for i in range(sides):
            a0, a1 = 2 * math.pi * i / sides, 2 * math.pi * (i + 1) / sides
            p = [(bx + r0 * math.cos(a0), by + r0 * math.sin(a0), bz), (bx + r0 * math.cos(a1), by + r0 * math.sin(a1), bz),
                 (bx + r1 * math.cos(a1), by + r1 * math.sin(a1), bz + height), (bx + r1 * math.cos(a0), by + r1 * math.sin(a0), bz + height)]
            uv = [(i / sides * circ * uv_scale, 0), ((i + 1) / sides * circ * uv_scale, 0),
                  ((i + 1) / sides * circ * uv_scale, height * uv_scale), (i / sides * circ * uv_scale, height * uv_scale)]
            mid = (a0 + a1) / 2
            self.poly(p, mat, normal=(math.cos(mid), math.sin(mid), 0), uv=uv, smooth=True)
        if caps:
            for z, r, nz in ((bz, r0, -1), (bz + height, r1, 1)):
                pts = [(bx + r * math.cos(2 * math.pi * i / sides), by + r * math.sin(2 * math.pi * i / sides), z) for i in range(sides)]
                self.poly(pts, mat, normal=(0, 0, nz))

    def wall(self, origin, u, w, h, openings, mat, normal=None):
        """Planar wall (u = horizontal unit axis, up = +Z) minus rectangular openings
        [(u0, v0, u1, v1), ...] given in wall-local metres. Emits the remaining wall cells."""
        o, u = _v(origin), _v(u)
        v = np.array([0.0, 0.0, 1.0])
        nrm = _v(normal) if normal is not None else np.cross(u, v)
        us = sorted({0.0, w, *[x for op in openings for x in (op[0], op[2])]})
        vs = sorted({0.0, h, *[y for op in openings for y in (op[1], op[3])]})
        for i in range(len(us) - 1):
            for j in range(len(vs) - 1):
                cu, cv = (us[i] + us[i + 1]) / 2, (vs[j] + vs[j + 1]) / 2
                if any(op[0] <= cu <= op[2] and op[1] <= cv <= op[3] for op in openings):
                    continue
                self.rect(o + u * us[i] + v * vs[j], u, v, us[i + 1] - us[i], vs[j + 1] - vs[j], mat, normal=nrm)

    def reveal(self, origin, u, op, depth, mat, sill_mat=None, normal=None):
        """Four inner faces of a recessed opening (wall-local op = (u0, v0, u1, v1))."""
        o, u = _v(origin), _v(u)
        v = np.array([0.0, 0.0, 1.0])
        n = _v(normal) if normal is not None else np.cross(u, v)
        d = -n * depth
        u0, v0, u1, v1 = op
        a, b = o + u * u0 + v * v0, o + u * u1 + v * v0
        c, e = o + u * u1 + v * v1, o + u * u0 + v * v1
        self.poly([a, b, b + d, a + d], sill_mat or mat, normal=v)       # sill (faces up)
        self.poly([e, c, c + d, e + d], mat, normal=-v)                    # head (faces down)
        self.poly([a, e, e + d, a + d], mat, normal=u)                     # left jamb faces +u
        self.poly([b, c, c + d, b + d], mat, normal=-u)                    # right jamb faces -u

    def build(self, name: str, materials: dict, col=None) -> bpy.types.Object:
        mesh = bpy.data.meshes.new(name)
        order = list(dict.fromkeys(self.face_mat))
        mesh.from_pydata([tuple(p) for p in self.verts], [], self.faces)
        for mname in order:
            mesh.materials.append(materials[mname])
        idx = {m: i for i, m in enumerate(order)}
        mesh.polygons.foreach_set("material_index", [idx[m] for m in self.face_mat])
        mesh.polygons.foreach_set("use_smooth", self.face_smooth)
        uvl = mesh.uv_layers.new(name="UVMap")
        flat = [c for uv in self.face_uv for xy in uv for c in xy]
        uvl.data.foreach_set("uv", flat)
        if self.loop_colors:
            ca = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")
            cols = []
            for fi, f in enumerate(self.faces):
                c = self.loop_colors.get(fi)
                for k in range(len(f)):
                    rgb = c[k] if c is not None else (1.0, 1.0, 1.0)
                    cols.extend((*rgb, 1.0))
            ca.data.foreach_set("color", cols)
            mesh.color_attributes.active_color = ca
        mesh.validate(clean_customdata=False)
        if self.custom_normals:
            loop_normals = []
            for fi, poly in enumerate(mesh.polygons):
                cn = self.custom_normals.get(fi)
                if cn is None:
                    loop_normals.extend([tuple(poly.normal)] * poly.loop_total)
                else:
                    loop_normals.extend([tuple(x) for x in cn])
            mesh.normals_split_custom_set(loop_normals)
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        (col or bpy.context.scene.collection).objects.link(obj)
        return obj


def merge_by_distance(obj, dist=1e-4):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(obj.data)
    bm.free()


# ---------------------------------------------------------------- stats and export

def mesh_stats(objs) -> dict:
    tris, verts, mats = 0, 0, set()
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    deps = bpy.context.evaluated_depsgraph_get()
    for o in objs:
        if o.type != "MESH":
            continue
        ev = o.evaluated_get(deps)
        me = ev.to_mesh()
        me.calc_loop_triangles()
        tris += len(me.loop_triangles)
        verts += len(me.vertices)
        mats |= {m.name for m in me.materials if m}
        if len(me.vertices):
            co = np.empty(len(me.vertices) * 3)
            me.vertices.foreach_get("co", co)
            co = co.reshape(-1, 3) @ np.array(o.matrix_world)[:3, :3].T + np.array(o.matrix_world)[:3, 3]
            lo, hi = np.minimum(lo, co.min(0)), np.maximum(hi, co.max(0))
        ev.to_mesh_clear()
    size = (hi - lo) if np.isfinite(lo).all() else np.zeros(3)
    # report in glTF axes: x, y(up), z
    return {"triangles": int(tris), "vertices": int(verts), "materials": sorted(mats),
            "bbox_min_gltf": [round(lo[0], 4), round(lo[2], 4), round(-hi[1], 4)],
            "bbox_max_gltf": [round(hi[0], 4), round(hi[2], 4), round(-lo[1], 4)],
            "dimensions_m": {"width_x": round(size[0], 3), "height_y": round(size[2], 3), "depth_z": round(size[1], 3)}}


def export_glb(objs, path: Path, animations: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format="GLB", use_selection=True, export_apply=True,
        export_yup=True, export_texcoords=True, export_normals=True, export_tangents=False,
        export_materials="EXPORT", export_image_format="AUTO", export_cameras=False,
        export_lights=False, export_animations=animations, export_extras=True,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False, export_attributes=True,
        **({"export_skins": True, "export_animation_mode": "ACTIONS", "export_force_sampling": True,
            "export_influence_nb": 4, "export_all_influences": False, "export_def_bones": False,
            "export_anim_single_armature": True, "export_reset_pose_bones": True} if animations else {}),
    )


# ---------------------------------------------------------------- preview rendering

def setup_world(sun_elev_deg=28.0, sun_azim_deg=215.0, strength=1.0):
    scn = bpy.context.scene
    world = bpy.data.worlds.new("sky")
    scn.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    sky = nt.nodes.new("ShaderNodeTexSky")
    for t in ("MULTIPLE_SCATTERING", "SINGLE_SCATTERING", "NISHITA", "HOSEK_WILKIE"):
        try:
            sky.sky_type = t
            break
        except TypeError:
            continue
    try:
        sky.sun_elevation = math.radians(sun_elev_deg)
        sky.sun_rotation = math.radians(sun_azim_deg)
        sky.sun_disc = False
        sky.altitude = 50
    except AttributeError:
        pass
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 0.35 * strength
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 4.2 * strength
    sun.angle = math.radians(0.8)
    sun.color = (1.0, 0.93, 0.84)
    so = bpy.data.objects.new("sun", sun)
    scn.collection.objects.link(so)
    so.rotation_euler = (math.radians(90 - sun_elev_deg), 0, math.radians(sun_azim_deg))
    return so


def camera(loc, target, lens=35.0, ortho_scale=None):
    cam = bpy.data.cameras.new("cam")
    cam.lens = lens
    cam.clip_end = 2000
    if ortho_scale:
        cam.type = "ORTHO"
        cam.ortho_scale = ortho_scale
    obj = bpy.data.objects.new("cam", cam)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = loc
    d = Vector(target) - Vector(loc)
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = obj
    return obj


def render(path: Path, w=1280, h=800, samples=48, transparent=False, exposure=0.0):
    scn = bpy.context.scene
    scn.render.engine = "CYCLES"
    scn.cycles.device = "CPU"
    scn.cycles.samples = samples
    scn.cycles.use_denoising = True
    scn.cycles.max_bounces = 6
    scn.render.resolution_x, scn.render.resolution_y = w, h
    scn.render.film_transparent = transparent
    scn.render.image_settings.file_format = "PNG"
    scn.render.image_settings.color_mode = "RGBA" if transparent else "RGB"
    try:
        scn.view_settings.view_transform = "AgX"
        scn.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    scn.view_settings.exposure = exposure
    scn.render.filepath = str(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.render.render(write_still=True)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, default=str) + "\n", encoding="utf-8")
