import { expect, test, type Page } from "@playwright/test";
import {
  megabytesOf,
  type GraphicsResidency
} from "../src/features/scene-renderers/shared/graphicsResidency";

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
 * A world change must build NO renderer at all — see the constant, which was 1
 * until the graphics host stopped being keyed on the world. The shape of the
 * argument has not changed: the destination scene is mounted once, and every
 * renderer built for it past the ones already alive is waste.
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
 *
 * # The canvas is still being presented after the change
 *
 * Both assertions above passed for a whole branch while the canvas was DEAD.
 * The scene still capture left the renderer's `_renderTarget` on its own target
 * (`SceneStillBridge.tsx` carries the mechanism), so from the first world change
 * on, every frame was drawn — 167 a second, into an offscreen `rgba8unorm`
 * target — and none reached the screen: zero canvas presents per second against
 * 165 before the change, the previous world frozen under the new one's labels.
 * No renderer was built and nothing leaked, so neither number moved.
 *
 * On the WebGPU backend a frame that reaches the canvas is a frame that asked
 * `GPUCanvasContext.getCurrentTexture()` for its texture, so that call is the
 * present counter. A settled world with a running frame loop asks it every
 * frame; one that asks it zero times in a second is the regression.
 */

/**
 * The one number this file asserts. See the header.
 *
 * **It was 1 until 2026-09-21 and it is now 0.** The comment above still stands
 * word for word — a world change mounts one scene and there is nothing for a
 * second renderer to be — but the count it produced was 1 because the
 * `<Canvas>` was keyed on the world. It no longer is: the graphics host outlives
 * every world drawn on it, and the only thing that rebuilds it is a renderer
 * decision that has actually changed, which on this flow never happens.
 *
 * So the assertion inverts and keeps its meaning. One renderer per change used
 * to mean "nothing wasted". Zero now means "nothing rebuilt", and a 1 appearing
 * here would mean the host key moved for a world, which is the regression this
 * file exists to catch.
 */
const RENDERERS_BUILT_PER_WORLD_CHANGE = 0;

/**
 * How much more the renderer may be holding after a SECOND visit to a family
 * than it was holding after the first.
 *
 * This is the assertion that a persistent host needs and a remounting one never
 * did: while the canvas was rebuilt per world, a leak was collected by the
 * teardown and could not accumulate. It can now, and the first
 * persistent-canvas prototype was reverted for exactly that — six family
 * switches took geometries from 58 to 323, textures from 37 to 214 and programs
 * from 26 to 361.
 *
 * Forest, ocean, universe, forest: the fourth change returns to a family whose
 * every asset is already in drei's process-wide cache and whose environment
 * prefilter the renderer still holds. A second visit that costs materially more
 * than the first is a world that did not let go of the one before it.
 *
 * Not 1.0, because a revisit is legitimately not free: the ambient soundscape,
 * the adaptive pixel ratio and the post chain's own targets all settle at their
 * own pace, and two of the three families between them touch the same shared
 * textures.
 *
 * **The number is set from three measurements rather than chosen.** It was
 * 1.25 for one run, which was a placeholder wide enough to let the first
 * reading through and see what it said:
 *
 *   before the post chain freed its render targets   979.9 -> 1087.7 MB   1.110
 *   after it                                         970.8 -> 1004.5 MB   1.035
 *
 * So the ceiling has to sit below 1.110 or it cannot fail on the bug it was
 * written for, and far enough above 1.035 that an adaptive-resolution step or a
 * differently-timed reading does not fail a healthy run. 1.10 is both, with
 * roughly twice the observed growth as headroom. Move it DOWN when the
 * remaining growth is understood, never up to make a run pass.
 */
const FOREST_REVISIT_RESIDENCY_CEILING = 1.1;

/**
 * How long the present counter is read for after a world has settled. One
 * second is about 60 to 165 frames on a healthy run and zero on the broken one,
 * so the window does not need to be long to tell them apart.
 */
const CANVAS_PRESENT_SAMPLE_MILLISECONDS = 1_000;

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
  const state: { renderersBuiltAt: number[]; longTasks: LongTask[]; canvasPresents: number } = {
    renderersBuiltAt: [],
    longTasks: [],
    canvasPresents: 0
  };
  (window as unknown as { __worldChange: typeof state }).__worldChange = state;

  // A counter rather than a timestamp per call: this fires every frame for the
  // length of the run. See the header for why this call is a present.
  const canvasContextPrototype = (
    window as unknown as { GPUCanvasContext?: { prototype: { getCurrentTexture: (...args: unknown[]) => unknown } } }
  ).GPUCanvasContext?.prototype;
  if (canvasContextPrototype) {
    const originalGetCurrentTexture = canvasContextPrototype.getCurrentTexture;
    canvasContextPrototype.getCurrentTexture = function countedGetCurrentTexture(this: unknown, ...args: unknown[]) {
      state.canvasPresents += 1;
      return originalGetCurrentTexture.apply(this, args);
    };
  }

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

