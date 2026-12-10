"""Generate wardrobe recipes (bodies stay hand-written): every item style x every body.

    python3 tools/wardrobe/make_recipes.py            # writes assets/item.* and assets/hair.*

A style is a small patch on top of the body recipe (same macro/details, so the garment fits that
body). Item ids: item.<slot>.<style>.<body suffix>, hair.<style>.<body suffix>; the logical id
(without the suffix) is what an avatar config stores (docs/WARDROBE.md).
"""
import copy
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BODIES = ["body.man.a", "body.man.b", "body.man.c", "body.man.old", "body.woman.a", "body.woman.b"]

WHITE = [0.86, 0.86, 0.84]
TEE = {"region": {"sleeve": 0.42, "thick": 0.002, "smooth": 24,
                  "fit": {"upperarm": [[0, 0.0], [0.3, 0.055], [1, 0.06]]}, "color": WHITE},
       "color": WHITE, "ease": 0.009, "smooth": 30, "hem_drop": 0.025, "thickness": 0.0025, "frames": 30,
       "tile": 7.0, "bending": 1.0, "shrink": 0.0, "edge_smooth": 30, "collider_smooth": 14, "tris": 1400}


def tee(**kw):
    t = copy.deepcopy(TEE)
    for k, v in kw.items():
        if k == "region":
            t["region"].update(v)
        else:
            t[k] = v
    t["region"]["color"] = t["color"]
    return t


# palette = suggested editor colours (sRGB multipliers on the baked colour; [1,1,1] = as built)
TINT_LIGHT = [[1, 1, 1], [1.0, 0.55, 0.72], [0.2, 0.2, 0.22], [0.25, 0.33, 0.55], [0.62, 0.08, 0.07], [0.36, 0.45, 0.3],
              [0.95, 0.85, 0.6], [0.55, 0.55, 0.57]]
