import { describe, expect, it } from "vitest";
import {
  ADAPTIVE_MINIMUM_PIXEL_RATIO,
  ADAPTIVE_PIXEL_RATIO_STEP,
  ADAPTIVE_TARGET_FRAMES_PER_SECOND,
  ADAPTIVE_SAMPLE_WINDOW_SECONDS,
  ADAPTIVE_STALL_FRAME_SECONDS,
  ADAPTIVE_WARM_UP_SECONDS,
  COMPOSER_MULTISAMPLING_STANDARD,
  adaptiveDevicePixelRatio,
  advanceAdaptiveSampling,
  composerMultisamplingFor,
  initialAdaptiveSamplingState,
  shouldComputeAmbientOcclusionAtHalfResolution,
  type AdaptiveSamplingState
} from "./renderQuality";

const DISPLAY_PIXEL_RATIO = 2;
const FAST_FRAME_SECONDS = 1 / 120;
const FILL_RATE_BOUND_FRAME_SECONDS = 1 / 20;
const COMPILE_STALL_SECONDS = 9.7;
const SECOND_COMPILE_STALL_SECONDS = 12.5;
const UNIFORMLY_SLOW_FRAME_SECONDS = 0.3;
const REDUCED_PIXEL_RATIO = 1.5;
/** The gaps between frames measured on a direct forest open, 2026-12-04. */
const MEASURED_COMPILE_GAPS_SECONDS = [4.2, COMPILE_STALL_SECONDS, SECOND_COMPILE_STALL_SECONDS, 1.7, 2.1];
const FAST_RUN_BETWEEN_GAPS_SECONDS = 0.3;

/** Feeds `frameCount` frames of one duration and collects every ratio the controller asked for. */
function runFrames(
  state: AdaptiveSamplingState,
  frameSeconds: number,
  frameCount: number,
  rendererPixelRatio = DISPLAY_PIXEL_RATIO
): { state: AdaptiveSamplingState; requestedPixelRatios: number[] } {
  let current = state;
  const requestedPixelRatios: number[] = [];
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    const step = advanceAdaptiveSampling(current, frameSeconds, rendererPixelRatio);
    current = step.state;
    if (step.nextPixelRatio !== null) {
      requestedPixelRatios.push(step.nextPixelRatio);
    }
  }
  return { state: current, requestedPixelRatios };
}

function framesSpanning(seconds: number, frameSeconds: number) {
  return Math.ceil(seconds / frameSeconds) + 1;
}

