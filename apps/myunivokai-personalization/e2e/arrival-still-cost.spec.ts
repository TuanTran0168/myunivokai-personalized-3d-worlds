import { test, expect, type Page } from "@playwright/test";
import natureWorld from "./fixtures/nature-world.json";
import universeWorld from "./fixtures/universe-world.json";
import oceanShallowWorld from "./fixtures/ocean-shallow-world.json";

/**
 * WHAT ONE STILL CAPTURE COSTS, AND WHERE THAT COST COMES FROM.
 *
 * Phase 0 of
 * `agent-system/research/webgpu-persistent-device-resource-lifecycle-research.md`.
 *
 * # The measurement that started this
 *
 * A forest world change on the create page costs 10023 ms from click to the
 * transition finishing. The destination scene is drawn and revealed at 1815 ms.
 * The 7413 ms in between the two is `WorldTransition` waiting for the ARRIVAL
 * STILL — a photograph of a world that is already finished and already on
 * screen, taken behind an opaque loader, on a main thread that is not blocked
 * and a panel that is delivering 165 fps.
 *
 * That cost sorted itself perfectly by post-processing chain:
 *
 *     ocean      11-26 ms    mounts no chain (UniverseCanvas.tsx:970)
 *     universe    1137 ms    NodePostEffects
 *     forest      3421 ms    NodePostEffects + ambient occlusion (already visited)
 *     forest      7413 ms    NodePostEffects + ambient occlusion (cold)
 *
 * and it exists at all only because the node renderer has no synchronous
 * readback. On the classic `WebGLRenderer` the same call is a `drawImage` of a
 * canvas that still holds its last frame (`sceneStill.ts:19-30`).
 *
 * # The hypothesis this file exists to settle
 *
 * `SceneStillBridge` draws one more frame into an offscreen `RenderTarget`
 * asking for `LinearSRGBColorSpace`, `stencilBuffer: false` and no `samples`
 * (`SceneStillBridge.tsx:104-116`), while the canvas renderer was constructed
 * with `samples: composerMultisamplingFor(...)` — a constructor-only value
 * (`three.webgpu.js:61642`). And three's pipeline cache key contains exactly
 * those three properties (`three.webgpu.js:85825-85854`):
 *
 *     utils.getSampleCountRenderContext( renderContext ),
 *     utils.getCurrentColorSpace( renderContext ),
 *     utils.getCurrentColorFormat( renderContext ),
 *     utils.getCurrentDepthStencilFormat( renderContext ),
 *
 * **If that is the mechanism, the capture builds a second pipeline for every
 * object it draws, and the pipeline count jumps across it.** A duration cannot
 * tell that apart from a slow readback. A count can.
 *
 * # Three captures, and between them they name the cause
 *
 * There are three candidate explanations and one run has to separate them, so
 * the capture is taken at three different moments:
 *
 *   **COLD** — straight after the scene's first frames, before the pinned clock
 *   is advanced. This is the create page's situation: `SceneReadySignal` fires
 *   on frame one, the transition asks for its still, and the forest is still
 *   deep in lazily creating pipelines as each object is first drawn
 *   (`first-mount-cost` measures its sixty frames at 8171 ms of wall clock
 *   against 815 ms of blocked main thread).
 *
 *   **WARM 1** — after sixty pinned frames, so every pipeline the SCENE needs
 *   already exists. A pipeline counted here is one the CAPTURE asked for and
 *   the scene did not.
 *
 *   **WARM 2** — immediately after WARM 1, nothing changed in between, so it
 *   pays for the readback alone.
 *
 * Reading the three together:
 *
 *   - **cold ≫ warm 1 ≈ warm 2** — the capture is not the cost, it is the
 *     first thing to SYNCHRONISE with a GPU that is still working through the
 *     scene's pipeline backlog. The fix is to stop reporting "ready" on frame
 *     one, or to reduce the work — not to change the capture.
 *   - **warm 1 ≫ warm 2, with pipelines added on warm 1** — the capture builds
 *     its own pipelines because its render target's format differs, and
 *     matching the target removes the cost while keeping the gesture.
 *   - **all three alike and large** — the readback itself is the cost, and only
 *     removing or deadlining the capture helps.
 *
 * # WHAT IT ANSWERED — measured 2026-09-20, production build, RTX 4060 Laptop
 *
 *     fixture · renderer        pipelines before   COLD ms   added   settled   WARM 1   WARM 2
 *     universe · node/WebGL2                  21      1206     +29        50       74       24
 *     universe · node/WebGPU                  24      1487     +32        57       11       12
 *     forest   · node/WebGL2                   0     11549    +117       117       49       31
 *     forest   · node/WebGPU                   0      9061    +123       124       22       24
 *     ocean    · node/WebGL2                  35       547     +23       100      770       22
 *     ocean    · node/WebGPU                  35       980     +27       117      395       15
 *
 * **The first reading is the answer, and it is the third option above turned
 * inside out.** A capture into a mismatched render target adds **+0** pipelines
 * once the scene has settled, so the format-mismatch hypothesis this file was
 * written to test is WRONG. What the cold column measures is not the capture at
 * all — it is the scene's pipelines being created, because the capture is
 * simply the first thing that draws the whole scene.
 *
 * Divide the two columns and the real quantity appears:
 *
 *     forest · node/WebGPU    9061 ms / 123 pipelines  =  73.7 ms each
 *     universe · node/WebGPU  1487 ms /  32 pipelines  =  46.5 ms each
 *
 * **A world change costs what its pipeline count costs**, and the forest's is
 * 123 against the classic renderer's 59 programs for the same scene. Removing
 * the capture would not remove one millisecond of that; it would move it into
 * the visible frames, trading a loader for a crawling forest.
 *
 * # Where this runs
 *
 * The `webgpu` project, on real hardware. The classic renderer is included as
 * the control — it has no `_pipelines` at all, so it reports a null count, and
 * its duration is the "this used to be free" baseline.
 *
 * NOT IN CI, like everything else in this folder
 * (`agent-system/rules/ci-quality-gates.md`).
 */

