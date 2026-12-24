import type { NodeMaterialModules } from "./nodeMaterials";

/**
 * WHICH DRAWS MAY WRITE THE NORMAL THE AMBIENT OCCLUSION READS.
 *
 * Snow fell black in every winter forest. The flakes were drawn white; the
 * occlusion pass then multiplied each of them by zero. Looked at one attachment
 * at a time, every flake was a hole in the scene's normals and the same hole in
 * the occlusion.
 *
 * GTAO reads a depth and a normal and takes them to describe ONE surface. A
 * transparent material with `depthWrite: false` breaks that: the depth stays the
 * tree's, and the normal becomes the flake's. three makes it a full overwrite,
 * because an MRT output with no blend mode of its own is not blended
 * (`MRTNode.getBlendMode`), however faint the draw is.
 *
 * The flakes were only the visible case. three derives a sprite's normal from
 * how its view position changes across the quad, and `PointsNodeMaterial` gives
 * all four corners the same one (`three.webgpu.js:28803`): the normal is a
 * normalised zero, and the occlusion came out black. A `normal` attribute would
 * only have hidden that. The halo around a lantern is an ordinary sprite with a
 * valid normal, and it replaced the normals of everything behind it, in a
 * rectangle.
 *
 * So the rule is about the material and not about the snow: **a draw that leaves
 * no depth leaves no normal.** The surface behind keeps both of its own.
 */

type MaterialSurfaceFlags = { transparent: boolean; depthWrite: boolean };

/**
 * Transparent as well as depthless, because an opaque depthless material (the
 * sky dome) is not blended: it would write the zero below instead of keeping
 * what is behind it.
 */
export function leavesTheSurfaceBehindInPlace(material: MaterialSurfaceFlags): boolean {
  return material.transparent && !material.depthWrite;
}

/**
 * What a material writes to the normal attachment.
 *
 * Decided while the shader is built rather than by a factor in it. The flake's
 * normal is not a number, and that times zero is still not a number.
 *
 * So a material that changes either flag after it was first drawn has to set
 * `needsUpdate`. Without it three rebuilds the blending and keeps the shader.
 * No material this chain draws does that today.
 */
export function normalWrittenBy(material: MaterialSurfaceFlags, { normalView, vec4 }: NodeMaterialModules["tsl"]) {
  return leavesTheSurfaceBehindInPlace(material) ? vec4(0, 0, 0, 0) : vec4(normalView, 1);
}

/**
 * The scene pass's outputs: its colour, and the normal of the surface whose
 * depth it holds.
 *
 * The blend mode is the MATERIAL's, which for an opaque draw is no blending at
 * all: the forest's normals cost what they did. Zero alpha then keeps the
 * destination under normal and additive blending, the two this app uses. An
 * additive material that DID write depth would add its normal to the one behind;
 * there is none.
 */
export function buildSceneOutputsForOcclusion({ webgpu, tsl }: NodeMaterialModules) {
  const { BlendMode, MaterialBlending } = webgpu;
  const { Fn, mrt, output } = tsl;

  const normalOfTheSurfaceBehindDepth = Fn((builder: { material: MaterialSurfaceFlags }) =>
    normalWrittenBy(builder.material, tsl)
  );

  return mrt({ output, normal: normalOfTheSurfaceBehindDepth() }).setBlendMode(
    "normal",
    new BlendMode(MaterialBlending)
  );
}
