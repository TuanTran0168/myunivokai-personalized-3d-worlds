import { describe, expect, it, vi } from "vitest";
import {
  NODE_RENDERER_RELEASE_DELAY_MILLISECONDS,
  forgetNodeRendererForCanvas,
  nodeRendererForCanvas,
  releaseNodeRendererIfCanvasIsGone,
  scheduleNodeRendererRelease,
  type RendererCanvas
} from "./nodeRendererOwnership";

/**
 * THE TWO BUGS THIS FILE EXISTS FOR, EACH AS A TEST.
 *
 * Neither can be reached from a unit test through the real thing — one needs
 * two of fiber's `configure()` calls racing past a stale state snapshot, the
 * other needs React's StrictMode double-mount. Both reduce to a question with
 * no rendering in it: does a second caller for the same canvas get the same
 * renderer, and is a canvas that is coming straight back told apart from one
 * that is gone.
 *
 * The fake renderers here own nothing, so `forgetNodeRendererForCanvas` is what
 * keeps one test's canvas out of the next one's — and the names of the two
 * functions say which of them frees anything.
 */

function fakeCanvas(isConnected: boolean): RendererCanvas {
  return { isConnected };
}

describe("one renderer per canvas", () => {
  it("hands a second caller the renderer the first one is still building", async () => {
    const canvas = fakeCanvas(true);
    const buildRenderer = vi.fn(async () => ({ dispose: vi.fn() }));

    const first = nodeRendererForCanvas(canvas, buildRenderer);
    const second = nodeRendererForCanvas(canvas, buildRenderer);

    expect(await first).toBe(await second);
    expect(buildRenderer).toHaveBeenCalledTimes(1);
    forgetNodeRendererForCanvas(canvas);
  });

  it("builds a separate renderer for a separate canvas, which is what a real remount is", async () => {
    const firstCanvas = fakeCanvas(true);
    const secondCanvas = fakeCanvas(true);
    const buildRenderer = vi.fn(async () => ({ dispose: vi.fn() }));

    const first = await nodeRendererForCanvas(firstCanvas, buildRenderer);
    const second = await nodeRendererForCanvas(secondCanvas, buildRenderer);

    expect(first).not.toBe(second);
    expect(buildRenderer).toHaveBeenCalledTimes(2);
    forgetNodeRendererForCanvas(firstCanvas);
    forgetNodeRendererForCanvas(secondCanvas);
  });
});

describe("releasing a renderer", () => {
  it("disposes the renderer of a canvas the document has let go", async () => {
    const canvas = fakeCanvas(false);
    const dispose = vi.fn();
    await nodeRendererForCanvas(canvas, async () => ({ dispose }));

    expect(releaseNodeRendererIfCanvasIsGone(canvas)).toBe(true);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it("leaves a still-connected canvas alone, because that is StrictMode remounting and not a leak", async () => {
    const canvas = fakeCanvas(true);
    const dispose = vi.fn();
    const renderer = await nodeRendererForCanvas(canvas, async () => ({ dispose }));

    expect(releaseNodeRendererIfCanvasIsGone(canvas)).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    // And the renderer is still the one the remount will be handed.
    expect(await nodeRendererForCanvas(canvas, async () => ({ dispose: vi.fn() }))).toBe(renderer);
    forgetNodeRendererForCanvas(canvas);
  });

  it("disposes once, so a second release finds nothing to free", async () => {
    const canvas = fakeCanvas(false);
    const dispose = vi.fn();
    await nodeRendererForCanvas(canvas, async () => ({ dispose }));

    expect(releaseNodeRendererIfCanvasIsGone(canvas)).toBe(true);
    expect(releaseNodeRendererIfCanvasIsGone(canvas)).toBe(false);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });

  it("reports nothing to release for a canvas that never had a renderer", () => {
    expect(releaseNodeRendererIfCanvasIsGone(fakeCanvas(false))).toBe(false);
  });

  it("waits before it looks, so a canvas that comes back keeps its device", async () => {
    vi.useFakeTimers();
    try {
      const canvas = fakeCanvas(true);
      const dispose = vi.fn();
      await nodeRendererForCanvas(canvas, async () => ({ dispose }));

      // The cleanup runs while React still holds the element: this is the
      // StrictMode unmount, and the remount is a few microtasks away.
      scheduleNodeRendererRelease(canvas);
      vi.advanceTimersByTime(NODE_RENDERER_RELEASE_DELAY_MILLISECONDS);

      expect(dispose).not.toHaveBeenCalled();
      forgetNodeRendererForCanvas(canvas);
    } finally {
      vi.useRealTimers();
    }
  });

  it("disposes on the schedule when the canvas really has gone", async () => {
    vi.useFakeTimers();
    const canvas = fakeCanvas(false);
    const dispose = vi.fn();
    try {
      await nodeRendererForCanvas(canvas, async () => ({ dispose }));

      scheduleNodeRendererRelease(canvas);
      expect(dispose).not.toHaveBeenCalled();
      vi.advanceTimersByTime(NODE_RENDERER_RELEASE_DELAY_MILLISECONDS);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
  });
});
