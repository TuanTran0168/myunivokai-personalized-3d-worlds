# WebGPU graphics upgrade roadmap — what the node path makes possible, and in what order

> **Document status:** Active plan. **Corrected twice — read §0 AND §0b
> first.** Between them they list seven load-bearing claims this document made
> that turned out to be wrong, four found before anything was built on it and
> three found while building Stage 0.
>
> **THE NODE RENDERER SHIPPED ON 2026-09-19 (§2b).** `NEXT_PUBLIC_NODE_RENDERER`
> is unset everywhere and unset now means ON wherever the browser has a hardware
> WebGPU adapter. Stages 2, 3, 5 and 6 below are written as if the flag were
> still off in places; where they are, the rollout is the correction. **Stage 3
> additionally has the wrong target — see §0b item 5.**
> **Written:** 2026-09-17, branch `feat/fe/webgpu-migration-phase-13`;
> corrected 2026-09-18, branch `feat/fe/webgpu-graphics-upgrade`;
> Stage 0 built and corrected again 2026-09-19, branch
> `feat/fe/webgpu-graphics-stages`
> **Companion to:** [`../../research/webgpu-full-migration-feasibility-2026.md`](../../research/webgpu-full-migration-feasibility-2026.md)
> (the migration itself, §26 Phases 0–13) and
> [`../../knowledge/frontend/threejs-scene-architecture.md`](../../knowledge/frontend/threejs-scene-architecture.md)
> (what the two paths actually do today)

The migration is finished as a migration. Phases 0–13 took this app from one
`WebGLRenderer` and nine hand-written GLSL shaders to a `WebGPURenderer` with
two backends, one node graph, one shader source, an eight-pass node post chain,
a device-loss path, an analytics field that counts which backend really drew,
and — Phase 13 — pipelines that compile off the main thread.

**This document is about what comes after, and its first job is to say that
almost none of it should start yet.** Every stage below is gated, and the gates
are not ceremony: they are the specific measurements that would otherwise be
asserted rather than known. A stage whose gate is open is worth building. A
stage whose gate is shut is a good idea that would be built on a number nobody
has.

---

## 0. Corrections, made 2026-09-18 before a line was built on this

This document was written in one pass at the end of §26 Phase 13 and was not
reviewed. A six-way audit of the render path then checked it against the code
and against the migration report, and **four of its load-bearing claims were
wrong**. They are corrected in place below; they are listed here because a
reader who skipped them would build the wrong thing first.

**1. §1 said the fallback's first-mount cost was mostly solved. It is not.**
The row read "node/WebGL2 now below it on three fixtures of four". The measured
table says node/WebGL2 is below the classic renderer on **one** fixture, the
universe. What is true of three fixtures is each one against ITSELF before the
warm-up existed — a different comparison, and the plan quietly swapped them. So
the day the flag goes on, a fifth of visitors take a **13.6 s** freeze on the
forest and a **2.9 s** freeze underwater.

**2. There is therefore a SECOND rollout blocker, and this plan named only one.**
Stage 0's canvas readback is real. So is the forest's fallback first mount. A
rollout gated only on the readback would ship the freeze.
**Stage 0 closed the first on 2026-09-19. The second was never closed — it was
ROUTED AROUND on the same day, and §2b is careful about the difference.** The
13.6 s forest on the WebGL2 backend is still 13.6 s; the rollout simply stopped
sending ordinary visitors to that backend, by selecting the classic renderer
wherever `navigator.gpu` reports no hardware adapter. Anything that later wants
the fallback to carry traffic reopens this, and Stage 6 is where making it fast
is aimed.

**3. Stage 3's premise was half wrong in the app's favour.** The linear HDR
buffer it proposes to introduce is **already the default** — `Renderer` defaults
`outputBufferType` to `HalfFloatType` and `PassNode` stamps its target from
`getOutputBufferType()`, so the universe and the forest have had it since
Phase 5. Only the ocean lacks one, because it mounts no chain. Stage 3's real
scope is one family.

**4. And Stage 3 forbade the cheapest way to give the ocean that buffer, on a
blocker that does not exist on this path.** It said a frame-wide pass "cannot
read" the per-depth `toneMappingExposure`. On the node path it can:
`toneMappingExposure` is `rendererReference( 'toneMappingExposure', 'float' )`,
a uniform that tracks the renderer, and `NodePostEffects.tsx` already uses it
with a comment saying it must keep working "if this chain ever serves that
family". The blocker was true of `postprocessing`@6.39.4 and was inherited
without rechecking.

**One more, smaller and in the other direction.** §6 rejects GPU procedural
texture generation because "§24.1 attributes 1121 ms of the forest's remount to
`texSubImage2D`". That 1121 ms is the solar-system family's committed 8K JPEGs
(8192x4096, 134 MB of RGBA once decoded). **No procedural bake in this repo is
anywhere near 8K** — the largest is the gas giant's 1024x512. The rejection may
still be right; the reason given for it is not.

---

## 0b. Corrections, made 2026-09-19 while building Stage 0

Three more load-bearing claims checked against the installed source and the
committed assets, and **all three were wrong**. They are here rather than folded
away because each of them would have sent the next stage at the wrong target.

**5. STAGE 3 IS AIMED AT THE PATH THAT ALREADY HAS WHAT IT PROPOSES TO ADD.**
§0 item 3 corrected this once — the half-float buffer is the node `Renderer`'s
default — and then concluded "only the ocean lacks one, because it mounts no
chain". That conclusion does not follow and is not true. `_getFrameBufferTarget()`
builds the half-float intermediate whenever tone mapping or a colour-space
conversion is needed (`three.webgpu.js:60610-60632`), which for the ocean is
ALWAYS: it renders with ACES at a per-depth exposure and an sRGB output colour
space. The chain has nothing to do with it. **So on the node path every family
including the ocean already composites additive light in linear half-float and
tone-maps once at the end.**

The path WITHOUT linear compositing is the classic one, where `WebGLRenderer`
applies the curve inline in each material's fragment shader and every additive
layer blends against an already-tone-mapped 8-bit canvas. That is §26 Phase 8's
finding stated the other way round, and it means **the family that needs Stage 3
is the ocean on the renderer EVERY VISITOR USES**, not the one behind the flag.

**NARROWED 2026-09-19 BY THE ROLLOUT (§2b), WHICH IS THIS PLAN'S OWN CHANGE
MAKING ITS OWN CORRECTION STALE.** "Every visitor" was true when this was
written and it no longer is: the classic renderer is now what browsers WITHOUT
WebGPU get, which §19.5 puts at roughly 20% of traffic. So Stage 3's target is a
minority path rather than the whole of it. That makes the stage smaller, not
larger — and it does not reopen the gate, because a look change is a look change
whatever its share. What it does change is the ordering argument: this is no
longer the highest-traffic fix on the list.

That reframes the stage completely. It is no longer "give the node ocean a
buffer it lacks"; it is "change how the classic renderer composites the ocean,
for everyone, which changes the look and costs a fullscreen buffer". The
`toneMappingExposure` question is also not what §0 item 4 said: on the classic
path `toneMappingExposure` is a real uniform on any program that includes
`tonemapping_pars_fragment` and three pushes it in `setProgram`
(`three.module.js:18703`) — but only when `refreshMaterial` is true, so whether
a composer pass would track a per-depth exposure set once per rig build is a
question about uniform refresh, not about frame-wide passes. **Nobody has
measured it.** Stage 3 stays SHUT, with a different target and an honest gate.

**6. THE OCEAN FAUNA HAVE NO TEXTURE DATA TO RESTORE, AND THE `uv` DELETION IS A
NO-OP.** §6 lists both as open work. Every one of the sixteen committed ocean
GLBs was scanned on 2026-09-19:

| | images | `TEXCOORD_0` | materials |
| --- | --- | --- | --- |
| the fifteen fauna | **0, every one** | **absent, every one** | 0 to 6 |
| `prop-shipwreck-stern.glb` | 2 | present, plus `TEXCOORD_1` | 2 |

So `loadSpeciesGeometry`'s `deleteAttribute( 'uv' )` removes an attribute that is
never there, and "a normal or roughness map could not be sampled even if one
were added" is true for a different reason than the one given: the models were
authored without UVs, not stripped of them. **And "re-export the ocean fauna
with maps" is not an export-pipeline problem.** There is no texture data in the
sources to export. Giving these models maps means AUTHORING them — new art, not
a reproducible command — and that is a different decision for a different
person. The item is closed rather than carried.

