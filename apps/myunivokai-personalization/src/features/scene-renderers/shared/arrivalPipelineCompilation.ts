/**
 * WHILE A SCENE IS ARRIVING, THE REAL FRAMES ASK FOR THEIR PIPELINES
 * ASYNCHRONOUSLY, AND THE SCENE IS NOT READY UNTIL THEY EXIST.
 *
 * # What froze
 *
 * A direct forest open left a 3.6 s hole in the frame stream with only 0.7 s of
 * main-thread work in it. A Chrome trace of the same open says where the rest
 * was: the page issued 116 `createRenderPipeline` calls in ONE frame, costing it
 * 37 ms, and then the GPU process's main thread spent about eight seconds (under
 * tracing) inside `DeviceBase::APICreateRenderPipeline` →
 * `ShaderModuleD3D12::Compile` → `CompileShaderDXC`. That thread also presents
 * every frame of the browser, so nothing moved: not the scene, not the loader.
 *
 * `createRenderPipelineAsync` compiles on the GPU process's worker pool instead,
 * several shaders at a time, and leaves that thread free to present.
 *
 * # Why this and not `compileAsync`
 *
 * `Renderer.compileAsync( scene, camera )` is three's own door to the same call,
 * and it walks the scene graph: it never reaches the post chain's fullscreen
 * passes, and in 0.185.1 the shadow map it triggers is drawn synchronously. See
 * `nodePipelineWarmUp.ts`. For the forest that leaves 62 of 121 programs behind.
 *
 * The real frame reaches all of them, by definition and with the right cache
 * keys. And `Renderer._renderObjectDirect` already copes with a pipeline that is
 * not there yet — `if ( this._pipelines.isReady( renderObject ) )` around the
 * draw (`three.webgpu.js:62906`). The only thing missing is that `render()`
 * passes `promises = null` to `Backend.createRenderPipeline( renderObject,
 * promises )`, and null is what both backends read as "block"
 * (`three.webgpu.js:82515`). So this supplies the array.
 *
 * # The first frame is spread over many
 *
 * With compilation off the presenting thread, what remained was the page's own
 * share: the first frame builds the node graph and the WGSL of every object in
 * one task, 891 ms on a direct forest open. So a frame that has spent
 * `FIRST_DRAW_BUDGET_MILLISECONDS` puts off the draws it has not made before,
 * and the next frame carries on. Draws already made are never put off.
 *
 * # What is out of view is prepared too
 *
 * A culled object asks for nothing, so its pipeline was built when the camera
 * first turned to it: seven of them, and a 261 ms frame in the middle of an
 * orbit. `prepareObjectsOutOfView` lifts the culling until the scene is ready.
 *
 * # What must stay synchronous
 *
 * A skipped draw is harmless in a pass that is drawn again next frame, and
 * permanent in one that is drawn once. Two kinds are: the PMREM built from the
 * environment map, and a cube target baked by a `CubeCamera`. Both would come
 * out black for the life of the scene, so both keep the blocking call. See
 * `isDrawnOnlyOnce`.
 *
 * # Only on the WebGPU backend
 *
 * The WebGL2 backend's asynchronous branch polls `COMPLETION_STATUS_KHR`, and
 * `UniverseCanvas` records that this project's ANGLE/D3D11 target blocks in that
 * query for as long as the plain path does. That backend keeps what it has.
 */

/**
 * How long a scene may wait for its pipelines before it is shown regardless.
 *
 * The same number as `NODE_PIPELINE_WARM_UP_CEILING_MILLISECONDS` and for the
 * same reason: past it, waiting is a blank screen rather than an optimisation.
 * Whatever is still compiling appears when it finishes.
 *
 * Counted from the first frame that could ask for a pipeline, NOT from the
 * mount: the models download in between, and on a slow connection a clock
 * started at the mount would run out before the compilation had begun.
 */
export const ARRIVAL_PIPELINE_COMPILATION_CEILING_MILLISECONDS = 10_000;