TINT_DARK = [[1, 1, 1], [0.55, 0.55, 0.55], [0.3, 0.3, 0.32], [0.85, 0.72, 0.6], [0.65, 0.8, 1.0]]
TOPS = {
    "tee_basic": ("Tee, crew neck, short sleeve", tee()),
    "tee_vneck": ("Tee, V-neck, short sleeve", tee(region={"neck_depth": 0.075, "neck_width": 0.02})),
    "tee_oversized": ("Tee, oversized, dropped sleeve", tee(
        ease=0.024, hem_drop=0.07, bending=1.4,
        region={"sleeve": 0.62, "fit": {"upperarm": [[0, 0.0], [0.3, 0.07], [1, 0.075]]}})),
    "longsleeve": ("Long-sleeve tee", tee(
        ease=0.01, tris=1800, region={"sleeve": 1.92, "fit": {"upperarm": [[0, 0.0], [0.3, 0.05], [1, 0.05]],
                                                             "lowerarm": [[0, 0.045], [1, 0.035]]}})),
    "hoodie": ("Sweatshirt, crew neck", tee(
        color=[0.42, 0.43, 0.45], ease=0.02, hem_drop=0.06, thickness=0.004, bending=2.0, tris=1900,
        region={"sleeve": 1.9, "fit": {"upperarm": [[0, 0.0], [0.3, 0.05], [1, 0.055]],
                                       "lowerarm": [[0, 0.05], [1, 0.04]]}})),
}
JEANS_FIT = {"thigh": [[0, 0.0], [1, 0.062]], "calf": [[0, 0.062], [1, 0.058]]}
BOTTOMS = {
    "jeans": ("Jeans, straight", {"kind": "jeans", "length": 1.95, "thick": 0.008, "smooth": 14, "fit": JEANS_FIT,
                                  "color": [0.11, 0.16, 0.26], "fade": 0.7}),
    "jean_shorts": ("Denim shorts", {"kind": "jeans", "length": 0.62, "thick": 0.01, "smooth": 14,
                                     "fit": {"thigh": [[0, 0.0], [1, 0.07]]}, "color": [0.2, 0.3, 0.45], "fade": 0.8}),
    "chinos": ("Chinos", {"kind": "chinos", "length": 1.95, "thick": 0.007, "smooth": 14,
                          "fit": {"thigh": [[0, 0.0], [1, 0.058]], "calf": [[0, 0.056], [1, 0.05]]},
                          "color": [0.62, 0.55, 0.42]}),
    "shorts": ("Chino shorts", {"kind": "chinos", "length": 0.62, "thick": 0.01, "smooth": 14,
                                "fit": {"thigh": [[0, 0.0], [1, 0.075]]}, "color": [0.62, 0.55, 0.42]}),
    "joggers": ("Joggers, cuffed", {"kind": "chinos", "length": 1.96, "thick": 0.007, "smooth": 14,
                                    "fit": {"thigh": [[0, 0.0], [1, 0.064]], "calf": [[0, 0.06], [0.8, 0.04], [1, 0.012]]},
                                    "color": [0.32, 0.32, 0.34]}),
}
SKIRTS = {
    "skirt_mini": ("Mini skirt", {"rise": 0.06, "length_k": 0.6, "ease": 0.012, "flare": 0.3, "color": WHITE}),
    "skirt_pencil": ("Pencil skirt", {"rise": 0.08, "length_k": 1.0, "ease": 0.022, "flare": 0.2, "color": WHITE}),
    "skirt_midi": ("Midi skirt, A-line", {"rise": 0.08, "length_k": 1.45, "ease": 0.015, "flare": 0.25, "color": WHITE}),
}
HEELS = {
    "heels": ("Heels, pumps", {"model": "shell", "collar": 0.97, "thick": 0.004, "smooth": 25, "sole": 0.008,
                               "color": [0.86, 0.86, 0.84], "accent": [0.8, 0.8, 0.78], "sole_color": [0.1, 0.1, 0.1]},
              {"angle_deg": 30, "heel_color": [0.08, 0.08, 0.09]}),
}
SHELL_SHOES = {}   # shell shoes on the body foot show toes; low shoes use the procedural last instead
SLIDES = {"slides": ("Slides", {"sole": 0.016, "color": [0.86, 0.86, 0.84]})}
FEET = {
    "sneakers": ("Sneakers, low", {"thick": 0.008, "smooth": 25, "sole": 0.025, "color": [0.88, 0.88, 0.86],
                                   "accent": [0.12, 0.12, 0.14], "sole_color": [0.9, 0.89, 0.86]}),
    "running": ("Running shoes", {"thick": 0.008, "smooth": 25, "sole": 0.032, "color": [0.8, 0.82, 0.86],
                                  "accent": [0.95, 0.4, 0.12], "sole_color": [0.95, 0.95, 0.93]}),
    "loafers": ("Loafers", {"thick": 0.006, "smooth": 25, "sole": 0.012, "color": [0.3, 0.16, 0.08],
                            "accent": [0.24, 0.12, 0.06], "sole_color": [0.12, 0.08, 0.05]}),
    "oxfords": ("Dress shoes", {"thick": 0.006, "smooth": 25, "sole": 0.014, "color": [0.07, 0.065, 0.06],
                                "accent": [0.05, 0.05, 0.05], "sole_color": [0.04, 0.035, 0.03]}),
    "sneakers_dark": ("Sneakers, black", {"thick": 0.008, "smooth": 25, "sole": 0.025, "color": [0.1, 0.1, 0.11],
                                          "accent": [0.85, 0.85, 0.83], "sole_color": [0.9, 0.89, 0.86]}),
    "boots": ("Boots, ankle", {"model": "shell", "collar": 0.78, "thick": 0.009, "smooth": 25, "sole": 0.03,
                               "color": [0.26, 0.15, 0.08], "accent": [0.18, 0.1, 0.05], "sole_color": [0.1, 0.08, 0.06]}),
}
LABEL_RU = {'tee_basic': 'Футболка', 'tee_vneck': 'Футболка с V-вырезом', 'tee_oversized': 'Футболка оверсайз', 'longsleeve': 'Лонгслив', 'hoodie': 'Свитшот', 'jeans': 'Джинсы', 'jean_shorts': 'Джинсовые шорты', 'chinos': 'Чиносы', 'shorts': 'Шорты', 'joggers': 'Джоггеры', 'sneakers': 'Кеды белые', 'sneakers_dark': 'Кеды чёрные', 'boots': 'Ботинки', 'skirt_mini': 'Мини-юбка', 'skirt_pencil': 'Юбка-карандаш', 'skirt_midi': 'Юбка миди', 'heels': 'Туфли на каблуке', 'running': 'Беговые кроссовки', 'hightops': 'Высокие кеды', 'chelsea': 'Челси', 'loafers': 'Лоферы', 'oxfords': 'Туфли', 'slides': 'Шлёпанцы', 'fade': 'Фейд', 'buzz': 'Под машинку', 'crop': 'Кроп', 'swept': 'Зачёс назад', 'bun': 'Пучок', 'afro': 'Афро'}
HAIR_BASE = [0.22, 0.15, 0.1]          # medium brown: tint palette goes darker and warmer
TINT_HAIR = [[1, 1, 1], [0.25, 0.25, 0.27], [0.55, 0.48, 0.45], [1.9, 1.7, 1.3], [1.6, 0.85, 0.55], [2.6, 2.6, 2.6]]
SHELL = {"thick": 0.0025, "smooth": 6, "top_extra": 0.003, "front": 0.058, "back": -0.05, "ear": 0.032,
         "tousle": 0.0, "post_smooth": 1, "lic_len": 20, "lic_grain": 1, "shell_color": HAIR_BASE}
