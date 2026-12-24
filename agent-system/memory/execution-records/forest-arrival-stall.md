# Forest arrival stall on the node renderer — execution record

> **Document status:** Historical record
> **Last source review:** 2026-12-24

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

---

# Second round, 2026-12-23 — the pipelines themselves

On `fix/fe/forest-arrival-smoothness`, after the owner asked for the rest of the
lag to go. The round above left a 3.6-5 s stall and named two levers: sharing
the shadow pass's programs, and three's asynchronous warm-up. **Neither was the
answer.** The stall was about which thread compiled, not about how many programs
there were.

## Contradiction 3 — "three 0.185.1 offers no way to build them earlier"

### What was predicted

`nodePipelineWarmUp.ts`, about the shadow and post passes that `compileAsync`
does not reach, as of `f640e77`:

> Those pipelines are built on the first frame that draws them, and three
> 0.185.1 offers no way to build them earlier.

True, and read as "so they must block". They must not.

### What was measured

A Chrome trace of a direct forest open, same setup as above:

- The page issued **116 `createRenderPipeline` calls in one frame**. They cost
  the page 37 ms.
- The GPU process's main thread then spent **about 8 s** (under tracing) in
  `APICreateRenderPipeline` → `ShaderModuleD3D12::Compile` →
  `CompileShaderDXC`. That thread also presents every frame of the browser,
  which is why the loader froze too and why a CPU profile of the page showed
  almost nothing.

`createRenderPipelineAsync` compiles on worker threads instead. three only uses
it when `createRenderPipeline( renderObject, promises )` receives an array, and
`render()` passes null. An ordinary frame already skips a draw whose pipeline is
not ready, so supplying the array is enough, and it reaches every pass.

### What replaced it

`arrivalPipelineCompilation.ts`, for every family, on the WebGPU backend, from
the mount until the scene reports ready:

1. Pipelines are requested asynchronously.
2. A frame stops making first draws after 8 ms, so the node graph and WGSL of
   the whole scene are no longer built in one task.
3. Frustum culling is lifted, so an object behind the camera has its pipeline
   before the camera turns to it.
4. The scene is ready when a frame asked for nothing new and nothing is pending,
   or after 10 s.

PMREM and cube-camera targets are drawn once. A skipped draw there never comes
back, so they keep the blocking call.

### Result

Production, DPR 2, real GPU. One run per column, so treat small differences as
noise. "1 only" is step 1 without steps 2 and 3.

```txt
longest gap between frames      before     1 only     all
direct forest open              5454 ms    891 ms     576 ms
create page -> Forest           2830 ms    515 ms     115 ms
Forest, second visit            1309 ms    539 ms      73 ms
create page -> Universe          746 ms    188 ms      91 ms
create page -> Ocean             194 ms    212 ms     212 ms
worst frame orbiting forest   261-273 ms 218-273 ms  24-30 ms

direct open, total frozen       7545 ms   2090 ms     764 ms
loader, create page -> Forest    5.3 s      3.0 s     3.3 s
```

- The 576 ms gap is the page starting, before any canvas exists.
- The ocean's 212 ms gap contains no graphics call. It is not this problem.
- Before, the direct open revealed the scene and then froze for 5.2-6.3 s in
  full view. After, the largest gap following the reveal was 73-85 ms.

These figures predate one last fix, to the clock of the 10 s ceiling (below). It
only acts when that ceiling is reached, but the frame gaps were **not measured
again after it**: a game was holding the GPU at 97-100 %.

What did run on the final code:
- Type check, lint, 1165 unit tests.
- `webgpu` project on the real GPU: 24 passed. `world-change-cost`,
  `renderer-lifetime` and `graphics-host-recovery` go through the new arrival.
  The still specs do not: they use the parity harness, which excludes it.