/**
 * What the renderer is holding right now, through the probe the harness build
 * mounts on every visit. `null` where the probe is not there to answer.
 */
async function readResidency(page: Page): Promise<GraphicsResidency | null> {
  return page.evaluate(() => {
    const probe = (window as unknown as { __graphicsResidency?: () => unknown }).__graphicsResidency;
    return (probe ? probe() : null) as never;
  });
}

/**
 * What the pipeline count is made of. See `graphicsResidency.ts` — the count
 * alone cannot say whether it is shader programs or the states they are drawn
 * under, and those two have completely different remedies.
 */
async function readPipelineBreakdown(page: Page) {
  return page.evaluate(() => {
    const probe = (window as unknown as { __pipelineCacheBreakdown?: () => unknown }).__pipelineCacheBreakdown;
    return (probe ? probe() : null) as never;
  }) as Promise<{
    pipelines: number;
    distinctPrograms: number;
    distinctRenderTargetStates: number;
    distinctObjectStates: number;
    programsPerRenderTargetState: { renderTargetState: string; programs: number }[];
  } | null>;
}

/** How many drawable objects the scene holds, split by kind. See the call site. */
async function readSceneObjectCounts(page: Page) {
  return page.evaluate(() => {
    const probe = (window as unknown as { __sceneObjectCounts?: () => unknown }).__sceneObjectCounts;
    return (probe ? probe() : null) as never;
  }) as Promise<{
    instancedMeshes: number;
    plainMeshes: number;
    skinnedMeshes: number;
    pointsAndLines: number;
    drawable: number;
  } | null>;
}