CARDS_OFF = [{"cards": 0, "len_top": [0.02, 0.03], "len_side": [0.01, 0.02], "volume": 0.001, "width": [0.006, 0.01]}]
HAIR = {
    "fade": ("Skin fade", {**SHELL, "fade": 0.25, "fade_low": 0.9}, CARDS_OFF, None),
    "buzz": ("Buzz cut", {**SHELL, "thick": 0.0015, "top_extra": 0.0, "lic_len": 6, "fade": 0.1}, CARDS_OFF, None),
    "crop": ("Textured crop", {**SHELL, "thick": 0.007, "top_extra": 0.016, "fade": 0.0, "tousle": 0.25, "lic_len": 40,
                               "lic_grain": 2, "grooves": {"n": 40, "amp": 0.5, "whorl_back": 0.07}},
             [{"cards": 260, "len_top": [0.035, 0.06], "len_side": [0.015, 0.03], "volume": 0.002,
               "width": [0.0081, 0.0162]}], None),
    "swept": ("Swept back, longer top", {**SHELL, "thick": 0.006, "top_extra": 0.012, "fade": 0.35, "fade_low": 0.7,
                                         "lic_len": 40, "lic_grain": 2, "grooves": {"n": 36, "amp": 0.4, "whorl_back": 0.07}},
              [{"cards": 280, "len_top": [0.05, 0.08], "len_side": [0.012, 0.02], "volume": 0.006,
                "width": [0.0081, 0.0162]}], None),
    "bun": ("Top knot", {**SHELL, "thick": 0.008, "top_extra": 0.006, "front": 0.06, "back": -0.09, "ear": 0.0,
                         "tousle": 0.15, "lic_len": 40, "lic_grain": 2, "grooves": {"n": 44, "amp": 0.45, "whorl_back": 0.09},
                         "ponytail": True, "pony_len": 0.09, "pony_r": 0.026, "pony_strands": 24}, CARDS_OFF, None),
    "afro": ("Afro", {**SHELL, "thick": 0.004, "top_extra": 0.004, "front": 0.055, "back": -0.07, "ear": 0.0,
                      "lic_len": 6, "lic_grain": 2},
             CARDS_OFF, {"color": HAIR_BASE, "front_h": 0.05, "side_h": 0.02, "side": 0.034, "top": 0.045,
                         "back": 0.045, "front_thin": 0.85, "fade_rows": 8}),
}


def base(body: dict, iid: str, name: str) -> dict:
    r = copy.deepcopy(body)
    r.update(id=iid, name=f"{name} (fits {body['id']})", file_stem=iid.replace(".", "_"), lods=[0], showroom=False)
    r["engine"] = {**r["engine"], "suggested_id": iid}
    r.pop("preview", None)
    p = r["params"]
    p.update(role="item", outfit={}, accessories={})
    p.pop("budget", None)
    p.pop("cloth_top", None)
    p["hair_cards"] = {**p["hair_cards"], "passes": CARDS_OFF}
    p["texture_px"] = 1024
    p["head_texture_px"] = 1024
    p["ao_samples"] = 8          # items: the body AO only shades garment regions of the atlas
    return r, p


def write(r):
    d = ROOT / "assets" / r["id"]
    d.mkdir(parents=True, exist_ok=True)
    (d / "asset.json").write_text(json.dumps(r, indent=2, ensure_ascii=False) + "\n")


BODY_TYPES = {   # figure variants of every base body: macro overrides (MakeHuman weight/muscle 0..1)
    "slim": ({"weight": 0.15, "muscle": 0.4}, "худое"),
    "heavy": ({"weight": 0.95, "muscle": 0.45}, "полное"),
}


