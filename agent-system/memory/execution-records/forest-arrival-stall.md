# Forest arrival stall on the node renderer — execution record

> **Document status:** Historical record
> **Last source review:** 2026-12-04

The round that followed the owner's report "forest cực kì đơ lag" ("the forest
is extremely frozen and laggy") on `fix/fe/webgpu-runtime-stability`, after the
canvas-freeze fix recorded in
[webgpu-persistent-host.md](webgpu-persistent-host.md).

**The forest is not slow once it is running. Two pieces of code written to
protect its arrival were making the arrival worse, and both were documented as
safe.** Each one carried a comment stating why it could not cost anything.
Measurement contradicted both comments.

All numbers come from the same setup:
- Real GPU (RTX 4060 Laptop), system Chrome 157, `--use-angle=d3d11`.
- devicePixelRatio 2, the owner's display, on a 1440x900 viewport.
- The `nature-world` fixture: 134 drawable objects, 37 instanced, 49 skinned.
- A scratch Playwright probe that recorded:
  - a `requestAnimationFrame` chain installed before the document,
  - presents counted on `GPUCanvasContext.getCurrentTexture`,
  - long tasks,
  - the residency and pipeline-breakdown probes, polled every 250 ms.

"Frozen" is the sum of gaps longer than 100 ms between frames in the first 30 s.

---

## Where the lag actually is

Steady state was never the problem: create-page forest, settled, production at
DPR 2 ran 99-123 fps with p99 12-24 ms. The lag is arrival:

```txt
before                     direct world open        create page -> Forest
                           frozen   longest gap     loader    frozen
production, DPR 2          9-21 s   4.2-12.5 s      11.7 s    10.2 s
next dev,   DPR 2          18 s     8.6 s            6.6 s     4.8 s
```

A direct open queued **226 distinct programs** within three seconds of
navigation:
- 59 for the scene pass, `[4,,rgba16float,depth24plus]`.
- 96 for the shadow pass, `[1,,rgba8unorm,depth24plus]`. This key is the shadow
  pass, not the capture, as corrected in `d16772b`.
- **58 under `[4,srgb-linear,rgba16float,depth24plus]`**, which is contradiction 2.

The GPU process then compiled them while rAF fired a handful of times.

---

## Contradiction 1 — the adaptive controller read a compile as a slow GPU

### What was predicted

`renderQuality.ts`, above `ADAPTIVE_WARM_UP_SECONDS`, as of `d16772b`:

> So: the controller does not start until the scene has SIGNALLED READY, waits
> again after that, and then needs two consecutive slow windows before it gives
> anything up. A single hitch — one texture decode, one garbage collection —
> must not cost resolution for the life of the scene.

And above `AdaptiveResolution` in `UniverseCanvas.tsx`:

> The policy is MONOTONIC — it only ever gives resolution back — so there is
> nothing here to guard against oscillation.

### What was measured

On a direct forest open, the canvas size changed as follows:

| When | Canvas size | devicePixelRatio |
|---|---|---|
| Arrival | 2520x1575 | 1.75 |
| Standing still | 2160x1350 | 1.5 |
| Orbiting | 2880x1800 | 2.0, back up |
| Walking | 1800x1125 | 1.25 |

The orbit window held a **2.1 s hitch with 4.7 s of blocked main thread**.

Three mechanisms, each confirmed in source:

1. **The warm-up counts seconds, so one stall frame completes it.** A
   9.7-second gap pays the 2.5-second warm-up in full.
2. **The forest compiles long after "ready".** `SceneReadySignal` fires on the
   first frame tick. The pipelines are built on the frames after it, for 10 s
   and more. The windows that followed averaged a few frames a second, mostly
   one gap. Two such windows and the policy cut the ratio, permanently.
3. **The controller does not own the ratio.** Fiber re-applies the `<Canvas>`
   `dpr` prop on every render of the canvas
   (`events-*.esm.js:15823`, `if (dpr && state.viewport.dpr !==
   calculateDpr(dpr)) state.setDpr(dpr)`). With a range as the prop, that is
   the display's own ratio. Any re-render of `UniverseCanvas` undid the
   controller's last step while the controller still believed its own number,
   and every swing reallocated every render target. "Nothing to guard against
   oscillation" held for the policy, not for the wiring.

### What replaced it

- `advanceAdaptiveSampling` in `renderQuality.ts` is now a pure, unit-tested
  step. A frame is a **stall** when it is at least 0.25 s long and at least 4×
  the last ordinary frame. A stall restarts the warm-up and discards the open
  window and any counted slow windows.
- The ratio lives in `UniverseCanvas` state, tagged with `sceneInstanceKey`
  and cleared on any key change. It reaches fiber **as the `dpr` prop**, so a
  re-render re-applies the same number.

### Tried and rejected