/**
 * How long one arriving frame may go on making first draws.
 *
 * Under half of a 60 Hz frame, because the check is made BEFORE a draw and one
 * object's node build is itself several milliseconds.
 */
export const FIRST_DRAW_BUDGET_MILLISECONDS = 8;

type RenderObjectLike = {
  context?: RenderContextLike | null;
};

type RenderContextLike = {
  id?: number;
  renderTarget?: {
    isCubeRenderTarget?: boolean;
    texture?: { isPMREMTexture?: boolean };
  } | null;
};

type CreateRenderPipeline = (renderObject: RenderObjectLike, promises: Promise<unknown>[] | null) => void;

type BackendWithPipelineCreation = {
  isWebGPUBackend?: boolean;
  createRenderPipeline?: CreateRenderPipeline;
};

/**
 * `Renderer._renderObjectDirect`: what every pass ends in, for every draw.
 *
 * Not `_handleObjectFunction`, the seam `compileAsync` swaps: `_renderScene`
 * assigns that one from this one at the start of every render
 * (`three.webgpu.js:60774`), so a replacement there would never be called.
 */
type HandleObject = (
  object: object,
  material: { id?: number },
  scene: unknown,
  camera: unknown,
  lightsNode: unknown,
  group: unknown,
  clippingContext: unknown,
  passId?: string
) => void;

type RendererWithObjectHandler = {
  _renderObjectDirect?: HandleObject;
  _currentRenderContext?: RenderContextLike | null;
};

type CullableObject = { frustumCulled: boolean };
type TraversableScene = { traverse: (visit: (object: CullableObject) => void) => void };

export type ArrivalPipelineCompilation = {
  /**
   * Grows whenever a frame turns out incomplete: once per pipeline asked for,
   * once per draw put off. Two equal readings mean the frame between them was
   * missing nothing it had to ask for.
   */
  incompleteDrawCount: number;
  /** How many pipelines the browser is still compiling. */
  pendingCount: number;
  /** Opens a frame's budget. Called before the frame is drawn. */
  beginFrame: () => void;
  /** Lifts frustum culling, until `end()`, from everything in the scene now. */
  prepareObjectsOutOfView: (scene: TraversableScene) => void;
  /** Returns pipeline creation to three's own behaviour. Safe to call twice. */
  end: () => void;
};

const activeCompilations = new WeakMap<object, ArrivalPipelineCompilation>();

function backendOf(renderer: unknown): BackendWithPipelineCreation | null {
  return (renderer as { backend?: BackendWithPipelineCreation } | null | undefined)?.backend ?? null;
}

/** Whether this pass is drawn once, so that a draw it skips never comes back. */
export function isDrawnOnlyOnce(renderContext: RenderContextLike | null | undefined): boolean {
  const renderTarget = renderContext?.renderTarget;
  return renderTarget?.isCubeRenderTarget === true || renderTarget?.texture?.isPMREMTexture === true;
}

/** The arrival in progress on this renderer, or null when there is none. */
export function arrivalPipelineCompilationOf(renderer: unknown): ArrivalPipelineCompilation | null {
  const backend = backendOf(renderer);
  return backend ? (activeCompilations.get(backend) ?? null) : null;
}

/**
 * Makes this renderer create its pipelines asynchronously until `end()`.
 *
 * Returns null, and changes nothing, for a renderer with no WebGPU backend.
 */
