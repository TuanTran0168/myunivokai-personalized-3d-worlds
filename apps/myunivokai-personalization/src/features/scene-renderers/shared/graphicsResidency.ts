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
  _pipelines?: { caches?: { size?: number; keys?: () => Iterable<string> } };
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


/**
 * WHAT A SCENE'S PIPELINE COUNT IS ACTUALLY MADE OF.
 *
 * The forest holds 126 pipelines and the classic renderer draws the same scene
 * with 59 programs, and that gap is the cost of a world change (§13.2). Whether
 * it can be closed depends entirely on which axis it lies along, and the count
 * alone cannot say: a pipeline is a SHADER PROGRAM crossed with the state it is
 * drawn under, and those two have completely different remedies. Fewer
 * materials fixes one of them and nothing fixes the other.
 *
 * The cache key says which. `Pipelines._getRenderCacheKey`
 * (`three.webgpu.js:32563`) is
 *
 *     stageVertex.id + ',' + stageFragment.id + ',' + backend.getRenderCacheKey( renderObject )
 *
 * and `WebGPUBackend.getRenderCacheKey` (`:85825-85854`) joins twenty-nine
 * fields with commas: twenty-two of material blend, depth, stencil and side
 * state, then the four that belong to the RENDER TARGET — sample count, colour
 * space, colour format, depth-stencil format — then topology, the geometry's
 * attribute layout and the clipping context.
 *
 * # Why this counts from the FRONT and not from the end
 *
 * `RenderObject.getGeometryCacheKey()` (`:30286-30300`) builds its own string
 * by appending `name + ','` per attribute, so it CONTAINS commas and the last
 * fields cannot be addressed by counting backwards. Everything before it is a
 * boolean, a number or an enum, so counting forwards is exact.
 */

/** Where each field lands once the whole pipeline key is split on commas. */
const PIPELINE_KEY_VERTEX_STAGE_INDEX = 0;
const PIPELINE_KEY_FRAGMENT_STAGE_INDEX = 1;
/** `getRenderCacheKey` field 22 onwards, offset by the two stage ids in front. */
const PIPELINE_KEY_SAMPLE_COUNT_INDEX = 24;
const PIPELINE_KEY_DEPTH_STENCIL_FORMAT_INDEX = 27;

export type PipelineCacheBreakdown = {
  /** Entries in the cache — the same number `GraphicsResidency.pipelines` reports. */
  pipelines: number;
  /**
   * Distinct (vertex, fragment) stage pairs: how many SHADER PROGRAMS the scene
   * needs. This is the number that falls when a family has fewer distinct
   * materials, and the only one that does.
   */
  distinctPrograms: number;
  /**
   * Distinct render-target states: sample count, colour space, colour format
   * and depth-stencil format. This is the number that rises when a post chain
   * draws the scene into targets of its own, and no amount of material sharing
   * touches it.
   */
  distinctRenderTargetStates: number;
  /**
   * Distinct per-object states — everything else in the key: blending, depth,
   * stencil, side, topology, the geometry's attribute layout, clipping. Two
   * meshes sharing one material still need two pipelines if their geometry
   * carries different attributes.
   */
  distinctObjectStates: number;
  /**
   * How many distinct shader programs each render-target state needs, largest
   * first — which is to say **how many programs each PASS costs**.
   *
   * The totals above say a forest needs ~119 programs for 92 drawable objects,
   * and that is as far as they go: more programs than objects means some
   * objects are compiled for several passes AND that the post chain's own
   * fullscreen quads — which live inside `RenderPipeline` and are not in the
   * scene graph at all — are in the count too. Grouping by target state is what
   * separates them, because a pass is exactly a target state: its sample count,
   * colour space, colour format and depth-stencil format.
   *
   * A single dominant entry means one pass is the cost and the rest is noise.
   * An even spread means the count is the scene's and no pass can be blamed.
   */
  programsPerRenderTargetState: RenderTargetStateCost[];
};

/**
 * One pass, named by the four fields that identify it, and what it costs.
 *
 * The name is `sampleCount,colourSpace,colourFormat,depthStencilFormat` exactly
 * as `WebGPUBackend.getRenderCacheKey` writes it — a multisampled
 * `bgra8unorm` canvas and a single-sampled `rgba16float` post-chain target are
 * different passes and read as such.
 */
export type RenderTargetStateCost = {
  renderTargetState: string;
  programs: number;
};

