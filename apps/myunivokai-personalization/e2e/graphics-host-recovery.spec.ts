import { expect, test } from "@playwright/test";
import { waitForSceneReveal } from "./sceneReveal";

/**
 * WHAT HAPPENS WHEN A FRAME THROWS, WHICH UNTIL 2026-09-21 WAS "NOTHING, EVER
 * AGAIN".
 *
 * The owner reported this with the page frozen behind it:
 *
 * ```txt
 * Uncaught TypeError: Failed to execute 'setIndexBuffer' on 'GPURenderPassEncoder':
 * parameter 1 is not of type 'GPUBuffer'.
 * ```
 *
 * An exception inside the animation frame stops the loop. The canvas keeps
 * showing the last frame it managed, so the page looks rendered and answers
 * nothing — and the machine it was reported from locked up.
 *
 * # What this test does NOT do
 *
 * **It does not reproduce the corruption, because nothing here can.** Three
 * attempts against the development server the owner reported from — twelve
 * world changes, a nickname and six form chips, six Fast Refresh cycles over
 * the forest's own modules — produced zero uncaught errors. The cause is open
 * and is recorded as open in `graphicsRenderFailure.ts`.
 *
 * So this test injects the failure rather than provoking it, and asserts the
 * only half that IS understood: that the app now recovers from one. The
 * injection is an `ErrorEvent` carrying the reported message, dispatched on
 * `window`, which is exactly the event the browser raises for an uncaught throw
 * inside a `requestAnimationFrame` callback — the same path, the same listener,
 * the same handler.
 *
 * # Why the assertion is "a renderer was built" rather than "a pixel changed"
 *
 * The recovery IS a rebuild: the graphics host key moves, React replaces the
 * `<Canvas>`, and a new renderer takes over. `data-engine` is the attribute
 * three writes on the canvas it is given, so a canvas that gets one is a
 * renderer that was built. Counting distinct canvases that receive it is the
 * same instrument `world-change-cost.spec.ts` uses, and its header explains why
 * two earlier drafts of that counter were wrong.
 *
 * And then the scene has to come back, which is the part a visitor would
 * notice: `waitForSceneReveal` fails if the rebuilt host never draws.
 *
 * # Where this runs
 *
 * The `webgpu` project, on real hardware, because the renderer every visitor
 * gets is the node renderer and SwiftShader has no WebGPU. NOT IN CI, like
 * everything else in this folder (`agent-system/rules/ci-quality-gates.md`).
 */

/** Verbatim from the owner's console. See the header. */
const REPORTED_FRAME_FAILURE_MESSAGE =
  "Uncaught TypeError: Failed to execute 'setIndexBuffer' on 'GPURenderPassEncoder': " +
  "parameter 1 is not of type 'GPUBuffer'.";

/** An error with no graphics interface in it, which must buy nothing. */
const ORDINARY_APPLICATION_ERROR_MESSAGE = "TypeError: Cannot read properties of null (reading 'nickname')";

const RENDERERS_BEFORE_ANY_FAILURE = 1;
const RENDERERS_AFTER_ONE_FRAME_FAILURE = 2;

const CANVAS_ARRIVAL_MILLISECONDS = 120_000;
const RECOVERY_TIMEOUT_MILLISECONDS = 120_000;
const RECOVERY_SETTLE_MILLISECONDS = 3_000;
const SPEC_TIMEOUT_MILLISECONDS = 600_000;

/** One entry per canvas that is given a renderer. See the header. */
const COUNT_RENDERERS_BUILT = () => {
  const state = { renderersBuilt: 0 };
  (window as unknown as { __hostRecovery: typeof state }).__hostRecovery = state;
  const canvasesAlreadyCounted = new WeakSet<Node>();
  // Observing `document` and not `document.documentElement`: an init script
  // runs before the parser has created `<html>`, and `observe(null, …)` throws.
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type !== "attributes" || canvasesAlreadyCounted.has(record.target)) {
        continue;
      }
      canvasesAlreadyCounted.add(record.target);
      state.renderersBuilt += 1;
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-engine"] });
};

test("a frame the graphics API refuses rebuilds the host instead of ending the session", async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== "webgpu",
    "the shipped renderer is the node renderer and the two SwiftShader projects have no WebGPU"
  );
  test.setTimeout(SPEC_TIMEOUT_MILLISECONDS);
  await page.addInitScript(COUNT_RENDERERS_BUILT);

  await page.goto("/");
  await page.locator("canvas[data-engine]").waitFor({ timeout: CANVAS_ARRIVAL_MILLISECONDS });
  await waitForSceneReveal(page);

  const renderersBuilt = () =>
    page.evaluate(() => (window as unknown as { __hostRecovery: { renderersBuilt: number } }).__hostRecovery.renderersBuilt);

  expect(
    await renderersBuilt(),
    "The page should have built exactly one renderer before anything was injected. A different number means " +
      "this test is measuring something other than the recovery."
  ).toBe(RENDERERS_BEFORE_ANY_FAILURE);

  // FIRST, the control. A rebuild is a new adapter, a new device and every
  // texture re-uploaded; an ordinary application bug must never buy one, and a
  // test that only injected the matching message would not notice if the
  // handler had stopped discriminating.
  await page.evaluate((message) => {
    window.dispatchEvent(new ErrorEvent("error", { message }));
  }, ORDINARY_APPLICATION_ERROR_MESSAGE);
  await page.waitForTimeout(RECOVERY_SETTLE_MILLISECONDS);

  expect(
    await renderersBuilt(),
    "An ordinary application error rebuilt the graphics host. Every uncaught TypeError in the app would then " +
      "cost the visitor a full renderer teardown and rebuild."
  ).toBe(RENDERERS_BEFORE_ANY_FAILURE);

  // AND NOW the reported one.
  await page.evaluate((message) => {
    window.dispatchEvent(new ErrorEvent("error", { message }));
  }, REPORTED_FRAME_FAILURE_MESSAGE);

  await expect
    .poll(renderersBuilt, {
      timeout: RECOVERY_TIMEOUT_MILLISECONDS,
      message:
        "A frame the graphics API refused did not rebuild the graphics host. Before the host outlived the " +
        "world this healed itself at the next click, because the canvas was rebuilt per world; it cannot any " +
        "more, so a renderer left in this state ends the session with a page that looks rendered and answers " +
        "nothing."
    })
    .toBe(RENDERERS_AFTER_ONE_FRAME_FAILURE);

  // The half a visitor would actually notice: the rebuilt host has to draw.
  await waitForSceneReveal(page);
});