const PINNED_SECONDS = 2;
const HARNESS_READY_TIMEOUT_MILLISECONDS = 120_000;
const SCENE_ARRIVAL_MILLISECONDS = 4_000;
const WARM_UP_TIMEOUT_MILLISECONDS = 30_000;
const MEASUREMENT_TIMEOUT_MILLISECONDS = 240_000;

const RENDERERS = ["webgl", "webgpu-forcewebgl", "webgpu"] as const;

const FIXTURES = [
  { name: "universe-world", worldId: universeWorld.world.id, family: "" },
  { name: "forest-world", worldId: natureWorld.world.id, family: "nature" },
  { name: "ocean-shallow", worldId: oceanShallowWorld.world.id, family: "ocean" }
] as const;

type ResidencyReading = {
  pipelines: number | null;
  bytes: Record<string, number> | null;
  objects: Record<string, number> | null;
  classicPrograms: number | null;
};

type StillCaptureCost = {
  captureMilliseconds: number;
  capturedAPicture: boolean;
  capturedFromRenderTarget: boolean;
  before: ResidencyReading;
  after: ResidencyReading;
  change: ResidencyReading;
};

type ParityHarnessWindow = Window & {
  __parityHarness?: {
    advanceToPinnedTime: () => Promise<void>;
    readPipelineWarmUp: () => { outcome: string; milliseconds: number } | null;
    measureStillCaptureCost: () => Promise<StillCaptureCost>;
    readGraphicsResidency: () => ResidencyReading;
    backend: string;
  };
};

async function serveWorldFixtures(page: Page) {
  const routes = [
    ["**/api/nature/**", natureWorld],
    ["**/api/universe/**", universeWorld],
    ["**/api/ocean/**", oceanShallowWorld]
  ] as const;
  for (const [path, world] of routes) {
    await page.route(path, async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(world) });
    });
  }
}

function describeChange(cost: StillCaptureCost) {
  const pipelines = cost.change.pipelines === null ? "n/a" : `${cost.change.pipelines >= 0 ? "+" : ""}${cost.change.pipelines}`;
  const programs =
    cost.change.classicPrograms === null
      ? "n/a"
      : `${cost.change.classicPrograms >= 0 ? "+" : ""}${cost.change.classicPrograms}`;
  const renderTargets = cost.change.objects?.renderTargets ?? null;
  return (
    `pipelines ${pipelines.padStart(5)}` +
    ` · classic programs ${programs.padStart(4)}` +
    ` · render targets ${renderTargets === null ? "n/a" : String(renderTargets).padStart(2)}`
  );
}