describe("advanceAdaptiveSampling", () => {
  it("leaves a scene that holds its frame rate at the display's ratio", () => {
    const { requestedPixelRatios } = runFrames(initialAdaptiveSamplingState(), FAST_FRAME_SECONDS, 2000);
    expect(requestedPixelRatios).toEqual([]);
  });

  it("still gives resolution back to a scene that is genuinely fill-rate bound", () => {
    const { requestedPixelRatios } = runFrames(
      initialAdaptiveSamplingState(),
      FILL_RATE_BOUND_FRAME_SECONDS,
      framesSpanning(ADAPTIVE_WARM_UP_SECONDS + 3 * ADAPTIVE_SAMPLE_WINDOW_SECONDS, FILL_RATE_BOUND_FRAME_SECONDS)
    );
    expect(requestedPixelRatios.length).toBeGreaterThan(0);
    expect(requestedPixelRatios[0]).toBeLessThan(DISPLAY_PIXEL_RATIO);
  });

  it("still gives resolution back to a device whose EVERY frame is longer than the stall length", () => {
    // Uniformly slow is fill rate, not a compile: there is no ordinary frame for
    // these to be four times longer than. A fixed threshold alone left this
    // device at the top of its range forever.
    const { requestedPixelRatios } = runFrames(
      initialAdaptiveSamplingState(),
      UNIFORMLY_SLOW_FRAME_SECONDS,
      framesSpanning(ADAPTIVE_WARM_UP_SECONDS + 3 * ADAPTIVE_SAMPLE_WINDOW_SECONDS, UNIFORMLY_SLOW_FRAME_SECONDS)
    );
    expect(requestedPixelRatios.length).toBeGreaterThan(0);
  });

  it("does not let one stall frame complete the warm-up", () => {
    const { state } = runFrames(initialAdaptiveSamplingState(), COMPILE_STALL_SECONDS, 1);
    expect(state.warmUpSeconds).toBe(0);
    expect(state.pixelRatio).toBeNull();
  });

  it("still treats a second long gap as a stall when the very first frame was one", () => {
    const afterFirst = runFrames(initialAdaptiveSamplingState(), COMPILE_STALL_SECONDS, 1);
    const afterSecond = runFrames(afterFirst.state, SECOND_COMPILE_STALL_SECONDS, 1);
    expect(afterSecond.state.warmUpSeconds).toBe(0);
    expect(afterSecond.state.pixelRatio).toBeNull();
  });

  it("gives nothing back across a compile: short runs of fast frames between multi-second gaps", () => {
    // The direct forest open as measured, after the warm-up has completed:
    // fractions of a second of 120 fps frames between gaps of seconds.
    const warmedUp = runFrames(
      initialAdaptiveSamplingState(),
      FAST_FRAME_SECONDS,
      framesSpanning(ADAPTIVE_WARM_UP_SECONDS, FAST_FRAME_SECONDS)
    );
    expect(warmedUp.state.pixelRatio).toBe(DISPLAY_PIXEL_RATIO);

    let state = warmedUp.state;
    const requested: number[] = [];
    let patternFrames = 0;
    let patternSeconds = 0;
    for (const stall of MEASURED_COMPILE_GAPS_SECONDS) {
      const fastFrameCount = Math.round(FAST_RUN_BETWEEN_GAPS_SECONDS / FAST_FRAME_SECONDS);
      const fast = runFrames(state, FAST_FRAME_SECONDS, fastFrameCount);
      const stalled = runFrames(fast.state, stall, 1);
      requested.push(...fast.requestedPixelRatios, ...stalled.requestedPixelRatios);
      state = stalled.state;
      patternFrames += fastFrameCount + 1;
      patternSeconds += fastFrameCount * FAST_FRAME_SECONDS + stall;
    }
    // The control: averaged the way a window averages it, this pattern is far
    // below the target — a controller without the stall rule would act on it.
    expect(adaptiveDevicePixelRatio(DISPLAY_PIXEL_RATIO, patternFrames / patternSeconds)).toBeLessThan(
      DISPLAY_PIXEL_RATIO
    );
    expect(requested).toEqual([]);
  });

  it("throws away the slow windows already counted when a stall arrives", () => {
    const warmedUp = runFrames(
      initialAdaptiveSamplingState(),
      FILL_RATE_BOUND_FRAME_SECONDS,
      framesSpanning(ADAPTIVE_WARM_UP_SECONDS + ADAPTIVE_SAMPLE_WINDOW_SECONDS, FILL_RATE_BOUND_FRAME_SECONDS)
    );
    expect(warmedUp.state.slowWindows).toBe(1);
    const afterStall = runFrames(warmedUp.state, ADAPTIVE_STALL_FRAME_SECONDS, 1);
    expect(afterStall.state.slowWindows).toBe(0);
    expect(afterStall.state.warmUpSeconds).toBe(0);
    expect(afterStall.requestedPixelRatios).toEqual([]);
  });

  it("reads the renderer's ratio when the warm-up completes, not when the controller is created", () => {
    // The renderer holds a reduced ratio for the first half of the warm-up and
    // the display's own ratio from then on. Seeding at creation would keep the
    // reduced one.
    const halfWarmUp = runFrames(
      initialAdaptiveSamplingState(),
      FAST_FRAME_SECONDS,
      Math.floor(ADAPTIVE_WARM_UP_SECONDS / 2 / FAST_FRAME_SECONDS),
      REDUCED_PIXEL_RATIO
    );
    const { state } = runFrames(
      halfWarmUp.state,
      FAST_FRAME_SECONDS,
      framesSpanning(ADAPTIVE_WARM_UP_SECONDS / 2, FAST_FRAME_SECONDS),
      DISPLAY_PIXEL_RATIO
    );
    expect(state.pixelRatio).toBe(DISPLAY_PIXEL_RATIO);
  });
});

