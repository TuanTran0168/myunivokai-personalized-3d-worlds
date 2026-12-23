import { isNodeRenderer } from "./nodeMaterials";

/**
 * THE ONE LINE THAT DECIDES WHETHER EITHER NODE BACKEND COMPILES ITS PIPELINES
 * ASYNCHRONOUSLY, AND THE APP WAS NOT CALLING IT.
 *
 * §26 Phase 13. Phase 11 measured the first mount on three renderers and found
 * one number going the wrong way — main-thread time BLOCKED during a first
 * mount, in milliseconds:
 *
 *     fixture              WebGLRenderer   node/WebGL2   node/WebGPU
 *     universe                   2410          2547          1046
 *     forest                     3596         14660           890
 *     ocean, underwater          1069          4947           734
 *     ocean, above water          203           257           144
 *
 * §24.3 predicted the shape of that column — "pipeline creation could be WORSE
 * for a scene with many distinct materials" — and §17 names it as the one
 * finding that could still force Architecture B, because the WebGL2 backend is
 * what roughly a fifth of visitors get. What neither section knew is that the
 * measurement was taken on three.js's SYNCHRONOUS pipeline path, on both
 * backends, and that taking the other one is a single call.
 *
 * # Read from three's own source rather than from its documentation
 *
 * `Renderer.compileAsync()` (`three.webgpu.js:60065`) assigns
 * `this._compilationPromises = compilationPromises` and swaps
 * `_handleObjectFunction` for `_createObjectPipeline`. That array is the only
 * thing either backend tests:
 *
 *   WebGPU  `:82515` `if ( promises === null )` → `device.createRenderPipeline`,
 *           which blocks. The `else` at `:82535` → `createRenderPipelineAsync`.
 *   WebGL2  `:72602` `if ( promises !== null && this.parallel )` → poll
 *           `COMPLETION_STATUS_KHR` from `requestAnimationFrame` until the link
 *           finishes. Otherwise `_completeCompile` runs inline, and reading a
 *           link status inline is what stalls the thread.
 *
 * `this.parallel` is `extensions.get( 'KHR_parallel_shader_compile' )`
 * (`:71353`). So on the node path the extension is present, three supports it,
 * and **it is unreachable except through `compileAsync`** — `render()` leaves
 * `_compilationPromises` null, which is the sole reason the WebGL2 column above
 * is four times the classic renderer's.
 *
 * # This is not the `compileAsync` that was tried before and did nothing
 *
 * `agent-system/agents/frontend-agent.md` records that "`compileAsync` was
 * tried and does nothing on this project's driver". That was
 * `WebGLRenderer.compileAsync` (`three.module.js:17472`), a different class with
 * a different implementation, and the note stands for the classic path — which
 * is every visitor while the rollout flag is off. Nothing here changes that
 * path: `rendererCompilesPipelinesAsynchronously` returns false for a renderer
 * with no `backend`, which is exactly how `nodeMaterials.ts` identifies the
 * classic renderer.
 *
 * # What it buys, and what it does not
 *
 * It moves work OFF the main thread. It does not remove the work: the same
 * pipelines are built, and wall-clock to the first frame can be the same or
 * slightly longer. That distinction is the whole point of the unit Phase 11
 * chose — a visitor feels a frozen tab, not a slow one — and it is why the
 * canvas holds its frames until this resolves rather than racing it. A frame
 * drawn mid-warm-up would create its own pipelines through `render()`, with
 * `_compilationPromises` back to null, and pay the synchronous cost after all.
 *
 * # HOW MUCH OF THE SCENE IT ACTUALLY COVERS — measured 2026-09-20, and it is
 * # less than half
 *
 * `arrival-still-cost.spec.ts` reads `_pipelines.caches.size` after the warm-up
 * has settled and again after sixty pinned frames. Production build, RTX 4060
 * Laptop, node renderer on WebGPU:
 *
 *     universe   24 pipelines after the warm-up, 57 after sixty frames
 *     ocean      35 pipelines after the warm-up, 117 after sixty frames
 *
 * **So two thirds of the pipelines are built synchronously on the first frames
 * no matter what this file does**, and the reason is structural rather than
 * fixable from here: `compileAsync( scene, camera )` walks the SCENE GRAPH. The
 * post chain's own passes are fullscreen quads inside three's `RenderPipeline`,
 * not objects in the scene, and nothing reaches them. The universe allocates
 * **14 render targets** the first time its chain draws in full and the forest
 * **18** — one pass each, each with at least one pipeline of its own.
 *
 * ## The fix that was tried for this, and measured to do nothing
 *
 * It looked like a render-context problem. A family with a post chain never
 * draws its scene into the canvas target — `PassNode` renders it into its own
 * (`three.webgpu.js:40955-40980`) — while `compileAsync` compiles against
 * `this._renderTarget || this._outputRenderTarget` (`:60091`), and the target's
 * sample count, colour space and formats are all in the pipeline cache key
 * (`:85825-85854`). So the warm-up looked like it was filling a cache the
 * frames would never read.
 *
 * **It was not.** Compiling against a `RenderTarget` built from exactly what
 * `PassNode.setup()` reads — `renderer.getOutputBufferType()`, the renderer's
 * `samples`, a depth buffer, no stencil — left every count identical to the
 * digit: 24, 21 and 35 before and after, on three families and both backends.
 * The change was reverted rather than shipped, because it allocated a render
 * target and carried a prop through the canvas to buy nothing.
 *
 * ## And there is no asynchronous route to the chain's own passes
 *
 * `RenderPipeline.renderAsync()` looks like one and is not:
 * `await this.renderer.init(); this.render();` (`three.webgpu.js:87179-87187`),
 * deprecated since r181, with `render()` synchronous. Those pipelines are built
 * on the first frame that draws them, and three 0.185.1 offers no way to build
 * them earlier.
 *
 * **It does offer a way not to BLOCK on them**, found 2026-12-23: a frame skips
 * whatever has no pipeline yet, so the arriving frames can create theirs
 * asynchronously and reach every pass. That is `arrivalPipelineCompilation.ts`,
 * and on the WebGPU backend it runs instead of this file. This one is left with
 * the WebGL2 backend and the parity harness.
 */

