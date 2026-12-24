import { describe, expect, it, vi } from "vitest";
import {
  ARRIVAL_PIPELINE_COMPILATION_CEILING_MILLISECONDS,
  FIRST_DRAW_BUDGET_MILLISECONDS,
  arrivalPipelineCompilationOf,
  beginArrivalPipelineCompilation,
  hasArrivalPipelineCompilationSettled,
  isDrawnOnlyOnce
} from "./arrivalPipelineCompilation";

const EVERY_FRAME_RENDER_OBJECT = { context: { renderTarget: { texture: {} } } };
const CANVAS_RENDER_OBJECT = { context: { renderTarget: null } };
const PMREM_RENDER_OBJECT = { context: { renderTarget: { texture: { isPMREMTexture: true } } } };
const CUBE_RENDER_OBJECT = { context: { renderTarget: { isCubeRenderTarget: true, texture: {} } } };

/**
 * A backend that does what three's does with `promises`: null builds the
 * pipeline before returning, an array receives a promise the test resolves.
 */
function createBackendDouble() {
  const finishCompiling: (() => void)[] = [];
  const createRenderPipeline = vi.fn((_renderObject: unknown, promises: Promise<unknown>[] | null) => {
    promises?.push(new Promise<void>((resolve) => finishCompiling.push(resolve)));
  });
  return { backend: { isWebGPUBackend: true, createRenderPipeline }, createRenderPipeline, finishCompiling };
}

describe("beginArrivalPipelineCompilation", () => {
  it("makes a pipeline the frame would have blocked on asynchronous, and counts it", async () => {
    const { backend, createRenderPipeline, finishCompiling } = createBackendDouble();
    const compilation = beginArrivalPipelineCompilation({ backend })!;

    backend.createRenderPipeline(EVERY_FRAME_RENDER_OBJECT, null);
    backend.createRenderPipeline(CANVAS_RENDER_OBJECT, null);

    expect(createRenderPipeline.mock.calls.every(([, promises]) => Array.isArray(promises))).toBe(true);
    expect(compilation).toMatchObject({ incompleteDrawCount: 2, pendingCount: 2 });

    finishCompiling[0]();
    await Promise.resolve();
    expect(compilation).toMatchObject({ incompleteDrawCount: 2, pendingCount: 1 });
  });

  it("leaves a pass that is drawn only once blocking, because its skipped draw never comes back", () => {
    const { backend, createRenderPipeline } = createBackendDouble();
    const compilation = beginArrivalPipelineCompilation({ backend })!;

    backend.createRenderPipeline(PMREM_RENDER_OBJECT, null);
    backend.createRenderPipeline(CUBE_RENDER_OBJECT, null);

    expect(createRenderPipeline.mock.calls.map(([, promises]) => promises)).toEqual([null, null]);
    expect(compilation.incompleteDrawCount).toBe(0);
  });

  it("hands a caller's own promise array through untouched", () => {
    const { backend, createRenderPipeline } = createBackendDouble();
    const compilation = beginArrivalPipelineCompilation({ backend })!;
    const callerPromises: Promise<unknown>[] = [];

    backend.createRenderPipeline(EVERY_FRAME_RENDER_OBJECT, callerPromises);

    expect(createRenderPipeline.mock.calls[0][1]).toBe(callerPromises);
    expect(compilation.incompleteDrawCount).toBe(0);
  });

  it("returns creation to three when it ends, and ending twice is harmless", () => {
    const { backend, createRenderPipeline } = createBackendDouble();
    const renderer = { backend };
    const compilation = beginArrivalPipelineCompilation(renderer)!;
    expect(arrivalPipelineCompilationOf(renderer)).toBe(compilation);

    compilation.end();
    compilation.end();

    expect(arrivalPipelineCompilationOf(renderer)).toBeNull();
    expect(backend.createRenderPipeline).toBe(createRenderPipeline);
  });

  it("lets a new world take over from one that never ended, without a late end() undoing it", () => {
    const { backend, createRenderPipeline } = createBackendDouble();
    const renderer = { backend };
    const outgoing = beginArrivalPipelineCompilation(renderer)!;
    const incoming = beginArrivalPipelineCompilation(renderer)!;

    outgoing.end();
    expect(arrivalPipelineCompilationOf(renderer)).toBe(incoming);

    incoming.end();
    expect(backend.createRenderPipeline).toBe(createRenderPipeline);
  });

  it("does nothing on the WebGL2 backend or on the classic renderer", () => {
    const { backend, createRenderPipeline } = createBackendDouble();
    const webgl2Renderer = { backend: { ...backend, isWebGPUBackend: false } };

    expect(beginArrivalPipelineCompilation(webgl2Renderer)).toBeNull();
    expect(webgl2Renderer.backend.createRenderPipeline).toBe(createRenderPipeline);
    expect(beginArrivalPipelineCompilation({})).toBeNull();
    expect(arrivalPipelineCompilationOf({})).toBeNull();
  });
});