GOLD, SILVER = [0.95, 0.74, 0.36], [0.85, 0.85, 0.88]
ACC = {   # style: (name, label, slot, accessories spec, base colour for the tint)
    "sun_round": ("Round sunglasses", "Круглые очки", "eyes",
                  {"sunglasses": {"shape": "round", "lens_w": 0.046, "lens_h": 0.042, "metal": True,
                                  "frame_color": [0.85, 0.68, 0.36], "frame_rough": 0.2, "lens_color": [0.12, 0.08, 0.05]}}, None),
    "sun_wayfarer": ("Wayfarer sunglasses", "Очки вайфареры", "eyes", {"sunglasses": {"shape": "wayfarer"}}, None),
    "sun_wide": ("Wide sunglasses", "Широкие очки", "eyes",
                 {"sunglasses": {"shape": "wayfarer", "lens_w": 0.054, "frame_color": [0.86, 0.86, 0.84], "standoff": 0.006}},
                 [0.86, 0.86, 0.84]),
    "cap": ("Baseball cap", "Кепка", "head", {"cap": {"backwards": False, "color": [0.86, 0.86, 0.84]}}, [0.86, 0.86, 0.84]),
    "cap_back": ("Baseball cap, backwards", "Кепка козырьком назад", "head",
                 {"cap": {"backwards": True, "color": [0.86, 0.86, 0.84]}}, [0.86, 0.86, 0.84]),
    "chain_gold": ("Gold chain", "Золотая цепь", "neck", {"chain": {"drop": 0.075, "link": 0.009, "wire": 0.0017, "color": GOLD}}, None),
    "chain_silver": ("Silver chain, short", "Серебряная цепочка", "neck", {"chain": {"drop": 0.05, "color": SILVER}}, None),
    "studs": ("Stud earrings", "Серьги-гвоздики", "ears", {"earrings": {"style": "stud", "color": SILVER}}, None),
    "hoops": ("Hoop earrings", "Серьги-кольца", "ears", {"earrings": {"style": "hoop", "hoop_r": 0.014, "color": GOLD}}, None),
    "watch": ("Wrist watch", "Часы", "wrist", {"watch": {}}, None),
    "belt_bag": ("Belt bag", "Поясная сумка", "bag", {"belt_bag": {"color": [0.86, 0.86, 0.84]}}, [0.86, 0.86, 0.84]),
}


def make_body_types() -> list:
    """Write body.<g>.<x>.<type> recipes from each base body; returns all body ids (base first)."""
    out = list(BODIES)
    for bid in BODIES:
        body = json.loads((ROOT / "assets" / bid / "asset.json").read_text())
        for t, (macro, label) in BODY_TYPES.items():
            r = copy.deepcopy(body)
            vid = f"{bid}.{t}"
            r.update(id=vid, file_stem=vid.replace(".", "_"), name=f"{body['name']} ({t})")
            r["engine"] = {**r["engine"], "suggested_id": vid}
            r["params"]["macro"].update(macro)
            r["params"]["wardrobe"] = {**r["params"].get("wardrobe", {}),
                                       "label": f"{body['params']['wardrobe']['label']}, {label}",
                                       "base": bid, "figure": t}
            write(r)
            out.append(vid)
    return out


def sfx_of(bid: str) -> str:
    """body.man.a -> man_a, body.woman.b -> woman_b, body.man.old -> man_old."""
    return "_".join(bid.split(".")[1:])