**7. THE OCTOPUS AND THE SQUID ARE SCANS, AND THEIR COLOUR IS ALREADY READ.**
`fauna-giant-pacific-octopus.glb` and `fauna-giant-squid-scan.glb` carry
**`COLOR_0` and zero materials** — photogrammetry, with the colour baked per
vertex. `mergeParts` already prefers a part's own `COLOR_0` over its material
colour and says so in its own comment, so the scanned detail reaches the frame.
`oceanRig.ts`'s note that "the giant Pacific octopus rendered with zero visible
texture" describes a defect that was fixed; it reads as an open one.

---

## 1. The state this plan starts from

Everything in this section is measured, and each number names where.

| Property | Where it stands | Source |
| --- | --- | --- |
| Renderer | `WebGPURenderer`, two backends, one node graph | §26 Phase 9 |
| Rollout flag | `NEXT_PUBLIC_NODE_RENDERER`, **unset, and unset means ON** where the browser has a hardware WebGPU adapter | §2b |
| Visual parity vs `WebGLRenderer` | universe **12.22**, forest **19.49**, ocean **9.90** of 255 | §26 Phases 8, 10 |
| Fallback vs primary | universe 0.44, forest 1.31, ocean 0.02 of 255 | §26 Phases 4, 5 |
| First mount, blocked main thread | node/WebGPU below classic on every fixture. **node/WebGL2 is below it on ONE of four** — see §0 | §26 Phases 11, 13 |
| node/WebGL2 against classic, blocked | universe 1244 vs 2094 · forest **13593 vs 3596** · ocean 2872 vs 1129 · surface 307 vs 214 ms | §26 Phase 13 |
| HDR compositing | **already the default** on the node chain; the ocean is the one family without a chain | `Renderer` `outputBufferType`, `PassNode` |
| Canvas readback | still broken on both node backends, and **nothing depends on it since Stage 0** — the still is rendered into an offscreen target instead | §26 Phase 9, Stage 0 |
| Steady-state frame cost | **measured 2026-09-18** — forest 7.40 ms a frame classic against 1.00 ms node; see Stage 1 | `sustained-load.spec.ts` |
| GPU compute in the app | none | §15 |

Two of those rows were the whole reason this document was ordered the way it
is, and **both are now closed**: Stage 1 built the frame-cost instrument on
2026-09-18 and Stage 0 replaced the canvas readback on 2026-09-19. **The node
renderer then shipped on 2026-09-19 — see §2b** — to every browser with a real
WebGPU adapter, and to no other, which is how the forest's 13.6 s fallback first
mount stopped blocking a release without anybody having made it faster. It is
contained rather than fixed, and the table above still reports it because it is
still true.

---

## 2. Stage 0 — Stop reading the canvas — **BUILT 2026-09-19**

**Gate: was open, and it is done.** Branch `feat/fe/webgpu-graphics-stages`. One of
the two rollout blockers is cleared; the forest's fallback first mount (§0 item
2) is the other and is untouched.

**The defect.** `WebGPURendererParameters` does not declare
`preserveDrawingBuffer`, and the string appears zero times in
`three.webgpu.js` against twice in `three.module.js`. Both node backends
therefore read back an EMPTY canvas — **0 of 256 samples carrying alpha AND 0 of
256 carrying colour**, against 256 and 256 on the classic renderer. The WebGL2
backend failing too is what rules out WebGPU present-time semantics: it is the
same graphics API as the row that works. The buffer is cleared, not transparent,
so there was never a one-parameter fix.

### What was built

**The picture is rendered rather than scraped**, by a bridge mounted inside the
canvas on the node path only — `SceneStillBridge.tsx` — which registers a source
that `captureSceneStill` asks before it touches a canvas. **On the classic path
nothing registers and nothing changed.** That is deliberate: the one path with
traffic on it reads back correctly today, and putting it at risk to fix the one
without traffic would be the wrong trade.

**`setOutputRenderTarget`, not `setRenderTarget`, and the difference is not
cosmetic.** `Renderer.isOutputTarget` is
`this._renderTarget === this._outputRenderTarget || this._renderTarget === null`
(`three.webgpu.js:61704`), and `currentToneMapping` / `currentColorSpace`
collapse to `NoToneMapping` and the working colour space whenever it is false
(`:61681`, `:61693`). A still taken through `setRenderTarget` therefore
comes back **linear and un-tone-mapped** — a dark, flat, plausible-looking
picture that nothing would have flagged. Through `setOutputRenderTarget` three
treats the target exactly as it treats the canvas: `_getFrameBufferTarget()`
builds the half-float intermediate (`:60625`), the scene renders into it, and
`_renderOutput()` writes the tone-mapped, converted result into the target
(`:60957`). The still is the same arithmetic as the frame on screen rather
than a second one written by this app.

**The two node backends disagree about what a readback IS, and both had to be
corrected.** This is the part that would have shipped a plausible wrong picture:

| | rows | padding |
| --- | --- | --- |
| WebGPU, `copyTextureToBuffer` | top-down, the texture's own order | **every row padded to 256 bytes** (`:77012-77015`) |
| WebGL2, `gl.readPixels` | **bottom-up**, the framebuffer's origin | none, rows are tight (`:70159`) |

So the returned array is not `width * height * 4` bytes long unless the width
happens to be a multiple of 64, and one of the two backends is upside down.
`sceneStillCapture.test.ts` tests both corrections as arithmetic, including the
width at which a missing de-pad would pass unnoticed.

**And the capture target is `LinearSRGBColorSpace` on purpose.** `_renderOutput`
encodes to the output colour space in the shader; a target carrying
`SRGBColorSpace` would be created as `rgba8unorm-srgb` (`:77805`) and the
hardware would encode a second time.

### The capture became asynchronous, and three call sites had to keep their order

`Renderer.readRenderTargetPixelsAsync` is the only readback the node renderer
has — there is no synchronous twin anywhere in `three.webgpu.js`. Each site's
ordering constraint was written down and each is now held across an `await`:

- **`page.tsx`'s family switch.** The state update that matters is
  `setRenderedWorldFamily`, which is what the `<Canvas>` is keyed on, and it is
  still on the far side. `setWorldFamily` moved to the NEAR side on purpose: it
  drives the picker, not the canvas, and a picker that waits for a GPU readback
  before it highlights is a click that feels dropped.
- **`WorldTransition.tsx`'s arrival still**, captured inside a `requestAnimationFrame`
  loop whose comment forbids moving the destination mount earlier. The capture
  did not move: the HOLD now stays on screen until the readback lands, with the
  loader still running and the phase unchanged. The hold already had a floor and
  no ceiling, so waiting longer there was already the expected behaviour.
- **`GenieReveal.tsx`'s reveal**, where the wait is free because the overlay has
  not been drawn yet — with a cancellation flag, because a reveal can now be
  torn down before its first frame.

**The download no longer refuses.** `lib/exportImage.ts`'s blank-canvas guard was
the right thing to ship and the wrong thing to keep: it made the button dead on
the node path. It is gone, and the export takes the still at the renderer's
NATIVE resolution rather than the warp's capped one — a file a visitor keeps is
worth every pixel the frame had.

### What it measures, and the finding nobody was looking for

`e2e/scene-still-capture.spec.ts`, four fixtures by three renderers, comparing
the capture against a Playwright screenshot of the canvas element.

**The still reproduces the canvas to between 0.01 and 0.11 of 255 on all twelve
legs.** Row order, row padding, tone curve and colour space are each exercised
on both backends and each lands.

**Getting there produced a fact about this app that was not known: AN EXTRA
FRAME IS NOT FREE.** The capture renders one more frame, and the first
comparison read 16 to 21 of 255 on the universe and the forest. Everything
obvious was ruled out by measurement — not a stale canvas, not a drifting scene
(`readSceneState` reports the same clock, camera and world-position checksum on
both sides, and two captures agree to 0.02), not the post chain, not the
readback. What answered it was asking the canvas to repaint itself at the clock
it is already at: **a zero delta, nothing to integrate, and the repainted canvas
still differs from the frame before it by 16 to 36 of 255 — on the classic
renderer as much as on the node ones.** Something in this app advances per FRAME
rather than per DELTA. The spec now measures that per leg and uses it as the
budget, and the still comes in two orders of magnitude inside it.