describe("the first-draw budget", () => {
  const MATERIAL = { id: 1 };
  const NEW_DRAW_MILLISECONDS = FIRST_DRAW_BUDGET_MILLISECONDS;

  /** A renderer whose every draw takes a whole budget, on a clock the test owns. */
  function createRendererDouble() {
    let clock = 0;
    const drawn: unknown[] = [];
    const handleObject = vi.fn((object: unknown) => {
      drawn.push(object);
      clock += NEW_DRAW_MILLISECONDS;
    });
    const renderer = {
      backend: createBackendDouble().backend,
      _renderObjectDirect: handleObject as (...drawArguments: unknown[]) => void,
      _currentRenderContext: { id: 1, renderTarget: null } as { id: number; renderTarget: unknown }
    };
    const compilation = beginArrivalPipelineCompilation(renderer, () => clock)!;
    const drawFrame = (objects: object[]) => {
      drawn.length = 0;
      compilation.beginFrame();
      for (const object of objects) renderer._renderObjectDirect(object, MATERIAL);
      return [...drawn];
    };
    return { renderer, compilation, drawFrame, handleObject };
  }

  it("puts off the first draws a frame has no time for, and repeats every draw already made", () => {
    const { compilation, drawFrame } = createRendererDouble();
    const [first, second, third] = [{}, {}, {}];

    expect(drawFrame([first, second, third])).toEqual([first]);
    expect(compilation.incompleteDrawCount).toBe(2);
    // The repeated draw alone spends the budget, and the frame still advances.
    expect(drawFrame([first, second, third])).toEqual([first, second]);
    expect(drawFrame([first, second, third])).toEqual([first, second, third]);
    const countWhenComplete = compilation.incompleteDrawCount;
    expect(drawFrame([first, second, third])).toEqual([first, second, third]);
    expect(compilation.incompleteDrawCount).toBe(countWhenComplete);
  });

  it("counts the same object in another pass as a first draw of its own", () => {
    const { renderer, drawFrame } = createRendererDouble();
    const object = {};
    drawFrame([object]);
    renderer._currentRenderContext = { id: 2, renderTarget: null };
    expect(drawFrame([{}, object])).toHaveLength(1);
  });

  it("never puts off a draw in a pass that is drawn only once", () => {
    const { renderer, drawFrame } = createRendererDouble();
    renderer._currentRenderContext = { id: 3, renderTarget: { isCubeRenderTarget: true } };
    expect(drawFrame([{}, {}, {}])).toHaveLength(3);
  });

  it("gives three its own handler back at the end", () => {
    const { renderer, compilation, handleObject } = createRendererDouble();
    compilation.end();
    expect(renderer._renderObjectDirect).toBe(handleObject);
  });
});

describe("prepareObjectsOutOfView", () => {
  it("lifts culling while arriving and restores only what it lifted", () => {
    const culled = { frustumCulled: true };
    const neverCulled = { frustumCulled: false };
    const scene = { traverse: (visit: (object: { frustumCulled: boolean }) => void) => [culled, neverCulled].forEach(visit) };
    const compilation = beginArrivalPipelineCompilation({ backend: createBackendDouble().backend })!;

    compilation.prepareObjectsOutOfView(scene);
    compilation.prepareObjectsOutOfView(scene);
    expect([culled.frustumCulled, neverCulled.frustumCulled]).toEqual([false, false]);

    compilation.end();
    expect([culled.frustumCulled, neverCulled.frustumCulled]).toEqual([true, false]);
  });
});

describe("isDrawnOnlyOnce", () => {
  it("does not mistake the canvas or an object with no context for a bake", () => {
    expect(isDrawnOnlyOnce(CANVAS_RENDER_OBJECT.context)).toBe(false);
    expect(isDrawnOnlyOnce(undefined)).toBe(false);
  });
});

describe("hasArrivalPipelineCompilationSettled", () => {
  const shortlyAfter = 1;

  it("is not settled before a frame has been drawn, although nothing is pending", () => {
    const compilation = { incompleteDrawCount: 0, pendingCount: 0 };
    expect(hasArrivalPipelineCompilationSettled(compilation, null, shortlyAfter)).toBe(false);
  });

  it("is not settled while the last frame asked for something new, or anything is compiling", () => {
    expect(
      hasArrivalPipelineCompilationSettled({ incompleteDrawCount: 5, pendingCount: 0 }, 3, shortlyAfter)
    ).toBe(false);
    expect(
      hasArrivalPipelineCompilationSettled({ incompleteDrawCount: 5, pendingCount: 1 }, 5, shortlyAfter)
    ).toBe(false);
  });

  it("is settled once a frame asked for nothing new and nothing is compiling", () => {
    expect(
      hasArrivalPipelineCompilationSettled({ incompleteDrawCount: 5, pendingCount: 0 }, 5, shortlyAfter)
    ).toBe(true);
    // A revisited world whose pipelines are all still cached asks for none.
    expect(
      hasArrivalPipelineCompilationSettled({ incompleteDrawCount: 0, pendingCount: 0 }, 0, shortlyAfter)
    ).toBe(true);
  });

  it("gives up waiting at the ceiling", () => {
    const compilation = { incompleteDrawCount: 5, pendingCount: 5 };
    const ceiling = ARRIVAL_PIPELINE_COMPILATION_CEILING_MILLISECONDS;
    expect(hasArrivalPipelineCompilationSettled(compilation, 5, ceiling - 1)).toBe(false);
    expect(hasArrivalPipelineCompilationSettled(compilation, 5, ceiling)).toBe(true);
  });
});
