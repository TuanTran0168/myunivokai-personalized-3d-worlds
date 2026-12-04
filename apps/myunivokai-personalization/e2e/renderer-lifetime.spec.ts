import { test, expect, type Page } from "@playwright/test";
import { waitForSceneReveal } from "./sceneReveal";

/**
 * WHAT HAPPENS TO THE OLD RENDERER, WHICH NOTHING IN THIS REPOSITORY ASKED
 * BEFORE.
 *
 * Every other spec here photographs ONE scene. This app's characteristic motion
 * is the opposite — a visitor changing world after world — so the interesting
 * question is not what the first mount draws but what the tenth one costs, and
 * that had never been measured.
 *
 * WHEN THIS WAS WRITTEN the app tore the whole `<Canvas>` down and built
 * another for every world AND every form edit, and this file counted the
 * devices that left behind. It no longer does (see the note on
 * `sceneInstanceKey` in `UniverseCanvas`), which changes what a healthy number
 * looks like here but not what the file is for: the device count is still the
 * one reading that cannot be argued with.
 *
 * It was reported as "switching universe, forest, ocean and changing a form
 * option makes the 3D load extremely laggy and freeze", with three
 * `GPUValidationError`s attached. Both halves are one question, and this is the
 * instrument for it.
 *
 * # The two assertions, and why each one is the honest form of the report
 *
 * **Devices requested against devices destroyed.** `WebGPURenderer.dispose()`
 * destroys its `GPUDevice` and nothing else does, so a count that only goes up
 * IS the leak — no inference, no profiler, no judgement about what "laggy"
 * means. Run against a production build with the fix reverted, this reported
 * **11 requested and 0 destroyed**; with it, 9 requested and 8 destroyed.
 *
 * **Zero uncaptured validation errors.** A `GPUValidationError` does not throw
 * and does not stop the frame: it writes a console line and the driver drops
 * the command buffer. So a scene can be failing every frame while every
 * screenshot in this suite passes — the same blind spot
 * `gl-driver-errors.spec.ts` was written for on the WebGL side, in the API that
 * now serves every visitor. The same negative control counted **1124 of them**:
 * 554 depth-attachment size mismatches, 562 invalid command buffers following
 * from those, 9 mismatched resolve targets.
 *
 * # Where this can run, which is one project
 *
 * The `webgpu` project only. `desktop` and `mobile` pin SwiftShader, which has
 * no WebGPU at all: there is no `GPUDevice` to count and no validation layer to
 * listen to, so both assertions would pass vacuously on a backend that cannot
 * exhibit either failure.
 *
 * NOT IN CI, like everything else here — this project runs no Playwright in CI
 * (`agent-system/rules/ci-quality-gates.md`).
 */

/** The messages three prints when the WebGPU validation layer rejects work. */
const WEBGPU_ERROR_PATTERN = /GPUValidationError|GPUOutOfMemoryError|GPUInternalError/;

const SCENE_SETTLE_MILLISECONDS = 3_000;
const CANVAS_ARRIVAL_MILLISECONDS = 120_000;
const LIFETIME_TIMEOUT_MILLISECONDS = 600_000;

const NICKNAME_PLACEHOLDER = "e.g. Neo";
/** See the assertion that reads it for why this is 1 and used to be "more than 3". */
const GRAPHICS_DEVICES_PER_SESSION = 1;

/**
 * Counts every `GPUDevice` this page asks for and every one it destroys, by
 * wrapping the two calls before any application code runs.
 *
 * Wrapping `requestAdapter` rather than reaching for the renderer is
 * deliberate: the renderers this counts are the ones the page has ALREADY
 * dropped, so there is nothing left to ask. The adapter is the only place every
 * device passes through.
 */
const COUNT_GRAPHICS_DEVICES = () => {
  // Typed here rather than reached for through `lib.dom`: this repository's
  // tsconfig has no WebGPU types, and `webgpuSupport.ts` declares the same
  // shape by hand for the same reason.
  type CountedDevice = { destroy: () => void };
  type CountedAdapter = { requestDevice: (...deviceArguments: unknown[]) => Promise<CountedDevice> };
  type CountedGraphics = { requestAdapter: (...adapterArguments: unknown[]) => Promise<CountedAdapter | null> };

  const counters = { requested: 0, destroyed: 0 };
  (window as unknown as { __graphicsDevices: typeof counters }).__graphicsDevices = counters;

  const graphics = (navigator as unknown as { gpu?: CountedGraphics }).gpu;
  if (!graphics) {
    return;
  }
  const requestAdapter = graphics.requestAdapter.bind(graphics);
  graphics.requestAdapter = async (...adapterArguments: unknown[]) => {
    const adapter = await requestAdapter(...adapterArguments);
    if (!adapter) {
      return adapter;
    }
    const requestDevice = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = async (...deviceArguments: unknown[]) => {
      const device = await requestDevice(...deviceArguments);
      counters.requested += 1;
      const destroy = device.destroy.bind(device);
      device.destroy = () => {
        counters.destroyed += 1;
        destroy();
      };
      return device;
    };
    return adapter;
  };
};

