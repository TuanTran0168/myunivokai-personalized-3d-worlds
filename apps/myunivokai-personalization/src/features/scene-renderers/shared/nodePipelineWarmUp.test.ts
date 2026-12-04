import { describe, expect, it } from "vitest";
import {
  compileWithoutAdvancingTheNodeClock,
  nodeFrameOf,
  NODE_PIPELINE_WARM_UP_CEILING_MILLISECONDS,
  NODE_PIPELINE_WARM_UP_COMPILED,
  NODE_PIPELINE_WARM_UP_FAILED,
  NODE_PIPELINE_WARM_UP_TIMED_OUT,
  forgetNodePipelineWarmUp,
  lastNodePipelineWarmUp,
  recordNodePipelineWarmUp,
  rendererCompilesPipelinesAsynchronously,
  warmUpNodePipelines,
} from "./nodePipelineWarmUp";

/**
 * The ceiling used by the tests that need one to be reached. Two milliseconds,
 * because these assert WHICH side of the race won, not how long it took.
 */
const NEGLIGIBLE_CEILING_MILLISECONDS = 2;

/** Long enough that a resolved compile always wins the race on any machine. */
const UNREACHABLE_CEILING_MILLISECONDS = 60_000;

describe("rendererCompilesPipelinesAsynchronously", () => {
  it("is false for the classic renderer even though it has a compileAsync of its own", () => {
    // THE CASE THIS FUNCTION EXISTS FOR. `WebGLRenderer` has a `compileAsync`
    // method, and it is a different implementation that was measured to do
    // nothing on this project's driver. Selecting on the method alone would put
    // every visitor through it while the rollout flag is off.
    expect(rendererCompilesPipelinesAsynchronously({ isWebGLRenderer: true, compileAsync: async () => {} })).toBe(
      false
    );
  });

  it("is true for a node renderer on either backend", () => {
    const onWebGPU = { backend: { isWebGPUBackend: true }, compileAsync: async () => {} };
    const onWebGL2 = { backend: { isWebGLBackend: true }, compileAsync: async () => {} };
    expect(rendererCompilesPipelinesAsynchronously(onWebGPU)).toBe(true);
    // The fallback is the whole reason this is worth doing — §26 Phase 11
    // measured it at 15.3 s of blocked main thread on the forest, four times
    // the classic renderer, and it is what roughly a fifth of visitors get.
    expect(rendererCompilesPipelinesAsynchronously(onWebGL2)).toBe(true);
  });

  it("is false for a node renderer whose build has no compileAsync", () => {
    expect(rendererCompilesPipelinesAsynchronously({ backend: { isWebGPUBackend: true } })).toBe(false);
  });

  it("is false rather than throwing for nothing at all", () => {
    expect(rendererCompilesPipelinesAsynchronously(null)).toBe(false);
    expect(rendererCompilesPipelinesAsynchronously(undefined)).toBe(false);
  });
});

describe("warmUpNodePipelines", () => {
  it("reports compiled when the compile resolves first", async () => {
    const report = await warmUpNodePipelines(async () => undefined, UNREACHABLE_CEILING_MILLISECONDS);
    expect(report.outcome).toBe(NODE_PIPELINE_WARM_UP_COMPILED);
    expect(report.milliseconds).toBeGreaterThanOrEqual(0);
  });

  it("reports timed-out and RESOLVES when the compile never does", async () => {
    // The property the whole change hangs on: `UniverseCanvas` holds its frames
    // until this settles, so a warm-up that could hang would be a canvas that
    // never draws. A pending promise stands in for a driver that never returns.
    const report = await warmUpNodePipelines(() => new Promise<void>(() => {}), NEGLIGIBLE_CEILING_MILLISECONDS);
    expect(report.outcome).toBe(NODE_PIPELINE_WARM_UP_TIMED_OUT);
  });

  it("reports failed rather than rejecting when the compile throws", async () => {
    const report = await warmUpNodePipelines(async () => {
      throw new Error("pipeline creation failed");
    }, UNREACHABLE_CEILING_MILLISECONDS);
    expect(report.outcome).toBe(NODE_PIPELINE_WARM_UP_FAILED);
  });

  it("reports failed when the compile throws synchronously", async () => {
    // `compileAsync` is called through a `.call`, and a renderer in a bad state
    // can throw before it ever returns a promise. An unhandled throw here would
    // leave the frames held forever.
    const report = await warmUpNodePipelines(() => {
      throw new Error("no device");
    }, UNREACHABLE_CEILING_MILLISECONDS);
    expect(report.outcome).toBe(NODE_PIPELINE_WARM_UP_FAILED);
  });

  it("defaults its ceiling to the measured one rather than to an arbitrary number", () => {
    // Ten seconds against §26 Phase 11's worst measured case of 15.3 s blocked:
    // deliberately shorter than the stall it replaces, so the ceiling is a
    // recovery rather than a second way to wait.
    expect(NODE_PIPELINE_WARM_UP_CEILING_MILLISECONDS).toBe(10_000);
  });
});

