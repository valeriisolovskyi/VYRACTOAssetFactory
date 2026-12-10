// Soft contact shadow under a model, after the three.js "webgl_shadow_contact" technique: an
// orthographic camera looks up from the podium top and renders the model's depth (layer
// CONTACT_LAYER only) into a small target, which is blurred and drawn on a plane. The camera is
// a child of the exhibit, so turntable rotation does not require re-rendering.
import {
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  OrthographicCamera,
  PlaneGeometry,
  ShaderMaterial,
  WebGLRenderTarget,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';

export const CONTACT_LAYER = 1;
const RES = 512;

export class ContactShadow {
  readonly group = new Group();
  private readonly target = new WebGLRenderTarget(RES, RES);
  private readonly targetBlur = new WebGLRenderTarget(RES, RES);
  private readonly camera: OrthographicCamera;
  private readonly plane: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly blurPlane: Mesh<PlaneGeometry, ShaderMaterial>;
  private readonly depthMaterial = new MeshDepthMaterial();
  private readonly hBlur = new ShaderMaterial(HorizontalBlurShader);
  private readonly vBlur = new ShaderMaterial(VerticalBlurShader);
  private readonly darkness = { value: 1.4 };
  blur = 2.2;

  constructor(width: number, depth: number, height: number, opacity = 0.75) {
    this.target.texture.generateMipmaps = false;
    this.targetBlur.texture.generateMipmaps = false;
    const geo = new PlaneGeometry(width, depth).rotateX(Math.PI / 2);
    this.plane = new Mesh(geo, new MeshBasicMaterial({ map: this.target.texture, opacity, transparent: true, depthWrite: false }));
    this.plane.renderOrder = 1;
    this.plane.scale.y = -1;
    this.plane.name = 'contact-shadow';
    this.group.add(this.plane);
    this.blurPlane = new Mesh(geo, this.hBlur);
    this.blurPlane.visible = false;
    // The blur passes render this plane with the contact camera, which only sees CONTACT_LAYER.
    // On the default layer it would be culled and each pass would just clear the target.
    this.blurPlane.layers.set(CONTACT_LAYER);
    this.group.add(this.blurPlane);

    this.camera = new OrthographicCamera(-width / 2, width / 2, depth / 2, -depth / 2, 0, Math.max(height, 0.01));
    this.camera.rotation.x = Math.PI / 2;
    this.camera.layers.set(CONTACT_LAYER);
    this.group.add(this.camera);

    const darkness = this.darkness;
    this.depthMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.darkness = darkness;
      shader.fragmentShader = `uniform float darkness;\n${shader.fragmentShader.replace(
        'gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );',
        'gl_FragColor = vec4( vec3( 0.0 ), ( 1.0 - fragCoordZ ) * darkness );',
      )}`;
    };
    this.depthMaterial.depthTest = false;
    this.depthMaterial.depthWrite = false;
    this.hBlur.depthTest = false;
    this.vBlur.depthTest = false;
  }

  set visible(v: boolean) {
    this.plane.visible = v;
  }

  private blurPass(amount: number, renderer: WebGLRenderer) {
    this.blurPlane.visible = true;
    this.blurPlane.material = this.hBlur;
    this.hBlur.uniforms.tDiffuse!.value = this.target.texture;
    this.hBlur.uniforms.h!.value = amount / 256;
    renderer.setRenderTarget(this.targetBlur);
    renderer.render(this.blurPlane, this.camera);
    this.blurPlane.material = this.vBlur;
    this.vBlur.uniforms.tDiffuse!.value = this.targetBlur.texture;
    this.vBlur.uniforms.v!.value = amount / 256;
    renderer.setRenderTarget(this.target);
    renderer.render(this.blurPlane, this.camera);
    this.blurPlane.visible = false;
  }

  /** Renders the shadow of every CONTACT_LAYER object inside the camera volume. */
  update(renderer: WebGLRenderer, scene: Scene) {
    if (!this.plane.visible) return;
    const background = scene.background;
    const override = scene.overrideMaterial;
    const clearAlpha = renderer.getClearAlpha();
    const shadowAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    scene.background = null;
    scene.overrideMaterial = this.depthMaterial;
    renderer.setClearAlpha(0);
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, this.camera);
    scene.overrideMaterial = override;
    this.blurPass(this.blur, renderer);
    this.blurPass(this.blur * 0.4, renderer);
    renderer.setRenderTarget(null);
    renderer.setClearAlpha(clearAlpha);
    renderer.shadowMap.autoUpdate = shadowAuto;
    scene.background = background;
  }

  dispose() {
    this.target.dispose();
    this.targetBlur.dispose();
    this.plane.geometry.dispose();
    this.plane.material.dispose();
    this.depthMaterial.dispose();
    this.hBlur.dispose();
    this.vBlur.dispose();
    this.group.removeFromParent();
  }
}