A hand-recorded divergence table was written against the first reading —
universe 16.93, forest 20.52 — and thrown away. It was recording the
measurement's own methodology as if it were the app's defect, which is the
failure mode §26 Phase 13 shipped.

**The ratchet in `node-path-diagnostic.spec.ts` is deleted rather than inverted**,
which is the ending it asked for in its own comment. The canvas still reads back
empty and nothing depends on it any more, so an assertion either way would pin a
fact the app stopped consulting. The number is still printed.

**What this does NOT do.** It does not make the canvas readable — `toDataURL` on
a node-renderer canvas is still blank, and any future code that reaches for it
will still get nothing. It does not re-run the transition suite on the node
path: `world-transition.spec.ts` runs on the classic renderer, which is what
every visitor has, and a node-path transition shoot does not exist yet.

---

## 2b. The rollout itself — **ON 2026-09-19**

**Gate: was the last one, and it is open.** Branch
`feat/fe/webgpu-release-rollout`. **`NEXT_PUBLIC_NODE_RENDERER` is unset in every
deployment, and unset means the node renderer for EVERY visitor** — read the
subsection on the owner's decision below before the rest of this section, which
describes the middle setting the default passed through on its way there.

### The blocker was routed around, not fixed, and the distinction is the point

§0 item 2 named the forest's fallback first mount as the second rollout blocker:
**13593 ms of blocked main thread on the node renderer's WebGL2 backend against
3596 ms on the classic renderer**, for the roughly 20% of visitors with no
WebGPU. Nothing in this rollout made that faster. **That number is unchanged and
still true.** What changed is who reaches it: an ordinary visit never selects
the WebGL2 backend any more, because a browser without a hardware WebGPU adapter
gets the classic renderer instead.

So the blocker is not closed; it is **contained** — and on 2026-09-19 the owner
chose to un-contain it. `every-visitor` puts the fallback back under real
traffic, which means **the 13.6 s forest is live again for the ~20% without
WebGPU**, deliberately and with the number in hand. Stage 6's asset pipeline is
where making it actually fast is aimed, and that is no longer optional work.
Writing "blocker closed" here would be the Phase 13 failure mode in
documentation form.

### The probe is used as a veto, never as a promise

§17 rejects "choose the renderer at runtime" by name, and it was right about the
thing it was rejecting: a pre-flight cannot PROMISE that WebGPU will work,
because `requestDevice()` can reject after `requestAdapter()` has succeeded, and
Phase 0 measured exactly that machine. The rollout does not use it that way.

| the probe says | what happens | what a wrong answer costs |
| --- | --- | --- |
| `hardware` | build `WebGPURenderer`, let three choose the backend | nothing new — this is Phase 9's behaviour, fallback included |
| `none` / `absent` | build `WebGLRenderer` | nothing — an adapter that resolved null cannot be followed by a device that succeeds |
| `software` | build `WebGLRenderer` | a machine whose WebGPU is SwiftShader while its WebGL is hardware would otherwise move from the GPU to the CPU |
| has not answered | **build nothing yet** | one `requestAdapter()`, measured at 1–15 ms in Phase 0, inside a window already held at `opacity-0` |

The last row is the one with a cost, and it is bounded:
`WEBGPU_ADAPTER_PROBE_TIMEOUT_MILLISECONDS` resolves to `absent` after 1.5 s so a
wedged driver cannot hold the canvas forever. The wait exists because a renderer
is created by the `gl` factory, once per `<Canvas>`, and cannot be changed
afterwards — correcting it later would mean a remount, which is this app's most
expensive operation.

### Measured, on the two machines that can each exercise one half

`e2e/default-renderer-rollout.spec.ts` pins no renderer, which makes it the only
spec in the suite that measures the decision rather than comparing renderers.
It asks `navigator.gpu` itself and derives its expectation, so it is not a
restatement of the Playwright config:

| project | graphics stack | expected | drew |
| --- | --- | --- | --- |
| `desktop` | SwiftShader, no WebGPU | `webgl` | **`webgl`**, forest and universe |
| `webgpu` | RTX 4060, real driver | `webgpu` | **`webgpu`**, forest and universe |

It asserts `webgl2` on neither, before the equality, so a failure names the
regression rather than the mismatch. The value asserted is `graphicsBackend` on
the client-render report — read off the renderer INSTANCE, so a selection that
succeeded and then silently fell back would fail this.

### It reversed one of Phase 13's three approvals, on that approval's own reasoning

A lost `GPUDevice` used to recover onto `WebGPURenderer` with `forceWebGL`.
§18.3(b) gave three reasons, and the third was that the WebGL2 backend **ships
anyway** — roughly 20% of visitors get it from the start, so the recovery landed
on a path with real traffic rather than a stub reached only by accident.

**The rollout deleted that reason.** Browsers without WebGPU now get the classic
renderer, so the WebGL2 backend ships to nobody: it is reachable only by the
harness, by `every-visitor`, and — until this changed — by a lost device. The
two surviving reasons (it keeps Architecture A; a lost device says nothing about
WebGL2) are then weighed against **13593 ms against 3596 ms on the forest**, and
they do not carry it. Answering a dead GPU with this app's slowest possible
remount, at the moment the visitor is already looking at a broken scene, is the
worst available answer.

**And leaving it would have made the rollout contradict itself in the one case
nobody watches.** Refusing to send ordinary visitors to a backend measured at
four times the classic renderer's first mount, and then sending them there on
device loss, is not a policy.

One consequence is easy to miss and is unit-tested because of it: the remount
key's suffix used to be derived from the renderer choice, which worked because
`node-forced-webgl` has a distinctive one. The classic renderer's suffix is
EMPTY — so a page that lost its device while on the node renderer would have
produced the key it already had, React would have kept the dead canvas, and the
recovery would silently not have happened. `rendererRemountSuffix` reads the
decision rather than the choice, and adds `-recovered`.

### THE OWNER TOOK THE DECISION THIS SECTION LEFT OPEN — `every-visitor`, 2026-09-19

Everything above describes the middle setting, which was the default for the
length of one commit. It is not the default any more. Shown the cost it buys and
the cost it accepts, the owner's instruction was to set the variable and fix
whatever broke, and **the default is now `every-visitor`: the node renderer for
everybody, WebGL2 backend included.**

It is set as a CODE DEFAULT and not as a deployment variable, and the reason is
evidence rather than preference: `.env.local` is committed in this repository
and carries `NEXT_PUBLIC_GATEWAY_BASE_URL=http://localhost:41800`, a value no
deployed build could be using. That proves the Vercel deployment overrides this
repository's env from its own dashboard, so a rollout living only in a file
would be a rollout that silently did not happen — a bug `parityHarness.ts`
records this project having shipped once already. `.env.local` sets it to the
same value so local development and the Playwright build are explicit.

**WHAT IT ACCEPTS.** The forest's 13593 ms of blocked main thread on the WebGL2
backend, against the classic renderer's 3596 ms, for the roughly 20% of visitors
with no WebGPU — and §19.5 says that figure is likely worse for this product,
because caniuse weights global traffic while this audience is Vietnam-skewed and
arrives through WebView-backed in-app browsers. Nothing in this branch made that
number smaller. **Stage 6 is now the stage that pays this down, and it moved
from last to first on the list.**

**WHAT IT RESOLVES, AND THIS IS THE LARGER HALF.** §7 used to be blocked on a
question nobody had answered: is the product allowed to look better on browsers
with WebGPU? **With `every-visitor` the question dissolves, because the classic
renderer stops shipping to anybody.** The 12.22 / 19.80 / 9.90 divergence stops
being a per-browser difference in what people see and goes back to being what it
was before the rollout — a comparison against a reference implementation that no
visitor receives. `scene-parity` keeps its full value as a regression ratchet and
loses its claim on what the product is allowed to look like.

**So Stage 5's gate is open**, and it is the first time in this document that it
has been.

**MEASURED, AND THE MEASUREMENT IS NEW.** `e2e/default-renderer-rollout.spec.ts`
now asserts the node renderer everywhere and derives only the BACKEND from the
browser:

| project | graphics stack | expected | drew |
| --- | --- | --- | --- |
| `desktop` | SwiftShader, no WebGPU | `webgl2` | **`webgl2`**, forest and universe |
| `webgpu` | RTX 4060, real driver | `webgpu` | **`webgpu`**, forest and universe |