- `desktop` project on SwiftShader: 11 passed, 1 failed. `scene-still-capture`,
  forest-world on webgl, times out at 300 s waiting for the canvas to be stable.
  It failed twice here and **fails identically on `f640e77`**, so it is not this
  change. The round above called it a one-off because its rerun passed.

### Tried and rejected

- **Replacing `_handleObjectFunction`**, the seam `compileAsync` swaps.
  `_renderScene` reassigns it at the start of every render, so the replacement
  would never run. The hook is on `_renderObjectDirect`.
- **Counting the 10 s ceiling from the mount.** On a slow connection the model
  downloads alone would use it up, and the scene would be shown with everything
  still to compile. It counts from the first frame that could ask for a pipeline.

## What is still open after the second round

- **The canvas still drops from 2880x1800 on a direct forest open**, long after
  the arrival. Answered in the third round below: the scene is too heavy at DPR 2.
- **Snow is drawn black on the node renderer**, before and after this change.
  Fixed in the third round below, which also corrects the cause guessed here at
  first: a missing `normal` attribute.
- three r187 carries both #34287 and the #34609 fix, and shares InstancedMesh
  programs. It still does not compile shadow or post passes asynchronously. The
  upgrade also changes bloom and ambient occlusion output, so it needs the
  owner's eye.

---

# Third round, 2026-12-23 — black snow, and the measurement that was owed

On `fix/fe/forest-snow-black`, from `staging` at `8bbb194`.

## Contradiction 4 — the normals belong to the surface whose depth is there

### What was predicted

`NodePostEffects.tsx`, above the scene pass, as of `8bbb194`:

> GTAO needs depth AND normals, and a multiple-render-target pass is the only way
> to get the normals without drawing the scene twice

True, and it left out that the two have to describe the same surface. The second
round then guessed that the flakes were black because their quads carry no
`normal` attribute. That was wrong too.

### What was found

The chain was made to show one attachment at a time, on the winter forest of the
create page:

| Attachment | A snowflake is |
|---|---|
| Scene colour | white, as intended |
| Normal | a black hole |
| Ambient occlusion | the same black hole |

- An MRT output with no blend mode is written **unblended**. A transparent draw
  with `depthWrite: false` replaced the normal and left the depth of whatever
  was behind it.
- A flake's normal is a normalised zero. three derives it from how the view
  position changes across the quad, and `PointsNodeMaterial` gives all four
  corners the same view position. An ordinary `Sprite` has no `normal` attribute
  either and gets a valid normal, which is what rules the attribute out.
- The halo around each lantern had been doing the same with a valid normal: a
  rectangle of wrong normals over the trees behind it. Nobody had reported it.

### What replaced it

`occlusionNormalOutput.ts`: a transparent draw that leaves no depth leaves no
normal. That covers snow, rain, clouds, halos, light shafts and fireflies
without touching any of them.

### Tried and rejected

- **Giving the flakes a `normal` attribute.** It would hide the black and keep
  the foreign normal.
- **Multiplying the normal by zero.** Not a number times zero is not a number.
- **A material's own `mrtNode`.** three takes the blend mode from the pass's MRT,
  not from the merged one, so it would still be written unblended.

### Result

Snow is white and the occlusion behind the halo is back, on the dev server and
the production build. On the real GPU, 24 of 24 `webgpu` specs pass, and the
create page presents 165-167 frames a second after every world change, as before.

## The canvas drop, measured on an idle GPU

Three direct forest opens, production, DPR 2, nothing else on the GPU:

| Run | Standing still, 2880x1800 | Canvas once orbiting | Longest gap on arrival |
|---|---|---|---|
| 1 | 65.0 fps | 2520x1575 | 273 ms |
| 2 | 63.6 fps | 2520x1575 | 430 ms |
| 3 | 62.7 fps | 2160x1350 | 321 ms |

**It drops every time.** The adaptive controller is right: the median frame is
18 ms standing still, so this scene does not hold 60 fps at full resolution. It is
not the arrival, and it is not a misread stall. The first round's "2880x1800
throughout every run" does not hold.

