// GPU wind and foliage translucency for vegetation, as an onBeforeCompile patch on the
// MeshStandardMaterials that GLTFLoader creates. No CPU per-leaf work: the CPU only advances
// one shared time uniform per frame.
//
// Wind weights are derived in the shader, not read from the GLB: Megascans plants lose their
// vertex-colour wind masks in fab_import, and factory plants use COLOR_0 for baked occlusion.
//   bend    whole-plant sway, weight = (height above the pivot / plant height)^2, so the base
//           stays planted and the trunk bends smoothly (no shearing of the root).
//   flutter small, fast, per-vertex movement along the normal on alpha-masked foliage only,
//           weighted by height so low leaves near the trunk barely move.
//   phase   from the instance's world position: every plant moves differently.
// The same chunk is injected into a matching MeshDepthMaterial so shadows move with the leaves.
//
// Translucency: for foliage, every light also adds a transmitted term (light arriving on the
// back of the leaf, strongest when looking toward the light). It runs after three.js has
// applied the shadow to the light, so shaded leaves do not glow.
import {
  Matrix4,
  MeshDepthMaterial,
  RGBADepthPacking,
  ShaderChunk,
  type Material,
  type MeshStandardMaterial,
  type WebGLProgramParametersWithUniforms,
} from 'three';

export interface WindProfile {
  /** Sway at the top of the plant, metres, at intensity 1. */
  bendTopM: number;
  /** Leaf flutter amplitude, metres, at intensity 1. */
  flutterM: number;
  /** Object-space height used to normalise the bend weight. */
  heightM: number;
}

/** Shared uniforms: one object for the whole scene. */
export const windUniforms = {
  uTime: { value: 0 },
  uWindSpeed: { value: 1 },
  uWindIntensity: { value: 1 },
  uWindEnabled: { value: 1 },
  uWindDir: { value: [0.8, 0.6] as [number, number] },
  uTranslucency: { value: 1 },
};

const VERT_HEAD = /* glsl */ `
uniform float uTime, uWindSpeed, uWindIntensity, uWindEnabled;
uniform vec2 uWindDir;
uniform vec3 uVegWind;      // x bend at top (m), y flutter (m), z plant height (m)
uniform float uVegFoliage;
uniform mat4 uVegLocal;     // mesh node -> plant space (undoes KHR_mesh_quantization scale/offset)
uniform mat4 uVegLocalInv;  // plant space -> mesh node
vec3 vegWind(vec3 p, vec3 n) {
  if (uWindEnabled < 0.5) return p;
  mat4 M = modelMatrix;
  #ifdef USE_INSTANCING
    M = M * instanceMatrix;
  #endif
  // plant origin in world space: identical for every part (bark, foliage) of one plant
  vec3 origin = (M * (uVegLocalInv * vec4(0.0, 0.0, 0.0, 1.0))).xyz;
  vec3 pp = (uVegLocal * vec4(p, 1.0)).xyz;
  float phase = dot(origin.xz, vec2(0.371, 0.713));
  float t = uTime * uWindSpeed;
  float h = clamp(pp.y / max(uVegWind.z, 0.05), 0.0, 1.5);
  float w = h * h;
  float gust = 0.55 + 0.45 * sin(t * 0.31 + phase * 0.5) * sin(t * 0.17 + phase);
  float sway = 0.35 * gust + (sin(t * 0.83 + phase) * 0.7 + sin(t * 1.91 + phase * 1.7) * 0.3) * gust;
  float side = sin(t * 1.13 + phase * 2.3) * 0.25 * gust;
  vec3 dirW = vec3(uWindDir.x, 0.0, uWindDir.y);
  vec3 crossW = vec3(-uWindDir.y, 0.0, uWindDir.x);
  vec3 offW = (dirW * sway + crossW * side) * (uVegWind.x * uWindIntensity * w);
  offW.y -= 0.5 * dot(offW, offW) / max(pp.y, 0.25 * uVegWind.z);
  if (uVegFoliage > 0.5) {
    float f = sin(t * 7.3 + dot(pp, vec3(4.1, 3.3, 5.7)) + phase) * 0.6 + sin(t * 11.9 + dot(pp, vec3(-6.3, 2.1, 3.9))) * 0.4;
    vec3 nW = normalize(mat3(M) * n);
    offW += nW * (f * uVegWind.y * uWindIntensity * gust * clamp(h * 1.5, 0.15, 1.0));
  }
  return p + inverse(mat3(M)) * offW;
}
`;