The first row had never been checked. The harness's `webgpu-forcewebgl` leg runs
only on the real-driver project, so **nothing in this suite had ever put the node
renderer on a stack with no WebGPU at all and asked whether it reaches a frame.**
It does.

### What the rollout does NOT do

- **It does not make the WebGL2 backend fast.** See above.
- **It does not stage by percentage.** `rendererSelection.ts` explains why at
  length: a stable per-visitor bucket needs an identifier this app deliberately
  does not mint. The kill switch plus the `graphicsBackend` split is the trade.
- **It does not test the kill switch or `every-visitor` end to end**, because
  `NEXT_PUBLIC_*` is inlined at build time and the suite builds once. Their
  parsing is unit-tested; saying so is cheaper than a spec that appears to cover
  them.

---

## 2c. The GTAO backend gate — **BUILT 2026-09-19**

**The first thing done about the cost §2b accepted, and it is a third of it.**

§26 Phase 13 recorded that "about 5.5 s" of the forest's WebGL2 first mount was
the GTAO pass, measured. That number was re-measured here on the shipped
configuration, by disabling the pass and re-enabling it with nothing else
changed:

| forest, blocked main thread | with GTAO | without GTAO | difference |
| --- | --- | --- | --- |
| node · **WebGL2** | **15916 ms** | **10304 ms** | **−5612 ms, −35%** |
| node · WebGPU | 820 ms | 848 ms | none, inside noise |
| classic `WebGLRenderer` | 3315 ms | 3402 ms | none — it runs N8AO, not this pass |

**The asymmetry is the whole argument.** Phase 13 found the WebGL2 backend
creates pipelines SYNCHRONOUSLY while WebGPU's creation is asynchronous by
design, so GTAO is not expensive to RUN on the fallback — it is expensive to
COMPILE there, once, during the app's most visible moment. `every-visitor` put
roughly 20% of visitors on that backend.

So `NodePostEffects` now skips GTAO when `backend.isWebGPUBackend` is not true.
In the shipped configuration that takes the forest's fallback first mount from
**15916 ms to 10524 ms**.

### What it costs, which is not nothing

**The forest loses its ambient occlusion on browsers with no WebGPU.**
`scene-parity`'s WebGPU-against-forceWebGL comparison for the forest goes from
**1.21 to 4.12 of 255**, with 22.72% of pixels differing against 7.99% before —
and that is now the **only deliberate entry** in `KNOWN_BACKEND_DIVERGENCE`,
recorded with both numbers and with instructions to delete it if the gate is
removed.

It also makes §28.3's claim that the fallback *"is not a degraded rendition of
the node path; it is the node path"* false for one family by one pass, on
purpose. That claim was worth more when the fallback shipped to nobody.

One number moved in the other direction and is worth noting rather than
claiming: the forest's **forceWebGL against WebGL** comparison improved from
19.50 to 17.55, because the classic renderer runs N8AO rather than GTAO and
removing GTAO moved the fallback toward it. That is a coincidence of two
different AO implementations, not evidence that the gate is free.

### It does not make the fallback good, and saying so is the point

**10.5 s is still a multi-second freeze against the classic renderer's 3.3 s.**
A third of a bad number is a better bad number. Phase 13's unattributed
remainder is NOT texture upload — see §2d, which rules it out — and Stage 6 is
it is where the rest of this goes.

**Reversing this is one function.** `backendAffordsAmbientOcclusion` returning
true restores the pass, the 5.4 seconds and the parity, and the ledger's own
halving rule will then demand its entry be deleted.

---

## 2d. The forest fallback's remaining ten seconds is NOT texture upload — **MEASURED 2026-09-20**

**This section retires a hypothesis this plan had been steering by, and it is
retired by a number that was already in the table.**

§26 Phase 13 attributed part of the forest's WebGL2 first mount and left the
rest unexplained, with *texture upload* named as the leading guess. Stage 6 — an
asset pipeline — was promoted to first on the strength of it. Re-measured on the
shipped configuration:

| forest, first mount | to first registration | main thread blocked | long tasks |
| --- | --- | --- | --- |
| classic `WebGLRenderer` | 286 ms | 3534 ms | 2 |
| node · **WebGL2** | 336 ms | **10293 ms** | **1** |
| node · WebGPU | 476 ms | **892 ms** | 2 |

**Two things in that table rule texture upload out.**

The first is the WebGPU row. It draws the same forest, from the same files, with
the same textures, and its ENTIRE main-thread cost is 892 ms. Whatever uploading
those textures costs, it is inside that — so it cannot be most of the fallback's
10.3 s. An asset pipeline would be attacking a number bounded by 892 ms.

The second is the shape. **The fallback's 10.3 s is ONE long task**, not an
accumulation: a single uninterrupted synchronous block. Uploads are many
separate calls, one per texture, and would show as many tasks the way the
universe's 6 do.

What is left is what §26 Phase 13 already established about this backend and
what the GTAO gate in §2c confirmed by moving 5.6 s with one pass: **the WebGL2
backend creates its pipelines SYNCHRONOUSLY**, and the forest has more distinct
materials than any other family — canopy, trunks, undergrowth, ground, water,
terrain, animals, weather. Each one compiles, in order, in that single task.

### What this changes about the plan

**Stage 6 does not pay this down, and its promotion to first was based on the
retired hypothesis.** It still has its own case — 32.1 MB of 8K JPEGs is 134 MB
of decoded RGBA for one of them — but that case is about download and memory,
not about the fallback's freeze, and it should be argued on those terms.

**The lever is asynchronous compilation, and it has already been measured
working.** §26 Phase 13 built `renderer.compileAsync( scene, camera )` as a
warm-up and recorded **roughly 45% off the first mount on three fixtures of
four**. It was reverted on 2026-09-18, and NOT because it failed to save: it
moved pixels. The universe's two node backends went from 0.45 to 0.88 of 255 on
a worst block of 52 against a tolerance of 40, and removing the warm-up restored
every recorded number exactly.

The recorded mechanism is that `compileAsync` advances the node frame —
`nodeFrame.renderId ++` and `nodeFrame.update()` — and the node post chain's
film grain is a function of `time`. That explains the direction and not the
magnitude, which is why the debts were not re-recorded against it.

**That experiment was run on 2026-09-20 and it half worked.** Restoring the node
clock returns the universe to 0.24 of 255 against a recorded 0.25, and leaves
the ocean at 0.31 and 0.02 — the grain explanation was right. The forest moved
anyway, and the warm-up therefore ships for every family but the forest.

**AND LATER THE SAME DAY THE FOREST'S EXCLUSION STOPPED BEING ABOUT PIXELS.**
Part of its 4.98 was the harness racing the warm-up it never waited for; with
the wait added it reads 4.60. What settles it is the cost: giving the forest a
warm-up took its WebGL2 backend from **10524 ms of blocked main thread to
22485 ms**, with the warm-up itself TIMING OUT at its 10 s ceiling, and pushed
its WebGPU first frame from ~900 ms to 7089 ms. A warm-up that does not finish
is not work skipped — the frames build every pipeline again afterwards and the
tab pays twice.

**So asynchronous compilation is NOT the forest's lever, and the plan should
stop treating it as the one outstanding idea for that family.** What the same
day's measurement points at instead: the forest reaches its first frame in
473 ms on WebGPU and blocks for only 815 ms, and its next sixty frames still
take 8171 ms of wall clock waiting on the driver. That is pipeline creation
spread across the frames, and the cache for it lives on the `GPUDevice`, which
this app destroys on every canvas remount — which is why the second switch to a
family costs the same as the first. three.js supports sharing one device
(`WebGPUBackend.init` takes `parameters.device`; `dispose()` destroys only a
device it created). **It is blocked on resource teardown, not on plumbing:**
`Renderer.dispose()` frees its maps through `DataMap.dispose()`, which assigns a
fresh `WeakMap` and destroys no GPU texture or buffer, so a shared device trades
a stall for unbounded GPU memory. Whoever takes it needs explicit per-renderer
teardown and a way to measure GPU memory first. The other lever is fewer
distinct materials, which is Stage 2 and Stage 5.

See the architecture knowledge doc for the full tables.

