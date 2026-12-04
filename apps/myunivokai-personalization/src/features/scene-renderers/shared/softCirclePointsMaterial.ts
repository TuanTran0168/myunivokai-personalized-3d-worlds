// `BufferAttribute`/`BufferGeometry` from `three` and the MATERIAL from the node
// copy, for the reason `sizedStarPointsMaterial.ts` states at length: geometry is
// data the renderer reads through flag checks, and every geometry in this app
// already reaches the node renderer as `three`'s.
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, type Blending, type Texture } from "three";
import { perInstanceAttribute, type NodeMaterialModules } from "./nodeMaterials";

/**
 * THE PLAIN SOFT ROUND DOT, ON THE RENDERER THAT CANNOT DRAW ONE AS A POINT.
 *
 * §26 Phases 6-8 ported the four point layers that had hand-written GLSL — the
 * stars, the nebula clouds, the ocean motes and the ocean drifters — and each
 * became a `Sprite` on the node path because **WebGPU has no point size at
 * all**. Four layers that used three's stock `PointsMaterial` were left behind,
 * and because they never had a shader of their own, nothing in that work pointed
 * at them.
 *
 * They are broken on the renderer every visitor now gets, in two independent
 * ways, and the second one would have survived a fix for the first:
 *
 * **1. A point is one pixel.** WebGPU has no `gl_PointSize` equivalent, so
 * `PointsMaterial.size` reaches nothing and `sizeAttenuation` has nothing to
 * attenuate.
 *
 * **2. The map is sampled at (0,0) on every fragment.** `PointsNodeMaterial`
 * resolves a map through `uv()`, and a `Points` built from positions alone has
 * no `uv` attribute. `AttributeNode.generate` does not fail on that — it warns
 * once and returns `builder.generateConst( nodeType )`, a zero vector
 * (`three.webgpu.js:12123`). The corner of `softCircleTexture` is the outermost
 * stop of its radial gradient, `rgba(255,255,255,0)`. So the sampled alpha is
 * zero everywhere: the three transparent layers multiply to nothing and the
 * constellation layer, which carries `alphaTest`, is discarded outright.
 *
 * Both failures are silent. WebGL renders all four correctly, `npm test` runs
 * pure functions, and the visual suite asserts nothing — the only trace was
 * twelve `THREE.AttributeNode: Vertex attribute "uv" not found on geometry.`
 * lines per page load, in a console nobody was reading.
 *
 * # What this builds, and why it is one file rather than four ports
 *
 * All four layers want the same picture: a round dot with a soft edge, one
 * colour and one size per layer, sized in screen space. That is one material.
 * The classic path keeps three's `PointsMaterial` exactly as it was — those
 * pixels are correct and are the reference — and this builds the node path's
 * equivalent as an instanced quad, which is the same construction
 * `nebulaCloudPointsMaterial.ts` and `sizedStarPointsMaterial.ts` arrived at.
 *
 * **The quad carries its own `uv` over [0,1]**, which is what makes the map
 * sample correct rather than merely present: three's `pointUV` emits
 * `gl_PointCoord` on every builder and Dawn rejects it, so the quad's attribute
 * is not a workaround for the missing one — it is the only coordinate that
 * exists here.
 */

/** three's `Sprite` quad spans [-0.5, 0.5] and its `uv` spans [0, 1]. */
const SPRITE_QUAD_POSITIONS = new Float32Array([
  -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0
]);
const SPRITE_QUAD_UVS = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
const SPRITE_QUAD_INDICES = [0, 1, 2, 0, 2, 3];
const POSITION_COMPONENTS = 3;
const UV_COMPONENTS = 2;

/**
 * The near-plane mask a quad does not inherit from a point primitive.
 *
 * These layers surround the viewer — pollen and snow fall all around the camera,
 * constellations wrap the whole sky — so at any moment roughly half of them are
 * behind it, where a `Points` is clipped and a sprite's clip-space offset
 * divided by a vanishing `w` becomes a screen-sized quad. See
 * `sizedStarPointsMaterial.ts`, which carries the measurement.
 */
const MINIMUM_VIEW_DEPTH_IN_FRONT_OF_CAMERA = -0.001;
const SPRITE_COLLAPSED_SIZE = 0;
const SPRITE_FULL_SIZE = 1;