/**
 * How long the canvas will hold its first frame waiting for the warm-up.
 *
 * Ten seconds, against a measured worst case of 14.7 s of BLOCKED time on the
 * slowest fixture — deliberately shorter than the thing it is replacing,
 * because a warm-up that has not finished by then has stopped being an
 * optimisation and become a blank screen. On the timeout the frames start
 * anyway and the pipelines are built the old way, one at a time, as each object
 * is first drawn. The visitor gets the behaviour they had before this file
 * existed rather than a canvas that never arrives.
 */
export const NODE_PIPELINE_WARM_UP_CEILING_MILLISECONDS = 10_000;

/** `compileAsync` resolved: every pipeline in the first frame is already built. */
export const NODE_PIPELINE_WARM_UP_COMPILED = "compiled";
/** The ceiling was reached first. Frames start; three builds them as it goes. */
export const NODE_PIPELINE_WARM_UP_TIMED_OUT = "timed-out";
/** `compileAsync` rejected. Same recovery as the timeout, and worth counting separately. */
export const NODE_PIPELINE_WARM_UP_FAILED = "failed";
/** Not a node renderer, so there is no asynchronous pipeline path to take. */
export const NODE_PIPELINE_WARM_UP_SKIPPED = "skipped";

export type NodePipelineWarmUpOutcome =
  | typeof NODE_PIPELINE_WARM_UP_COMPILED
  | typeof NODE_PIPELINE_WARM_UP_TIMED_OUT
  | typeof NODE_PIPELINE_WARM_UP_FAILED
  | typeof NODE_PIPELINE_WARM_UP_SKIPPED;

