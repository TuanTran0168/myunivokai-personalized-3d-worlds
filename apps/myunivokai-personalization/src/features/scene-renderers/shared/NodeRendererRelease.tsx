"use client";

import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import { scheduleNodeRendererRelease } from "./nodeRendererOwnership";

/**
 * The one place a `WebGPURenderer` gets told its canvas is finished with.
 *
 * Mounted INSIDE the `<Canvas>` rather than beside it, because that is where
 * the renderer is reachable and where the cleanup is guaranteed to run: a
 * component outside would have to guess which canvas element the canvas that
 * just unmounted had been drawing into, and on a remount there are briefly two.
 *
 * `useEffect` and not `useLayoutEffect`, deliberately. React runs passive
 * cleanups after the host nodes are gone, so by the time
 * `scheduleNodeRendererRelease` looks, `canvas.isConnected` is already the
 * honest answer for a real unmount. A layout cleanup runs during the mutation
 * phase, while the element is often still attached, which would make the
 * StrictMode check read the same as the real one.
 *
 * Why this is not fiber's job to do and therefore not fiber's to fix: see
 * `nodeRendererOwnership.ts`, which has the three no-op calls its teardown
 * makes and the device count that follows from them.
 */
export function NodeRendererRelease() {
  const renderer = useThree((state) => state.gl);

  useEffect(() => {
    const canvas = renderer.domElement;
    return () => {
      scheduleNodeRendererRelease(canvas);
    };
  }, [renderer]);

  return null;
}
