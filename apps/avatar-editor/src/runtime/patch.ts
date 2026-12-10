// One shader patch per avatar material: zone hide mask (wardrobe v0 `_zone` + flat varying),
// colour tint that keeps the authored shading (luminance ratio), size inflation along the skinned
// normal, and a hover/selection glow. All are uniforms, so swapping colour/size never recompiles.
import { Color, type Material, type MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from 'three';

export interface AvatarUniforms {
  uHide: { value: Float32Array };
  uUseZones: { value: number };
  uTint: { value: Color };
  uTintOn: { value: number };
  uBaseLum: { value: number };
  uInflate: { value: number };
  /** Build offset (metres) times per-zone weight from uZoneW. */
  uBuild: { value: number };
  uZoneW: { value: Float32Array };
  uGlow: { value: number };
}

export function makeUniforms(): AvatarUniforms {
  return {
    uHide: { value: new Float32Array(512) },
    uUseZones: { value: 0 },
    uTint: { value: new Color(1, 1, 1) },
    uTintOn: { value: 0 },
    uBaseLum: { value: 1 },
    uInflate: { value: 0 },
    uBuild: { value: 0 },
    uZoneW: { value: new Float32Array(512) },
    uGlow: { value: 0 },
  };
}

const lum = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** Luminance of the authored base colour (linear), used to normalise the tint. */
export function baseLuminance(mat: MeshStandardMaterial, fallback: [number, number, number] | null): number {
  const c = fallback ? new Color().setRGB(fallback[0], fallback[1], fallback[2]) : mat.color;
  // A textured material's colour factor is usually white; the texture average is unknown here,
  // so assume mid-grey texture brightness for textured materials without a declared tint.
  const l = mat.map && !fallback ? 0.35 : lum(c) * (mat.map ? 0.8 : 1);
  return Math.max(l, 0.04);
}

/** Installs the patch on a material (idempotent). Returns the uniforms. */
export function patchMaterial(mat: Material, hasZones: boolean): AvatarUniforms {
  const existing = mat.userData.avatarUniforms as AvatarUniforms | undefined;
  if (existing) return existing;
  const u = makeUniforms();
  u.uUseZones.value = hasZones ? 1 : 0;
  mat.userData.avatarUniforms = u;
  const zones = hasZones ? 1 : 0;
  mat.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    Object.assign(shader.uniforms, u);
    let vs = shader.vertexShader;
    let fs = shader.fragmentShader;
    vs = vs.replace(
      '#include <common>',
      `#include <common>
uniform float uInflate;
${zones ? 'uniform float uBuild; uniform vec4 uZoneW[128];\nattribute float _zone;\nflat varying float vZone;' : ''}`,
    );
    vs = vs.replace(
      '#include <skinning_vertex>',
      `#include <skinning_vertex>
float vyrOffset = uInflate;
${zones ? 'int vyrZ = int(_zone + 0.5);\nvyrOffset += uBuild * uZoneW[vyrZ >> 2][vyrZ & 3];\nvZone = _zone;' : ''}
transformed += normalize(objectNormal) * vyrOffset;`,
    );
    fs = fs.replace(
      '#include <common>',
      `#include <common>
uniform vec3 uTint; uniform float uTintOn; uniform float uBaseLum; uniform float uGlow;
${zones ? 'uniform float uHide[512]; flat varying float vZone;' : ''}`,
    );
    if (zones) fs = fs.replace('void main() {', 'void main() {\n  if (uHide[int(vZone + 0.5)] > 0.5) discard;');
    fs = fs.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
if (uTintOn > 0.5) {
  float l = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb = clamp(uTint * (l / uBaseLum), 0.0, 1.0);
}`,
    );
    fs = fs.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(0.10, 0.16, 0.28) * uGlow;`,
    );
    shader.vertexShader = vs;
    shader.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `vyr-avatar-${zones}`;
  mat.needsUpdate = true;
  return u;
}