export type NodePipelineWarmUpReport = {
  outcome: NodePipelineWarmUpOutcome;
  /** Wall-clock spent in the warm-up, rounded. Zero when it was skipped. */
  milliseconds: number;
};

/** The shape `compileAsync` is called through, so nothing here imports `three/webgpu`. */
type RendererWithAsynchronousCompile = {
  compileAsync?: (scene: unknown, camera: unknown) => Promise<unknown>;
};

/**
 * Whether this renderer has an asynchronous pipeline path worth taking.
 *
 * Two questions, and both are asked of the INSTANCE rather than of the flag
 * that built it — the distinction `nodeMaterials.ts` and
 * `ParityHarnessBridge.describeBackend` both make, for the reason Phase 0
 * recorded: a `WebGPURenderer` whose `init()` rejects becomes a WebGL2 renderer
 * silently, and code that trusted the request would be wrong for exactly the
 * population §19.5 exists to count. Here both answers lead to the same place —
 * `WebGPURenderer` has `compileAsync` on either backend — but asking the
 * instance is what keeps that true when it stops being true.
 *
 * `WebGLRenderer` also has a `compileAsync`, and this returns false for it on
 * purpose. See the header: that one is a different implementation on a class
 * with no `backend`, and it was measured to do nothing on this driver.
 */
export function rendererCompilesPipelinesAsynchronously(renderer: unknown): boolean {
  return isNodeRenderer(renderer) && typeof (renderer as RendererWithAsynchronousCompile).compileAsync === "function";
}

/**
 * Runs a pipeline warm-up under a ceiling and reports how it ended.
 *
 * Takes the compile as a function rather than a renderer so the policy — the
 * ceiling, the three endings, the rounding — can be tested without a GPU. The
 * losing side of the race is not cancelled, because there is nothing to cancel:
 * `compileAsync` has no abort, and the pipelines it is building are the ones the
 * renderer is about to want either way. The timer IS cleared, so a resolved
 * warm-up does not keep a ten-second handle alive on a page that has moved on.
 */
export async function warmUpNodePipelines(
  compilePipelines: () => Promise<unknown>,
  ceilingMilliseconds: number = NODE_PIPELINE_WARM_UP_CEILING_MILLISECONDS
): Promise<NodePipelineWarmUpReport> {
  const startedAt = performance.now();
  let ceilingTimer: ReturnType<typeof setTimeout> | undefined;
  const ceilingReached = new Promise<NodePipelineWarmUpOutcome>((resolve) => {
    ceilingTimer = setTimeout(() => resolve(NODE_PIPELINE_WARM_UP_TIMED_OUT), ceilingMilliseconds);
  });
  let outcome: NodePipelineWarmUpOutcome;
  try {
    outcome = await Promise.race([
      compilePipelines().then(() => NODE_PIPELINE_WARM_UP_COMPILED as NodePipelineWarmUpOutcome),
      ceilingReached
    ]);
  } catch {
    // A rejected compile is not a reason to withhold the scene. Three has
    // already logged whatever it could not build, and the render path will try
    // again object by object.
    outcome = NODE_PIPELINE_WARM_UP_FAILED;
  } finally {
    clearTimeout(ceilingTimer);
  }
  return { outcome, milliseconds: Math.round(performance.now() - startedAt) };
}