type GraphicsDeviceCounts = { requested: number; destroyed: number };

async function graphicsDeviceCounts(page: Page): Promise<GraphicsDeviceCounts> {
  return page.evaluate(
    () => (window as unknown as { __graphicsDevices: GraphicsDeviceCounts }).__graphicsDevices
  );
}

async function settleAfterChange(page: Page) {
  await waitForSceneReveal(page);
  // Past the reveal AND past fiber's own teardown, which it delays by 500 ms
  // and which is when the disposals this counts actually land.
  await page.waitForTimeout(SCENE_SETTLE_MILLISECONDS);
}

test("switching worlds and editing the form neither leaks a device nor upsets the validation layer", async ({
  page
}) => {
  test.setTimeout(LIFETIME_TIMEOUT_MILLISECONDS);

  const graphicsErrors: string[] = [];
  await page.addInitScript(COUNT_GRAPHICS_DEVICES);
  page.on("console", (message) => {
    const text = message.text();
    if (WEBGPU_ERROR_PATTERN.test(text)) {
      graphicsErrors.push(text);
    }
  });

  await page.goto("/");
  await page.locator("canvas[data-engine]").waitFor({ timeout: CANVAS_ARRIVAL_MILLISECONDS });
  await settleAfterChange(page);

  // The reported sequence, and the forest edits are the load-bearing part of
  // it: remounting a family ONTO ITSELF is what re-uses the process-wide HDRI
  // cache, which is what used to take the live renderer's PMREM with it.
  await page.getByRole("button", { name: "Forest" }).click();
  await settleAfterChange(page);
  await page.getByPlaceholder(NICKNAME_PLACEHOLDER).fill("Tuan");
  await settleAfterChange(page);
  await page.getByRole("button", { name: "Music", exact: true }).click();
  await settleAfterChange(page);
  await page.getByRole("button", { name: "Ocean" }).click();
  await settleAfterChange(page);
  await page.getByRole("button", { name: "Universe" }).click();
  await settleAfterChange(page);
  await page.getByRole("button", { name: "Art", exact: true }).click();
  await settleAfterChange(page);

  const devices = await graphicsDeviceCounts(page);
  console.log(`graphics devices: ${devices.requested} requested, ${devices.destroyed} destroyed`);
  console.log(`validation errors: ${graphicsErrors.length}`);

  expect(
    graphicsErrors,
    "The WebGPU validation layer rejected work while the visitor changed worlds. None of this throws, " +
      "so every screenshot in this suite would still pass:\n" +
      Array.from(new Set(graphicsErrors))
        .map((error) => `  ${error}`)
        .join("\n")
  ).toEqual([]);

  // One device is expected to survive: the renderer currently on screen. Every
  // earlier one belongs to a canvas React has already removed.
  expect(
    devices.requested - devices.destroyed,
    `${devices.requested} GPU devices were created and ${devices.destroyed} destroyed, so ` +
      `${devices.requested - devices.destroyed} are still alive. Exactly one should be — the renderer drawing ` +
      "right now. Each of the others holds a pipeline cache, a bind-group cache and every texture it uploaded."
  ).toBeLessThanOrEqual(1);

  /**
   * ONE DEVICE FOR THE WHOLE SESSION, AND THIS ASSERTION USED TO SAY THE
   * OPPOSITE.
   *
   * Until 2026-09-21 it read `expect(devices.requested).toBeGreaterThan(3)`,
   * with the reason "this flow is supposed to remount the canvas repeatedly;
   * creating one device means the clicks did not land, not that the app got
   * cheaper". That was the correct guard for an app whose `<Canvas>` was keyed
   * on the world: a run that stopped remounting would have passed the leak
   * assertion above by never exercising it.
   *
   * The graphics host now outlives every world drawn on it, so this flow —
   * three family changes, a nickname, two style pickers — is supposed to build
   * exactly one device and destroy none of it until the page goes. The guard
   * that the clicks landed moved to where it belongs and has been there all
   * along: `settleAfterChange` waits for each scene to reveal itself, so a
   * click that did not land fails this test by timing out rather than by a
   * device count.
   *
   * A number above one here means a world change rebuilt the host, which is
   * the regression `world-change-cost.spec.ts` asserts against directly.
   */
  expect(
    devices.requested,
    `${devices.requested} GPU devices were created across one session. The canvas is built once and kept, so ` +
      "every device past the first is a world change that tore down the host: a fresh adapter, every texture " +
      "re-uploaded and every pipeline recompiled, for a canvas that never had to go."
  ).toBe(GRAPHICS_DEVICES_PER_SESSION);
});