- **A fixed 0.25 s threshold alone.** It was written first. Adversarial review
  showed that it blinds the controller on a device that is uniformly that
  slow: every frame counts as a stall, the warm-up never ends, and the ratio
  never drops. That is the one device the controller exists for. Hence the
  relative rule. A first frame that is itself a stall seeds the reference
  capped at 0.25 s, so a 9.7 s gap followed by a 12.5 s gap still counts as two
  stalls. The remaining blind spot is a device uniformly under 1 fps.
- **Tagging the ratio with the key, without clearing it.** The create page
  derives its seed from the form inputs. Toggling an option and back returns
  the same key, and the revisited scene would get its old reduced ratio back,
  with no way to climb.
- **The comment justifying late seeding.** It first claimed fiber applies the
  `dpr` prop after the child's first render. Review showed fiber 9.7 applies
  it synchronously in `configure`, before children render. Seeding at the end
  of the warm-up is kept as defensive, and the comment now says so.

---

## Contradiction 2 — the frames drawn "to avoid a black canvas" were a compile

### What was predicted

`NodePostEffects.tsx`, above `NODE_PIPELINE_RENDER_PRIORITY`, as of `d16772b`:

> it is also why the priority is ZERO until the pipeline exists — a positive
> priority with nothing rendering yet would show a black canvas for as long as
> the dynamic import takes.

### What was measured

While the chain imports its modules, fiber draws `renderer.render( scene,
camera )`. Those frames go through `_getFrameBufferTarget()` with no MRT, which
gives a different render-target state from the chain's scene pass. **Every
program in the scene is built a second time for a state that is never drawn
with again.** That was 58 of 226 programs on the direct open.

The comment's concern was also moot: `UniverseCanvas` holds the canvas at
opacity 0 under the veil until the scene reports ready.

### What replaced it

- `NodePostEffects` takes the frame from its first commit.
- A layout effect publishes `ComposedFrameChainPendingContext`.
  `SceneReadySignal` does not report ready while the context is true, and
  `SceneStillBridge` returns null instead of drawing directly.
- A build failure, or a 10 s ceiling, returns the frame to fiber. The failure
  flag clears on a later successful build. The renderer's tone mapping is
  restored on failure, because the build hands it to the chain before it can
  throw.

### Tried and rejected

- **Holding the frame only until the chain has existed once, then drawing
  directly during later rebuilds.** Review raised that a mid-scene rebuild,
  for example the AO half-resolution threshold crossing 1.5, leaves the canvas
  undrawn. Drawing directly there would recompile the 58-program variant
  synchronously in the middle of a visible scene, which is the multi-second
  freeze this round removed. Rejected in favour of a brief undrawn interval.
  This is also rarer now that contradiction 1 no longer moves the ratio on load.

---

## After

The same probe on the same build matrix:

```txt
after                      direct world open        create page -> Forest
                           frozen   longest gap     loader    frozen
production, DPR 2          5.2 s    3.6 s            4.7 s     2.4 s
next dev,   DPR 2          6.1 s    4.3 s            5.2 s     2.8 s
```

| | Before | After |
|---|---|---|
| Direct open: programs | 226 | 121 (the srgb-linear variant is gone) |
| Direct open: shadow programs | 96 | 49 |
| Canvas size | moved four times | 2880x1800 throughout every run |
| Production direct open, steady state | 38-71 fps, with 2 s hitches | 69-92 fps, worst frame 67 ms |

Regression specs on one production build, `desktop` and `webgpu` projects:
`world-change-cost`, `scene-still-capture`, `arrival-still-cost`. Result: 36
passed, 10 skipped, 0 failed.
- `world-change-cost` presents stayed at 166-167 per second after every change.
- Forest residency was 955 MB on the first visit and 1003 MB on the second.
- Scene stills looked identical by eye to the committed ones.

One run of `scene-still-capture` · forest-world · webgl on SwiftShader timed out
in `locator.screenshot` while waiting for the element to be stable. The rerun
passed. Nothing in this change reaches the classic path at DPR 1.

## What is still open

- **121 programs is still a 3.6-5 s stall on arrival.** Of these, 49 are the
  shadow pass: a program per caster, because `RenderObject.getCacheKey`
  includes every InstancedMesh's uuid. Whether casters can share a program is
  unmeasured. The asynchronous warm-up for the forest remains the other lever.
  `webgpu-persistent-host.md` and the comment above `warmsUpNodePipelines`
  explain why it is not simple.
- **`setIndexBuffer … parameter 1 is not of type 'GPUBuffer'`** was reproduced
  for the first time on this branch: dev server, direct forest open, once, on
  three 0.185.1 before this change. It did not recur in the single dev run
  after the change, which proves nothing. The upstream fix (#34287) is in r186,
  whose GTAO regression (#34598) blacks out the forest at DPR < 2. Only r187+
  carries both fixes.