/**
 * THE NODE CLOCK, AND WHY THE WARM-UP HAS TO PUT IT BACK.
 *
 * **This is the whole reason the warm-up was reverted on 2026-09-18 and the one
 * thing that is different about it now.** `Renderer.compileAsync` preserves its
 * render tree carefully — `renderId`, the render context, the object function,
 * the compilation promises, all restored (`three.webgpu.js:60206-60213`). It
 * does not preserve the clock. Between saving and restoring it calls
 * `nodeFrame.update()`, and that method is
 *
 * ```js
 * this.frameId ++;
 * this.deltaTime = ( performance.now() - this.lastTime ) / 1000;
 * this.lastTime = performance.now();
 * this.time += this.deltaTime;
 * ```
 *
 * so a warm-up permanently advances `time` by however long the app had been
 * running, and charges the NEXT frame with however long the warm-up took.
 *
 * The node post chain's film grain is `screenUV.mul( float( 1 ).add( time ) )`.
 * Move `time` and every grain sample lands somewhere else — which is exactly
 * the signature the parity ratchet caught: the universe's two node backends
 * read 0.88 of 255 against a recorded 0.45, on a worst block of 52 from a
 * 6%-opacity soft-light grain. The classic leg has no `nodeFrame` and did not
 * move.
 *
 * That explanation was NAMED AND NOT PROVEN when the warm-up was removed, and
 * the author was right not to loosen the ratchet on it. This function is the
 * test: restore the clock and the grain sees the time it would have seen, so
 * either the recorded numbers come back exactly — and the explanation was
 * right — or they do not, and the warm-up goes back out with one fewer
 * hypothesis alive. There is no third outcome, which is what makes it worth
 * running.
 *
 * `lastTime` is set to NOW rather than to its old value, and the difference
 * matters: restoring the old one would charge the whole warm-up to the first
 * real frame's `deltaTime`, which is the same displacement arriving one frame
 * later. The node clock should read as though the warm-up took no time at all,
 * because from the scene's point of view it did not happen.
 */
type MutableNodeFrame = {
  frameId: number;
  renderId: number;
  time: number;
  deltaTime: number;
  lastTime?: number;
};

type RendererWithNodeFrame = {
  _nodes?: { nodeFrame?: MutableNodeFrame };
};

/** The node frame this renderer drives its time-dependent nodes from, if it has one. */
export function nodeFrameOf(renderer: unknown): MutableNodeFrame | null {
  return (renderer as RendererWithNodeFrame | null | undefined)?._nodes?.nodeFrame ?? null;
}

/**
 * Runs `compile` and leaves the node clock exactly where it found it.
 *
 * A renderer with no node frame — the classic one — is compiled without
 * ceremony, because there is no clock to disturb.
 */
export async function compileWithoutAdvancingTheNodeClock(
  renderer: unknown,
  compile: () => Promise<unknown>,
  now: () => number = () => performance.now()
): Promise<unknown> {
  const nodeFrame = nodeFrameOf(renderer);
  if (!nodeFrame) {
    return compile();
  }
  const frameIdBefore = nodeFrame.frameId;
  const renderIdBefore = nodeFrame.renderId;
  const timeBefore = nodeFrame.time;
  const deltaTimeBefore = nodeFrame.deltaTime;
  try {
    return await compile();
  } finally {
    nodeFrame.frameId = frameIdBefore;
    nodeFrame.renderId = renderIdBefore;
    nodeFrame.time = timeBefore;
    nodeFrame.deltaTime = deltaTimeBefore;
    nodeFrame.lastTime = now();
  }
}

/**
 * The last warm-up this page ran, for the parity harness to read.
 *
 * Module-level rather than a `window` global, so nothing about this reaches a
 * production page that is not already importing the renderer it describes.
 * `ParityHarnessBridge` is the only reader, and it only exists in a build that
 * set `NEXT_PUBLIC_PARITY_HARNESS`.
 *
 * One canvas draws at a time, but two exist briefly during a remount, so a
 * dying canvas's warm-up can land after the new one has started. The value is a
 * diagnostic rather than a control — nothing branches on it — and
 * `first-mount-cost.spec.ts` reads it only after waiting for the second harness
 * registration, which is the same ordering that spec already relies on.
 */
let lastWarmUpReport: NodePipelineWarmUpReport | null = null;

export function recordNodePipelineWarmUp(report: NodePipelineWarmUpReport): void {
  lastWarmUpReport = report;
}

export function lastNodePipelineWarmUp(): NodePipelineWarmUpReport | null {
  return lastWarmUpReport;
}

/** Drops the record. **Tests and a fresh canvas only.** */
export function forgetNodePipelineWarmUp(): void {
  lastWarmUpReport = null;
}
