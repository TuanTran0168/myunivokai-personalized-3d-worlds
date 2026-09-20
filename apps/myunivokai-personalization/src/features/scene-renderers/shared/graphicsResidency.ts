/**
 * WHAT THE RENDERER IS CURRENTLY HOLDING ON THE GPU, AS A NUMBER A TEST CAN
 * ASSERT.
 *
 * Phase 0 of
 * `agent-system/research/webgpu-persistent-device-resource-lifecycle-research.md`.
 * That report makes two claims that decide what gets built next, and neither of
 * them can be settled by a stopwatch:
 *
 *   1. The arrival still capture costs seconds because drawing the scene into a
 *      render target whose sample count, colour space and depth-stencil format
 *      differ from the canvas's gives every object a DIFFERENT pipeline cache
 *      key (`three.webgpu.js:85825-85854`), so every pipeline is built a second
 *      time. If that is right, the pipeline count jumps across one capture.
 *
 *   2. `renderer.info.memory` can serve as a leak gauge for a persistent
 *      renderer — but only if its `destroy*` counters are actually REACHED when
 *      a scene's resources are disposed. The call sites exist
 *      (`common/Attributes.js:54`, `common/Textures.js:648`,
 *      `common/Bindings.js:262`, `common/Pipelines.js:462`); that they fire is
 *      an assumption until a number falls.
 *
 * # Why the pipeline count is read from a private field, and why that is safe
 *
 * `Renderer` exposes no public pipeline count. `_pipelines.caches` is a `Map`
 * keyed by cache key (`three.webgpu.js:32194`), and its size is exactly "how
 * many distinct pipelines this renderer has built". Reading it is a
 * measurement, not an integration: nothing here writes, every access is
 * optional-chained, and a three.js upgrade that renames the field makes this
 * report `null` rather than throw. A `null` fails the spec that reads it, which
 * is the correct outcome — the instrument broke and the number is not evidence.
 *
 * # Why this is not gated on the harness flag
 *
 * It is a pure function over a renderer. It ships in the bundle, is called by
 * nothing on any visitor path, and treeshakes out of every build that does not
 * mount `ParityHarnessBridge` — which is the same arrangement `sustainedLoad.ts`
 * and `parityMetrics.ts` already have.
 */

/** Every byte total `Info.memory` carries, so a caller cannot misspell one. */
export const RESIDENT_MEMORY_FIELDS = [
  "attributesSize",
  "indexAttributesSize",
  "indirectStorageAttributesSize",
  "programsSize",
  "readbackBuffersSize",
  "storageAttributesSize",
  "texturesSize",
  "uniformBuffersSize",
  "total"
] as const;

/** Every object count `Info.memory` carries. */
export const RESIDENT_OBJECT_FIELDS = [
  "attributes",
  "geometries",
  "indexAttributes",
  "indirectStorageAttributes",
  "programs",
  "readbackBuffers",
  "renderTargets",
  "storageAttributes",
  "textures",
  "uniformBuffers"
] as const;

export type ResidentMemoryField = (typeof RESIDENT_MEMORY_FIELDS)[number];
export type ResidentObjectField = (typeof RESIDENT_OBJECT_FIELDS)[number];

export type GraphicsResidency = {
  /**
   * How many distinct render/compute pipelines this renderer has built.
   *
   * `null` on the classic `WebGLRenderer`, which has no `_pipelines` at all —
   * and that null is information rather than a gap: the classic renderer's
   * equivalent is `info.programs.length`, reported below as `programs`.
   */
  pipelines: number | null;
  /** Byte totals, or `null` where this renderer does not track them. */
  bytes: Record<ResidentMemoryField, number> | null;
  /** Object counts, or `null` where this renderer does not track them. */
  objects: Record<ResidentObjectField, number> | null;
  /**
   * `info.programs.length` on the classic renderer, which is the only place it
   * lives there. Null on the node renderer, whose programs are counted in
   * `objects.programs` instead.
   */
  classicPrograms: number | null;
};

type RendererWithResidency = {
  _pipelines?: { caches?: { size?: number } };
  info?: {
    memory?: Record<string, number>;
    programs?: { length?: number };
  };
};

function readNumericFields<FieldName extends string>(
  source: Record<string, number> | undefined,
  fieldNames: readonly FieldName[]
): Record<FieldName, number> | null {
  if (!source) {
    return null;
  }
  const read = {} as Record<FieldName, number>;
  for (const fieldName of fieldNames) {
    const value = source[fieldName];
    // A field this three.js does not carry is reported as zero rather than
    // omitted: a caller differencing two readings must not have to branch on
    // which fields happened to exist in each of them.
    read[fieldName] = typeof value === "number" ? value : 0;
  }
  return read;
}

/**
 * Reads what this renderer is holding, without changing anything about it.
 *
 * Every field is optional because this is called across three renderers that
 * agree on almost nothing: the classic `WebGLRenderer`, and the node renderer
 * on each of its two backends.
 */
export function readGraphicsResidency(renderer: unknown): GraphicsResidency {
  const candidate = renderer as RendererWithResidency | null | undefined;
  const pipelineCacheSize = candidate?._pipelines?.caches?.size;
  const classicProgramCount = candidate?.info?.programs?.length;
  return {
    pipelines: typeof pipelineCacheSize === "number" ? pipelineCacheSize : null,
    bytes: readNumericFields(candidate?.info?.memory, RESIDENT_MEMORY_FIELDS),
    objects: readNumericFields(candidate?.info?.memory, RESIDENT_OBJECT_FIELDS),
    classicPrograms: typeof classicProgramCount === "number" ? classicProgramCount : null
  };
}

/**
 * What changed between two readings.
 *
 * Differencing lives here rather than in a spec because the awkward part is the
 * nulls: a field that was unreadable in either reading has no meaningful
 * difference, and reporting one as zero would read as "nothing changed" when
 * the truth is "this was never measured".
 */
export type GraphicsResidencyChange = {
  pipelines: number | null;
  bytes: Record<ResidentMemoryField, number> | null;
  objects: Record<ResidentObjectField, number> | null;
  classicPrograms: number | null;
};

function differenceOf<FieldName extends string>(
  before: Record<FieldName, number> | null,
  after: Record<FieldName, number> | null,
  fieldNames: readonly FieldName[]
): Record<FieldName, number> | null {
  if (!before || !after) {
    return null;
  }
  const change = {} as Record<FieldName, number>;
  for (const fieldName of fieldNames) {
    change[fieldName] = after[fieldName] - before[fieldName];
  }
  return change;
}

export function graphicsResidencyChange(
  before: GraphicsResidency,
  after: GraphicsResidency
): GraphicsResidencyChange {
  return {
    pipelines:
      before.pipelines === null || after.pipelines === null ? null : after.pipelines - before.pipelines,
    bytes: differenceOf(before.bytes, after.bytes, RESIDENT_MEMORY_FIELDS),
    objects: differenceOf(before.objects, after.objects, RESIDENT_OBJECT_FIELDS),
    classicPrograms:
      before.classicPrograms === null || after.classicPrograms === null
        ? null
        : after.classicPrograms - before.classicPrograms
  };
}

/** Bytes as megabytes, to one decimal, for a line of test output. */
export const BYTES_PER_MEGABYTE = 1024 * 1024;
export const RESIDENCY_MEGABYTE_DECIMALS = 1;

export function megabytesOf(bytes: number): number {
  return Number((bytes / BYTES_PER_MEGABYTE).toFixed(RESIDENCY_MEGABYTE_DECIMALS));
}
