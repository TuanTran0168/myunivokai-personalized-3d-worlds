import { expect, test, type Page } from "@playwright/test";

/**
 * WHAT ONE WORLD CHANGE COSTS ON THE CREATE PAGE, AND HOW MANY RENDERERS IT
 * BUILDS TO GET THERE.
 *
 * Every other instrument here measures ONE mount: `first-mount-cost` opens a
 * world route with a pinned clock, `sustained-load` throws the first sixty
 * frames away, `renderer-lifetime` counts GPU devices over a whole session
 * rather than milliseconds within one change. The create page's characteristic
 * motion is none of those — it is a visitor pressing Forest, then Ocean, then
 * Universe, watching an animation each time — and it had never been measured.
 *
 * It was reported twice, in the same words both times: "switching worlds makes
 * the 3D load extremely laggy", then "it plays the animation and then it
 * freezes".
 *
 * # The assertion, and why it is a COUNT rather than a duration
 *
 * A world change must build exactly ONE renderer. Not a budget, not a ceiling —
 * one, because the destination scene is mounted once and there is nothing else
 * for a second one to be.
 *
 * It was two. Picking a family resets the world style in the same click,
 * `previewSeedFromInputs` includes the style, the seed is part of the
 * `<Canvas>` key, and the preview payload is debounced by 300 ms — so a third
 * of a second after the click, React tore down and rebuilt THE WORLD BEING
 * LEFT, in the middle of the departure animation that exists precisely so that
 * nothing runs on the main thread while a scene mounts
 * (`worldChangeStages.ts`). Measured on a production build with a real GPU, one
 * forest switch: the canvas count went 1 -> 0 -> 1 at 447/513 ms and again at
 * 810/871 ms.
 *
 * And the wasted mount was not only waste. `onSceneReady` fires once per canvas
 * and the page holds one boolean for it, so the discarded rebuild of the
 * OUTGOING world reported the DESTINATION ready — which is the condition
 * `WorldTransition` documents as "the hold ends after its floor and the arrival
 * unfolds a world that has not drawn itself". The freeze lands after the
 * animation because the mount does.
 *
 * A duration would not have caught any of that. The numbers move with the
 * machine; the count does not.
 *
 * # What is counted, and the two counters that were wrong first
 *
 * `data-engine` is the attribute three writes on the canvas it is given, and
 * what is counted is the number of DISTINCT CANVASES that are given one. A
 * canvas gets a renderer exactly once, so that number is the number of
 * renderers a world change built.
 *
 * Two earlier drafts of this counter were wrong, and both are worth recording
 * because the same traps are waiting for the next instrument:
 *
 *   - **Counting added `<canvas>` elements reported ZERO.** React inserts the
 *     canvas as part of a subtree, so a `MutationObserver` hands back the
 *     wrapper div as the added node and the canvas is merely inside it. The
 *     canvas also has no `data-engine` at insertion time, because the renderer
 *     that writes it has not been constructed yet.
 *   - **Counting `data-engine` WRITES reported two for one renderer.** The node
 *     renderer writes it twice: once in the `Renderer` constructor
 *     (`three.webgpu.js:66794`) and again when the backend configures the canvas
 *     context (`:84059`). The two landed 34 ms apart on a single canvas swap,
 *     which is the only reason it was caught rather than believed.
 *
 * Deduplicating by element answers the question asked and not a proxy for it.
 * It cannot see two renderers built on ONE canvas — a fault this app has had
 * (`nodeRendererOwnership.ts`) — and does not need to: `renderer-lifetime.spec.ts`
 * counts GPU devices, which is where that one shows up.
 *
 * # Where this runs
 *
 * The `webgpu` project, on real hardware, because the renderer every visitor
 * now gets is the node renderer and SwiftShader has no WebGPU at all. And a
 * production build: React's StrictMode double-mounts in development, which
 * makes the count two for a reason that is not this one.
 *
 * NOT IN CI, like everything else in this folder
 * (`agent-system/rules/ci-quality-gates.md`).
 */

/** The one number this file asserts. See the header. */
const CANVASES_GIVEN_A_RENDERER_PER_WORLD_CHANGE = 1;

const SETTLE_AFTER_ARRIVAL_MILLISECONDS = 4_000;
const FIRST_MOUNT_SETTLE_MILLISECONDS = 8_000;
const WORLD_CHANGE_TIMEOUT_MILLISECONDS = 900_000;
const PHASE_TIMEOUT_MILLISECONDS = 120_000;

/**
 * Records every renderer construction and every long task, from before any
 * application code runs.
 */
