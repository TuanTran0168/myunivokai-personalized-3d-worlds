"use client";

import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferGeometry, Color, Float32BufferAttribute, NormalBlending, PointsMaterial, type Blending } from "three";
import { getSoftCircleTexture } from "./softCircleTexture";
import { buildSoftCirclePointsNodeLayer, type SoftCirclePointsNodeLayer } from "./softCirclePointsMaterial";
import { useNodeMaterialModules } from "./useNodeMaterialModules";
import type { NodeMaterialModules } from "./nodeMaterials";

/**
 * A layer of soft round dots, drawn the same on both renderers.
 *
 * TWO IMPLEMENTATIONS, AND THEY ARE DIFFERENT OBJECTS RATHER THAN DIFFERENT
 * MATERIALS — the same split `SizedStarPoints` and `NebulaCloudPoints` already
 * carry, for the same reason: WebGPU has no point size, so a sized dot has to
 * be a quad there. `softCirclePointsMaterial.ts` has the two silent failures
 * that made the four layers using this invisible on the node renderer, and the
 * lines in three that cause them.
 *
 * The classic path is three's stock `PointsMaterial`, unchanged from what each
 * of those layers was doing by hand. Its pixels are the reference.
 *
 * # `positions` is owned by the caller, and the upload by this
 *
 * Two of the four layers move every particle every frame. They do it by writing
 * into the `Float32Array` they passed in, which is the same array both paths
 * read — so `animated` is what tells this to re-upload it, and neither path
 * needs to know how the particles move.
 */
export type SoftCirclePointsProps = {
  /** xyz per dot. Written into by the caller between frames when `animated`. */
  positions: Float32Array;
  color: string;
  /** In the same units as `PointsMaterial.size` with `sizeAttenuation` on. */
  pointSize: number;
  /**
   * The layer's overall opacity, READ EVERY FRAME.
   *
   * A plain number for a layer that holds still, a ref for one that does not:
   * the fireflies pulse, and a pulse driven through a prop would re-render this
   * component sixty times a second and rebuild the material with it.
   */
  opacity: number | LiveOpacity;
  blending?: Blending;
  /** Below this the dot is discarded. Zero keeps every fragment the blend can use. */
  alphaTest?: number;
  toneMapped?: boolean;
  fog?: boolean;
  renderOrder?: number;
  /** Re-uploads `positions` on every frame. For layers that move. */
  animated?: boolean;
  /** Forces the classic path's buffer geometry to remount when the array changes. */
  geometryKey?: string;
};

/** A value the caller rewrites between frames. `useRef` produces one. */
export type LiveOpacity = { readonly current: number };

const DEFAULT_ALPHA_TEST = 0;
const DEFAULT_RENDER_ORDER = 0;
const POSITION_COMPONENTS = 3;

function currentOpacity(opacity: number | LiveOpacity): number {
  return typeof opacity === "number" ? opacity : opacity.current;
}

function NodeSoftCircleSprites({
  positions,
  color,
  pointSize,
  opacity,
  blending,
  alphaTest,
  toneMapped,
  fog,
  renderOrder,
  animated,
  modules,
  circleTexture
}: Required<
  Pick<
    SoftCirclePointsProps,
    "positions" | "color" | "pointSize" | "opacity" | "blending" | "alphaTest" | "toneMapped" | "fog" | "renderOrder"
  >
> & {
  opacity: number | LiveOpacity;
  animated: boolean;
  modules: NodeMaterialModules;
  circleTexture: NonNullable<ReturnType<typeof getSoftCircleTexture>>;
}) {
  const layer: SoftCirclePointsNodeLayer = useMemo(
    () =>
      buildSoftCirclePointsNodeLayer(modules, {
        positions,
        // `Color` rather than the raw hex, because this material DOES go through
        // three's colour handling — unlike the star layer beside it, whose whole
        // point is to bypass it.
        colorRgb: new Color(color).toArray() as [number, number, number],
        pointSize,
        initialOpacity: currentOpacity(opacity),
        blending,
        alphaTest,
        toneMapped,
        fog,
        circleTexture
      }),
    // `opacity` is deliberately absent: it is written to the layer's uniform
    // every frame below, and rebuilding the material for it would recompile the
    // shader on every pulse.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alphaTest, blending, circleTexture, color, fog, modules, pointSize, positions, toneMapped]
  );

  // Constructed here rather than by fiber, so nothing else will dispose them.
  useEffect(() => layer.dispose, [layer]);

  useFrame(() => {
    layer.uniforms.opacity.value = currentOpacity(opacity);
    if (animated) {
      layer.positionAttribute.needsUpdate = true;
    }
  });

  return (
    <sprite
      frustumCulled={false}
      renderOrder={renderOrder}
      count={layer.instanceCount}
      geometry={layer.geometry}
      material={layer.material}
    />
  );
}