for (const fixture of FIXTURES) {
  for (const renderer of RENDERERS) {
    test(`${fixture.name} on ${renderer}: what a still capture costs`, async ({ page }, testInfo) => {
      // Guarded rather than left to the config's `testMatch`, which only names
      // the projects a file is ADDED to: `desktop` and `mobile` declare no match
      // at all, so every file in this folder runs on them too.
      test.skip(
        testInfo.project.name !== "webgpu",
        "the capture this measures only exists on the node renderer, and SwiftShader has no WebGPU"
      );
      test.setTimeout(MEASUREMENT_TIMEOUT_MILLISECONDS);

      await serveWorldFixtures(page);

      const familyParameter = fixture.family ? `family=${fixture.family}&` : "";
      await page.goto(
        `/worlds/${fixture.worldId}?${familyParameter}parityRenderer=${renderer}&paritySeconds=${PINNED_SECONDS}`
      );

      // Twice, for the reason `scene-parity.spec.ts` documents at length — the
      // routed fixture arriving USED TO remount the whole <Canvas>, so a
      // harness seen before the wait belonged to a registration that no longer
      // existed. The host outlives the fixture now, so the second wait proves
      // the scene arrived rather than that the harness survived it.
      await page.waitForFunction(() => (window as ParityHarnessWindow).__parityHarness !== undefined, undefined, {
        timeout: HARNESS_READY_TIMEOUT_MILLISECONDS
      });
      await page.waitForTimeout(SCENE_ARRIVAL_MILLISECONDS);
      await page.waitForFunction(() => (window as ParityHarnessWindow).__parityHarness !== undefined, undefined, {
        timeout: HARNESS_READY_TIMEOUT_MILLISECONDS
      });
      if (renderer !== "webgl" && fixture.name !== "forest-world") {
        await page.waitForFunction(
          () => (window as ParityHarnessWindow).__parityHarness?.readPipelineWarmUp() !== null,
          undefined,
          { timeout: WARM_UP_TIMEOUT_MILLISECONDS }
        );
      }

      const backend = await page.evaluate(() => (window as ParityHarnessWindow).__parityHarness!.backend);

      // COLD, before the clock is advanced: the create page's situation.
      const beforeFrames = await page.evaluate(() =>
        (window as ParityHarnessWindow).__parityHarness!.readGraphicsResidency()
      );
      const cold = await page.evaluate(() => (window as ParityHarnessWindow).__parityHarness!.measureStillCaptureCost());

      // Every pipeline the SCENE needs, built before the two warm readings.
      await page.evaluate(() => (window as ParityHarnessWindow).__parityHarness!.advanceToPinnedTime());

      const settled = await page.evaluate(() => (window as ParityHarnessWindow).__parityHarness!.readGraphicsResidency());
      const first = await page.evaluate(() => (window as ParityHarnessWindow).__parityHarness!.measureStillCaptureCost());
      const second = await page.evaluate(() => (window as ParityHarnessWindow).__parityHarness!.measureStillCaptureCost());

      console.log(
        `${fixture.name} · ${renderer} (${backend})\n` +
          `  before any frames  ${String(beforeFrames.pipelines ?? "n/a").padStart(5)} pipelines` +
          `, ${String(beforeFrames.classicPrograms ?? "n/a").padStart(4)} classic programs\n` +
          `  capture COLD       ${String(cold.captureMilliseconds).padStart(5)} ms` +
          ` · ${describeChange(cold)}\n` +
          `  scene settled at   ${String(settled.pipelines ?? "n/a").padStart(5)} pipelines` +
          `, ${String(settled.classicPrograms ?? "n/a").padStart(4)} classic programs\n` +
          `  capture WARM 1     ${String(first.captureMilliseconds).padStart(5)} ms` +
          ` · ${describeChange(first)}\n` +
          `  capture WARM 2     ${String(second.captureMilliseconds).padStart(5)} ms` +
          ` · ${describeChange(second)}\n` +
          `  from render target ${first.capturedFromRenderTarget}`
      );

      // Phase 0 asserts only that the instrument worked and the capture does
      // what it is for. The budget assertion belongs to Phase 1, which is the
      // change that makes a budget meetable — asserting one here would commit a
      // failing test to describe a defect the next commit removes.
      // THE COLD CAPTURE IS ASSERTED ONLY ON THE NODE PATH, and the asymmetry
      // is a real difference between the two routes rather than a concession.
      // The node path's capture DRAWS its own frame, so it produces a picture
      // even before the canvas has ever drawn one. The classic path reads back
      // the canvas, and under `frameloop="never"` that canvas is genuinely
      // blank until the clock is advanced — so it correctly returns null, and
      // asserting otherwise would be asserting that `sceneStill.ts` lies.
      if (renderer !== "webgl") {
        expect(cold.capturedAPicture, "the cold capture produced no picture, so its cost measures nothing").toBe(true);
      }
      expect(first.capturedAPicture, "the first warm capture produced no picture").toBe(true);
      expect(second.capturedAPicture, "the second warm capture produced no picture").toBe(true);
      if (renderer !== "webgl") {
        expect(
          first.change.pipelines,
          "the pipeline count is unreadable, so this run cannot answer the question it exists for — " +
            "check `_pipelines.caches` still exists on this three.js"
        ).not.toBeNull();
      }
    });
  }
}
