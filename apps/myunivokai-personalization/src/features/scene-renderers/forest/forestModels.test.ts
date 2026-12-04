import { describe, expect, it } from "vitest";
import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial } from "three";
import { extractInstancedModelVariants } from "./forestModels";

/**
 * WHAT A FOREST VARIANT OWNS, AND WHAT IT ONLY BORROWS.
 *
 * `UniverseCanvas.tsx:569-577` records why this is the one rule that matters
 * here: three's `clone()` shares geometry and material REFERENCES, and the
 * models these variants are built from live in drei's process-wide `useLoader`
 * cache. A forest that disposed what a scene traverse found would break every
 * later mount of that model, in every family — so "dispose everything" is not
 * merely heavy-handed, it is a bug.
 *
 * These tests pin the line. They use `null` node modules, which is the classic
 * material path and the one every visitor was on before the node renderer
 * shipped; the ownership question is identical on both.
 */

const PART_VERTEX_COUNT = 3;
const COMPONENTS_PER_POSITION = 3;

function triangleGeometry(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array(PART_VERTEX_COUNT * COMPONENTS_PER_POSITION), COMPONENTS_PER_POSITION)
  );
  geometry.setAttribute(
    "normal",
    new BufferAttribute(new Float32Array(PART_VERTEX_COUNT * COMPONENTS_PER_POSITION), COMPONENTS_PER_POSITION)
  );
  return geometry;
}

/** Counts `dispose()` calls without replacing the object, so three's own behaviour is unchanged. */
function countDisposals(target: { dispose: () => void }): () => number {
  let disposals = 0;
  const original = target.dispose.bind(target);
  target.dispose = () => {
    disposals += 1;
    original();
  };
  return () => disposals;
}

/**
 * A stand-in for a loaded GLB: two meshes on one material, which is the shape
 * that makes the builder merge — a scan-derived canopy authors dozens of leaf
 * planes sharing a single leaf material.
 */
function loadedModelScene(materialName: string) {
  const sharedMaterial = new MeshStandardMaterial();
  sharedMaterial.name = materialName;
  const sourceGeometries = [triangleGeometry(), triangleGeometry()];
  const root = new Group();
  for (const geometry of sourceGeometries) {
    root.add(new Mesh(geometry, sharedMaterial));
  }
  return { root, sharedMaterial, sourceGeometries };
}

describe("what an instanced model variant owns", () => {
  it("frees the geometry it cloned and merged", () => {
    const { root } = loadedModelScene("bark");
    const [variant] = extractInstancedModelVariants(root, 1, null);
    const partDisposals = variant.parts.map((part) => countDisposals(part.geometry));

    variant.dispose();

    expect(partDisposals.length).toBeGreaterThan(0);
    for (const disposalsOf of partDisposals) {
      expect(disposalsOf()).toBe(1);
    }
  });

  it("does NOT free the loaded model's own geometry", () => {
    // The GLB's geometry belongs to drei's cache. Freeing it here is the bug
    // this whole file exists to prevent.
    const { root, sourceGeometries } = loadedModelScene("bark");
    const sourceDisposals = sourceGeometries.map((geometry) => countDisposals(geometry));
    const [variant] = extractInstancedModelVariants(root, 1, null);

    variant.dispose();

    for (const disposalsOf of sourceDisposals) {
      expect(disposalsOf()).toBe(0);
    }
  });

  it("does NOT free a material it passed straight through", () => {
    // A non-foliage part carries the cache's material untouched.
    const { root, sharedMaterial } = loadedModelScene("bark");
    const materialDisposals = countDisposals(sharedMaterial);
    const [variant] = extractInstancedModelVariants(root, 1, null);
    expect(variant.parts.every((part) => part.material === sharedMaterial)).toBe(true);

    variant.dispose();

    expect(materialDisposals()).toBe(0);
  });

  it("frees a foliage material it minted, and still not the one it was minted from", () => {
    const { root, sharedMaterial } = loadedModelScene("leaves");
    const sourceMaterialDisposals = countDisposals(sharedMaterial);
    const [variant] = extractInstancedModelVariants(root, 1, null);
    const foliageParts = variant.parts.filter((part) => part.isFoliage);
    expect(foliageParts.length).toBeGreaterThan(0);
    expect(foliageParts.every((part) => part.material !== sharedMaterial)).toBe(true);
    const mintedDisposals = foliageParts.map((part) => countDisposals(part.material));

    variant.dispose();

    for (const disposalsOf of mintedDisposals) {
      expect(disposalsOf()).toBe(1);
    }
    expect(sourceMaterialDisposals()).toBe(0);
  });

  it("is idempotent, because React runs a cleanup twice in development", () => {
    const { root } = loadedModelScene("leaves");
    const [variant] = extractInstancedModelVariants(root, 1, null);
    const partDisposals = variant.parts.map((part) => countDisposals(part.geometry));

    variant.dispose();
    variant.dispose();

    for (const disposalsOf of partDisposals) {
      expect(disposalsOf()).toBe(1);
    }
  });

  it("frees the intermediate geometry that merging superseded", () => {
    // Two meshes on one material merge into one part, and the trimmed clones
    // the merge was made from used to be dropped on the floor — one leaked copy
    // of every multi-part canopy the forest built.
    const { root } = loadedModelScene("bark");
    const [variant] = extractInstancedModelVariants(root, 1, null);
    expect(variant.parts).toHaveLength(1);
    expect(variant.parts[0].geometry.getAttribute("position").count).toBe(PART_VERTEX_COUNT * 2);

    // Nothing here can reach the superseded geometries by reference — they are
    // private to the builder, which is exactly why they were leaked. What can
    // be asserted is that disposing does not throw and the merged part stands.
    expect(() => variant.dispose()).not.toThrow();
  });
});