export function readPipelineCacheBreakdown(renderer: unknown): PipelineCacheBreakdown | null {
  const candidate = renderer as RendererWithResidency | null | undefined;
  const cacheKeys = candidate?._pipelines?.caches?.keys;
  if (typeof cacheKeys !== "function") {
    // The classic renderer, or a three.js that renamed the field. Null rather
    // than zero: a caller must not read "no pipelines" from "not measured".
    return null;
  }

  const programs = new Set<string>();
  const renderTargetStates = new Set<string>();
  const objectStates = new Set<string>();
  const programsByRenderTargetState = new Map<string, Set<string>>();
  let pipelines = 0;

  for (const cacheKey of candidate!._pipelines!.caches!.keys!()) {
    pipelines += 1;
    const fields = String(cacheKey).split(",");
    const programKey = `${fields[PIPELINE_KEY_VERTEX_STAGE_INDEX]},${fields[PIPELINE_KEY_FRAGMENT_STAGE_INDEX]}`;
    const renderTargetStateKey = fields
      .slice(PIPELINE_KEY_SAMPLE_COUNT_INDEX, PIPELINE_KEY_DEPTH_STENCIL_FORMAT_INDEX + 1)
      .join(",");
    programs.add(programKey);
    renderTargetStates.add(renderTargetStateKey);
    const programsForState = programsByRenderTargetState.get(renderTargetStateKey) ?? new Set<string>();
    programsForState.add(programKey);
    programsByRenderTargetState.set(renderTargetStateKey, programsForState);
    // Everything after the two stage ids that is NOT the render-target group.
    objectStates.add(
      fields.slice(2, PIPELINE_KEY_SAMPLE_COUNT_INDEX).join(",") +
        "|" +
        fields.slice(PIPELINE_KEY_DEPTH_STENCIL_FORMAT_INDEX + 1).join(",")
    );
  }

  return {
    pipelines,
    distinctPrograms: programs.size,
    distinctRenderTargetStates: renderTargetStates.size,
    distinctObjectStates: objectStates.size,
    programsPerRenderTargetState: Array.from(programsByRenderTargetState.entries())
      .map(([renderTargetState, programsForState]) => ({
        renderTargetState,
        programs: programsForState.size
      }))
      .sort((left, right) => right.programs - left.programs)
  };
}


/**
 * HOW MANY DRAWABLE OBJECTS A SCENE ACTUALLY HOLDS, SPLIT BY KIND.
 *
 * This exists to be read NEXT TO `readPipelineCacheBreakdown`, because together
 * they answer a question neither can alone: a forest holds ~120 distinct shader
 * programs, and the reason is not that it has 120 materials.
 *
 * `RenderObject.getCacheKey()` (`three.webgpu.js:30440-30450`) ends with
 *
 * ```js
 * if ( object.isInstancedMesh || object.count > 1 ) {
 *   // TODO: https://github.com/mrdoob/three.js/pull/29066#issuecomment-2269400850
 *   cacheKey += object.uuid + ',';
 * }
 * ```
 *
 * and that key is what `Nodes.nodeBuilderCache` is keyed on. **So every
 * `InstancedMesh` gets a shader program of its own, unconditionally, even when
 * it shares its geometry AND its material with another one.** three's own TODO
 * marks it as over-conservative.
 *
 * The same function reduces most numeric material properties to on/off —
 * `valueKey = value !== 0 ? '1' : '0'`, with `side` the one exception because it
 * changes code generation. **A cloned material that differs only in its colour
 * or emissive intensity therefore shares a program already**, which is worth
 * knowing before anyone spends a week collapsing tints.
 */
export type SceneObjectCounts = {
  instancedMeshes: number;
  plainMeshes: number;
  skinnedMeshes: number;
  pointsAndLines: number;
  /** Objects carrying a material at all — the population that can need a program. */
  drawable: number;
};

type TraversableObject = {
  traverse?: (visit: (object: Record<string, unknown>) => void) => void;
};

export function readSceneObjectCounts(scene: unknown): SceneObjectCounts | null {
  const candidate = scene as TraversableObject | null | undefined;
  if (typeof candidate?.traverse !== "function") {
    return null;
  }
  const counts: SceneObjectCounts = {
    instancedMeshes: 0,
    plainMeshes: 0,
    skinnedMeshes: 0,
    pointsAndLines: 0,
    drawable: 0
  };
  candidate.traverse((object) => {
    if (!object.material) {
      return;
    }
    counts.drawable += 1;
    if (object.isInstancedMesh) {
      counts.instancedMeshes += 1;
    } else if (object.isSkinnedMesh) {
      counts.skinnedMeshes += 1;
    } else if (object.isPoints || object.isLine || object.isLineSegments) {
      counts.pointsAndLines += 1;
    } else if (object.isMesh) {
      counts.plainMeshes += 1;
    }
  });
  return counts;
}
