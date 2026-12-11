# Purchasable slots: storefronts and ad spaces

Val, 2026-12-11: players will be able to buy storefronts and advertising spaces. The buying logic
lives in another repository. This factory only provides the **places** where that content goes:
named, swappable slots with stable ids and standard sizes.

## Slot types

| type | what | standard size (m) | aspect | notes |
|---|---|---|---|---|
| `sign` | shop fascia sign above the shop opening | 3.6 x 0.6, 2.4 x 0.4, 1.5 x 0.25 | 6:1 | mounted 0.1 m proud of the facade, dark frame |
| `display` | window display behind the shop glass | 1.8 x 1.8, 1.2 x 1.5 | 1:1, 4:5 | emissive, sits 0.3 m inside the facade, in front of the interior volume |
| `awning` | fabric awning over the shop opening | width of opening x 1.0-1.1 depth, 0.4-0.45 drop | stripes / colour | texture or colour swap |
| `billboard` | rooftop billboard | 6.0 x 3.0 | 2:1 | frame + posts |
| `poster` | wall poster | 1.2 x 1.8 | 2:3 | on blank wall bays |
| `bus_panel` | bus-stop ad panel | 1.2 x 1.8 | 2:3 | emissive |
| `screen` | LED blade screen | 3.2 x 1.8 | 16:9 | emissive, double-sided, perpendicular to the facade |

Signs, displays and awnings of one shop share a group id (`...shopN`): buying a storefront buys the
group.

## Ids

`<street>.<building>.<slot group>.<part>`, for example `ne_demo_st.b03.shop2.sign`,
`ne_demo_st.b07.ad5`. Ids come from the deterministic street layout (building order, bay order),
so the same layout always produces the same ids. The engine should persist ownership by id.

## Contract for the engine

- One mesh per slot, named `slot:<id>`, `userData.slot = {id, type, size_m, aspect}`.
- Its own material; UVs cover 0..1 over the whole visible face, no atlas sharing. Swapping content
  = replace `material.map` (and `emissiveMap` for `display`, `screen`, `bus_panel`), sRGB.
- Recommended content textures: power of two on the long side (1024 or 2048), drawn at the slot's
  aspect; letterbox otherwise. Placeholders in the demo use a canvas with "FOR SALE / AD SPACE".
- Where slots sit on kit pieces: `factory/data/kit_slots.json` (anchors in the piece frame: x along
  the facade from the snapping origin, y up, z out to the street). Any building composed from
  those pieces gets storefront slots automatically.
- `tools/kit_street_demo.py out.json` also writes `out.slots.json`: every slot with id, type, group,
  world position, rotation, size and aspect.

## Not in scope here

Pricing, ownership, moderation of uploaded content, and real brands (the demo uses placeholders only;
real brands need licences).
