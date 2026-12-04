/**
 * WHEN A FRAME THROWS, AND WHY THAT BECAME FATAL ON 2026-09-21.
 *
 * The owner reported this, with the page frozen behind it:
 *
 * ```txt
 * Uncaught TypeError: Failed to execute 'setIndexBuffer' on 'GPURenderPassEncoder':
 * parameter 1 is not of type 'GPUBuffer'.                    three.webgpu.js:85487
 * ```
 *
 * That line is `passEncoderGPU.setIndexBuffer( buffer, indexFormat )`, and
 * `buffer` is `this.get( index ).buffer` — so the renderer reached a draw call
 * for a geometry whose index buffer its own backend no longer has. It throws
 * out of the animation frame, the loop stops, and the canvas keeps showing the
 * last frame it managed: a scene that looks rendered and answers nothing.
 *
 * # What this module does NOT claim
 *
 * **It does not know what corrupts the renderer.** Three attempts to reproduce
 * it against the owner's own development server — twelve world changes, a
 * nickname and six form chips, and six Fast Refresh cycles over the forest's
 * own modules — produced zero uncaught errors. The cause is open.
 *
 * What is NOT open is why it is now fatal. Until the graphics host stopped
 * being keyed on the world, a renderer in this state was discarded at the next
 * click: the `<Canvas>` was rebuilt, the `GPUDevice` destroyed, every cache
 * rebuilt from nothing. The corruption healed itself and nobody ever learned it
 * had happened. A host that outlives the world does not heal, and the same
 * fault now ends the session.
 *
 * So this is a floor rather than a cure, and it is the floor the app already
 * has for the failure one layer down. `graphicsDeviceLoss.ts` turns a lost
 * `GPUDevice` into a remount because rebuilding every buffer on a new device is
 * a per-family piece of work for an event most visitors never see. The same
 * argument holds exactly here, for the same reason, with the same mechanism.
 *
 * # Why the match is a narrow allow-list rather than "any uncaught error"
 *
 * Rebuilding the graphics host is expensive and visible — a new adapter, a new
 * device, every texture re-uploaded. An app bug in a click handler must not buy
 * one. Every pattern below names a WebGPU or WebGL interface by the string the
 * BROWSER puts in the message, not by anything this app writes, so a rebuild is
 * only ever spent on a frame the graphics API itself rejected.
 */

/**
 * The interfaces whose failures mean "this renderer cannot draw any more".
 *
 * `GPURenderPassEncoder` and `GPUCommandEncoder` are where a destroyed or
 * missing resource surfaces at draw time, which is the reported case.
 * `GPUBuffer`, `GPUTexture` and `GPUDevice` cover the same fault reported
 * against the resource rather than the encoder, and `WebGL2RenderingContext`
 * covers the classic path, which has its own recovery but no reason to be left
 * out of this one.
 */
export const GRAPHICS_API_FAILURE_INTERFACE_NAMES = [
  "GPURenderPassEncoder",
  "GPUComputePassEncoder",
  "GPUCommandEncoder",
  "GPURenderBundleEncoder",
  "GPUQueue",
  "GPUDevice",
  "GPUBuffer",
  "GPUTexture",
  "WebGL2RenderingContext"
] as const;

/**
 * How many times one page may rebuild its graphics host before it stops trying.
 *
 * Not unlimited, and the reason is measured rather than cautious: §11.2 of the
 * research document records that **a page gets exactly one free GPU-process
 * crash**. A second within two minutes makes `requestAdapter()` return null for
 * that origin, and a reload does not lift it. A rebuild loop against a fault
 * that rebuilding does not fix would spend that budget and leave the visitor
 * with no renderer at all.
 *
 * Two, because one rebuild answers the case this exists for — a transient
 * fault, healed exactly the way a world change used to heal it — and a second
 * covers a fault that lands again during the rebuild itself. A third would be
 * evidence that rebuilding is not the answer, and at that point the honest move
 * is the WebGL2 fallback, which is what the caller does.
 */
export const MAXIMUM_GRAPHICS_HOST_REBUILDS = 2;

/**
 * Whether an uncaught error message describes a frame the graphics API refused.
 *
 * Takes the message rather than the `ErrorEvent`, so it can be tested without a
 * DOM and so the caller decides what counts as an error worth asking about.
 */
export function isGraphicsApiFailureMessage(message: string | undefined | null): boolean {
  if (!message) {
    return false;
  }
  return GRAPHICS_API_FAILURE_INTERFACE_NAMES.some((interfaceName) => message.includes(interfaceName));
}

/**
 * The suffix a rebuild adds to the graphics host key.
 *
 * Empty at generation zero, which is every page that never fails, so the key of
 * a healthy session is exactly what it was before this existed and no visitor
 * pays a remount for a recovery nobody needed.
 */
export function graphicsHostRebuildSuffix(rebuildCount: number): string {
  return rebuildCount > 0 ? `-rebuild-${rebuildCount}` : "";
}
