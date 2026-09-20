/**
 * WHO OWNS A `WebGPURenderer`, BECAUSE REACT THREE FIBER DOES NOT.
 *
 * Fiber's teardown is `unmountComponentAtNode`, and the whole of what it does
 * to the renderer is three optional calls
 * (`@react-three/fiber@9.7.0`, `events-156d8d12.esm.js:15983`):
 *
 * ```js
 * state.gl?.renderLists?.dispose?.()
 * state.gl?.forceContextLoss?.()
 * if (state.gl?.xr) state.xr.disconnect()
 * ```
 *
 * **`WebGPURenderer` has none of those three properties.** `renderLists` is a
 * `WebGLRenderer` field, `forceContextLoss` reaches for
 * `WEBGL_lose_context`, and there is no `xr` until XR is started. So every one
 * of them is a no-op, `renderer.dispose()` is never called by anybody, and
 * `device.destroy()` — which `WebGPUBackend.dispose()` does call, at
 * `three.webgpu.js:86617` — never happens.
 *
 * On the classic renderer the same code path works, which is why this was
 * invisible until `every-visitor`: `forceContextLoss()` exists there and
 * releases the context.
 *
 * # What it costs, measured rather than inferred
 *
 * Driving the create form the way the owner reported — open it, switch to
 * forest, edit two fields, switch to ocean, back to universe, edit another —
 * while counting `GPUAdapter.requestDevice()` against `GPUDevice.destroy()`.
 * Against a PRODUCTION build, which is the number that matters:
 *
 * ```txt
 * devices requested  11
 * devices destroyed   0
 * ```
 *
 * Each of those carries a pipeline cache, a bind-group cache, every uploaded
 * texture and the swapchain. WHEN THIS WAS WRITTEN the app remounted its canvas
 * for every world AND every form edit, so the count climbed for as long as
 * somebody kept typing. That is the freeze this file was written for.
 *
 * It no longer remounts for either (see the note on `sceneInstanceKey` in
 * `UniverseCanvas`), which makes the count small rather than the leak harmless:
 * a device-loss recovery still rebuilds the host, and a renderer nobody
 * disposes is a renderer nobody disposes whether it happens once or eleven
 * times.
 *
 * # The second thing this file is for: ONE renderer per canvas
 *
 * Fiber's `<Canvas>` calls `root.configure({...})` from a layout effect **with
 * no dependency array**, so it runs after every render. `configure()` is
 * `async`, and it decides whether to build a renderer with `if (!state.gl)` —
 * reading a state snapshot captured BEFORE its `await`. So any re-render while
 * the renderer is still being built races a second `configure()` past that
 * check, and **two `WebGPURenderer`s are built on one canvas element**.
 *
 * **This is not a development-only fault, and the first draft of this comment
 * said it was.** StrictMode's double-mount makes it certain, which is how it
 * was found; but this app's canvas re-renders freely while an asynchronous
 * renderer build is in flight — a dynamic `three/webgpu` import, an adapter
 * request and `init()` — and a production build reproduced it on the first try.
 *
 * The two renderers then fight over the canvas. `context.configure()` is called
 * twice, and only the one whose `state.setSize` happened to move fiber's store
 * gets sized — the other keeps the `CanvasTarget` defaults of 300x150 it read
 * off a fresh `<canvas>`. Every frame after that is submitted with a depth
 * attachment at 300x150 against a colour attachment at the real drawing-buffer
 * size, and the driver rejects the whole command buffer:
 *
 * ```txt
 * GPUValidationError: The depth stencil attachment [TextureView of Texture
 * "depthBuffer"] size (width: 300, height: 150) does not match the size of the
 * other attachments' base plane (width: 3200, height: 1662).
 * ```
 *
 * `e2e/renderer-lifetime.spec.ts` counted **1124 of those against a production
 * build** in one six-step pass over the create form — 554 depth mismatches, 562
 * invalid command buffers that follow from them, 9 mismatched resolve targets —
 * one per frame until Chrome stops printing them.
 *
 * Memoising the build per canvas element is what stops it: the second
 * `configure()` gets the first one's promise, there is one renderer, and it is
 * sized exactly once.
 *
 * This is keyed on the CANVAS ELEMENT and not on the component, because that is
 * what the two configures share and what a real remount changes — a new
 * `graphicsHostKey` gives React a new `<canvas>`, so it correctly gets a new
 * renderer.
 */