describe("the last warm-up record", () => {
  it("starts empty, holds what was recorded, and can be forgotten", () => {
    forgetNodePipelineWarmUp();
    expect(lastNodePipelineWarmUp()).toBeNull();
    recordNodePipelineWarmUp({ outcome: NODE_PIPELINE_WARM_UP_COMPILED, milliseconds: 42 });
    expect(lastNodePipelineWarmUp()).toEqual({ outcome: NODE_PIPELINE_WARM_UP_COMPILED, milliseconds: 42 });
    forgetNodePipelineWarmUp();
    expect(lastNodePipelineWarmUp()).toBeNull();
  });
});

describe("the node clock across a warm-up", () => {
  function nodeRendererWithClock(time: number) {
    return {
      isWebGPURenderer: true,
      compileAsync: async () => undefined,
      _nodes: { nodeFrame: { frameId: 7, renderId: 3, time, deltaTime: 0.016, lastTime: 1000 } }
    };
  }

  it("puts every clock field back where it found it", async () => {
    const renderer = nodeRendererWithClock(42);
    const nodeFrame = renderer._nodes.nodeFrame;

    await compileWithoutAdvancingTheNodeClock(
      renderer,
      async () => {
        // What `Renderer.compileAsync` does to the clock on the way through.
        nodeFrame.frameId += 1;
        nodeFrame.deltaTime = 9.5;
        nodeFrame.lastTime = 99_000;
        nodeFrame.time += 9.5;
      },
      () => 5_000
    );

    expect(nodeFrame.frameId).toBe(7);
    expect(nodeFrame.renderId).toBe(3);
    expect(nodeFrame.time).toBe(42);
    expect(nodeFrame.deltaTime).toBe(0.016);
  });

  it("starts the next frame's delta from now, not from before the warm-up", async () => {
    const renderer = nodeRendererWithClock(42);
    const nodeFrame = renderer._nodes.nodeFrame;

    await compileWithoutAdvancingTheNodeClock(renderer, async () => undefined, () => 5_000);

    // Restoring the OLD `lastTime` would charge the whole warm-up to the first
    // real frame — the same displacement, one frame later.
    expect(nodeFrame.lastTime).toBe(5_000);
  });

  it("restores the clock even when the compile rejects", async () => {
    const renderer = nodeRendererWithClock(42);
    const nodeFrame = renderer._nodes.nodeFrame;

    await expect(
      compileWithoutAdvancingTheNodeClock(
        renderer,
        async () => {
          nodeFrame.time = 999;
          throw new Error("pipeline creation failed");
        },
        () => 5_000
      )
    ).rejects.toThrow("pipeline creation failed");

    expect(nodeFrame.time).toBe(42);
  });

  it("compiles a renderer with no node frame without ceremony", async () => {
    const classicRenderer = { compileAsync: async () => "compiled" };
    await expect(
      compileWithoutAdvancingTheNodeClock(classicRenderer, async () => "compiled")
    ).resolves.toBe("compiled");
    expect(nodeFrameOf(classicRenderer)).toBeNull();
  });
});
