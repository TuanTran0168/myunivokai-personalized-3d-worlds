"use client";

import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import {
  readGraphicsResidency,
  readPipelineCacheBreakdown,
  readSceneObjectCounts,
  type GraphicsResidency,
  type PipelineCacheBreakdown,
  type SceneObjectCounts
} from "./graphicsResidency";

/**
 * WHAT THE RENDERER IS HOLDING, READABLE FROM A TEST, ON AN ORDINARY VISIT.
 *
 * # Why this exists next to `ParityHarnessBridge`, which already reads it
 *
 * That bridge answers a different question and cannot be borrowed for this one.
 * It mounts only when `?parityRenderer=` names a renderer, and mounting it PINS
 * THE ANIMATION CLOCK and stops the frame loop — which is exactly right for
 * comparing two renderers on the same frame, and makes a world change
 * impossible to drive. The question here is the opposite shape: a visitor
 * clicking Forest, then Ocean, then Universe, then Forest, with the clock
 * running, and what the renderer is still holding afterwards.
 *
 * That question is the whole risk of a canvas that outlives the world drawn on
 * it. The first persistent-canvas prototype was reverted for leaking — six
 * family switches took geometries from 58 to 323 and programs from 26 to 361 —
 * and it was caught by reading `renderer.info` by hand. This makes the same
 * reading a number a spec can fail on.
 *
 * # Why it is safe in the bundle
 *
 * It mounts only where `harnessIsEnabled()` is true, which is
 * `NEXT_PUBLIC_PARITY_HARNESS=1`, which is set by `playwright.config.ts`'s
 * webServer and by nothing else. `process.env.NEXT_PUBLIC_*` is inlined by Next
 * at build time, so in a real deployment the condition is the literal `false`
 * and this component is unreachable code the bundler drops.
 *
 * It writes one function onto `window` and reads three fields off the renderer.
 * It mutates nothing, draws nothing and costs no frame time.
 */

/** The one global this writes. Exported so the spec and the probe agree on it. */
export const GRAPHICS_RESIDENCY_PROBE_GLOBAL_NAME = "__graphicsResidency";

/** The second reading: what the pipeline count is MADE of. See `graphicsResidency.ts`. */
export const PIPELINE_BREAKDOWN_PROBE_GLOBAL_NAME = "__pipelineCacheBreakdown";

/** The third: how many drawable objects the scene holds, which is what the second is made of. */
export const SCENE_OBJECT_COUNTS_PROBE_GLOBAL_NAME = "__sceneObjectCounts";

type WindowWithResidencyProbe = Window & {
  [GRAPHICS_RESIDENCY_PROBE_GLOBAL_NAME]?: () => GraphicsResidency;
  [PIPELINE_BREAKDOWN_PROBE_GLOBAL_NAME]?: () => PipelineCacheBreakdown | null;
  [SCENE_OBJECT_COUNTS_PROBE_GLOBAL_NAME]?: () => SceneObjectCounts | null;
};

export function GraphicsResidencyProbe() {
  const renderer = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);

  useEffect(() => {
    const probedWindow = window as WindowWithResidencyProbe;
    probedWindow[GRAPHICS_RESIDENCY_PROBE_GLOBAL_NAME] = () => readGraphicsResidency(renderer);
    probedWindow[PIPELINE_BREAKDOWN_PROBE_GLOBAL_NAME] = () => readPipelineCacheBreakdown(renderer);
    probedWindow[SCENE_OBJECT_COUNTS_PROBE_GLOBAL_NAME] = () => readSceneObjectCounts(scene);
    return () => {
      // Removed rather than left pointing at a disposed renderer: a probe that
      // answers from a dead device reports zeros, and zeros read as "nothing
      // leaked" — the one wrong answer this instrument must never give.
      delete probedWindow[GRAPHICS_RESIDENCY_PROBE_GLOBAL_NAME];
      delete probedWindow[PIPELINE_BREAKDOWN_PROBE_GLOBAL_NAME];
      delete probedWindow[SCENE_OBJECT_COUNTS_PROBE_GLOBAL_NAME];
    };
  }, [renderer, scene]);

  return null;
}
