import { describe, expect, it } from "vitest";
import {
  graphicsResidencyChange,
  megabytesOf,
  readGraphicsResidency,
  readPipelineCacheBreakdown,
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


/**
 * WHAT A PIPELINE COUNT IS MADE OF, pinned against a key built the way
 * `three.webgpu.js:32563` builds one.
 *
 * The fixture is the real shape rather than a stand-in: two stage ids, then the
 * twenty-nine fields `WebGPUBackend.getRenderCacheKey` joins — twenty-two of
 * material state, four of render-target state, then topology, the geometry's
 * attribute layout (which contains its own commas, and is the reason nothing
 * here may count backwards) and the clipping context.
 */

const MATERIAL_STATE_FIELD_COUNT = 22;

function pipelineCacheKey({
  vertexStageId,
  fragmentStageId,
  sampleCount,
  colourFormat,
  geometryAttributes
}: {
  vertexStageId: number;
  fragmentStageId: number;
  sampleCount: number;
  colourFormat: string;
  geometryAttributes: string[];
}): string {
  const materialState = Array.from({ length: MATERIAL_STATE_FIELD_COUNT }, () => "0");
  const renderTargetState = [String(sampleCount), "srgb", colourFormat, "depth24plus"];
  // Exactly how `RenderObject.getGeometryCacheKey` builds it: `name + ','` per
  // attribute, trailing comma and all.
  const geometryCacheKey = geometryAttributes.map((name) => `${name},`).join("");
  return [
    String(vertexStageId),
    String(fragmentStageId),
    ...materialState,
    ...renderTargetState,
    "triangle-list",
    geometryCacheKey + "|clipping-0"
  ].join(",");
}

function rendererWithPipelineKeys(keys: string[]) {
  return { _pipelines: { caches: new Map(keys.map((key) => [key, {}])) } };
}

describe("what a pipeline count is made of", () => {
  it("separates shader programs from the render-target state they are drawn under", () => {
    // The shape that matters: ONE material drawn into TWO targets is two
    // pipelines and one program. No amount of material sharing closes that,
    // which is the whole reason this breakdown exists.
    const keys = [
      pipelineCacheKey({ vertexStageId: 1, fragmentStageId: 2, sampleCount: 4, colourFormat: "bgra8unorm", geometryAttributes: ["position"] }),
      pipelineCacheKey({ vertexStageId: 1, fragmentStageId: 2, sampleCount: 1, colourFormat: "rgba16float", geometryAttributes: ["position"] })
    ];

    const breakdown = readPipelineCacheBreakdown(rendererWithPipelineKeys(keys));

    expect(breakdown).toEqual({
      pipelines: 2,
      distinctPrograms: 1,
      distinctRenderTargetStates: 2,
      distinctObjectStates: 1,
      // One program, drawn into two passes: one apiece.
      programsPerRenderTargetState: [
        { renderTargetState: "4,srgb,bgra8unorm,depth24plus", programs: 1 },
        { renderTargetState: "1,srgb,rgba16float,depth24plus", programs: 1 }
      ]
    });
  });

  it("counts two materials in one target as two programs", () => {
    const keys = [
      pipelineCacheKey({ vertexStageId: 1, fragmentStageId: 2, sampleCount: 4, colourFormat: "bgra8unorm", geometryAttributes: ["position"] }),
      pipelineCacheKey({ vertexStageId: 3, fragmentStageId: 4, sampleCount: 4, colourFormat: "bgra8unorm", geometryAttributes: ["position"] })
    ];

    const breakdown = readPipelineCacheBreakdown(rendererWithPipelineKeys(keys));

    expect(breakdown?.distinctPrograms).toBe(2);
    expect(breakdown?.distinctRenderTargetStates).toBe(1);
    expect(breakdown?.programsPerRenderTargetState).toEqual([
      { renderTargetState: "4,srgb,bgra8unorm,depth24plus", programs: 2 }
    ]);
  });

  it("counts one material on two attribute layouts as two object states", () => {
    // Same program, same target, different geometry — still two pipelines.
    // `getGeometryCacheKey` is also the field that carries commas of its own.
    const keys = [
      pipelineCacheKey({ vertexStageId: 1, fragmentStageId: 2, sampleCount: 4, colourFormat: "bgra8unorm", geometryAttributes: ["position"] }),
      pipelineCacheKey({ vertexStageId: 1, fragmentStageId: 2, sampleCount: 4, colourFormat: "bgra8unorm", geometryAttributes: ["normal", "position", "uv"] })
    ];

    const breakdown = readPipelineCacheBreakdown(rendererWithPipelineKeys(keys));

    expect(breakdown).toEqual({
      pipelines: 2,
      distinctPrograms: 1,
      distinctRenderTargetStates: 1,
      distinctObjectStates: 2,
      // Two pipelines but ONE program, and they share the single pass — so the
      // pass costs one program, not two. This is the case that would read as
      // "the pass is expensive" if the grouping counted pipelines.
      programsPerRenderTargetState: [{ renderTargetState: "4,srgb,bgra8unorm,depth24plus", programs: 1 }]
    });
  });

  it("answers null on a renderer with no pipeline cache, rather than zero", () => {
    // The classic renderer, and any three.js that renames the field. A caller
    // must never read "nothing was built" from "nothing was measured".
    expect(readPipelineCacheBreakdown({ info: { programs: [] } })).toBeNull();
    expect(readPipelineCacheBreakdown(null)).toBeNull();
  });
});