The arrival column also settles what the second round could not re-measure: the
final code has no multi-second gap.

## What is still open after the third round

- **Making the direct-open forest cheaper at DPR 2**, so that it keeps its
  resolution. The create page's forest is lighter and stays at 2880x1800.
- **Single dark texels in the ambient occlusion of the lake.** The normals there
  are smooth and nothing transparent writes them, so they come from the occlusion
  pass itself. They were there before this change. The cause is not known.

---

# Fourth round, 2026-12-24 — what the direct-open forest spends a frame on

On `fix/fe/forest-frame-cost`, stacked on `fix/fe/forest-snow-black`.

## Contradiction 5 — the cost is per pixel, not per triangle

### What was predicted

The scene submits 6.5 million triangles a frame and three culls an instanced mesh
as a whole, never per instance. So the plan was to cull the trees behind the
camera.

### What was measured

Production build, RTX 4060 Laptop, 2880x1800, milliseconds of GPU per frame from
timestamp queries. Halving the pixel ratio took the frame from 12.4 to 5.5 ms with
the same triangles. The work is in the pixels:

| Pass | ms |
|---|---|
| Scene, 4 samples | 7.3-7.8 |
| Ambient occlusion, half resolution | 2.1 |
| Shadow map | 1.4-1.5 |
| Everything else | about 0.9 |

Hiding the alpha-tested foliage took 3.4 ms off the scene pass: leaf cards being
lit and then covered by nearer leaf cards.

### What replaced it

`foliageDepthPrepass.ts`: the near canopy is drawn into depth first by a material
that only reads the leaf's alpha, so the lit shader runs for the nearest card only.

### Result

| | Before | After |
|---|---|---|
| Scene pass, same page, switched on and off | 7.3-7.6 ms | 5.8-6.0 ms |
| Whole frame, same runs | 11.8-12.3 ms | 10.3-10.5 ms |
| Direct open standing still, 3 runs | 65.0 / 63.6 / 62.7 fps | 72.8 / 71.1 / 70.2 fps |
| Canvas once orbiting, 3 runs | 2520, 2520, 2160 wide | 2520, 2520, 2520 wide |

The picture is the same. With the clock held still, on and off differ by 18-26 of
5.2 million pixels and by at most 2 of 255, as much as two captures of the same
state differ. That is three camera angles; with the other tree species in the
fixture, two more angles differ by 3 values and by 0.

On the real GPU, 76 of 76 browser specs pass, and the create page still presents
166-167 frames a second after every world change.

**It does not finish the job.** The canvas still gives back one step in an orbit.
The heaviest direction costs 12.2 ms with the prepass, and on this 165 Hz display
a frame over 12.1 ms waits for a third refresh, which is 55 fps.

## Tried and rejected

- **Trunks, ground, plain or distant belt in the prepass too**, in several orders:
  no further gain.
- **Sorting instances near to far:** no gain.
- **An 8-bit normal attachment:** no gain, 10.4 ms against 10.0-10.6 ms.
- **A two-channel normal attachment** looked 1.2 ms cheaper. It was not: its
  pipelines for blended materials failed validation, so those objects were missing.
  Anyone repeating this has to read the console, not only the timer.

## A trap in the timer

three never clears `timestampQueryPool.timestamps`, so summing it averages in every
earlier frame. The first two experiments of this round were diluted that way and
were thrown out. Clear the map before each read.

## What is still open after the fourth round

Each of these would change the picture, so none was done:

- **The birch canopy is blended rather than cut out** (`tree-birch-1.glb`, 66 instances, 10,806
  triangles each, `alphaTest` 0 with depth writes on): 0.60 ms. Its fully
  transparent texels also write depth, so they hide leaves behind them.
- **The lake surface:** 0.54 ms.
- **Ambient occlusion and the shadow map:** 2.1 and 1.4 ms, not examined.
- The single dark texels in the lake's occlusion, from the third round.
