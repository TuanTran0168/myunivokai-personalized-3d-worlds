"use client";

import { useEffect, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { arrivalPipelineCompilationOf } from "./arrivalPipelineCompilation";
import {
  NODE_PIPELINE_WARM_UP_SKIPPED,
  compileWithoutAdvancingTheNodeClock,
  forgetNodePipelineWarmUp,
  recordNodePipelineWarmUp,
  rendererCompilesPipelinesAsynchronously,
  warmUpNodePipelines,
  type NodePipelineWarmUpReport
} from "./nodePipelineWarmUp";

/**
 * Builds this scene's pipelines OFF the main thread, before the first frame is
 * drawn. §26 Phase 13; `nodePipelineWarmUp.ts` has the measurement and the
 * three.js line numbers.
 *
 * # Why it is a component inside the canvas rather than a line in the `gl` factory
 *
 * `compileAsync(scene, camera)` walks the scene graph, and inside the factory
 * there is no scene graph: fiber awaits that factory before mounting a single
 * child, which is exactly what makes it the right place to load the node
 * modules and the wrong place to compile anything made out of them.
 *
 * # Why it is mounted INSIDE the Suspense boundary, last
 *
 * The forest and the ocean load GLB models, and a suspended tree has no meshes
 * in it. A warm-up that ran before the boundary resolved would compile the
 * handful of objects that were already there and report success, which is worse
 * than not running: `UniverseCanvas` would let the frames go on a promise that
 * covered almost nothing. Mounted last inside the boundary, its effect runs
 * after its siblings have mounted, which is the ordering React guarantees.
 *
 * # The route through the scene pass is GONE, and deliberately
 *
 * Phase 13's first version compiled through `PassNode.compileAsync` on the
 * correct observation that pipelines are cached per render context. That method
 * runs before `PassNode.setup()` has given the pass's target its half-float
 * type, and the WebGL2 backend reuses those pipelines: **the forest rendered
 * nothing at all on that backend** while the renderer reported success. One
 * route, for every family, through the renderer.
 */
export function NodePipelineWarmUpBridge({ onSettled }: { onSettled: (report: NodePipelineWarmUpReport) => void }) {
  const renderer = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  // Held in a ref so the effect does not re-run when the parent re-renders with
  // a new closure. Re-running it would start a second `compileAsync` over a
  // scene the first one is still walking.
  const onSettledReference = useRef(onSettled);
  onSettledReference.current = onSettled;

  useEffect(() => {
    let thisCanvasIsStillMounted = true;
    const settle = (report: NodePipelineWarmUpReport) => {
      if (!thisCanvasIsStillMounted) return;
      recordNodePipelineWarmUp(report);
      onSettledReference.current(report);
    };

    if (!rendererCompilesPipelinesAsynchronously(renderer) || arrivalPipelineCompilationOf(renderer)) {
      // The classic renderer, or one whose real frames already create their
      // pipelines asynchronously — all of them, where this walk reaches less
      // than half. Settled immediately and synchronously: the caller
      // is waiting for this before it will draw, so an early return that
      // reported nothing would be a blank canvas.
      settle({ outcome: NODE_PIPELINE_WARM_UP_SKIPPED, milliseconds: 0 });
      return;
    }

    forgetNodePipelineWarmUp();
    const compilePipelines = () =>
      compileWithoutAdvancingTheNodeClock(renderer, () => {
        const compileAsync = (
          renderer as unknown as { compileAsync: (scene: unknown, camera: unknown) => Promise<unknown> }
        ).compileAsync;
        return compileAsync.call(renderer, scene, camera);
      });
    void warmUpNodePipelines(compilePipelines).then(settle);

    return () => {
      thisCanvasIsStillMounted = false;
    };
  }, [camera, renderer, scene]);

  return null;
}