def main():
    n = 0
    for bid in make_body_types():
        body = json.loads((ROOT / "assets" / bid / "asset.json").read_text())
        sfx = sfx_of(bid)
        for slot, table in (("top", TOPS), ("bottom", BOTTOMS), ("feet", FEET)):
            for style, (name, spec) in table.items():
                r, p = base(body, f"item.{slot}.{style}.{sfx}", name)
                if slot == "top":
                    p["cloth_top"] = copy.deepcopy(spec)
                    src, tris, color = "cloth_top", None, spec["color"]
                else:
                    g = "bottom" if slot == "bottom" else "shoes"
                    p["outfit"] = {g: copy.deepcopy(spec)}
                    src, tris, color = f"shell:{g}", 2400 if slot == "bottom" else 1600, spec["color"]
                p["item"] = {"slot": slot, "style": style, "label": LABEL_RU[style], "source": src, "tris": tris,
                             "fits": [bid], "tint": {"default": color, "mode": "multiply",
                                                     "palette": TINT_LIGHT if max(color) > 0.5 else TINT_DARK}}
                if style in ("shorts", "jean_shorts"):
                    p["item"]["hide_drop_last"] = ["thigh_l", "thigh_r"]
                    p["item"]["tris"] = 3200
                write(r)
                n += 1
        for style, (name, spec) in SHELL_SHOES.items():
            r, p = base(body, f"item.feet.{style}.{sfx}", name)
            p["outfit"] = {"shoes": copy.deepcopy(spec)}
            p["item"] = {"slot": "feet", "style": style, "label": LABEL_RU[style], "source": "shell:shoes", "tris": 1600,
                         "fits": [bid], "tint": {"default": spec["color"], "mode": "multiply",
                                                 "palette": TINT_LIGHT if max(spec["color"]) > 0.5 else TINT_DARK}}
            write(r)
            n += 1
        for style, (name, spec) in SLIDES.items():
            r, p = base(body, f"item.feet.{style}.{sfx}", name)
            p["item"] = {"slot": "feet", "style": style, "label": LABEL_RU[style], "source": "slides",
                         "slides": copy.deepcopy(spec), "tris": None, "fits": [bid],
                         "tint": {"default": spec["color"], "mode": "multiply", "palette": TINT_LIGHT}}
            write(r)
            n += 1
        for style, (name, spec) in SKIRTS.items():
            r, p = base(body, f"item.bottom.{style}.{sfx}", name)
            p["item"] = {"slot": "bottom", "style": style, "label": LABEL_RU[style], "source": "skirt",
                         "skirt": copy.deepcopy(spec), "tris": None, "fits": [bid],
                         "tint": {"default": spec["color"], "mode": "multiply", "palette": TINT_LIGHT}}
            write(r)
            n += 1
        for style, (name, shoe, hs) in HEELS.items():
            r, p = base(body, f"item.feet.{style}.{sfx}", name)
            p["outfit"] = {"shoes": copy.deepcopy(shoe)}
            p["item"] = {"slot": "feet", "style": style, "label": LABEL_RU[style], "source": "heels",
                         "heels": copy.deepcopy(hs), "tris": 1600, "fits": [bid],
                         "tint": {"default": shoe["color"], "mode": "multiply", "palette": TINT_LIGHT}}
            write(r)
            n += 1
        if sfx.endswith(("_slim", "_heavy")):
            continue   # figure variants share the base body's head: hair, face and accessories come from it
        for style, (name, label, slot, spec, tint) in ACC.items():
            r, p = base(body, f"acc.{slot}.{style}.{sfx}", name)
            p["accessories"] = copy.deepcopy(spec)
            p["item"] = {"slot": slot, "style": style, "label": label, "source": "acc", "tris": None, "fits": [bid],
                         "tint": {"default": tint, "mode": "multiply", "palette": TINT_LIGHT} if tint else None}
            if slot == "head":
                p["item"]["hide_hair"] = True
            write(r)
            n += 1
        for style, label in (("short", "Короткая борода"), ("goatee", "Эспаньолка"), ("mustache", "Усы")):
            r, p = base(body, f"face.beard.{style}.{sfx}", f"Beard: {style}")
            p["hair_color"] = HAIR_BASE
            p["item"] = {"slot": "beard", "style": style, "label": label, "source": "beard", "beard": {"style": style},
                         "tris": None, "fits": [bid], "tint": {"default": HAIR_BASE, "mode": "multiply", "palette": TINT_HAIR}}
            write(r)
            n += 1
        for style, label, tufts in (("brows_full", "Густые брови", 65), ("brows_soft", "Мягкие брови", 35)):
            r, p = base(body, f"face.brows.{style}.{sfx}", f"Brows: {style}")
            p["hair_color"] = HAIR_BASE
            p["brows"] = {**p.get("brows", {}), "tufts": tufts}
            p["item"] = {"slot": "brows", "style": style, "label": label, "source": "brows", "tris": None, "fits": [bid],
                         "tint": {"default": HAIR_BASE, "mode": "multiply", "palette": TINT_HAIR}}
            write(r)
            n += 1
        for style, (name, shell, passes, afro) in HAIR.items():
            r, p = base(body, f"hair.{style}.{sfx}", name)
            p["outfit"] = {"hair": copy.deepcopy(shell)}
            p["hair_color"] = HAIR_BASE
            p["hair_cards"] = {**p["hair_cards"], "passes": passes, "on_shell": True}
            if afro:
                p["accessories"] = {"afro": afro}
            p["item"] = {"slot": "hair", "style": style, "label": LABEL_RU[style], "source": "hair", "tris": None,
                         "fits": [bid], "tint": {"default": HAIR_BASE, "mode": "multiply", "palette": TINT_HAIR}}
            write(r)
            n += 1
    print("recipes:", n)


if __name__ == "__main__":
    main()
