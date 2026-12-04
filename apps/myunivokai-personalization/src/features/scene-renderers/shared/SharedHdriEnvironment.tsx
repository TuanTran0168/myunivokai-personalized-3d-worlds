"use client";

import { Environment, useEnvironment } from "@react-three/drei";

/**
 * IMAGE-BASED LIGHTING FROM AN HDRI THAT OUTLIVES THE SCENE USING IT.
 *
 * `<Environment files={url} />` looks like the obvious call and it disposes
 * something it does not own. drei resolves `files` through `useEnvironment`,
 * which is `useLoader` — a PROCESS-WIDE cache keyed by loader and url — and
 * then, in `EnvironmentCube`, registers
 *
 * ```js
 * React.useEffect(() => () => { texture.dispose() }, [texture])
 * ```
 *
 * (`@react-three/drei@10.7.8`, `core/Environment.js:80`). So unmounting one
 * forest disposes the texture every LATER forest will be handed straight back
 * out of that cache.
 *
 * # Why that is a visible bug on the node renderer and was not on the classic one
 *
 * `PMREMNode` keeps its prefiltered environment map in a cache keyed per
 * renderer, and registers a listener on the SOURCE texture to drop it
 * (`three.webgpu.js:26957`). One cached HDRI, several renderers over a page's
 * life, one listener each — so disposing that texture disposes the PMREM of
 * every renderer that ever built one from it, **including the one drawing right
 * now**.
 *
 * React's ordering is what closes the trap. A remount deletes the old tree and
 * mounts the new one, but drei's disposal is a PASSIVE cleanup while the new
 * scene's first frame — the frame that builds its PMREM — happens in the render
 * loop. The new renderer therefore registers its listener first and the old
 * mount's cleanup fires second, straight through it:
 *
 * ```txt
 * GPUValidationError: Destroyed texture [Texture "PMREM.cubeUv"] used in a submit.
 * ```
 *
 * Reproduced by editing a form field twice with the forest on screen. WebGL is
 * forgiving about deleting a texture that is still bound — the driver defers it
 * — which is why this survived until `every-visitor`.
 *
 * # What this component does instead
 *
 * Resolves the texture with the same cache and hands it over as `map`, which
 * routes drei to `EnvironmentMap` — the branch that applies the texture and
 * disposes nothing (`core/Environment.js:45`). Nothing leaks by leaving it
 * alone: the GPU copy belongs to the renderer, and the renderer is disposed in
 * full when its canvas goes (see `nodeRendererOwnership.ts`). What survives is
 * the decoded image in the cache, which is the entire point of a cache.
 */
export function SharedHdriEnvironment({
  hdriUrl,
  environmentIntensity
}: {
  hdriUrl: string;
  environmentIntensity: number;
}) {
  const environmentTexture = useEnvironment({ files: hdriUrl });
  return <Environment map={environmentTexture} environmentIntensity={environmentIntensity} />;
}
