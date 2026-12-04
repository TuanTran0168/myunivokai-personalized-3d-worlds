"use client";

import { useThree } from "@react-three/fiber";
import { nodeMaterialModulesFor, type NodeMaterialModules } from "./nodeMaterials";

/**
 * The node modules if this scene is being drawn by a node renderer, else null.
 *
 * Null means "build the classic material". It USED to be the ordinary answer,
 * and this comment said so; since the node renderer became the default it is
 * the rare one — the classic path is now a reference implementation, a
 * device-loss recovery and the parity harness. See `nodeMaterials.ts` for why
 * both implementations exist at once and why this is not read from a
 * module-level cache.
 *
 * A separate file from `nodeMaterials.ts` so that module stays free of React:
 * it is called from `forestModels.ts`, which walks a parsed GLB and is not a
 * component, and from tests that mount nothing.
 *
 * The value is stable for the life of a `<Canvas>`: the renderer instance
 * cannot change without a remount, and the modules are loaded before the first
 * child mounts. Safe to put in a `useMemo` dependency list, which is where
 * every caller puts it.
 */
export function useNodeMaterialModules(): NodeMaterialModules | null {
  const renderer = useThree((state) => state.gl);
  return nodeMaterialModulesFor(renderer);
}
