import { describe, expect, it } from "vitest";
import {
  graphicsResidencyChange,
  megabytesOf,
  readGraphicsResidency,
  RESIDENT_MEMORY_FIELDS,
  RESIDENT_OBJECT_FIELDS
} from "./graphicsResidency";

/**
 * The three renderers this reads across agree on almost nothing, so most of
 * these tests are about what it does when a field is absent rather than about
 * arithmetic.
 */

function nodeRendererDouble(overrides: { pipelines?: number; memory?: Record<string, number> } = {}) {
  return {
    _pipelines: { caches: new Map(Array.from({ length: overrides.pipelines ?? 0 }, (_, index) => [index, index])) },
    info: {
      memory: {
        attributes: 4,
        attributesSize: 1024,
        geometries: 2,
        programs: 3,
        programsSize: 512,
        textures: 5,
        texturesSize: 2048,
        uniformBuffers: 6,
        uniformBuffersSize: 256,
        renderTargets: 1,
        total: 3840,
        ...overrides.memory
      }
    }
  };
}

describe("reading what a renderer holds", () => {
  it("reads the node renderer's pipeline count out of its cache map", () => {
    const residency = readGraphicsResidency(nodeRendererDouble({ pipelines: 37 }));
    expect(residency.pipelines).toBe(37);
  });

  it("reads every byte total and every object count it knows about", () => {
    const residency = readGraphicsResidency(nodeRendererDouble());
    for (const fieldName of RESIDENT_MEMORY_FIELDS) {
      expect(residency.bytes?.[fieldName]).toBeTypeOf("number");
    }
    for (const fieldName of RESIDENT_OBJECT_FIELDS) {
      expect(residency.objects?.[fieldName]).toBeTypeOf("number");
    }
    expect(residency.bytes?.total).toBe(3840);
    expect(residency.objects?.textures).toBe(5);
  });

  it("reports a field this three.js does not carry as zero rather than omitting it", () => {
    // Differencing two readings must never have to branch on which fields
    // happened to exist in each of them.
    const residency = readGraphicsResidency({ info: { memory: { total: 10 } } });
    expect(residency.bytes?.texturesSize).toBe(0);
    expect(residency.bytes?.total).toBe(10);
  });

  it("reports the classic renderer's programs and no pipeline count", () => {
    const residency = readGraphicsResidency({ info: { programs: { length: 26 }, memory: { geometries: 58 } } });
    expect(residency.pipelines).toBeNull();
    expect(residency.classicPrograms).toBe(26);
    expect(residency.objects?.geometries).toBe(58);
  });

  it("survives a renderer that carries none of this", () => {
    // A three.js upgrade that renames a private field must make the instrument
    // report null, not throw — a null fails the spec reading it, which is the
    // correct outcome.
    for (const notARenderer of [null, undefined, {}, { info: {} }]) {
      const residency = readGraphicsResidency(notARenderer);
      expect(residency.pipelines).toBeNull();
      expect(residency.bytes).toBeNull();
      expect(residency.objects).toBeNull();
      expect(residency.classicPrograms).toBeNull();
    }
  });
});

describe("differencing two readings", () => {
  it("subtracts every field", () => {
    const before = readGraphicsResidency(nodeRendererDouble({ pipelines: 10 }));
    const after = readGraphicsResidency(
      nodeRendererDouble({ pipelines: 31, memory: { texturesSize: 4096, total: 8000, textures: 9 } })
    );
    const change = graphicsResidencyChange(before, after);
    expect(change.pipelines).toBe(21);
    expect(change.bytes?.texturesSize).toBe(2048);
    expect(change.bytes?.total).toBe(4160);
    expect(change.objects?.textures).toBe(4);
  });

  it("reports null rather than zero when either side was unmeasurable", () => {
    const measured = readGraphicsResidency(nodeRendererDouble({ pipelines: 10 }));
    const unmeasured = readGraphicsResidency({});
    expect(graphicsResidencyChange(measured, unmeasured).pipelines).toBeNull();
    expect(graphicsResidencyChange(unmeasured, measured).pipelines).toBeNull();
    expect(graphicsResidencyChange(unmeasured, unmeasured).bytes).toBeNull();
  });

  it("reports a release as a negative number", () => {
    // The whole point of Phase 0's second question: does disposing a scene make
    // `info.memory` FALL, or is it a monotonic allocation counter?
    const before = readGraphicsResidency(nodeRendererDouble({ memory: { total: 8000 } }));
    const after = readGraphicsResidency(nodeRendererDouble({ memory: { total: 2000 } }));
    expect(graphicsResidencyChange(before, after).bytes?.total).toBe(-6000);
  });
});

describe("megabytes", () => {
  it("converts to one decimal place", () => {
    expect(megabytesOf(1024 * 1024)).toBe(1);
    expect(megabytesOf(1536 * 1024)).toBe(1.5);
    expect(megabytesOf(0)).toBe(0);
  });

  it("keeps the sign of a release", () => {
    expect(megabytesOf(-2 * 1024 * 1024)).toBe(-2);
  });
});