export function beginArrivalPipelineCompilation(
  renderer: unknown,
  now: () => number = () => performance.now()
): ArrivalPipelineCompilation | null {
  const backend = backendOf(renderer);
  if (!backend || backend.isWebGPUBackend !== true || typeof backend.createRenderPipeline !== "function") {
    return null;
  }
  // The outgoing world normally ended its own. One left active would be wrapped
  // here and restored in the wrong order later.
  activeCompilations.get(backend)?.end();

  const createRenderPipeline = backend.createRenderPipeline;
  const rendererWithObjectHandler = renderer as RendererWithObjectHandler;
  const handleObject = rendererWithObjectHandler._renderObjectDirect;
  const drawsAlreadyMade = new WeakMap<object, Set<string>>();
  const objectsPreparedOutOfView = new Set<CullableObject>();
  let frameStartedAtMilliseconds = now();
  let hasFrameMadeAFirstDraw = false;

  const compilation: ArrivalPipelineCompilation = {
    incompleteDrawCount: 0,
    pendingCount: 0,
    beginFrame: () => {
      frameStartedAtMilliseconds = now();
      hasFrameMadeAFirstDraw = false;
    },
    prepareObjectsOutOfView: (scene) => {
      scene.traverse((object) => {
        if (object.frustumCulled) {
          object.frustumCulled = false;
          objectsPreparedOutOfView.add(object);
        }
      });
    },
    end: () => {
      if (activeCompilations.get(backend) !== compilation) {
        return;
      }
      activeCompilations.delete(backend);
      backend.createRenderPipeline = createRenderPipeline;
      if (handleObject) {
        rendererWithObjectHandler._renderObjectDirect = handleObject;
      }
      for (const object of objectsPreparedOutOfView) {
        object.frustumCulled = true;
      }
      objectsPreparedOutOfView.clear();
    }
  };

  if (handleObject) {
    rendererWithObjectHandler._renderObjectDirect = function handleObjectWhileArriving(...drawArguments) {
      const [object, material, , , , , , passId] = drawArguments;
      const renderContext = rendererWithObjectHandler._currentRenderContext;
      const drawKey = `${renderContext?.id}:${material.id}:${passId ?? ""}`;
      const drawKeysOfObject = drawsAlreadyMade.get(object) ?? new Set<string>();
      if (!drawKeysOfObject.has(drawKey) && !isDrawnOnlyOnce(renderContext)) {
        // At least one per frame, or a frame whose repeated draws alone outlast
        // the budget would never get any further.
        const isBudgetSpent = now() - frameStartedAtMilliseconds >= FIRST_DRAW_BUDGET_MILLISECONDS;
        if (isBudgetSpent && hasFrameMadeAFirstDraw) {
          compilation.incompleteDrawCount += 1;
          return;
        }
        hasFrameMadeAFirstDraw = true;
        drawKeysOfObject.add(drawKey);
        drawsAlreadyMade.set(object, drawKeysOfObject);
      }
      handleObject.apply(rendererWithObjectHandler, drawArguments);
    };
  }

  backend.createRenderPipeline = function createRenderPipelineWhileArriving(renderObject, promises) {
    // A caller that brought its own array is already asynchronous, and waits.
    if (promises !== null || isDrawnOnlyOnce(renderObject.context)) {
      createRenderPipeline.call(backend, renderObject, promises);
      return;
    }
    const compilationPromises: Promise<unknown>[] = [];
    createRenderPipeline.call(backend, renderObject, compilationPromises);
    for (const compilationPromise of compilationPromises) {
      compilation.incompleteDrawCount += 1;
      compilation.pendingCount += 1;
      const settle = () => {
        compilation.pendingCount -= 1;
      };
      compilationPromise.then(settle, settle);
    }
  };
  activeCompilations.set(backend, compilation);
  return compilation;
}

/**
 * Whether the frame about to be drawn has everything it needs.
 *
 * Asked once per frame, BEFORE the draw, with what the count was the last time
 * it was asked. "Nothing pending" is not enough on its own: it is also true
 * before the first frame has asked for anything. So the frame drawn between the
 * two questions must have been missing nothing.
 */
export function hasArrivalPipelineCompilationSettled(
  compilation: Pick<ArrivalPipelineCompilation, "incompleteDrawCount" | "pendingCount">,
  incompleteDrawCountAtPreviousFrame: number | null,
  waitedMilliseconds: number
): boolean {
  if (waitedMilliseconds >= ARRIVAL_PIPELINE_COMPILATION_CEILING_MILLISECONDS) {
    return true;
  }
  return compilation.pendingCount === 0 && incompleteDrawCountAtPreviousFrame === compilation.incompleteDrawCount;
}
