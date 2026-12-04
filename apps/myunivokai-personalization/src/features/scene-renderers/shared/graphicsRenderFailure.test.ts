import { describe, expect, it } from "vitest";
import {
  MAXIMUM_GRAPHICS_HOST_REBUILDS,
  graphicsHostRebuildSuffix,
  isGraphicsApiFailureMessage
} from "./graphicsRenderFailure";

/**
 * The one thing these tests are really pinning: an app bug must not buy a
 * graphics host rebuild, and the frame the owner actually reported must.
 */

/** Verbatim from the owner's console, which is the case this module exists for. */
const REPORTED_FAILURE_MESSAGE =
  "Uncaught TypeError: Failed to execute 'setIndexBuffer' on 'GPURenderPassEncoder': " +
  "parameter 1 is not of type 'GPUBuffer'.";

describe("which uncaught errors mean the renderer cannot draw any more", () => {
  it("recognises the reported frame failure", () => {
    expect(isGraphicsApiFailureMessage(REPORTED_FAILURE_MESSAGE)).toBe(true);
  });

  it("recognises a destroyed texture reaching a submit", () => {
    // The shape `threejs-scene-architecture.md` records from the HDRI/PMREM
    // trap, reported against the resource rather than the encoder.
    expect(
      isGraphicsApiFailureMessage('GPUValidationError: Destroyed texture [GPUTexture "PMREM.cubeUv"] used in a submit.')
    ).toBe(true);
  });

  it("recognises a classic-path context failure", () => {
    expect(
      isGraphicsApiFailureMessage("Failed to execute 'drawElements' on 'WebGL2RenderingContext': no buffer bound")
    ).toBe(true);
  });

  it("does NOT recognise an ordinary application error", () => {
    // A rebuild is a new adapter, a new device and every texture re-uploaded.
    // A typo in a click handler must never cost one.
    expect(isGraphicsApiFailureMessage("TypeError: Cannot read properties of null (reading 'nickname')")).toBe(false);
    expect(isGraphicsApiFailureMessage("ResizeObserver loop completed with undelivered notifications.")).toBe(false);
    expect(isGraphicsApiFailureMessage("Failed to fetch")).toBe(false);
  });

  it("does NOT recognise an absent message", () => {
    expect(isGraphicsApiFailureMessage(undefined)).toBe(false);
    expect(isGraphicsApiFailureMessage(null)).toBe(false);
    expect(isGraphicsApiFailureMessage("")).toBe(false);
  });
});

describe("the key suffix a rebuild adds", () => {
  it("is empty for a page that never failed", () => {
    // Every healthy session, which is almost all of them: the key has to be
    // exactly what it was before this module existed, or everyone pays a
    // remount for a recovery nobody needed.
    expect(graphicsHostRebuildSuffix(0)).toBe("");
  });

  it("is distinct for each rebuild, so React actually rebuilds", () => {
    const suffixes = new Set<string>();
    for (let rebuildCount = 0; rebuildCount <= MAXIMUM_GRAPHICS_HOST_REBUILDS; rebuildCount += 1) {
      suffixes.add(graphicsHostRebuildSuffix(rebuildCount));
    }
    expect(suffixes.size).toBe(MAXIMUM_GRAPHICS_HOST_REBUILDS + 1);
  });

  it("stops well inside the page's one free GPU-process crash", () => {
    // §11.2: a second crash within two minutes makes `requestAdapter()` return
    // null for the origin, and reloading does not lift it. A rebuild budget
    // that grew would spend exactly that.
    expect(MAXIMUM_GRAPHICS_HOST_REBUILDS).toBeLessThanOrEqual(2);
  });
});