const INSTRUMENT_RENDERER_CONSTRUCTIONS = () => {
  type LongTask = { start: number; duration: number };
  const state: { renderersBuiltAt: number[]; longTasks: LongTask[] } = { renderersBuiltAt: [], longTasks: [] };
  (window as unknown as { __worldChange: typeof state }).__worldChange = state;

  // One entry per CANVAS, not per write: see the header for the renderer that
  // writes the attribute twice and the count that believed it.
  const canvasesAlreadyCounted = new WeakSet<Node>();
  // Observing `document`, not `document.documentElement`. An init script runs at
  // document START, before the parser has created `<html>`, so that property is
  // null and `observe(null, …)` throws — taking the rest of this function with
  // it and leaving every counter at zero. It did exactly that on the first run.
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type !== "attributes" || canvasesAlreadyCounted.has(record.target)) {
        continue;
      }
      canvasesAlreadyCounted.add(record.target);
      state.renderersBuiltAt.push(performance.now());
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-engine"] });

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.longTasks.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // No longtask support: the blocked figure below simply reads zero.
  }
};

type WorldChangeReport = {
  renderersBuilt: number;
  builtAt: number[];
  blockedMilliseconds: number;
  worstTaskMilliseconds: number;
};

async function reportBetween(page: Page, from: number, to: number): Promise<WorldChangeReport> {
  return page.evaluate(
    ([start, end]) => {
      type LongTask = { start: number; duration: number };
      const state = (window as unknown as {
        __worldChange: { renderersBuiltAt: number[]; longTasks: LongTask[] };
      }).__worldChange;
      const builtAt = state.renderersBuiltAt.filter((at) => at >= start && at <= end);
      const tasks = state.longTasks.filter((task) => task.start + task.duration > start && task.start < end);
      return {
        renderersBuilt: builtAt.length,
        builtAt: builtAt.map((at) => Math.round(at - start)),
        blockedMilliseconds: Math.round(
          tasks.reduce(
            (total, task) => total + Math.min(task.start + task.duration, end) - Math.max(task.start, start),
            0
          )
        ),
        worstTaskMilliseconds: Math.round(tasks.reduce((worst, task) => Math.max(worst, task.duration), 0))
      };
    },
    [from, to] as const
  );
}

async function measureWorldChange(page: Page, family: string): Promise<WorldChangeReport> {
  const transitionGround = page.locator(".world-loader-ground");
  const clickedAt = await page.evaluate(() => performance.now());
  // A substring match, not `exact`: each family button carries its description
  // ("Forest", then "A living forest of you") inside the same element, so its
  // accessible name is both lines.
  await page.getByRole("button", { name: new RegExp(`^${family}`) }).first().click();
  await transitionGround.waitFor({ state: "attached", timeout: PHASE_TIMEOUT_MILLISECONDS });
  await transitionGround.waitFor({ state: "detached", timeout: PHASE_TIMEOUT_MILLISECONDS });
  // Past the arrival, far enough that a late renderer lands inside the window
  // rather than after it — which is where the discarded one used to land.
  await page.waitForTimeout(SETTLE_AFTER_ARRIVAL_MILLISECONDS);
  const settledAt = await page.evaluate(() => performance.now());

  const report = await reportBetween(page, clickedAt, settledAt);
  console.log(
    `  ${family.padEnd(9)} ${String(Math.round(settledAt - clickedAt)).padStart(6)} ms` +
      ` · ${report.renderersBuilt} renderer built at ${report.builtAt.join(", ")} ms` +
      ` · blocked ${String(report.blockedMilliseconds).padStart(5)} ms` +
      ` · worst task ${String(report.worstTaskMilliseconds).padStart(4)} ms`
  );
  return report;
}

test("a world change gives one canvas a renderer, not two", async ({ page }, testInfo) => {
  // Guarded rather than left to the config's `testMatch`, which only names the
  // projects a file is ADDED to: `desktop` and `mobile` declare no match at
  // all, so every file in this folder runs on them too.
  test.skip(
    testInfo.project.name !== "webgpu",
    "the shipped renderer is the node renderer and the two SwiftShader projects have no WebGPU"
  );
  test.setTimeout(WORLD_CHANGE_TIMEOUT_MILLISECONDS);
  await page.addInitScript(INSTRUMENT_RENDERER_CONSTRUCTIONS);

  await page.goto("/");
  await page.locator("canvas[data-engine]").waitFor({ timeout: PHASE_TIMEOUT_MILLISECONDS });
  await page.waitForTimeout(FIRST_MOUNT_SETTLE_MILLISECONDS);

  // The reported sequence, and then a family already visited once: a warm
  // change and a cold one are different questions and the count answers both.
  for (const family of ["Forest", "Ocean", "Universe", "Forest"]) {
    const report = await measureWorldChange(page, family);
    expect(
      report.renderersBuilt,
      `Changing to ${family} built ${report.renderersBuilt} renderers. One world change mounts one scene, so ` +
        "every renderer past the first is a full teardown and rebuild — a new GPU device, every texture " +
        "re-uploaded, every pipeline recompiled — for a scene nobody is going to look at. It also makes " +
        `\`onSceneReady\` fire for the wrong canvas. Built at: ${report.builtAt.join(", ")} ms after the click`
    ).toBe(CANVASES_GIVEN_A_RENDERER_PER_WORLD_CHANGE);
  }
});
