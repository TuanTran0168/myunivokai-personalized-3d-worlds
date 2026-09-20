"use client";

import { useEffect, useLayoutEffect } from "react";
import { useThree } from "@react-three/fiber";
import type { ToneMapping } from "three";

/**
 * APPLIES THE THREE THINGS THE GRAPHICS HOST ONLY EVER READS ONCE, EVERY TIME
 * A NEW SCENE INSTANCE MOUNTS.
 *
 * This component exists because the `<Canvas>` stopped being rebuilt per world.
 * While it was, "read once per canvas" and "read once per world" were the same
 * sentence and none of this had to be written down. They are now different
 * sentences, and each of the three below is a prop that silently stops working
 * the moment a canvas outlives the scene it was created for.
 *
 * # 1. The camera pose and its field of view
 *
 * Fiber creates the camera on the FIRST `configure()` and never updates it from
 * props again. Its own guard is
 * `if (!state.camera || (state.camera === lastCamera && ...))`
 * (`events-…esm.js`, `configure`): `lastCamera` holds the previous `camera`
 * PROP and `state.camera` holds the camera INSTANCE, so for the plain
 * `{ position, fov }` object this app passes those two are never equal and the
 * whole branch is dead after the first call. A second world's framing would
 * arrive as a prop nothing reads.
 *
 * It matters more than "the camera starts in the wrong place", because
 * `CameraRig` captures its resting offset from wherever the camera IS on its
 * first armed frame — that is the framing the family solved. Left alone, every
 * world after the first would inherit the pose of the world before it and the
 * opening move would play from the wrong seat.
 *
 * `useLayoutEffect` and mounted BEFORE `CameraRig` in the tree, so the pose is
 * already correct when the rig's own effects run and `OrbitControls` derives
 * its spherical offset from it.
 *
 * # 2. The renderer's tone curve
 *
 * Set inside the `gl` factory, which runs once per canvas — and the factory is
 * the only place it was ever set, because until now a family change was a new
 * canvas. Three of the four families then have it overwritten by their post
 * chain (`EffectComposer` and `RenderPipeline` both take the curve into the
 * chain and set `NoToneMapping` on the renderer), and the ocean mounts no
 * chain at all: it reads the renderer's own ACES at a per-depth exposure.
 *
 * So an ocean arriving after a universe would have inherited the universe
 * chain's `NoToneMapping` and rendered its whole grade as a passthrough — every
 * linear value above 1 clipping flat to white, which is the exact washed-out
 * frame `OceanRenderer`'s comment describes from the last time this was wrong.
 *
 * **THIS ONE IS A PASSIVE EFFECT AND THE OTHERS ARE NOT**, and the difference
 * is the only reason it lands on the right value. Both post chains restore the
 * curve they found when they unmount, and both do it from a `useEffect`
 * cleanup — so that restore runs in React's PASSIVE phase, which is after the
 * whole layout phase of the same commit. A layout effect here would set the
 * incoming family's curve and then be overwritten, one phase later, by the
 * outgoing family's chain putting back what IT found. React's passive phase
 * runs every unmount before any mount, so a passive effect here is ordered
 * after that restore and before the incoming chain's own build.
 *
 * # 3. The planet position tracker
 *
 * A `Map` keyed by planet identity, owned above the canvas so `CameraRig` can
 * fly to a point the scene is still animating. Its keys belong to one world.
 * Carrying the previous world's entries forward is both a leak — a `Vector3`
 * per point of interest, never collected — and a correctness bug the moment two
 * worlds agree on an identity key.
 */
export function SceneInstanceBridge({
  cameraPosition,
  cameraFieldOfView,
  toneMapping,
  planetPositionTracker
}: {
  cameraPosition: [number, number, number];
  cameraFieldOfView: number;
  toneMapping: ToneMapping;
  planetPositionTracker: Map<string, unknown>;
}) {
  const camera = useThree((state) => state.camera);
  const renderer = useThree((state) => state.gl);
  const [cameraPositionX, cameraPositionY, cameraPositionZ] = cameraPosition;

  useLayoutEffect(() => {
    camera.position.set(cameraPositionX, cameraPositionY, cameraPositionZ);
    // `fov` lives on the perspective camera only. This app builds no
    // orthographic one, and narrowing rather than casting keeps that true
    // rather than assumed.
    if ("fov" in camera && "updateProjectionMatrix" in camera) {
      camera.fov = cameraFieldOfView;
      camera.updateProjectionMatrix();
    }
  }, [camera, cameraFieldOfView, cameraPositionX, cameraPositionY, cameraPositionZ]);

  useEffect(() => {
    renderer.toneMapping = toneMapping;
  }, [renderer, toneMapping]);

  useLayoutEffect(() => {
    // Cleared on the way IN rather than on the way out: a scene instance's
    // points are written during its own mount effects, and a cleanup that ran
    // after them would erase the world that just arrived.
    planetPositionTracker.clear();
  }, [planetPositionTracker]);

  return null;
}