An earlier, unrelated measurement is easy to confuse with this and says the
opposite: `compileAsync` on the CLASSIC `WebGLRenderer` blocked for the same
2.5-3 s as the plain path on this ANGLE/D3D11 target, because
`KHR_parallel_shader_compile`'s completion query does not honour its
non-blocking contract there. That is recorded on `UniverseCanvas`'s
`disableShaderErrorCheckingInProduction` and is about a different renderer.

**And it may be worth nothing at all.** 892 ms against 10.3 s is the whole
argument for the rollout; the visitors paying the 10.3 s are the ones whose
browsers have no WebGPU, and the number that matters for them is whether 10.3 s
is tolerable, not whether it can be made 6. That is a product decision and it is
not this document's to make.

---

## 3. Stage 1 — A sustained-load harness (the instrument every later stage needs) — **BUILT**

**Gate: open, and this is the one that goes FIRST.** The plan originally put
Stage 0 first because it is the rollout blocker. That was an ordering by
urgency rather than by dependency: Stage 0 unblocks shipping, Stage 1 unblocks
knowing, and every stage below Stage 1 makes a performance claim that cannot be
checked until it exists. Stage 0 can run beside it.

**What is missing, exactly.** The parity harness draws with `frameloop="never"`
and steps a pinned clock sixty times, *precisely so that it never measures a
frame rate* — that is what makes two images comparable, and it is the right
trade for parity. It is the wrong instrument for everything below. §26 Phase 11
says so in its own words: adaptive DPR and per-frame instance upload "are NOT
measured … both need a sustained-load harness this one is the wrong shape for".

**What it has to produce**, and the list is short because a long one never gets
built:

- a free-running frame loop on a fixture, after a warm-up long enough that
  pipeline creation is finished (Phase 13 makes that a bounded wait rather than
  a guess);
- frame-time percentiles, not a mean — the repo's bar is a floor, and a mean
  hides exactly the frames that break it;
- per-frame CPU time attributable to instance uploads, because that is the
  quantity Stage 2 claims to remove;
- three legs, like every other measurement here: `WebGLRenderer`, node/WebGL2,
  node/WebGPU.

**The trap this must avoid, and it has already caught this project twice.** Run
it on SwiftShader and it will report that a fine scene is broken; run it on the
real GPU with something else on the machine and two runs differ by the load
rather than by the code. It belongs in the `webgpu` Playwright project, on the
real driver, and its output is percentiles with the machine named beside them.

**Done means:** a number for today's renderer on all four fixtures, committed as
the baseline that every stage below is measured against.

### BUILT 2026-09-18, and the baseline is below

`e2e/sustained-load.spec.ts` on the `webgpu` project, driven by
`measureSustainedFrames` on the parity harness. Sixty warm-up frames stepped and
discarded, three hundred timed at a fixed sixty-per-second timeline, percentiles
by nearest rank. RTX 4060 Laptop, ANGLE/D3D11, one run per cell.

**Milliseconds per frame, p50 / p99 / worst.** Re-measured 2026-09-18 after §26 Phase 13's pipeline
warm-up was reverted; the numbers are within run-to-run noise of the first version, which is itself
worth knowing — the warm-up changed the first mount and did not change the settled frame.

| fixture | `WebGLRenderer` | node · WebGL2 | node · WebGPU |
| --- | --- | --- | --- |
| universe | 0.50 / 3.70 / **113.4** | 0.10 / 0.20 / 0.30 | 0.10 / 0.40 / 8.70 |
| forest | **7.00** / 8.80 / 232.3 | 1.00 / 1.30 / 4.40 | 1.00 / 3.60 / 65.6 |
| ocean, underwater | 0.70 / 15.60 / 39.7 | 0.70 / 1.80 / 3.10 | 2.00 / 4.70 / 81.4 |
| ocean, above water | 0.00 / 0.30 / 0.50 | 0.10 / 0.50 / 1.10 | 0.10 / 0.70 / 2.10 |

**Superseded for the forest on 2026-09-20, by a change outside this plan.**
Taking the trigonometry out of the pond water's per-frame vertex loop moves that
fixture to **0.50 ms on node/WebGL2 and 0.60 ms on node/WebGPU**, measured
before and after in one session. The classic leg does not move — its frame is
seven milliseconds of `EffectComposer`. The rest of the table stands. See the
architecture knowledge doc.

**THE FOREST COSTS 7.00 ms A FRAME ON THE RENDERER EVERY VISITOR HAS AND 1.00 ms
ON THE ONE THEY DO NOT.** That is 42% of a 60 fps budget against 6%, and it is
the first steady-state number this project has ever had.

**Where the difference is, measured rather than assumed.** The two families that
mount a post chain are the two with a gap. The ocean, which mounts none on
either path, agrees to within 0.3 ms on p50. So this is `postprocessing`s
`EffectComposer` against three’s `RenderPipeline`, not `WebGLRenderer` against
`Renderer` — a reason to want the rollout that is independent of WebGPU.

**The worst frames are the other finding and they belong to the classic path.**
113 ms on the universe, 232 ms on the forest, 40 ms underwater, one per run,
against a worst of 4.4 ms on node/WebGL2. One frame in three hundred is not a
frame-rate problem, it is a visible hitch, and nothing in this repo could see it
until now.

**What it is NOT: proof that the node renderer is several times faster.** The
draw accounting says the legs were asked for similar but not identical work, and
the node/WebGPU column understates itself — its per-frame number is CPU
submission, and the queue drain after three hundred frames is hundreds of
milliseconds, which is GPU work that had not finished. Classic and node/WebGL2
drain in 0.0 ms because they have no queue to drain. Every comparison ACROSS the
three legs carries both caveats; the comparison this instrument is for is a
fixture against itself, on one leg, before and after a change.

**Where the difference is, measured rather than assumed.** The two families that
mount a post chain are the two with the gap; the ocean, which mounts none on
either path, agrees to within 0.3 ms on every leg. So this is the cost of
`postprocessing`'s `EffectComposer` against three's `RenderPipeline`, not of
`WebGLRenderer` against `Renderer`.

**The worst frames are the other finding, and they belong to the classic path.**
A 496 ms frame on the universe and a 236 ms frame on the forest, one per run,
against a worst of 3.7 ms on node/WebGL2. One frame in three hundred is not a
frame rate problem, it is a visible hitch, and the instrument that would have
found it did not exist until now.

**A defect in the instrument, named rather than worked around.** On the two
node/WebGL2 cells that mount the post chain, the draw accounting reports "2
calls, 2 triangles" — a bare composite — where the WebGPU leg of the same
fixture reports 173 calls over 6.5M triangles. The ocean's node/WebGL2 cells,
which mount no chain, account correctly. So `info` on that backend does not
accumulate across a chained frame the way `autoReset = false` promises. **This
is a hole in the instrument, not a claim about the scene**: §26 Phases 5 and 10
already photographed those legs and found them within 0.44 and 1.31 of 255 of
the WebGPU leg, so they are drawing the forest. Two of twelve cells therefore
have timings that can be trusted and draw counts that cannot.

---

## 4. Stage 2 — Particle integration on the GPU

**Gate: SHUT until Stages 0 and 1 are done.** This is the first stage that is a
graphics change rather than an instrument, and it is the one §15.2 already
picked out: *"Defer. Real upside, no parity requirement broken, but not phase
one."*

**The candidates, and they are chosen by what they cost today rather than by
what would be fun to move:** the ocean's three marine-snow layers plus the
bioluminescent fourth, the bubbles, and the forest's weather. Each is a large
instanced population whose per-frame positions are integrated on the CPU and
uploaded.

**The design constraint that decides the shape.** This app's determinism is not
a preference: the same seed must produce the same scene on any device, and
`oceanRigFaunaBehavior.test.ts` and `forestMath.test.ts` are the reason that
holds. So **spawn stays on the CPU, seeded, tested** — only the integration
moves. A particle whose starting state is seeded and whose motion is a pure
function of elapsed time and that state is reproducible on the GPU; a particle
whose motion depends on the order the GPU happened to schedule it is not, and
none of these needs to.

**The fallback is not hypothetical and must be measured, not assumed.** §15.1 is
the surprising part of that section: three's WebGL backend implements
`createComputePipeline` through `transformFeedbackVaryings`, so a TSL compute
node is not automatically a WebGPU-only feature. What is UNVERIFIED is whether
the transform-feedback path is *fast enough to be worth having* — and roughly a
fifth of visitors are on it. A stage that improves the WebGPU leg and regresses
the WebGL2 leg has not improved this app.