describe("composerMultisamplingFor", () => {
  it("buys the most anti-aliasing on the displays that need it", () => {
    // At dpr 1 there is nothing else smoothing an edge.
    expect(composerMultisamplingFor(1)).toBe(COMPOSER_MULTISAMPLING_STANDARD);
  });

  it("backs off as the display's own density takes over", () => {
    expect(composerMultisamplingFor(1.5)).toBeLessThan(composerMultisamplingFor(1));
    expect(composerMultisamplingFor(2)).toBeLessThan(composerMultisamplingFor(1.5));
    expect(composerMultisamplingFor(3)).toBeLessThanOrEqual(composerMultisamplingFor(2));
  });

  it("never turns anti-aliasing off entirely", () => {
    // A thin branch against a bright sky steps at any density, and the second
    // sample is the cheapest one there is.
    for (const pixelRatio of [1, 1.25, 1.5, 2, 2.5, 3, 4]) {
      expect(composerMultisamplingFor(pixelRatio)).toBeGreaterThanOrEqual(2);
    }
  });

  it("never rises with density", () => {
    let previous = Number.POSITIVE_INFINITY;
    for (let pixelRatio = 1; pixelRatio <= 4; pixelRatio += 0.25) {
      const samples = composerMultisamplingFor(pixelRatio);
      expect(samples).toBeLessThanOrEqual(previous);
      previous = samples;
    }
  });

  it("falls back to the full setting on a nonsense ratio", () => {
    // A zero here would otherwise read as "very low density" and buy the most
    // expensive path on a device that reported nothing useful.
    expect(composerMultisamplingFor(0)).toBe(COMPOSER_MULTISAMPLING_STANDARD);
    expect(composerMultisamplingFor(-1)).toBe(COMPOSER_MULTISAMPLING_STANDARD);
    expect(composerMultisamplingFor(Number.NaN)).toBe(COMPOSER_MULTISAMPLING_STANDARD);
  });
});

describe("shouldComputeAmbientOcclusionAtHalfResolution", () => {
  it("keeps AO at full resolution on a standard display", () => {
    expect(shouldComputeAmbientOcclusionAtHalfResolution(1)).toBe(false);
    expect(shouldComputeAmbientOcclusionAtHalfResolution(1.25)).toBe(false);
  });

  it("halves it once half is still as many samples as a standard display had", () => {
    expect(shouldComputeAmbientOcclusionAtHalfResolution(1.5)).toBe(true);
    expect(shouldComputeAmbientOcclusionAtHalfResolution(2)).toBe(true);
    expect(shouldComputeAmbientOcclusionAtHalfResolution(3)).toBe(true);
  });

  it("treats a nonsense ratio as a standard display", () => {
    expect(shouldComputeAmbientOcclusionAtHalfResolution(Number.NaN)).toBe(false);
  });
});