/**
 * Discarding below this saves the blend on the many fully transparent corners of
 * a round sprite in a square quad. It is BELOW every `alphaTest` a caller
 * passes, so it never decides a fragment a caller's own threshold would keep.
 */
const NEGLIGIBLE_ALPHA = 0.001;

export type SoftCirclePointsNodeLayer = {
  geometry: BufferGeometry;
  material: InstanceType<NodeMaterialModules["webgpu"]["PointsNodeMaterial"]>;
  /**
   * Written every frame rather than baked into the graph, because the firefly
   * layer pulses: a value that reached the shader through a rebuilt material
   * would recompile it sixty times a second.
   */
  uniforms: { opacity: { value: number } };
  /**
   * The instance positions, as the attribute the GPU reads.
   *
   * Handed back rather than kept private because two of the four layers move
   * their particles every frame, and they move them by writing into the very
   * `Float32Array` that was passed in. The caller owns the numbers; this owns
   * the upload, and `needsUpdate` on this attribute is how the two meet.
   */
  positionAttribute: InstancedBufferAttribute;
  instanceCount: number;
  dispose: () => void;
};

export type SoftCirclePointsLayerOptions = {
  positions: Float32Array;
  /** Unit RGB, already in the working space — see `Color` in the caller. */
  colorRgb: [number, number, number];
  pointSize: number;
  /** The starting value only; the layer's `uniforms.opacity` carries it after that. */
  initialOpacity: number;
  blending: Blending;
  alphaTest: number;
  toneMapped: boolean;
  fog: boolean;
  circleTexture: Texture;
};

function spriteQuadGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setIndex(SPRITE_QUAD_INDICES);
  geometry.setAttribute("position", new BufferAttribute(SPRITE_QUAD_POSITIONS, POSITION_COMPONENTS));
  geometry.setAttribute("uv", new BufferAttribute(SPRITE_QUAD_UVS, UV_COMPONENTS));
  return geometry;
}

/**
 * `circleTexture` is a parameter rather than a call to `getSoftCircleTexture()`
 * here, for the reason `buildCloudPointsNodeLayer` gives: that function returns
 * null without a `document`, and a node graph cannot sample null. Taking it as
 * an argument is what makes "the caller has already checked" a type.
 */
export function buildSoftCirclePointsNodeLayer(
  modules: NodeMaterialModules,
  options: SoftCirclePointsLayerOptions
): SoftCirclePointsNodeLayer {
  const { PointsNodeMaterial } = modules.webgpu;
  const { Discard, Fn, float, instancedBufferAttribute, positionView, texture, uniform, uv, vec2, vec3, vec4 } =
    modules.tsl;

  // `perInstanceAttribute` rather than `new BufferAttribute` — see its doc
  // comment for the three lines in three that decide whether this steps per
  // instance or per vertex, and what a per-vertex step looks like on screen.
  const positionAttribute = perInstanceAttribute(options.positions, POSITION_COMPONENTS);

  const material = new PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: options.blending,
    toneMapped: options.toneMapped,
    fog: options.fog
  });

  material.positionNode = instancedBufferAttribute(positionAttribute, "vec3");

  const inFrontOfCamera = positionView.z
    .lessThan(MINIMUM_VIEW_DEPTH_IN_FRONT_OF_CAMERA)
    .select(float(SPRITE_FULL_SIZE), float(SPRITE_COLLAPSED_SIZE));
  const maskedSize = float(options.pointSize).mul(inFrontOfCamera);
  material.sizeNode = vec2(maskedSize, maskedSize);

  // The threshold is resolved HERE rather than left to `material.alphaTest`,
  // which `NodeMaterial` applies against its own alpha chain: this material
  // writes its alpha in `colorNode`, so the discard belongs beside the sample
  // that produced it.
  const discardBelow = Math.max(options.alphaTest, NEGLIGIBLE_ALPHA);

  const opacity = uniform(options.initialOpacity);

  material.colorNode = Fn(() => {
    const sampledAlpha = texture(options.circleTexture, uv()).a;
    const alpha = sampledAlpha.mul(opacity);
    Discard(alpha.lessThan(discardBelow));
    return vec4(vec3(...options.colorRgb), float(alpha));
  })();

  const geometry = spriteQuadGeometry();

  return {
    geometry,
    material,
    uniforms: { opacity },
    positionAttribute,
    instanceCount: options.positions.length / POSITION_COMPONENTS,
    dispose: () => {
      material.dispose();
      geometry.dispose();
    }
  };
}