**Done means:** Stage 1's percentiles improve on the WebGPU leg, do not regress
on the WebGL2 leg, and `scene-parity.spec.ts` is unmoved on all three ocean
fixtures.

---

## 5. Stage 3 — One linear HDR buffer for the additive layers — **CLOSED, NOT BUILT**

**Gate: CLOSED 2026-09-19. Nothing here is worth building, and the reason is
that its target stopped shipping.**

Follow the three readings of this stage in order, because the sequence is the
lesson:

1. **As written**, it proposed giving the node ocean a linear HDR buffer it was
   assumed to lack.
2. **§0b item 5** found the node path already had one — `_getFrameBufferTarget()`
   builds it whenever tone mapping or a colour-space conversion is needed, which
   for the ocean is always — and that the path WITHOUT linear compositing was the
   CLASSIC renderer, then used by every visitor. The stage was re-aimed at a look
   change on the high-traffic path.
3. **§2b** then shipped `WebGPURenderer` to every visitor, so the classic
   renderer is a reference implementation and a device-loss recovery, not a path
   anybody browses on. **The work this stage proposes would improve a renderer
   nobody receives.**

What remains true and belongs to the ocean rather than to this stage: the node
path's additive compositing differs from the classic path's, `scene-parity`
records it as a 9.90 of 255 debt underwater, and `oceanFrameBudget`'s shots show
it as **7.4% of the twilight frame clipped on the node renderer against 2% or
less on the classic one** when both are photographed after the reveal completes.
That is a question about the ocean's own look on the shipping renderer, and it
is not answered by adding a buffer the shipping renderer already has.

<details>
<summary>The stage as written, kept because the reasoning about WHY linear compositing is correct still holds</summary>

**Gate was: STILL SHUT, and pointed at a different renderer than this section says —
see §0b item 5.** Stage 0 is done, so the gate this
section names is open; the stage did not become buildable, because checking its
premise a third time moved its target.

**In one line: the node path already does what this stage proposes. The path
that does not is the classic renderer — which was every visitor when this was
written and is roughly 20% of them since the rollout (§2b).**
`_getFrameBufferTarget()` builds a half-float intermediate whenever tone mapping
or a colour-space conversion is needed (`three.webgpu.js:60610-60632`), which for
the ocean is always — so on the node path the ocean has composited additive
light in linear and tone-mapped once since Phase 9, chain or no chain. What is
left is a change to how `WebGLRenderer` composites the ocean for everyone: a
look change, on the path carrying the visitors without WebGPU, costing a
fullscreen buffer. That
needs the owner's eye before a line of it, and it is a different proposal from
the one written below.

**The rest of this section is kept as written**, because its argument about WHY
linear compositing is the correct model is the part that survives; only the
question of which path needs it has changed.

</details>

**This is the stage with a real picture behind it, and the ocean's 9.90 of 255
is the argument for it.** Phase 8 established what that number is: the two paths
composite additive light in different spaces. The classic path adds a linear
quantity to an sRGB-encoded backdrop; the node path adds it in linear and
encodes once. §26's own arithmetic showed no compensating scalar exists — the
correction `r' = r / E'(b)` varies from 2.54 to 1.12 across one shaft — so the
god rays were ported faithfully and the difference stated.

**The node path's model is the physically correct one.** That is the finding to
build on rather than tune away: light adds in linear. What it is missing is the
headroom to add into. Today the ocean renders straight to the canvas with no
composer, so every additive layer is clipping against an 8-bit target before the
tone curve ever sees it.

**What WebGPU changes about that.** `rgba16float` render targets are ordinary on
this path rather than an extension dance, and the node post chain already owns
its own buffers (§26 Phase 5). The upgrade is: render the ocean's additive
layers into a float target, tone-map once at the end, and let the roll-off do
what the shader's own comment history says two rounds of hand-tuning were
reaching for — the strength halved to 1.05 and put back to 2.2, a 0.62 ceiling
added and then removed "once the renderer's ACES was back to do the roll-off
properly".

**Corrected 2026-09-18 — see §0, items 3 and 4.** Two things this section said
were wrong, and both made the stage look harder than it is.

The float buffer is **not** a new capability to introduce: `Renderer` defaults
`outputBufferType` to `HalfFloatType` and `PassNode` stamps its render target
from `getOutputBufferType()`, so the universe and the forest have composited in
linear half-float since Phase 5. **The ocean is the only family without one**,
and only because `UniverseCanvas` mounts no chain for it.

And the reason it mounts no chain — "a frame-wide pass cannot read the per-depth
`toneMappingExposure`" — is false on this path. `toneMappingExposure` is
`rendererReference( 'toneMappingExposure', 'float' )`: a uniform that tracks the
renderer property `oceanRig.ts` sets once per rig build. `NodePostEffects.tsx`
already uses it, with a comment saying it must keep working "if this chain ever
serves that family". The blocker is real for `postprocessing`@6.39.4 and was
inherited from it without rechecking.

**So the design is smaller than the stage as written.** Either give the ocean a
minimal node chain — a scene pass and the tone-map node it already has — or
pass `outputType: HalfFloatType` to the renderer, which configures the CANVAS
as `RGBA16Float` with an extended tone-mapping mode and adds no fullscreen
buffer at all. The second has not been tried and is one constructor argument.

**What it must still not break.** The ocean's grade was designed and measured
against three's own ACES at a per-depth exposure. Any chain that serves it must
apply exactly that curve at exactly that exposure, and the parity harness is
what says whether it did.

**Done means:** the ocean's node-vs-classic number is explained rather than
smaller — a look decision the owner has seen, with both frames side by side in
`demos/`.

---

## 6. Stage 4 — The surfacing the scenes already paid for and were not getting

**Gate: OPEN, and it needed no WebGPU at all. Every visitor gets this today, on
both renderer paths.** It is in this document because an audit run for WebGPU
upgrades kept finding things that were simply wrong, and a plan that lists
screen-space reflections while two animals render as chrome is a plan with its
priorities inverted.

**Built 2026-09-18** on branch `feat/fe/webgpu-graphics-upgrade`:

| Defect | What a visitor saw | Fix |
| --- | --- | --- |
| `animal-bear.glb` and `animal-boar.glb` surface only through `KHR_materials_pbrSpecularGlossiness`, which three 0.185.1 does not implement | a white, fully metallic, mirror-rough bear and boar — 2 of the 8 forest animals | converted to metallic-roughness by `scripts/convertSpecularGlossinessModels.mjs`; the committed WebP diffuse maps were already inside the files |
| every tree, decor mesh, landmark and animal had `receiveShadow = false` | nothing in the forest self-shadowed: a trunk in its own canopy's shadow was lit as if in the open | `receiveShadow` on, everywhere the shadow camera reaches |
| every texture arriving inside a `.glb` kept `anisotropy = 1` | bark and leaf cards smeared into grey mips at walking distance | `applyLoadedModelTextureQuality` in the one model walk they all pass through |
| the forest ground's normal and ARM maps were loaded with `useTexture` and never touched | the largest surface in the family, seen almost entirely at grazing angles, dissolving a few metres out | the same helper, which had existed since the planets were sharpened and was called only from `solar-system/` |
| the shared ripple normal map set `minFilter = LinearFilter` | three allocates no mips at all, so a 256px scrolling normal map fed a specular highlight from level 0 at every distance — crawling sparkle on the pond and the river | `LinearMipmapLinearFilter` |

**The ratchet that keeps them fixed.** `committedModelAssets.test.ts` reads
three's own `EXTENSIONS` map out of the installed `GLTFLoader.js` and fails if
any committed model REQUIRES an extension that map does not contain. It was run
against the unconverted bear and fails on it, which is the only evidence that a
passing test means anything.

**BOTH ITEMS THAT WERE OPEN HERE ARE CLOSED BY MEASUREMENT, 2026-09-19 — see
§0b items 6 and 7.** Every one of the sixteen committed ocean GLBs was scanned:

- **Fifteen of the sixteen ship zero images AND no `TEXCOORD_0` at all** — not
  thirteen, and the sixteenth is `prop-shipwreck-stern.glb`, which is a prop
  rather than a fauna and carries 2 images with `TEXCOORD_0` and `TEXCOORD_1`.
  So `loadSpeciesGeometry`'s `deleteAttribute( 'uv' )` deletes an attribute that
  was never present, and these models were authored without UVs rather than
  stripped of them. **"Re-export the ocean fauna with maps" is therefore not an
  export-pipeline problem: there is no texture data in the sources to export.**
  Giving them maps means authoring new art, which is a decision for a person
  rather than a task for a stage.