const VERT_BODY = /* glsl */ `
#include <begin_vertex>
transformed = vegWind(transformed, objectNormal);
`;

const FRAG_HEAD = /* glsl */ `
uniform float uTranslucency, uVegFoliage;
uniform vec3 uVegTransTint;
void vegTranslucency(IncidentLight dl, vec3 n, vec3 v, vec3 albedo, inout ReflectedLight rl) {
  float back = clamp(dot(-n, dl.direction), 0.0, 1.0);
  float toward = pow(clamp(dot(v, -dl.direction), 0.0, 1.0), 4.0);
  rl.directDiffuse += dl.color * albedo * uVegTransTint * (uTranslucency * uVegFoliage) * (0.55 * back + 0.9 * back * toward + 0.2 * toward);
}
`;

const DIRECT_CALL = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
/** Exported for tests: the patched chunk must contain one translucency call per light type. */
export const LIGHTS_BEGIN = ShaderChunk.lights_fragment_begin.split(DIRECT_CALL).join(
  `${DIRECT_CALL}\n\t\tvegTranslucency( directLight, geometryNormal, geometryViewDir, diffuseColor.rgb, reflectedLight );`,
);

export interface VegMaterialOptions {
  profile: WindProfile;
  /** Mesh node matrix relative to the plant root (column-major, 16 numbers). */
  local: Matrix4;
  foliage: boolean;
  /** Transmitted colour multiplier (leaf tissue is yellow-green when back-lit). */
  transTint?: [number, number, number];
}

function addWindUniforms(shader: WebGLProgramParametersWithUniforms, o: VegMaterialOptions) {
  Object.assign(shader.uniforms, windUniforms);
  shader.uniforms.uVegWind = { value: [o.profile.bendTopM, o.profile.flutterM, o.profile.heightM] };
  shader.uniforms.uVegFoliage = { value: o.foliage ? 1 : 0 };
  shader.uniforms.uVegLocal = { value: o.local };
  shader.uniforms.uVegLocalInv = { value: o.local.clone().invert() };
}

/** Patches a glTF material in place and returns the matching depth material for shadows. */
export function makeVegetationMaterial(mat: MeshStandardMaterial, o: VegMaterialOptions): MeshDepthMaterial {
  const tint = o.transTint ?? [1.05, 1.2, 0.55];
  mat.onBeforeCompile = (shader) => {
    addWindUniforms(shader, o);
    shader.uniforms.uVegTransTint = { value: tint };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_HEAD}`)
      .replace('#include <begin_vertex>', VERT_BODY);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_pars_begin>', `#include <lights_pars_begin>\n${FRAG_HEAD}`)
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN);
  };
  // Distinct program per profile (uniform values differ, the code does not; key on the flag only).
  mat.customProgramCacheKey = () => `veg-${o.foliage ? 'f' : 'w'}`;
  mat.needsUpdate = true;

  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, map: mat.map, alphaMap: mat.alphaMap, alphaTest: mat.alphaTest || (mat.transparent ? 0.5 : 0) });
  depth.onBeforeCompile = (shader) => {
    addWindUniforms(shader, o);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_HEAD}`)
      .replace('#include <begin_vertex>', `vec3 objectNormal = vec3(normal);\n${VERT_BODY}`);
  };
  depth.customProgramCacheKey = () => `veg-depth-${o.foliage ? 'f' : 'w'}`;
  return depth;
}

/** Alpha-tested materials are foliage (leaves, petals, blades); opaque ones are wood. */
export function isFoliage(m: Material): boolean {
  const s = m as MeshStandardMaterial;
  return s.alphaTest > 0 || /foliage|leaf|leaves|flower|petal|blade/i.test(s.name);
}
