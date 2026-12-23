import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  BufferGeometry,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  PlaneGeometry,
  Raycaster,
  Texture,
  Vector3,
  type MeshBasicMaterial
} from "three";
import * as webgpu from "three/webgpu";
import * as tsl from "three/tsl";
import type { NodeMaterialModules } from "@/features/scene-renderers/shared/nodeMaterials";
import {
  attachFoliageDepthPrepass,
  FOLIAGE_DEPTH_PREPASS_RENDER_ORDER,
  isAlphaTestedCutout,
  rendererGainsFromFoliageDepthPrepass
} from "./foliageDepthPrepass";
import { recolorableFoliageMaterial } from "./forestFoliageMaterial";

const modules = { webgpu, tsl } as unknown as NodeMaterialModules;
const TREE_COUNT = 3;

function canopyWith(material: MeshStandardMaterial) {
  const canopy = new InstancedMesh<BufferGeometry, MeshStandardMaterial>(new PlaneGeometry(), material, TREE_COUNT);
  canopy.castShadow = true;
  const disposePrepass = attachFoliageDepthPrepass(canopy, modules);
  const prepass = canopy.children[0] as InstancedMesh<BufferGeometry, MeshBasicMaterial>;
  return { canopy, prepass, disposePrepass };
}

function leafMaterial() {
  return new MeshStandardMaterial({
    map: new Texture(),
    alphaMap: new Texture(),
    alphaTest: 0.38,
    opacity: 0.9,
    vertexColors: true,
    side: DoubleSide
  });
}

describe("which canopies get a depth prepass", () => {
  it("is the cut-out ones, on the WebGPU backend", () => {
    expect(isAlphaTestedCutout(new MeshStandardMaterial({ alphaTest: 0.5 }))).toBe(true);
    expect(rendererGainsFromFoliageDepthPrepass({ backend: { isWebGPUBackend: true } })).toBe(true);
  });

  it("is not a solid part, nor a blended one that must show what is behind it", () => {
    expect(isAlphaTestedCutout(new MeshStandardMaterial())).toBe(false);
    expect(isAlphaTestedCutout(new MeshStandardMaterial({ alphaTest: 0.5, transparent: true }))).toBe(false);
  });

  it.each([
    ["the classic renderer", { isWebGLRenderer: true }],
    ["the WebGL2 fallback", { backend: { isWebGLBackend: true } }],
    ["no renderer", null]
  ])("is none of them on %s", (_, renderer) => {
    expect(rendererGainsFromFoliageDepthPrepass(renderer)).toBe(false);
  });
});

describe("the depth prepass of a canopy", () => {
  it("draws first, writes depth and no colour", () => {
    const { canopy, prepass } = canopyWith(leafMaterial());
    expect(FOLIAGE_DEPTH_PREPASS_RENDER_ORDER).toBeLessThan(canopy.renderOrder);
    expect(prepass.renderOrder).toBe(FOLIAGE_DEPTH_PREPASS_RENDER_ORDER);
    expect(prepass.material.colorWrite).toBe(false);
    expect(prepass.material.depthWrite).toBe(true);
    expect(prepass.material.transparent).toBe(false);
  });

  // A pixel the prepass keeps and the lit draw discards is a hole in the picture.
  it("cuts the leaf out with the same inputs as the lit draw", () => {
    const material = leafMaterial();
    const { prepass } = canopyWith(material);
    expect(prepass.material.map).toBe(material.map);
    expect(prepass.material.alphaMap).toBe(material.alphaMap);
    expect(prepass.material.alphaTest).toBe(material.alphaTest);
    expect(prepass.material.opacity).toBe(material.opacity);
    expect(prepass.material.vertexColors).toBe(material.vertexColors);
    expect(prepass.material.side).toBe(material.side);
  });

  it("cuts the recoloured leaf out with the node the lit draw computes its alpha in", () => {
    const material = recolorableFoliageMaterial(leafMaterial(), modules);
    const { colorNode } = material as unknown as { colorNode: unknown };
    const { prepass } = canopyWith(material);
    expect(colorNode).toBeTruthy();
    expect((prepass.material as unknown as { colorNode: unknown }).colorNode).toBe(colorNode);
  });

  // Towards the camera instead, the canopy would fail its own prepass.
  it("sits behind the lit draw", () => {
    const { prepass } = canopyWith(leafMaterial());
    expect(prepass.material.polygonOffset).toBe(true);
    expect(prepass.material.polygonOffsetFactor).toBeGreaterThan(0);
    expect(prepass.material.polygonOffsetUnits).toBeGreaterThan(0);
  });

  it("sways with the canopy, because they share the matrices", () => {
    const { canopy, prepass } = canopyWith(leafMaterial());
    const swayed = new Matrix4().makeRotationZ(0.1);
    canopy.setMatrixAt(1, swayed);
    const drawn = new Matrix4();
    prepass.getMatrixAt(1, drawn);
    expect(drawn.elements).toEqual(new Matrix4().fromArray(new Float32Array(swayed.elements)).elements);
    expect(prepass.count).toBe(TREE_COUNT);
    expect(prepass.geometry).toBe(canopy.geometry);
  });

  it("neither casts a second shadow nor answers the pointer", () => {
    const { canopy, prepass } = canopyWith(leafMaterial());
    for (let treeIndex = 0; treeIndex < TREE_COUNT; treeIndex += 1) {
      canopy.setMatrixAt(treeIndex, new Matrix4());
    }
    const aimedAtTheLeaf = new Raycaster(new Vector3(0, 0, 1), new Vector3(0, 0, -1));
    const hitObjects = aimedAtTheLeaf.intersectObject(canopy).map((hit) => hit.object);
    expect(prepass.castShadow).toBe(false);
    expect(hitObjects).toContain(canopy);
    expect(hitObjects).not.toContain(prepass);
  });

  it("frees what it made and leaves what it borrowed", () => {
    const material = leafMaterial();
    const { canopy, prepass, disposePrepass } = canopyWith(material);
    const freed = vi.fn();
    const borrowedFreed = vi.fn();
    prepass.addEventListener("dispose", freed);
    prepass.material.addEventListener("dispose", freed);
    canopy.geometry.addEventListener("dispose", borrowedFreed);
    material.addEventListener("dispose", borrowedFreed);
    material.map?.addEventListener("dispose", borrowedFreed);
    disposePrepass();
    expect(freed).toHaveBeenCalledTimes(2);
    expect(borrowedFreed).not.toHaveBeenCalled();
    // StrictMode cleans up once and goes on drawing the same meshes.
    expect(canopy.children).toEqual([prepass]);
  });
});

// The picture is the same without the prepass, so no image comparison would
// notice it being disconnected. Only a GPU timer would.
describe("the forest's trees", () => {
  const treesSource = readFileSync(fileURLToPath(new URL("./ForestTrees.tsx", import.meta.url)), "utf8");

  it("attach the prepass to their cut-out parts and dispose of it", () => {
    expect(treesSource).toMatch(
      /drawsFoliageDepthFirst && isAlphaTestedCutout\(part\.material\)\) \{\s*disposeDepthPrepasses\.push\(attachFoliageDepthPrepass\(mesh, nodeModules\)\)/
    );
    expect(treesSource).toMatch(/rendererGainsFromFoliageDepthPrepass\(state\.gl\)/);
    expect(treesSource).toMatch(/disposeDepthPrepass\(\);/);
  });
});