- **The octopus and the squid are photogrammetry scans carrying `COLOR_0` and
  zero materials**, and `mergeParts` already prefers a part's own `COLOR_0` to
  its material colour, with a comment saying so. `oceanRig.ts:778`'s note reads
  like an open defect and describes a fixed one.

**What remains true** is that the 58 GLBs were produced under three
incompatible compression policies with no committed pipeline. That matters to
Stage 6 and to anything that adds a model; it no longer blocks anything here.

---

## 7. Stage 5 — The effects the node path actually unlocks

**Gate: OPEN as of 2026-09-19, and it is the first time. Read why before the
table, because the reason is not that anything here got easier.**

**THE `every-visitor` ROLLOUT DISSOLVED THIS STAGE'S BLOCKER BY REMOVING ONE OF
THE TWO PATHS.** What follows was written when both renderers shipped, and it
concluded — correctly at the time — that every row in the table would widen a
visible per-browser difference and therefore needed a look decision from the
owner. **The owner made a different decision that answers it: the classic
renderer no longer ships to anybody** (§2b). `scene-parity` still ratchets, and
should, but it now compares the shipping path against a reference implementation
rather than against a second shipping path — which is what it was doing before
the rollout, and what its recorded-debt design was built for.

**So the question below is answered, and the answer is that there is no longer a
two-speed look to authorise.** The paragraphs are kept rather than deleted
because the reasoning is what makes the current state legible, and because
reaching for the `where-webgpu-is-real` middle setting would bring the whole
problem straight back.

**ONE REAL CONSTRAINT SURVIVES AND IT IS NOW SHARPER.** Every effect here must
work on the WebGL2 backend, because that backend now carries roughly 20% of
visitors rather than nobody. A per-pixel raymarch that is free on WebGPU is not
free there, and `ClusteredLightsNode` is the one item the table itself names as
WebGL2-impossible — which under `every-visitor` makes it a look split between
visitors, exactly the thing the rest of this stage no longer has.

<details>
<summary>The pre-rollout argument, kept because reverting to the middle setting restores it</summary>

**EVERY ROW BELOW DIVERGED TWO SHIPPING RENDERERS, AND `scene-parity` IS A
RATCHET THAT WOULD SAY SO.** Until 2026-09-19 the node path shipped to nobody, so
an effect added to it was a change to an unreleased renderer and `scene-parity`
measured how far the unreleased one had drifted from the released one. After the
rollout **both paths carry real traffic** — the node renderer wherever WebGPU is
real, the classic renderer for the roughly 20% without it — and the same number
means something else entirely: **how differently the product looks depending on
which browser a person opened it in.**

**And the divergence is not hypothetical — it already exists, and the rollout
just made it user-visible.** Measured 2026-09-19, node against classic:

| family | node vs classic | pixels differing | what the ledger says closes it |
| --- | --- | --- | --- |
| universe | **12.22** of 255 | 61% | the post chain |
| forest | **19.80** of 255 | 88% | the AO retune and the PMREM bake |
| ocean, underwater | **9.90** of 255 | 75% | the additive-compositing-space difference — **which is Stage 3** |
| ocean, above water | 0.31 of 255 | 0.1% | nothing; this family agrees |

**Do not confuse these with 0.45 / 1.21 / 0.31 / 0.02.** Those are the two NODE
BACKENDS against each other — WebGPU against `forceWebGL` — and they are near
zero, which is Architecture A holding. The numbers that matter after the rollout
are the ones above, and they are one to two orders of magnitude larger. This
document conflated the two rows once already while §2b was being written; the
column headings in `scene-parity`'s own output are the check.

So the question at the top of this section is not one the roadmap gets to defer
until Stage 5. **It is live now, on three families, for whatever share of
visitors have WebGPU.** Stage 5 would widen a gap that is already open; Stage 3
and Stage 4 are the two stages that would CLOSE it, and that reorders this plan
more than anything in §0 or §0b did.

Against that, the individual Stage 5 rows are straightforward: God rays broken
up by a canopy, a lens flare, screen-space reflections, subsurface scattering in
leaves and jellyfish, a planet atmosphere — not one has a classic-path
implementation, and `GodraysNode`, `SSRNode` and `ClusteredLightsNode` cannot
have one.

</details>

**So Stage 5 is not gated on a measurement any more. It is gated on a decision
nobody has made**, and it is the owner's rather than an agent's:

> Is the product allowed to LOOK BETTER on browsers with WebGPU than on browsers
> without, and by how much?

A "yes" re-scopes `scene-parity` from pixel parity to structural parity — same
scene, same objects, same camera, different surfacing — and every entry in the
divergence ledger becomes a deliberate, recorded look difference rather than a
debt to be paid off. A "no" reduces Stage 5 to whatever can be ported to both
paths, which is almost none of it.

**Neither answer is wrong and this plan should not pick one.** What would be
wrong is building a row below, watching the ratchet go red, and then editing the
ledger to make it green — which is how a gate that exists stops existing. The
rule below survives the rollout unchanged and gains a second half:

**The rule for this stage, and the first half is what Phase 13 learned the hard
way:** an effect that improves the WebGPU leg and regresses the WebGL2 leg has
not improved this app — **and an effect that improves the node path while
widening its recorded divergence from the classic one has not improved this app
either, until somebody has said that a two-speed look is what this product
wants.**

Everything from here down was written before the rollout and is preserved as
written. `three` 0.185.1 ships an effect library that only the node path can
use —
`three/addons/tsl/display/` — and the app currently mounts eight of about forty
nodes. These are the ones an audit of the three families picked out, ranked by
how much they change what a person sees. **None is a small change**, and each
one's WebGL2 answer has to be measured rather than reasoned about, because a
per-pixel raymarch is free on WebGPU and is not free on the backend a fifth of
visitors get.

| Upgrade | What changes | Node | Risk |
| --- | --- | --- | --- |
| **God rays occluded by the trees** (`GodraysNode`) | the forest's sun shafts are six additive billboards today and pass through trunks; this makes them a shadow-aware raymarch broken up by the canopy the shadow map already holds | `display/GodraysNode.js` | needs the main light casting shadows, which the forest already does; 64-step march on WebGL2 is the question |
| **Temporal antialiasing** (`TRAANode`) | the only item on this list that probably BUYS frame time: it replaces the multisampling Phase 9 wired into the constructor, and an 8x-resolved target is the largest per-pixel cost in the frame | `display/TRAANode.js` | ghosting on the fast-moving layers — the ocean's drifters and the forest's weather |
| **Screen-space reflections on water** (`SSRNode`) | the app has no scene reflections of any kind; the pond, the river and the sea surface all fake it | `display/SSRNode.js` | grazing-angle only, or it reads as a mirror floor |
| **Translucent foliage and jellyfish** | backlit leaves and drifting bells are the two places subsurface scattering is the whole look, and both are luminance remaps today | `MeshSSSNodeMaterial` — **not** `display/SSSNode.js`, which is a screen-space denoiser and not subsurface scattering | a per-material change, so it has to survive the parity harness |
| **Lens flare on the sun** (`LensflareNode`) | the universe family's bloom already selects the sun; a flare is what the frame is missing | `display/LensflareNode.js` | taste — it is the one item here that can look cheap |
| **Planet atmosphere** | a scattering rim shell the solar family does not have | app-side TSL | none beyond cost |
| **Clustered lighting** (`ClusteredLightsNode`) | the only item found that the WebGL2 backend genuinely cannot have | `lighting/ClusteredLightsNode.js` | splits the two backends' look, which Architecture A exists to avoid |

Every row above gets three legs and a percentile, or it does not ship — and now
also a parity number against the classic renderer, and an answer to the question
at the top of this section.

**One of the three legs changed meaning too.** "It must not regress the WebGL2
leg" was a rule about a fifth of visitors; since the rollout that backend ships
to nobody, and it is reached only by the harness and by `every-visitor`. The leg
is still worth measuring — it is the only cheap warning that an effect is doing
something a non-WebGPU GPU cannot — but a regression there is no longer a
release blocker, and pretending otherwise would block work for a population that
does not exist.

---

## 8. Stage 6 — The asset pipeline, which is where the first mount actually goes

