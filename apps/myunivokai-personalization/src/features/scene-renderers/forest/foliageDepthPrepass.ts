import { InstancedMesh, type Material, type MeshStandardMaterial } from "three";
import type { MeshBasicNodeMaterial } from "three/webgpu";
import { isNodeRenderer, type NodeMaterialModules } from "@/features/scene-renderers/shared/nodeMaterials";

/**
 * THE CANOPY IS DRAWN TWICE SO THAT IT IS ONLY LIT ONCE.
 *
 * A leaf card is mostly holes, and a tree is dozens of cards one behind the
 * other. Drawn in one pass, every card that happens to come before a nearer one
 * runs the whole lit shader for pixels that are then painted over. At a device
 * pixel ratio of 2 the near canopy was about 3.4 ms of an 11.9 ms forest frame.
 *
 * So the cards are first drawn into depth alone, by a material that only reads
 * the leaf's alpha. The lit draw that follows fails the depth test everywhere
 * except on the nearest card, and costs one lit pixel per pixel. Measured on an
 * RTX 4060 Laptop at 2880x1800: 1.4 to 1.8 ms less per frame.
 *
 * # Why the picture does not change
 *
 * The prepass writes no colour, and its depth is pushed slightly AWAY from the
 * camera. The lit draw is therefore always nearer than its own prepass, passes
 * the ordinary less-or-equal test, and leaves its own depth behind. The offset
 * also absorbs the last-bit difference between two vertex shaders that compute
 * the same position.
 *
 * What would change it is a pixel the prepass keeps and the lit draw discards:
 * a hole that hides what is behind it. `depthOnlyMaterialFor` takes every input
 * of the alpha test from the lit material for that reason, including the node the
 * recoloured leaves compute their alpha in. A new input has to be added there.
 *
 * The one moment the two draws can disagree is a scene shown at the ten-second
 * ceiling of `arrivalPipelineCompilation.ts` with the lit pipeline still
 * compiling: its canopy is a flat silhouette until that lands, where it used to
 * be missing.
 *
 * # Why only this
 *
 * Trunks, ground and the distant belt were each tried in the prepass and gained
 * nothing: they are cheap to light or rarely covered.
 */

/**
 * Before everything that has no `renderOrder`, which is the rest of the forest.
 * The prepass saves nothing unless it is in the depth buffer first.
 */
export const FOLIAGE_DEPTH_PREPASS_RENDER_ORDER = -1;

/** One slope step and one depth unit: the least that keeps the lit draw nearer. */
const DEPTH_OFFSET_SLOPE_FACTOR = 1;
const DEPTH_OFFSET_UNITS = 1;

/**
 * Only the WebGPU backend, which is the only one this was measured on. The
 * WebGL2 fallback keeps the single draw.
 */
export function rendererGainsFromFoliageDepthPrepass(renderer: unknown): boolean {
  if (!isNodeRenderer(renderer)) {
    return false;
  }
  return (renderer as { backend: { isWebGPUBackend?: boolean } }).backend.isWebGPUBackend === true;
}

/** A blended surface must not hide what is behind it, so only cut-outs qualify. */
export function isAlphaTestedCutout(material: Material): boolean {
  return material.alphaTest > 0 && !material.transparent;
}

function depthOnlyMaterialFor(litMaterial: Material, modules: NodeMaterialModules): Material {
  const { map, alphaMap } = litMaterial as MeshStandardMaterial;
  // Absent on a material that came straight from the GLB.
  const { colorNode } = litMaterial as Partial<Pick<MeshBasicNodeMaterial, "colorNode">>;
  const depthOnlyMaterial = new modules.webgpu.MeshBasicNodeMaterial({
    map: map ?? null,
    alphaMap: alphaMap ?? null,
    alphaTest: litMaterial.alphaTest,
    opacity: litMaterial.opacity,
    vertexColors: litMaterial.vertexColors,
    side: litMaterial.side,
    fog: false,
    colorWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: DEPTH_OFFSET_SLOPE_FACTOR,
    polygonOffsetUnits: DEPTH_OFFSET_UNITS
  });
  depthOnlyMaterial.colorNode = colorNode ?? null;
  return depthOnlyMaterial as unknown as Material;
}

/**
 * Adds the depth-only draw to a canopy mesh and returns what frees it.
 *
 * A child rather than a sibling, so it is hidden, moved and removed with the
 * canopy. It shares the geometry and the instance matrices, so the wind moves
 * both draws at once; neither is freed here: the matrices
 * are the canopy's, and the geometry is the model variant's.
 *
 * What is returned frees GPU resources and does NOT detach the child. StrictMode
 * runs an effect's cleanup once and then keeps using the same meshes: three
 * rebuilds what was disposed, but nothing would add a removed child back, and
 * the prepass would be silently missing from every development build.
 */
export function attachFoliageDepthPrepass(canopy: InstancedMesh, modules: NodeMaterialModules): () => void {
  const depthOnlyMaterial = depthOnlyMaterialFor(canopy.material as Material, modules);
  const depthPrepass = new InstancedMesh(canopy.geometry, depthOnlyMaterial, canopy.count);
  depthPrepass.instanceMatrix = canopy.instanceMatrix;
  depthPrepass.renderOrder = FOLIAGE_DEPTH_PREPASS_RENDER_ORDER;
  // The canopy already casts the shadow, and already answers the pointer.
  depthPrepass.castShadow = false;
  depthPrepass.raycast = () => {};
  canopy.add(depthPrepass);

  return () => {
    depthPrepass.dispose();
    depthOnlyMaterial.dispose();
  };
}