/**
 * The part of an `HTMLCanvasElement` this file needs, which is whether the
 * document still holds it. Structural so a test can hand over a plain object,
 * and so an `OffscreenCanvas` — which has no `isConnected` — is a type error
 * here rather than a silent `undefined` that reads as "already gone".
 */
export type RendererCanvas = {
  isConnected: boolean;
};

/** The one thing this file calls on a renderer. */
export type DisposableRenderer = {
  dispose: () => void;
};

/**
 * How long to wait after fiber unmounts the scene before disposing the renderer.
 *
 * It exists for the canvas that comes straight back, not for fiber's own
 * teardown. React's StrictMode double-mount runs the unmount cleanup and the
 * remount inside the same commit, so a release that fired synchronously would
 * destroy the device the remount is about to reuse. Waiting and then asking
 * whether the canvas is still in the document tells the two apart: a remount
 * leaves it connected, a real unmount does not.
 *
 * 750 ms rather than 0 for a second reason worth writing down: fiber delays its
 * own teardown by `setTimeout(…, 500)` and calls `dispose(state.scene)` there.
 * Disposing first is provably safe — `Textures._destroyTexture` is guarded by
 * `if (this.has(texture) === true)` (`three.webgpu.js:34560`) and
 * `Renderer.dispose()` has already emptied that map, so the later disposals
 * become no-ops rather than errors — but there is no reason to rely on it when
 * ordering after fiber costs a quarter of a second on a canvas nobody is
 * looking at.
 */
export const NODE_RENDERER_RELEASE_DELAY_MILLISECONDS = 750;

const rendererByCanvas = new WeakMap<RendererCanvas, Promise<DisposableRenderer>>();

/**
 * Builds the renderer for this canvas, or returns the one already being built
 * for it.
 *
 * The promise is memoised rather than the resolved renderer, so two callers
 * racing during the same asynchronous build share one result instead of both
 * seeing "nothing here yet" and building their own. The window between those
 * two readings is the whole of an adapter request, a dynamic import of a
 * second copy of three and `init()`, which is long enough that a production
 * build loses this race on an ordinary re-render.
 */
export function nodeRendererForCanvas<TRenderer extends DisposableRenderer>(
  canvas: RendererCanvas,
  buildRenderer: () => Promise<TRenderer>
): Promise<TRenderer> {
  const alreadyBuilding = rendererByCanvas.get(canvas);
  if (alreadyBuilding) {
    return alreadyBuilding as Promise<TRenderer>;
  }
  const building = buildRenderer();
  rendererByCanvas.set(canvas, building);
  return building;
}

/**
 * Disposes this canvas's renderer if the document has let the canvas go.
 *
 * Returns whether it disposed anything, which is what makes the "came back"
 * branch testable: a canvas that is still connected is not a leak, it is a
 * component that is mounting again.
 */
export function releaseNodeRendererIfCanvasIsGone(canvas: RendererCanvas): boolean {
  if (canvas.isConnected) {
    return false;
  }
  const building = rendererByCanvas.get(canvas);
  if (!building) {
    return false;
  }
  rendererByCanvas.delete(canvas);
  void building.then((renderer) => {
    renderer.dispose();
  });
  return true;
}

/**
 * Asks for this canvas's renderer to be disposed once React has settled.
 *
 * Deliberately returns nothing to await. The caller is a React effect cleanup,
 * which cannot await anything, and a renderer that is disposed a fraction of a
 * second late costs nothing — while one disposed synchronously inside a
 * StrictMode cleanup costs the device the next mount was going to use.
 */
export function scheduleNodeRendererRelease(canvas: RendererCanvas): void {
  setTimeout(() => {
    releaseNodeRendererIfCanvasIsGone(canvas);
  }, NODE_RENDERER_RELEASE_DELAY_MILLISECONDS);
}

/**
 * Forgets this canvas's renderer WITHOUT disposing it.
 *
 * For tests, which build fake renderers that own nothing, and for nothing else:
 * dropping the reference is how a leak starts, so the name says what it skips.
 */
export function forgetNodeRendererForCanvas(canvas: RendererCanvas): void {
  rendererByCanvas.delete(canvas);
}