function ClassicSoftCirclePoints({
  positions,
  color,
  pointSize,
  opacity,
  blending,
  alphaTest,
  toneMapped,
  fog,
  renderOrder,
  animated,
  geometryKey
}: Required<
  Pick<
    SoftCirclePointsProps,
    "positions" | "color" | "pointSize" | "opacity" | "blending" | "alphaTest" | "toneMapped" | "fog" | "renderOrder"
  >
> &
  Pick<SoftCirclePointsProps, "geometryKey"> & { opacity: number | LiveOpacity; animated: boolean }) {
  const { geometry, material } = useMemo(() => {
    const bufferGeometry = new BufferGeometry();
    bufferGeometry.setAttribute("position", new Float32BufferAttribute(positions, POSITION_COMPONENTS));
    const pointsMaterial = new PointsMaterial({
      color: new Color(color),
      size: pointSize,
      transparent: true,
      opacity: currentOpacity(opacity),
      map: getSoftCircleTexture() ?? undefined,
      alphaTest,
      blending,
      toneMapped,
      fog,
      depthWrite: false,
      sizeAttenuation: true
    });
    return { geometry: bufferGeometry, material: pointsMaterial };
    // `opacity` is written every frame below, for the reason the node path
    // gives: rebuilding the material for a pulse recompiles its program.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alphaTest, blending, color, fog, pointSize, positions, toneMapped]);

  useEffect(() => {
    return () => {
      material.dispose();
      geometry.dispose();
    };
  }, [geometry, material]);

  useFrame(() => {
    material.opacity = currentOpacity(opacity);
    if (animated) {
      geometry.getAttribute("position").needsUpdate = true;
    }
  });

  return <points key={geometryKey} frustumCulled={false} renderOrder={renderOrder} geometry={geometry} material={material} />;
}

export function SoftCirclePoints({
  positions,
  color,
  pointSize,
  opacity,
  blending = NormalBlending,
  alphaTest = DEFAULT_ALPHA_TEST,
  toneMapped = true,
  fog = true,
  renderOrder = DEFAULT_RENDER_ORDER,
  animated = false,
  geometryKey
}: SoftCirclePointsProps) {
  const nodeModules = useNodeMaterialModules();
  const circleTexture = getSoftCircleTexture();

  if (nodeModules && circleTexture) {
    return (
      <NodeSoftCircleSprites
        positions={positions}
        color={color}
        pointSize={pointSize}
        opacity={opacity}
        blending={blending}
        alphaTest={alphaTest}
        toneMapped={toneMapped}
        fog={fog}
        renderOrder={renderOrder}
        animated={animated}
        modules={nodeModules}
        circleTexture={circleTexture}
      />
    );
  }

  return (
    <ClassicSoftCirclePoints
      positions={positions}
      color={color}
      pointSize={pointSize}
      opacity={opacity}
      blending={blending}
      alphaTest={alphaTest}
      toneMapped={toneMapped}
      fog={fog}
      renderOrder={renderOrder}
      animated={animated}
      geometryKey={geometryKey}
    />
  );
}
