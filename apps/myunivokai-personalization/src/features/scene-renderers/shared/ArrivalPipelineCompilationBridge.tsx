"use client";

import { useLayoutEffect } from "react";
import { useThree } from "@react-three/fiber";
import { beginArrivalPipelineCompilation } from "./arrivalPipelineCompilation";

/**
 * Opens the arrival window in which this renderer creates its pipelines
 * asynchronously. `arrivalPipelineCompilation.ts` has the measurement.
 *
 * `SceneReadySignal` closes it, because it is the one that knows when the scene
 * is ready. This only guarantees that a scene unmounted before then does not
 * leave the window open for the next one.
 *
 * A LAYOUT effect, and mounted OUTSIDE the scene's Suspense boundary: fiber's
 * frame loop is not React's scheduler and can draw before passive effects flush,
 * and the first frame of a scene is the one that asks for every pipeline.
 */
export function ArrivalPipelineCompilationBridge() {
  const renderer = useThree((state) => state.gl);

  useLayoutEffect(() => {
    const compilation = beginArrivalPipelineCompilation(renderer);
    return () => compilation?.end();
  }, [renderer]);

  return null;
}