describe("adaptiveDevicePixelRatio", () => {
  it("jumps straight to the ratio the measurement asks for", () => {
    // The measured case: a forest at 2560x1440 on a HiDPI display renders at 30
    // fps. Half the frame rate wanted means half the pixels, and pixels go as
    // the ratio squared, so the ratio wants sqrt(0.5) = 0.707 of what it is —
    // 1.41, floored onto the grid at 1.25. One adjustment, not three.
    expect(adaptiveDevicePixelRatio(2, 30)).toBe(1.25);
    expect(adaptiveDevicePixelRatio(2, 15)).toBe(1);
  });

  it("still moves a whole step when the shortfall is tiny", () => {
    // sqrt(59/60) x 1.5 = 1.487, which floors straight back onto 1.25 anyway
    // here — but at ratios where it would quantise onto ITSELF, a scene would
    // sit missing frames forever with the controller reporting no change.
    expect(adaptiveDevicePixelRatio(1.5, 59)).toBeLessThanOrEqual(1.5 - ADAPTIVE_PIXEL_RATIO_STEP);
    expect(adaptiveDevicePixelRatio(3, 59.9)).toBeLessThanOrEqual(3 - ADAPTIVE_PIXEL_RATIO_STEP);
  });

  it("lands on the step grid, never between steps", () => {
    for (const framesPerSecond of [10, 22, 35, 47, 55, 59]) {
      for (const currentPixelRatio of [1.25, 1.5, 2, 2.5, 3]) {
        const next = adaptiveDevicePixelRatio(currentPixelRatio, framesPerSecond);
        expect(Math.round(next / ADAPTIVE_PIXEL_RATIO_STEP) * ADAPTIVE_PIXEL_RATIO_STEP).toBeCloseTo(next, 9);
      }
    }
  });

  it("never renders below the display's own CSS resolution", () => {
    // Past here the scene stops being the thing the product is selling. A
    // beautiful world at 40 fps beats a smeared one at 60.
    expect(adaptiveDevicePixelRatio(1, 12)).toBe(ADAPTIVE_MINIMUM_PIXEL_RATIO);
    expect(adaptiveDevicePixelRatio(ADAPTIVE_MINIMUM_PIXEL_RATIO, 5)).toBe(ADAPTIVE_MINIMUM_PIXEL_RATIO);
  });

  it("holds still the moment the target is met", () => {
    for (const framesPerSecond of [60, 61, 90, 144, 400]) {
      expect(adaptiveDevicePixelRatio(1.5, framesPerSecond)).toBe(1.5);
    }
  });

  it("NEVER climbs, whatever the headroom looks like", () => {
    // With vsync on, a scene holding 60 on a 60 Hz panel is indistinguishable
    // from one that could have managed 200. A climb rule was written against
    // that reading and made the ratio hunt: up a step, miss, down a step, hit,
    // up again — with the whole image visibly resampling on every swing.
    for (const framesPerSecond of [60, 120, 240, 1000]) {
      expect(adaptiveDevicePixelRatio(1, framesPerSecond)).toBeLessThanOrEqual(1);
    }
  });

  it("does nothing at all on a reading it cannot trust", () => {
    // The monitor reports 0 before it has enough samples, and a 0 read as
    // "missing frames" would drop the resolution on every scene mount.
    expect(adaptiveDevicePixelRatio(2, 0)).toBe(2);
    expect(adaptiveDevicePixelRatio(2, Number.NaN)).toBe(2);
    expect(adaptiveDevicePixelRatio(2, -30)).toBe(2);
  });

  it("converges in one or two readings and then sits still", () => {
    // Driven by a machine whose frame rate really does go as 1/pixels — 60 fps
    // at ratio 1.5 and proportionally worse above it — the controller has to
    // come to rest, and fast. The whole reason it is proportional rather than
    // stepped is that four visible resamples over seven seconds is not a smooth
    // start, so "eventually converges" is not the bar; two readings is.
    const framesPerSecondAt = (pixelRatio: number) => 60 * (1.5 / pixelRatio) ** 2;
    let pixelRatio = 3;
    const visited: number[] = [];
    for (let reading = 0; reading < 20; reading += 1) {
      pixelRatio = adaptiveDevicePixelRatio(pixelRatio, framesPerSecondAt(pixelRatio));
      visited.push(pixelRatio);
    }
    expect(visited[0]).toBeLessThanOrEqual(1.5);
    expect(new Set(visited).size).toBeLessThanOrEqual(2);
    expect(framesPerSecondAt(visited[visited.length - 1])).toBeGreaterThanOrEqual(60);
  });

  it("targets sixty, not whatever the panel happens to run at", () => {
    // A 30 Hz panel must not make 30 fps acceptable.
    expect(ADAPTIVE_TARGET_FRAMES_PER_SECOND).toBe(60);
    expect(adaptiveDevicePixelRatio(2, 31)).toBeLessThan(2);
  });
});