/** How many times the canvas was presented over one sample window, from now. */
async function countCanvasPresentsOverSample(page: Page): Promise<number> {
  const readPresents = () =>
    page.evaluate(
      () => (window as unknown as { __worldChange: { canvasPresents: number } }).__worldChange.canvasPresents
    );
  const presentsBefore = await readPresents();
  await page.waitForTimeout(CANVAS_PRESENT_SAMPLE_MILLISECONDS);
  return (await readPresents()) - presentsBefore;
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

  // Read on the first world before any change, so that a zero after a change
  // can only mean the change stopped it. A first world that presents nothing is
  // a backend that never calls `getCurrentTexture` — the WebGL2 fallback — and
  // there this counter has nothing to say, which is reported rather than failed.
  const presentsOnFirstWorld = await countCanvasPresentsOverSample(page);
  const countsCanvasPresents = presentsOnFirstWorld > 0;
  console.log(
    countsCanvasPresents
      ? `  first world: ${presentsOnFirstWorld} canvas presents in ${CANVAS_PRESENT_SAMPLE_MILLISECONDS} ms`
      : "  first world: no canvas presents counted — not the WebGPU backend, so the present check is skipped"
  );

  // The reported sequence, and then a family already visited once: a warm
  // change and a cold one are different questions and the count answers both.
  const residencyAfterEachChange: (GraphicsResidency | null)[] = [];
  for (const family of ["Forest", "Ocean", "Universe", "Forest"]) {
    const report = await measureWorldChange(page, family);
    const residency = await readResidency(page);
    residencyAfterEachChange.push(residency);
    // Printed per change, not only for the pair the assertion reads. The
    // sequence visits three families before it comes back, so a forest that
    // grew is not evidence the FOREST leaked — this row is what says which of
    // the three did not let go.
    if (residency?.bytes) {
      console.log(
        `  ${family.padEnd(9)} holding ${String(megabytesOf(residency.bytes.total)).padStart(7)} MB` +
          ` · pipelines ${String(residency.pipelines).padStart(4)}` +
          ` · textures ${String(residency.objects?.textures).padStart(4)}` +
          ` · geometries ${String(residency.objects?.geometries).padStart(4)}` +
          ` · render targets ${String(residency.objects?.renderTargets).padStart(3)}` +
          ` · programs ${String(residency.objects?.programs).padStart(4)}`
      );
    }
    const breakdown = await readPipelineBreakdown(page);
    if (breakdown) {
      console.log(
        `  ${" ".repeat(9)} of which ${String(breakdown.distinctPrograms).padStart(4)} shader programs` +
          ` × ${String(breakdown.distinctRenderTargetStates).padStart(2)} render-target states` +
          ` × ${String(breakdown.distinctObjectStates).padStart(4)} object states`
      );
      console.log(
        `  ${" ".repeat(9)} programs per pass (largest first): ` +
          breakdown.programsPerRenderTargetState
            .map((pass) => `${pass.programs}×[${pass.renderTargetState}]`)
            .join("  ")
      );
    }
    // Printed beside the program count because it is what the program count is
    // MADE of: `RenderObject.getCacheKey` puts every InstancedMesh's own uuid
    // into the node builder cache key, so each one costs a program of its own
    // however much it shares. See `graphicsResidency.ts`.
    const objectCounts = await readSceneObjectCounts(page);
    if (objectCounts) {
      console.log(
        `  ${" ".repeat(9)} drawing ${String(objectCounts.drawable).padStart(4)} objects:` +
          ` ${String(objectCounts.instancedMeshes).padStart(4)} instanced` +
          ` · ${String(objectCounts.plainMeshes).padStart(4)} plain` +
          ` · ${String(objectCounts.skinnedMeshes).padStart(3)} skinned` +
          ` · ${String(objectCounts.pointsAndLines).padStart(3)} points/lines`
      );
    }
    expect(
      report.renderersBuilt,
      `Changing to ${family} built ${report.renderersBuilt} renderers. The graphics host outlives every world ` +
        "drawn on it, so a renderer built here is a whole GPU device, every texture re-uploaded and every " +
        "pipeline recompiled, for a scene the visitor is already looking at. It also makes `onSceneReady` " +
        `fire for the wrong canvas. Built at: ${report.builtAt.join(", ")} ms after the click`
    ).toBe(RENDERERS_BUILT_PER_WORLD_CHANGE);

    if (countsCanvasPresents) {
      const presentsAfterChange = await countCanvasPresentsOverSample(page);
      console.log(
        `  ${" ".repeat(9)} ${presentsAfterChange} canvas presents in ${CANVAS_PRESENT_SAMPLE_MILLISECONDS} ms`
      );
      expect(
        presentsAfterChange,
        `After changing to ${family} the canvas was presented ${presentsAfterChange} times in ` +
          `${CANVAS_PRESENT_SAMPLE_MILLISECONDS} ms, against ${presentsOnFirstWorld} on the first world. The frame ` +
          "loop is drawing somewhere other than the screen — the last time, into the scene still capture's target, " +
          "because a capture left `_renderTarget` set (see `SceneStillBridge.tsx`)."
      ).toBeGreaterThan(0);
    }
  }

  // The leak question, which only a persistent host has to answer. See the
  // ceiling's own comment for why the fourth change is the one that answers it.
  const afterFirstForest = residencyAfterEachChange[0];
  const afterSecondForest = residencyAfterEachChange[3];
  if (!afterFirstForest?.bytes || !afterSecondForest?.bytes) {
    throw new Error(
      "The residency probe answered null, so this run measured nothing about leaking. Either " +
        "NEXT_PUBLIC_PARITY_HARNESS is unset in the server under test, or `readGraphicsResidency` no longer " +
        "recognises this renderer — a three.js upgrade renaming `info.memory` would do it. A run that cannot " +
        "read the number must fail rather than pass quietly."
    );
  }
  const firstVisitBytes = afterFirstForest.bytes.total;
  const secondVisitBytes = afterSecondForest.bytes.total;
  console.log(
    `  forest residency: ${megabytesOf(firstVisitBytes)} MB on the first visit, ` +
      `${megabytesOf(secondVisitBytes)} MB on the second ` +
      `(pipelines ${afterFirstForest.pipelines} -> ${afterSecondForest.pipelines}, ` +
      `textures ${afterFirstForest.objects?.textures} -> ${afterSecondForest.objects?.textures}, ` +
      `geometries ${afterFirstForest.objects?.geometries} -> ${afterSecondForest.objects?.geometries})`
  );
  expect(
    secondVisitBytes,
    `The renderer held ${megabytesOf(firstVisitBytes)} MB after the first forest and ` +
      `${megabytesOf(secondVisitBytes)} MB after the second. The same forest, on a host that was not rebuilt ` +
      "in between — so the difference is what the ocean and the universe left behind, or a second copy of the " +
      "forest itself. This is the failure the first persistent-canvas prototype was reverted for."
  ).toBeLessThanOrEqual(firstVisitBytes * FOREST_REVISIT_RESIDENCY_CEILING);
});
