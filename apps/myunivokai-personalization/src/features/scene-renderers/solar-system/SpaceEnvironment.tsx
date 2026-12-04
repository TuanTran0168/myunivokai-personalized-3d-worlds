"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Lightformer } from "@react-three/drei";
import { createPortal, useThree } from "@react-three/fiber";
import { HalfFloatType, Scene, WebGLCubeRenderTarget, type CubeCamera, type WebGLRenderer } from "three";
import { useNodeMaterialModules } from "@/features/scene-renderers/shared/useNodeMaterialModules";

/**
 * A tiny generated image-based-lighting environment — PBR spacecraft look
 * dead without one (solar panels and JWST's gold need something to reflect).
 * Rendered ONCE from Lightformers into a small cubemap: a warm "sun" rectangle
 * plus a cool space fill. Fully procedural, so it honors the self-hosted/no-CDN
 * rule (never use drei's `preset` — that fetches an HDR from a CDN at runtime).
 *
 * # Why this is its own portal instead of `<Environment frames={1}>`
 *
 * drei builds the cube with `new WebGLCubeRenderTarget(resolution)`
 * (`core/Environment.js:110`), from the CLASSIC three build. The node renderer
 * has its own class for that — `CubeRenderTarget` — and handing it the other
 * one makes every face of the bake fail on the WebGL2 backend:
 *
 * ```txt
 * GL_INVALID_OPERATION: glFramebufferTexture2D: Invalid or unsupported texture
 * target.
 * ```
 *
 * Six of them, one per cube face, on every universe world. `gl-driver-errors`
 * had been reporting them since `every-visitor` put that backend in front of
 * real visitors, and removing this component was what attributed them: 6 to 0.
 * A failed bake does not throw and does not stop the frame — it leaves the
 * environment map empty, so the family loses the specular response this exists
 * to give it, silently, on roughly a fifth of machines.
 *
 * Everything else here is what drei was doing: a virtual scene, the
 * Lightformers portalled into it, a `CubeCamera` over the target, one bake.
 * `CubeCamera` itself needs no branch — both builds re-export the same class
 * from `three.core.js`.
 *
 * **`setMRT(null)` around the bake is copied from three's own use of this
 * construction** (`CubeRenderTarget.fromEquirectangularTexture`,
 * `three.webgpu.js:23110`). The universe mounts a post chain, and a pass that
 * has left multiple render targets bound would otherwise apply them to the six
 * faces of an environment map.
 */

const ENVIRONMENT_CUBEMAP_RESOLUTION = 128;
// Subtle: planets keep their sun-lit look; the IBL only adds specular life.
const ENVIRONMENT_INTENSITY = 0.35;
const SUN_FORM_COLOR = "#FFE3B8";
const SUN_FORM_INTENSITY = 3;
const SPACE_FILL_COLOR = "#8FB6FF";
const SPACE_FILL_INTENSITY = 1.1;
/** The Lightformers sit between 6 and 11 units out; this brackets them. */
const CUBE_CAMERA_NEAR = 0.1;
const CUBE_CAMERA_FAR = 1000;
const DEFAULT_ENVIRONMENT_INTENSITY = 1;

/** The half of the node renderer's API this file touches and `WebGLRenderer` has not. */
type RendererWithMultipleRenderTargets = {
  getMRT?: () => unknown;
  setMRT?: (multipleRenderTargets: unknown) => void;
};

export function SpaceEnvironment() {
  const scene = useThree((state) => state.scene);
  const renderer = useThree((state) => state.gl);
  const nodeModules = useNodeMaterialModules();
  const [virtualScene] = useState(() => new Scene());
  const cubeCameraReference = useRef<CubeCamera>(null);

  // THE ONE BRANCH, and it is a class rather than a code path: the two builds
  // disagree about which object represents a cube render target, and nothing
  // else about this bake differs between them.
  const cubeRenderTarget = useMemo(() => {
    const options = { type: HalfFloatType };
    if (nodeModules) {
      return new nodeModules.webgpu.CubeRenderTarget(ENVIRONMENT_CUBEMAP_RESOLUTION, options);
    }
    return new WebGLCubeRenderTarget(ENVIRONMENT_CUBEMAP_RESOLUTION, options);
  }, [nodeModules]);

  // Ours, built here rather than by a cache, so this is the only thing that
  // frees it — and unlike drei's HDRI path there is nothing shared to damage.
  useEffect(() => {
    return () => {
      cubeRenderTarget.dispose();
    };
  }, [cubeRenderTarget]);

  useLayoutEffect(() => {
    const cubeCamera = cubeCameraReference.current;
    if (!cubeCamera) {
      return;
    }

    const rendererWithTargets = renderer as unknown as RendererWithMultipleRenderTargets;
    const previousMultipleRenderTargets = rendererWithTargets.getMRT?.() ?? null;
    const previousAutoClear = renderer.autoClear;
    rendererWithTargets.setMRT?.(null);
    renderer.autoClear = true;
    cubeCamera.update(renderer as WebGLRenderer, virtualScene);
    renderer.autoClear = previousAutoClear;
    rendererWithTargets.setMRT?.(previousMultipleRenderTargets);

    const previousEnvironment = scene.environment;
    const previousEnvironmentIntensity = scene.environmentIntensity;
    scene.environment = cubeRenderTarget.texture;
    scene.environmentIntensity = ENVIRONMENT_INTENSITY;

    return () => {
      scene.environment = previousEnvironment;
      scene.environmentIntensity = previousEnvironmentIntensity ?? DEFAULT_ENVIRONMENT_INTENSITY;
    };
  }, [cubeRenderTarget, renderer, scene, virtualScene]);

  return createPortal(
    <>
      <Lightformer form="rect" intensity={SUN_FORM_INTENSITY} color={SUN_FORM_COLOR} position={[0, 3, 8]} scale={[8, 4, 1]} />
      <Lightformer
        form="rect"
        intensity={SPACE_FILL_INTENSITY}
        color={SPACE_FILL_COLOR}
        position={[-7, -3, -6]}
        scale={[12, 7, 1]}
      />
      <cubeCamera ref={cubeCameraReference} args={[CUBE_CAMERA_NEAR, CUBE_CAMERA_FAR, cubeRenderTarget]} />
    </>,
    virtualScene
  );
}