**Gate: OPEN for the measurement, SHUT for the change until Stage 1.**

**The 8K JPEGs are the real owner of §24.1's 1121 ms.** `8k_earth_daymap.jpg`
is 4.4 MB on disk and 8192x4096x4 = **134 MB of RGBA once decoded**, and the
solar-system catalogue holds several. KTX2/BasisU would upload them
GPU-compressed with mipmaps and no decode at all — and three 0.185.1 already
ships `KTX2Loader`, the Basis transcoder (`examples/jsm/libs/basis/`) and an
explicit WebGPU branch, while drei ships the `Ktx2` wrapper. The decoder would
be self-hosted exactly as the DRACO one already is, for the CSP reason
`modelDecoders.ts` documents.

It is not free: ETC1S on disk is larger than a well-compressed JPEG, so this
trades download bytes for GPU bytes and a stall. **That trade needs the
measurement Stage 1 produces**, and it is the clearest case on this list of a
change that is obviously right in GPU terms and not obviously right in total.

**THIS STAGE MOVED FROM LAST TO FIRST ON 2026-09-19.** `every-visitor` puts
roughly 20% of visitors on the WebGL2 backend and its 13593 ms forest first
mount, deliberately and with the number in hand (§2b). Nothing else on this list
pays that down. It is no longer the stage to do when the interesting ones are
finished; it is the one the rollout created a bill for.

**AND THE TOOLING BLOCKER REPORTED EARLIER WAS WRONG.** It was reported that
this needs a native encoder — `toktx` or `basisu` — and that none is installed
on the development machine, which is true as far as it goes. **`ktx2-encoder` is
on npm at 0.6.0 and is a WASM build**, so the encode step can be a committed
`.mjs` script beside the other pipeline scripts, with no native install and no
environment decision. That removes the reason this was described as blocked; the
work itself is unchanged and unstarted.

**And LOD is CLOSED, by the first thing Stage 1 measured.** The audit proposed
splitting the forest's tree ring into a near and a far bucket — no new asset
needed, `tree-fir-distant.glb` is already the same pack's LOD2 — and gated it
on confirming that vertex work is what costs the milliseconds. It is not. The
classic leg draws **8.07M triangles in 7.40 ms**; the node/WebGPU leg draws
**6.51M in 1.00 ms**. A path that draws 81% of the geometry in 14% of the time
is not geometry-bound, so halving the geometry would buy almost nothing. The
same measurement says where the time goes instead, and it is the post chain.

**This is what the instrument was for.** The proposal was reasonable, the asset
was already committed, and it would have been a week of work against the wrong
cause. It cost one run to rule out.

---

## 9. What this plan deliberately does not propose

Each of these has been considered and rejected, with the reason, so that a later
reader finds an argument rather than an omission.

| Not proposed | Why |
| --- | --- |
| **GPU frustum / occlusion culling** | The ocean disables frustum culling today, on purpose. Turning it back on in a different place changes what is drawn, which is a behaviour change dressed as an optimisation (§15.2). |
| **FFT ocean instead of analytic Gerstner** | A redesign, not an upgrade. The sea state, optics and depth curve are pure TypeScript with tests behind them, and replacing the wave model throws that away to buy detail nobody has asked for (§15.2). |
| **Moving creature behaviour to compute** | Seeded, unit-tested, and the determinism it guarantees is a product property. §15.2 says avoid; nothing since has changed that. |
| **Procedural texture generation on the GPU** | Still not proposed, but **the reason given here was wrong** (§0). The 1121 ms of `texSubImage2D` is the solar-system family's committed 8K JPEGs; the largest procedural bake in the repo is 1024x512. The honest reason is that the bakes are one-time, seeded and unit-tested, and moving them to the GPU trades that for a saving nobody has measured. The 8K JPEGs are a separate and better target — see Stage 4. |
| **A percentage-based rollout** | Decided in Phase 12 and re-affirmed here: it needs a stable per-visitor identifier, and this app deliberately has none. That absence is what lets an unauthenticated browser POST into the platform's own numbers. |
| **Retiring `WebGLRenderer`** | Not while the classic path is what every visitor renders through. `WebGLRenderer` is not deprecated anywhere in r171–r186, so the fallback is not on borrowed time and there is no deadline forcing this. |

---

## 10. The three decisions this plan closes

Presented for approval at the end of Phase 12 and decided on 2026-09-17, with
the owner's instruction to decide them rather than hold them.

**1. The god rays keep the faithful port, and the difference is documented
rather than corrected.** Accepted. No compensating scalar exists — this is
arithmetic, not taste — and a constant chosen to make one measurement agree is
an invented lever dressed as physics. The lever if the classic look is wanted
back is `GOD_RAY_STRENGTH_MULTIPLE`, one number, and it moves both paths.
Stage 3 is where the difference gets addressed properly.

**2. A lost `GPUDevice` falls back to `WebGPURenderer` + `forceWebGL`, not to
`WebGLRenderer`.** Accepted. It keeps one renderer class and one shader source,
a lost device says nothing about WebGL2, and it is a configuration with real
traffic on it rather than a stub reached only by accident. Phase 13 also removes
the one argument against it: the WebGL2 backend's first-mount cost.

**3. No percentage-based rollout.** Accepted, and recorded in §6 above as a
standing decision rather than a phase-local one.

---

## 11. What this document does not prove

- **No stage below Stage 1 has a measurement.** Every performance claim here is
  a prediction with a named gate in front of it, and the gate exists because the
  instrument does not.
- **One machine.** Every number in §1 is an RTX 4060 Laptop under ANGLE/D3D11
  with a cold shader cache on every page. The WebGPU/WebGL2 split those numbers
  are weighted by is still §19.5's estimate until the flag goes on and the
  analytics field Phase 12 shipped starts answering.
- **Field defect reports for `WebGPURenderer` at production scale remain
  ungathered** (§28.3 item 4), and cannot be gathered from this machine. That is
  an argument for turning the flag on and reading the failure counts, not an
  argument for any stage above.
- **Stage 5's table is a reading of three's source, not of its behaviour.** Every
  node named there was confirmed to exist in the installed 0.185.1 with the
  signature claimed. **Not one has been run in this app, and that is still true
  after Stage 0** — nothing in Stage 0 touched an effect node. §30.2 of the migration
  report is the standing warning about exactly that distinction: `sizeNode` and
  `pointUV` are both present in the export list and both do nothing, and the
  only way that was found was by running them.
- **THE ROLLOUT SHIPPED A PRODUCT THAT LOOKS DIFFERENT PER BROWSER, BY 12 TO 20
  OF 255 ON THREE FAMILIES, AND NOBODY HAS LOOKED AT THE TWO PICTURES SIDE BY
  SIDE.** The divergence ledger has stopped being "how far the unreleased path
  has drifted" and become "how differently the product looks depending on which
  browser a person opened it in": universe 12.22, forest 19.80, ocean 9.90. Every
  one has a named cause and a named closer, so none of it is mysterious — but
  the numbers were acceptable as DEBT against an unreleased renderer and nobody
  has decided whether they are acceptable as a SHIPPING DIFFERENCE. That is a
  look judgement, it is the owner's, and §7 states it as a question rather than
  answering it.
- **THE SHOTS TO ANSWER IT ARE ALREADY COMMITTED.**
  `apps/myunivokai-personalization/e2e/shots/scene-still-capture/` holds a
  `<fixture>-webgl.png` and a `<fixture>-webgpu.png` for all four fixtures, taken
  at the same pinned time on the same machine. Opening `forest-world-webgl.png`
  beside `forest-world-webgpu.png` is the whole of the decision, and it costs
  nothing.
- **THREE OF THIS DOCUMENT'S OWN CLAIMS WERE WRONG IN THE SAME DIRECTION, AND
  THE DIRECTION IS THE WARNING.** §0b items 5, 6 and 7 each describe work this
  plan proposed against a defect that either did not exist or lived on the other
  renderer. All three were written from reading the app rather than measuring it,
  and all three took minutes to check. A stage that has not been checked that way
  is a stage whose gate is not really shut.
- **Stage 4's five fixes are verified mechanically and not photographically.**
  The unit ratchet proves the bear is no longer asking for an extension three
  cannot read; it does not prove the bear looks like a bear. That is what the
  re-taken shoot is for, and it is the reason the shoot is part of "done" in
  `agents/frontend-agent.md` rather than optional.
