"""UV-space texture painting for the NPC atlas (MakeHuman UV layout + ponytail strip).

Every texel knows its 3D rest position, normal and region (rasterised from the assembled mesh),
so anatomical and garment details are placed in 3D (eyebrows, stubble, jeans seams, pockets,
sneaker soles) while fabric/skin micro detail is generated in UV space. Output: base colour
(sRGB), ORM (glTF: R occlusion, G roughness, B metal) and a tangent-space normal map.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

from factory import mh
from factory.textures import spectral_noise

MPFB_TEX = mh.DATA / "textures"


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def srgb(c):
    return np.asarray(c, float)


# ------------------------------------------------------------------ rasteriser

def rasterise(verts: np.ndarray, faces, uvs, regions: list[int], n: int):
    """Returns pos (n,n,3), nrm (n,n,3), reg (n,n) int (-1 empty), with V up (row 0 = v 1)."""
    pos = np.zeros((n, n, 3), np.float32)
    nrm = np.zeros((n, n, 3), np.float32)
    reg = np.full((n, n), -1, np.int16)
    vn = np.zeros_like(verts)
    for f in faces:
        p = verts[f]
        fn = np.cross(p[1] - p[0], p[2] - p[0])
        if len(f) == 4:
            fn += np.cross(p[2] - p[0], p[3] - p[0])
        vn[f] += fn
    vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-12)
    for f, uv, r in zip(faces, uvs, regions):
        uv = np.asarray(uv, float)
        for tri in ((0, 1, 2), (0, 2, 3)) if len(f) == 4 else ((0, 1, 2),):
            t = np.array([[uv[i][0] * n - 0.5, (1 - uv[i][1]) * n - 0.5] for i in tri])
            x0, y0 = np.floor(t.min(0)).astype(int)
            x1, y1 = np.ceil(t.max(0)).astype(int)
            x0, y0 = max(x0, 0), max(y0, 0)
            x1, y1 = min(x1, n - 1), min(y1, n - 1)
            if x1 < x0 or y1 < y0:
                continue
            ys, xs = np.mgrid[y0:y1 + 1, x0:x1 + 1]
            (ax, ay), (bx, by), (cx, cy) = t
            den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            if abs(den) < 1e-12:
                continue
            l1 = ((by - cy) * (xs - cx) + (cx - bx) * (ys - cy)) / den
            l2 = ((cy - ay) * (xs - cx) + (ax - cx) * (ys - cy)) / den
            l3 = 1 - l1 - l2
            eps = -0.02
            inside = (l1 >= eps) & (l2 >= eps) & (l3 >= eps)
            if not inside.any():
                continue
            idx = [f[i] for i in tri]
            P = l1[..., None] * verts[idx[0]] + l2[..., None] * verts[idx[1]] + l3[..., None] * verts[idx[2]]
            N = l1[..., None] * vn[idx[0]] + l2[..., None] * vn[idx[1]] + l3[..., None] * vn[idx[2]]
            yy, xx = ys[inside], xs[inside]
            pos[yy, xx] = P[inside]
            nrm[yy, xx] = N[inside]
            reg[yy, xx] = r
    return pos, nrm, reg


def dilate(img: np.ndarray, valid: np.ndarray, px: int = 8) -> np.ndarray:
    out = img.copy()
    v = valid.copy()
    for _ in range(px):
        acc = np.zeros_like(out, dtype=np.float32)
        cnt = np.zeros(v.shape, np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
            sv = np.roll(np.roll(v, dy, 0), dx, 1)
            so = np.roll(np.roll(out, dy, 0), dx, 1)
            acc += np.where(sv[..., None] if out.ndim == 3 else sv, so, 0)
            cnt += sv
        grow = (~v) & (cnt > 0)
        if out.ndim == 3:
            out[grow] = (acc[grow] / cnt[grow][:, None]).astype(out.dtype)
        else:
            out[grow] = (acc[grow] / cnt[grow]).astype(out.dtype)
        v = v | grow
    return out


def edge_distance(mask: np.ndarray, maxd: int = 24) -> np.ndarray:
    """Approximate texel distance from the outside of a region (chessboard erosion)."""
    d = np.zeros(mask.shape, np.float32)
    cur = mask.copy()
    for i in range(maxd):
        er = cur & np.roll(cur, 1, 0) & np.roll(cur, -1, 0) & np.roll(cur, 1, 1) & np.roll(cur, -1, 1)
        d[cur & ~er] = i
        cur = er
        if not cur.any():
            break
    d[cur] = maxd
    return d


def mpfb_mask(name: str, n: int) -> np.ndarray:
    p = MPFB_TEX / f"mpfb_{name}.jpg"
    if not p.exists():
        return np.zeros((n, n))
    im = Image.open(p).convert("L").resize((n, n), Image.BILINEAR)
    return np.asarray(im, np.float32) / 255.0


# ------------------------------------------------------------------ painter

class Painter:
    def __init__(self, n: int, pos, nrm, reg, region_names, B, seed: int):
        self.n = n
        self.pos, self.nrm, self.reg = pos, nrm, reg
        self.names = region_names
        self.B = B
        self.rng = np.random.default_rng(seed)
        self.col = np.zeros((n, n, 3), np.float32)
        self.rough = np.full((n, n), 0.6, np.float32)
        self.height = np.zeros((n, n), np.float32)
        self.ao_mul = np.ones((n, n), np.float32)
        lm = B.lm
        self.eye_c = (lm["eye_l"] + lm["eye_r"]) / 2

    mh_uv = None   # (n,n,2) original MakeHuman UV per texel when painting a re-unwrapped sub-mesh

    def mh_mask(self, name):
        """MPFB region mask (MakeHuman UV space), resampled if this texture uses other UVs."""
        if self.mh_uv is None:
            return mpfb_mask(name, self.n)
        src = mpfb_mask(name, 1024)
        u = np.clip((self.mh_uv[..., 0] * 1024).astype(int), 0, 1023)
        v = np.clip(((1 - self.mh_uv[..., 1]) * 1024).astype(int), 0, 1023)
        return np.where(self.reg >= 0, src[v, u], 0).astype(np.float32)

    def mask(self, *names) -> np.ndarray:
        ids = [self.names.index(x) for x in names if x in self.names]
        return np.isin(self.reg, ids)

    def noise(self, beta=2.0, fmin=1.0, fmax=None, aniso=(1.0, 1.0)):
        return spectral_noise(self.n, self.rng, beta, fmin, fmax, aniso).astype(np.float32)

    # ---------------- skin
    def skin(self, spec: dict, male: bool):
        n = self.n
        m = self.mask("skin")
        base = srgb(spec["skin"])
        P = self.pos
        x, y, z = P[..., 0], P[..., 1], P[..., 2]
        c = self.eye_c
        h, f = z - c[2], -(y - c[1])
        lo = self.noise(2.6, 3) - 0.5
        mid = self.noise(2.0, 24) - 0.5
        hi = self.noise(1.2, 200) - 0.5
        sn = spec.get("skin_noise", 1.0)       # < 1: cleaner, stylised skin
        col = base[None, None, :] * (1 + sn * (0.07 * lo[..., None] + 0.035 * mid[..., None]))
        red = srgb(spec.get("blush", (0.72, 0.33, 0.30)))
        # flushed areas: cheeks, nose, ears, knuckles-ish (3D gaussians)
        def blob(cx, cz, cf, r):
            return np.exp(-(((np.abs(x) - cx) ** 2 + (h - cz) ** 2 + (f - cf) ** 2) / (r * r)))
        flush = spec.get("blush_amount", 1.0) * 0.35 * blob(0.04, -0.03, 0.05, 0.03) + 0.3 * blob(0.0, -0.025, 0.09, 0.018) + 0.25 * blob(0.075, -0.015, -0.03, 0.025)
        col = col * (1 - flush[..., None] * 0.35) + red * flush[..., None] * 0.35
        # lips
        lips = self.mh_mask("lips")
        lipc = srgb(spec.get("lips", base * np.array([0.84, 0.64, 0.66])))
        lips = lips * spec.get("lip_strength", 1.0)
        col = col * (1 - lips[..., None] * 0.75) + lipc * lips[..., None] * 0.75
        # under-eye / eyelid darkening and lash line
        for e in (self.B.lm["eye_l"], self.B.lm["eye_r"]):
            d = np.linalg.norm(P - e, axis=-1)
            above = (z - e[2])
            lash = smoothstep(0.0185, 0.0145, d) * smoothstep(-0.002, 0.004, above) * (f > c[1] * 0 - 0.5)
            under = smoothstep(0.03, 0.018, d) * smoothstep(0.004, -0.008, above)
            col *= (1 - 0.55 * lash[..., None])
            col *= (1 - 0.10 * under[..., None])
        # eyebrows (3D arc above each eye)
        brow = np.zeros((n, n), np.float32)
        bc = srgb(spec.get("brow", spec.get("hair_color", (0.1, 0.07, 0.05))))
        for e in (self.B.lm["eye_l"], self.B.lm["eye_r"]):
            sgn = np.sign(e[0])
            dx = (x - e[0]) * sgn                           # + outward
            u = np.clip((dx + 0.022) / 0.05, 0, 1)          # 0 inner end, 1 outer end
            curve = e[2] + 0.017 + 0.007 * np.sin(np.pi * np.clip(u * 1.15, 0, 1)) - 0.004 * u
            thick = (0.0055 if male else 0.0038) * (1.1 - 0.7 * u)
            inside = (np.abs(z - curve) < thick) & (dx > -0.024) & (dx < 0.03) & (f > -0.01)
            soft = smoothstep(thick, thick * 0.4, np.abs(z - curve)) * smoothstep(-0.026, -0.018, dx) * smoothstep(0.032, 0.022, dx)
            brow = np.maximum(brow, np.where(inside | (soft > 0), soft, 0))
        strokes = self.noise(1.0, 300, aniso=(0.3, 1.0))
        brow = brow * (0.45 + 0.55 * strokes)
        bp = spec.get("brow_paint", 0.7)  # avatar: brow cards on top, keep only a soft base
        col = col * (1 - brow[..., None] * bp) + bc * brow[..., None] * bp
        # stubble / beard shadow
        if spec.get("stubble", 0) > 0:
            mouth_z = c[2] - 0.075
            jaw = smoothstep(-0.03, -0.05, h) * smoothstep(-0.16, -0.13, h) * smoothstep(-0.05, -0.02, f) * (1 - lips)
            jaw *= 1 - smoothstep(0.012, 0.0, np.abs(h - (mouth_z - c[2])) - 0.004) * 0.0
            # upper lip moustache area
            mous = smoothstep(-0.045, -0.055, h) * smoothstep(-0.085, -0.07, h) * smoothstep(0.03, 0.01, np.abs(x)) * smoothstep(0.06, 0.08, f)
            area = np.clip(jaw + mous, 0, 1) * smoothstep(-0.02, 0.0, f + 0.06)
            dots = smoothstep(0.55, 0.8, self.noise(0.6, 400))
            st = area * (0.45 + 0.55 * dots) * spec["stubble"]
            sc = np.array([0.20, 0.19, 0.19])
            col = col * (1 - st[..., None] * 0.55) + sc * st[..., None] * 0.55
        # nails
        nails = np.maximum(self.mh_mask("fingernails"), self.mh_mask("toenails"))
        col = col * (1 - nails[..., None] * 0.6) + np.array([0.86, 0.68, 0.64]) * nails[..., None] * 0.6
        self.col[m] = np.clip(col, 0, 1)[m]
        r = 0.52 + 0.08 * mid - 0.06 * smoothstep(-0.05, 0.05, h) * smoothstep(0.03, 0.08, f) - 0.12 * lips + 0.06 * brow
        r = r - 0.25 * nails
        self.rough[m] = r[m]
        hpore = 0.6 * hi + 0.4 * (self.noise(1.0, 90) - 0.5)
        self.height[m] = (sn * hpore * 0.5 + lo * 0.4 * sn)[m]

    # ---------------- eyes
    def eyes(self, spec: dict):
        m = self.mask("eye")
        if not m.any():
            return
        P = self.pos
        out = np.zeros_like(self.col)
        rough = np.full(self.rough.shape, spec.get("eye_rough", 0.15), np.float32)
        for e in (self.B.lm["eye_l"], self.B.lm["eye_r"]):
            sel = m & (np.sign(P[..., 0]) == np.sign(e[0]))
            d = P - e
            d /= np.maximum(np.linalg.norm(d, axis=-1, keepdims=True), 1e-9)
            ang = np.arccos(np.clip(-d[..., 1], -1, 1))     # 0 at the eye's front (-Y)
            iris = smoothstep(0.50, 0.44, ang)
            pupil = smoothstep(0.2, 0.16, ang)
            ic = srgb(spec.get("iris", (0.33, 0.21, 0.12)))
            stri = self.noise(1.0, 120)
            sclera = np.array(spec.get("sclera", (0.82, 0.78, 0.74)))
            c = sclera * (1 - 0.15 * smoothstep(0.9, 1.6, ang))[..., None]
            c = c * (1 - iris[..., None]) + ic * (0.75 + 0.5 * stri)[..., None] * iris[..., None]
            c = c * (1 - 0.6 * smoothstep(0.38, 0.5, ang) * iris)[..., None]   # limbal ring
            c = c * (1 - pupil[..., None]) + np.array([0.02, 0.02, 0.02]) * pupil[..., None]
            out[sel] = c[sel]
        self.col[m] = out[m]
        self.rough[m] = rough[m]
        self.height[m] = 0

    # ---------------- hair
    def hair(self, spec: dict, skin_rgb):
        hc = srgb(spec["color"])
        m = self.mask("hair", "hair_lip")
        mp = self.mask("ponytail")
        strands = self.noise(1.0, 120, aniso=(0.12, 1.0))
        strands2 = self.noise(1.0, 400, aniso=(0.1, 1.0))
        low = self.noise(2.0, 4)
        if spec.get("flow", True):
            strands, strands2 = self._flow_strands(m | mp, spec)
        v = 0.55 + 0.35 * strands + 0.25 * strands2 + 0.15 * (low - 0.5)
        col = hc[None, None, :] * v[..., None]
        # soft hairline: fade to scalp/skin colour near the region boundary
        d = edge_distance(m | (self.reg < 0), 20)   # UV seams are not hairlines
        fade = smoothstep(1, 14, d)
        scalp = srgb(skin_rgb) * 0.8 * 0.5 + hc * 0.5
        sparse = smoothstep(0.35, 0.75, strands2 * fade + 0.4 * fade)
        c2 = scalp * (1 - sparse[..., None]) + col * sparse[..., None]
        fa = spec.get("fade", 0.0)               # clipper-short hair: skin shows between the hairs
        if spec.get("fade_low") is not None:     # barber fade: shorter (more skin) towards the bottom
            hz = self.pos[..., 2] - self.B.lm["eye_l"][2]
            fa = fa + (spec["fade_low"] - fa) * smoothstep(spec.get("fade_top_h", 0.07), spec.get("fade_bot_h", 0.0), hz)
        if np.any(fa > 0):
            dots = smoothstep(0.35, 0.75, self.noise(0.8, 500))
            sk = srgb(skin_rgb)
            k = (fa * (1 - dots))[..., None]
            c2 = c2 * (1 - k) + sk * 0.85 * k
        self.col[m] = c2[m]
        self.col[mp] = col[mp]
        hr = 0.62 + 0.18 * (1 - strands)
        self.rough[m | mp] = hr[m | mp]
        self.height[m | mp] = (strands * 0.7 + strands2 * 0.6)[m | mp]

    def _flow_strands(self, m, spec):
        """Hair strands that follow the growth direction (radial from the crown whorl, top swept
        back): line-integral convolution of fine noise along the flow projected into UV space."""
        n = self.n
        P, N = self.pos, self.nrm
        top = self.B.lm["head_top"]
        crown = np.array([spec.get("whorl_x", 0.015), top[1] + spec.get("whorl_back", 0.06), top[2] - 0.01])
        d = P - crown
        d = d - N * (d * N).sum(-1, keepdims=True)
        d /= np.linalg.norm(d, axis=-1, keepdims=True) + 1e-9
        Pu = (np.roll(P, -1, 1) - np.roll(P, 1, 1)) * 0.5
        Pv = (np.roll(P, -1, 0) - np.roll(P, 1, 0)) * 0.5
        g11, g12, g22 = (Pu * Pu).sum(-1), (Pu * Pv).sum(-1), (Pv * Pv).sum(-1)
        b1, b2 = (Pu * d).sum(-1), (Pv * d).sum(-1)
        det = g11 * g22 - g12 * g12
        ok = m & (np.abs(det) > 1e-14)
        a = np.where(ok, (g22 * b1 - g12 * b2) / np.where(ok, det, 1), 0)
        b = np.where(ok, (g11 * b2 - g12 * b1) / np.where(ok, det, 1), 0)
        ln = np.sqrt(a * a + b * b) + 1e-9
        a, b = a / ln, b / ln
        rng = self.rng
        g = spec.get("lic_grain", 1)                 # strand thickness in texels
        white = rng.random((n // g + 1, n // g + 1)).astype(np.float32).repeat(g, 0).repeat(g, 1)[:n, :n]
        yy, xx = np.nonzero(m)
        fa, fb = a[yy, xx], b[yy, xx]
        out = []
        for L, w in ((spec.get("lic_len", 14), white), (6, rng.random((n, n)).astype(np.float32))):
            acc = np.zeros(len(yy), np.float32)
            cnt = np.zeros(len(yy), np.float32)
            for st in range(-L, L + 1):
                sx = np.clip(np.round(xx + fa * st).astype(int), 0, n - 1)
                sy = np.clip(np.round(yy + fb * st).astype(int), 0, n - 1)
                inside = m[sy, sx]
                acc += np.where(inside, w[sy, sx], 0)
                cnt += inside
            v = acc / np.maximum(cnt, 1)
            v = (v - v.mean()) / (v.std() + 1e-6)
            img = np.full((n, n), 0.5, np.float32)
            img[yy, xx] = np.clip(0.5 + 0.22 * v, 0, 1)
            out.append(img)
        return out[0], out[1]

    # ---------------- garments
    def _hem(self, m, width_px=10):
        d = edge_distance(m, 26)
        return d, smoothstep(width_px, width_px - 2, d)

    def tee(self, spec: dict, region="top"):
        m = self.mask(region)
        ml = self.mask(region + "_lip")
        c = srgb(spec["color"])
        P = self.pos
        knit = self.noise(1.0, 350, aniso=(1.0, 0.25))
        heather = self.noise(1.2, 60)
        lo = self.noise(2.4, 3)
        col = c[None, None, :] * (0.92 + 0.08 * heather + 0.08 * (lo - 0.5))[..., None]
        if spec.get("stripes"):
            sc = srgb(spec["stripes"]["color"])
            per = spec["stripes"].get("period", 0.05)
            band = (np.mod(P[..., 2] / per, 1.0) < spec["stripes"].get("duty", 0.4))
            col = np.where(band[..., None], sc * (0.92 + 0.08 * heather)[..., None], col)
        if spec.get("print"):  # chest print: original simple graphic (circle + bars)
            pr = spec["print"]
            pc = srgb(pr["color"])
            ch = self.B.lm["neck_base"]
            cx, cz = P[..., 0], P[..., 2] - (ch[2] - pr.get("drop", 0.16))
            front = self.nrm[..., 1] < -0.4
            ring = (np.abs(np.hypot(cx, cz) - 0.045) < 0.008)
            bars = (np.abs(cz + 0.075) < 0.008) & (np.abs(cx) < 0.07)
            g = (ring | bars) & front & (P[..., 1] < ch[1])
            crack = self.noise(1.0, 200) > 0.3
            col = np.where((g & crack)[..., None], pc, col)
        d, hem = self._hem(m, 9)
        stitch = hem * smoothstep(0.5, 0.0, np.abs(d - 6.5)) * (np.mod(np.arange(self.n)[None, :] + np.arange(self.n)[:, None], 4) < 2)
        col = col * (1 - 0.18 * hem[..., None]) * (1 - 0.25 * stitch[..., None])
        self.col[m | ml] = np.clip(col, 0, 1)[m | ml]
        self.rough[m | ml] = (0.86 + 0.06 * knit)[m | ml]
        folds = self._folds(region)
        self.height[m | ml] = (knit * 0.25 + folds + hem * 0.6)[m | ml]

    def _folds(self, region):
        """Wrinkle height: horizontal-ish folds near joints, random soft folds elsewhere."""
        P = self.pos
        z = P[..., 2]
        wav = self.noise(1.6, 18, aniso=(0.35, 1.0))
        soft = self.noise(2.2, 6)
        B = self.B
        k = np.zeros(z.shape, np.float32)
        for joint in ("calf_l", "calf_r", "lowerarm_l", "lowerarm_r", "thigh_l", "thigh_r", "upperarm_l", "upperarm_r"):
            j = B.bones[joint]["head"]
            k += np.exp(-np.sum((P - j) ** 2, -1) / 0.06 ** 2)
        hip = B.lm["hip_l"]
        k += 0.6 * np.exp(-((z - hip[2] - 0.08) / 0.06) ** 2)  # waist/belt bunching
        return (0.9 * wav * (0.4 + np.clip(k, 0, 1.5)) + 0.6 * soft) * 1.0

    def jeans(self, spec: dict, region="bottom"):
        m = self.mask(region)
        ml = self.mask(region + "_lip")
        P, N = self.pos, self.nrm
        c = srgb(spec["color"])
        n = self.n
        yy, xx = np.mgrid[0:n, 0:n]
        twill = (np.sin((xx + yy) * (2 * np.pi / 3.0)) * 0.5 + 0.5).astype(np.float32)
        slub = self.noise(1.0, 250, aniso=(1.0, 0.1))
        heather = self.noise(1.3, 40)
        lo = self.noise(2.4, 3)
        wear = 0.0
        B = self.B
        if spec.get("fade", 0.5) > 0:
            # fades: front of thighs, knees, seat; whiskers near the hip crease
            front = smoothstep(-0.2, -0.8, N[..., 1])
            thigh = sum(np.exp(-np.sum((P - (B.bones[f"thigh_{s}"]["head"] * 0.45 + B.bones[f"thigh_{s}"]["tail"] * 0.55)) ** 2, -1) / 0.12 ** 2) for s in "lr")
            knee = sum(np.exp(-np.sum((P - B.bones[f"calf_{s}"]["head"]) ** 2, -1) / 0.06 ** 2) for s in "lr")
            seat = smoothstep(0.3, 0.8, N[..., 1]) * np.exp(-((P[..., 2] - B.lm["hip_l"][2] + 0.04) / 0.08) ** 2)
            wh = front * np.exp(-((P[..., 2] - B.lm["hip_l"][2] + 0.06) / 0.05) ** 2) * smoothstep(0.55, 0.8, self.noise(1.0, 30, aniso=(0.1, 1.0)))
            wear = spec.get("fade", 0.5) * np.clip(0.55 * front * thigh + 0.4 * knee * front + 0.35 * seat + 0.6 * wh + 0.2 * (lo - 0.5), 0, 1)
        weft = np.array([0.80, 0.80, 0.78])
        col = c[None, None, :] * (0.85 + 0.18 * twill + 0.12 * (slub - 0.5) + 0.1 * (heather - 0.5))[..., None]
        if np.ndim(wear):
            col = col * (1 - wear[..., None] * 0.55) + (c * 0.35 + weft * 0.65)[None, None] * (wear * 0.55)[..., None]
        # outer side seams with contrast stitching, back pockets, waistband
        st_col = srgb(spec.get("stitch", (0.74, 0.55, 0.25)))
        seam = np.zeros((n, n), np.float32)
        for s in "lr":
            for bone in (f"thigh_{s}", f"calf_{s}"):
                h, t = B.bones[bone]["head"], B.bones[bone]["tail"]
                d = t - h
                tt = np.clip(((P - h) @ d) / (d @ d), 0, 1)
                foot = h + tt[..., None] * d
                rv = P - foot
                lat = np.sign(h[0])
                ang = np.arctan2(-rv[..., 1], rv[..., 0] * lat)     # 0 = outward side
                near = np.linalg.norm(rv, axis=-1) < 0.13
                seam = np.maximum(seam, near * smoothstep(0.06, 0.02, np.abs(ang)) * (B.w(bone)[0] * 0 + 1))
        dots = (np.mod(xx + yy, 5) < 3)
        col = col * (1 - 0.2 * seam[..., None])
        stitch_line = seam * smoothstep(0.75, 0.95, seam) * dots
        col = col * (1 - stitch_line[..., None] * 0.7) + st_col * stitch_line[..., None] * 0.7
        z = P[..., 2]
        hipz = B.lm["hip_l"][2]
        top = hipz + spec.get("rise", 0.11)
        band = smoothstep(top - 0.045, top - 0.04, z)
        col = col * (1 - 0.12 * band[..., None])
        bandline = (np.abs(z - (top - 0.042)) < 0.0025) * dots
        col = col * (1 - bandline[..., None] * 0.7) + st_col * bandline[..., None] * 0.7
        if spec.get("pockets", True):
            back = N[..., 1] > 0.3
            for s in (-1, 1):
                px, pz = P[..., 0] - s * 0.075, z - (hipz - 0.02)
                outline = (np.abs(np.maximum(np.abs(px) - 0.055, np.abs(pz) - 0.06)) < 0.003) & back & (pz < 0.06)
                col = col * (1 - outline[..., None] * 0.6) + st_col * (outline[..., None] * 0.6)
            frontp = (N[..., 1] < -0.2) & (np.abs(np.hypot(np.abs(P[..., 0]) - 0.13, z - top) - 0.085) < 0.0025) & (z < top - 0.01)
            col = col * (1 - frontp[..., None] * 0.6) + st_col * (frontp[..., None] * 0.6)
        d, hem = self._hem(m, 12)
        col = col * (1 - 0.15 * hem[..., None])
        if ml.any():
            col[ml] = c * 0.6
        self.col[m | ml] = np.clip(col, 0, 1)[m | ml]
        self.rough[m | ml] = (0.82 + 0.08 * slub)[m | ml]
        self.height[m | ml] = (twill * 0.35 + slub * 0.25 + self._folds(region) * 1.1 + 0.8 * seam + 0.5 * band + hem * 0.5)[m | ml]

    def chinos(self, spec: dict, region="bottom"):
        m = self.mask(region)
        ml = self.mask(region + "_lip")
        c = srgb(spec["color"])
        weave = self.noise(1.0, 400, aniso=(1.0, 0.5))
        heather = self.noise(1.4, 40)
        col = c[None, None, :] * (0.93 + 0.1 * (heather - 0.5) + 0.05 * weave)[..., None]
        d, hem = self._hem(m, 12)
        col = col * (1 - 0.12 * hem[..., None])
        self.col[m | ml] = np.clip(col, 0, 1)[m | ml]
        self.rough[m | ml] = (0.84 + 0.05 * weave)[m | ml]
        self.height[m | ml] = (weave * 0.2 + self._folds(region) * 1.1 + hem * 0.5)[m | ml]

    def sneakers(self, spec: dict):
        m = self.mask("shoes", "shoes_lip")
        P, N = self.pos, self.nrm
        z = P[..., 2]
        floor = P[m][..., 2].min() if m.any() else 0
        upper = srgb(spec["color"])
        sole_c = srgb(spec.get("sole_color", (0.9, 0.89, 0.86)))
        acc = srgb(spec.get("accent", upper * 0.6))
        grain = self.noise(1.0, 300)
        col = upper[None, None, :] * (0.94 + 0.08 * grain)[..., None]
        B = self.B
        sole = smoothstep(floor + spec.get("sole_h", 0.032), floor + spec.get("sole_h", 0.032) - 0.003, z)
        # side accent panel (simple original stripe) and toe cap
        acc_m = np.zeros(z.shape, bool)
        for s in "lr":
            ank = B.bones[f"foot_{s}"]["head"]
            toe = B.bones[f"ball_{s}"]["tail"]
            fwd = toe - ank
            fwd[2] = 0
            fwd /= np.linalg.norm(fwd)
            rel = P - ank
            along = rel @ fwd
            side = np.abs(N[..., 0]) > 0.5
            stripe = side & (np.abs((z - floor) - (0.045 + 0.25 * (along - 0.02))) < 0.009) & (along > -0.02) & (along < 0.12)
            acc_m |= stripe & (np.abs(P[..., 0] - ank[0]) < 0.1)
            lace = (N[..., 2] > 0.45) & (along > 0.02) & (along < 0.11) & (np.abs((P - ank) @ np.cross(fwd, [0, 0, 1])) < 0.022)
            col = np.where(lace[..., None], upper * 0.82 + 0.03, col)
        col = np.where(acc_m[..., None], acc, col)
        col = col * (1 - sole[..., None]) + sole_c * sole[..., None]
        self.col[m] = np.clip(col, 0, 1)[m]
        self.rough[m] = (0.55 + 0.25 * sole + 0.1 * grain)[m]
        self.height[m] = (grain * 0.3 + sole * 0.4)[m]


def paint(A, B, spec: dict, seed: int, n: int, out_dir: Path, name: str) -> dict:
    """Paint the atlas; returns paths {'base','orm','normal'} (AO multiplied in later)."""
    regions = sorted(set(A.face_region))
    rid = [regions.index(r) for r in A.face_region]
    verts = np.asarray(A.verts, float)
    keep = [i for i, r in enumerate(A.face_region) if r != "hair_lock"]  # locks reuse shell UVs; paint the shell only
    pos, nrm, reg = rasterise(verts, [A.faces[i] for i in keep], [A.uvs[i] for i in keep], [rid[i] for i in keep], n)
    P = Painter(n, pos, nrm, reg, regions, B, seed)
    if getattr(A, "orig_uvs", None) is not None:
        # per-vertex original MakeHuman UV, interpolated through the new layout
        vuv = np.zeros((len(verts), 3))
        for f, ouv in zip(A.faces, A.orig_uvs):
            for vi, t in zip(f, ouv):
                vuv[vi, :2] = t
        muv, _, _ = rasterise(vuv, [A.faces[i] for i in keep], [A.uvs[i] for i in keep], [rid[i] for i in keep], n)
        P.mh_uv = muv[..., :2]
    male = spec.get("male", True)
    P.skin(spec, male)
    P.eyes(spec)
    outfit = spec["outfit"]
    if "hair" in outfit:
        P.hair({**outfit["hair"], "color": outfit["hair"].get("shell_color", spec.get("hair_color", (0.1, 0.07, 0.05)))}, spec["skin"])
    if "top" in outfit:
        P.tee(outfit["top"])
    if "bottom" in outfit:
        kind = outfit["bottom"].get("kind", "jeans")
        (P.jeans if kind == "jeans" else P.chinos)(outfit["bottom"])
    if "shoes" in outfit:
        P.sneakers(outfit["shoes"])
    valid = reg >= 0
    dp = getattr(A, "dilate_px", 6)
    col = dilate(P.col, valid, dp)
    rough = dilate(P.rough, valid, dp)
    hgt = dilate(P.height, valid, dp)
    # normal map from the height field (texel units; strength tuned per region family)
    dx = (np.roll(hgt, -1, 1) - np.roll(hgt, 1, 1)) * 0.5
    dy = (np.roll(hgt, -1, 0) - np.roll(hgt, 1, 0)) * 0.5
    s = spec.get("normal_strength", 1.6)
    nx, ny = -dx * s, dy * s
    nz = np.ones_like(hgt)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    nmap = np.stack([nx / ln, ny / ln, nz / ln], -1)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {"base": out_dir / f"{name}_base.png", "rough": out_dir / f"{name}_rough.npy", "normal": out_dir / f"{name}_normal.png"}
    Image.fromarray((np.clip(col, 0, 1) * 255).round().astype(np.uint8), "RGB").save(paths["base"])
    np.save(paths["rough"], rough.astype(np.float32))
    Image.fromarray(((nmap * 0.5 + 0.5) * 255).round().astype(np.uint8), "RGB").save(paths["normal"])
    return paths


def finish_orm(paths: dict, ao_png: Path | None, out: Path, ao_strength=0.85) -> Path:
    rough = np.load(paths["rough"])
    n = rough.shape[0]
    if ao_png and ao_png.exists():
        ao = np.asarray(Image.open(ao_png).convert("L").resize((n, n)), np.float32) / 255.0
        ao = 1 - ao_strength * (1 - ao)
    else:
        ao = np.ones((n, n), np.float32)
    orm = np.stack([ao, rough, np.zeros_like(rough)], -1)
    Image.fromarray((np.clip(orm, 0, 1) * 255).round().astype(np.uint8), "RGB").save(out)
    return out


def bake_cavity(base_png: Path, ao_png: Path, strength: float = 0.45):
    """Multiply a little of the AO into the albedo (three.js has no SSS/contact shadows on skin)."""
    col = np.asarray(Image.open(base_png).convert("RGB"), np.float32) / 255.0
    n = col.shape[0]
    ao = np.asarray(Image.open(ao_png).convert("L").resize((n, n), Image.BILINEAR), np.float32) / 255.0
    col = col * (1 - strength * (1 - ao))[..., None]
    Image.fromarray((np.clip(col, 0, 1) * 255).round().astype(np.uint8), "RGB").save(base_png)
