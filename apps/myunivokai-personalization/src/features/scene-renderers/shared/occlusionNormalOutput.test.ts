import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as webgpu from "three/webgpu";
import * as tsl from "three/tsl";
import { buildSceneOutputsForOcclusion, leavesTheSurfaceBehindInPlace, normalWrittenBy } from "./occlusionNormalOutput";
import type { NodeMaterialModules } from "./nodeMaterials";
import { buildSoftCirclePointsNodeLayer } from "./softCirclePointsMaterial";

const modules = { webgpu, tsl } as unknown as NodeMaterialModules;

/** Reports what the attachment is given, instead of building a graph for it. */
const SURFACE_NORMAL = "the surface normal";
const recordingTsl = {
  normalView: SURFACE_NORMAL,
  vec4: (...components: unknown[]) => components
} as unknown as NodeMaterialModules["tsl"];

describe("the normal the ambient occlusion reads", () => {
  it("is left alone by a transparent draw that leaves no depth", () => {
    expect(leavesTheSurfaceBehindInPlace({ transparent: true, depthWrite: false })).toBe(true);
  });

  it.each([
    ["an opaque surface", { transparent: false, depthWrite: true }],
    ["a transparent surface that does write depth", { transparent: true, depthWrite: true }],
    ["the opaque sky dome, which is not blended", { transparent: false, depthWrite: false }]
  ])("is written by %s", (_, material) => {
    expect(leavesTheSurfaceBehindInPlace(material)).toBe(false);
    expect(normalWrittenBy(material, recordingTsl)).toEqual([SURFACE_NORMAL, 1]);
  });

  // The layer the bug was reported on, built the way the scene builds it, so
  // that changing its flags fails here rather than in a winter forest.
  it("is left alone by the snowflakes", () => {
    const layer = buildSoftCirclePointsNodeLayer(modules, {
      positions: new Float32Array(3),
      colorRgb: [1, 1, 1],
      pointSize: 1,
      initialOpacity: 1,
      blending: webgpu.NormalBlending,
      alphaTest: 0,
      toneMapped: true,
      fog: true,
      circleTexture: new webgpu.Texture()
    });
    // A CONSTANT, not the normal scaled by zero: a flake's normal is not a
    // number, and scaling keeps it that way.
    expect(normalWrittenBy(layer.material, recordingTsl)).toEqual([0, 0, 0, 0]);
    layer.dispose();
  });

  // The decision is worth nothing unless the scene pass is given it.
  it("is decided per material in the outputs the scene pass draws with", () => {
    type NormalOutput = (builder: { material: { transparent: boolean; depthWrite: boolean } }) => unknown;
    let normalOutput: NormalOutput | undefined;
    const outputs = { setBlendMode: () => outputs };
    buildSceneOutputsForOcclusion({
      webgpu,
      tsl: {
        ...recordingTsl,
        Fn: (decide: NormalOutput) => () => decide,
        mrt: ({ normal }: { normal: NormalOutput }) => {
          normalOutput = normal;
          return outputs;
        }
      }
    } as unknown as NodeMaterialModules);

    expect(normalOutput?.({ material: { transparent: true, depthWrite: false } })).toEqual([0, 0, 0, 0]);
    expect(normalOutput?.({ material: { transparent: false, depthWrite: true } })).toEqual([SURFACE_NORMAL, 1]);
  });

  it("is what the node post chain sets on its scene pass", () => {
    const chainSource = readFileSync(fileURLToPath(new URL("./NodePostEffects.tsx", import.meta.url)), "utf8");
    expect(chainSource).toMatch(/scenePass\.setMRT\(\s*buildSceneOutputsForOcclusion\(/);
  });

  // Without a blend mode three writes the attachment unblended, and the zero
  // above would itself be the hole.
  it("is blended, which is what makes writing zero alpha a no-op", () => {
    const outputs = buildSceneOutputsForOcclusion(modules);
    expect(outputs.getBlendMode("normal").blending).toBe(webgpu.MaterialBlending);
  });
});
