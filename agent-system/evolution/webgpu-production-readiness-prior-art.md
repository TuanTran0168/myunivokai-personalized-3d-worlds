# WebGPU in production — prior art, and what it says about our three symptoms

> **Document status:** Research. **Nothing here is approved and nothing here is
> built.** This is a literature sweep, not a measurement. Where it disagrees
> with a number produced on this machine, **the number wins** — see
> [`../memory/execution-records/webgpu-persistent-host.md`](../memory/execution-records/webgpu-persistent-host.md),
> which exists because three predictions in the research it implemented were
> contradicted by measurement.
> **Raised:** 2026-09-21, on branch `fix/fe/webgpu-runtime-stability`, against
> three symptoms already established from source and from measurement.
> **Last source review:** 2026-09-21. Installed `three@0.185.1` (MIT, verified
> in `node_modules/three/LICENSE` and `package.json`); upstream `dev` and the
> GitHub API read the same day.
> **Companions, not superseded:**
> [`../research/webgpu-persistent-device-resource-lifecycle-research.md`](../research/webgpu-persistent-device-resource-lifecycle-research.md)
> (what this repo measured) and
> [`../research/webgpu-full-migration-feasibility-2026.md`](../research/webgpu-full-migration-feasibility-2026.md)
> (how the migration was scoped). This document adds only what *other people*
> have already paid for.

## How to read the claims in here

| Marking | Means |
| --- | --- |
| **UPSTREAM** | Read out of a three.js issue, PR or release, via the GitHub API on 2026-09-21. Issue/PR number given. |
| **PRIMARY** | A specification, browser-vendor document, or engine documentation. URL given. |
| **FIELD** | A report by someone shipping this. Weaker: I could not verify the reporter's independence in every case, and say so where it matters. |
| **VERIFIED HERE** | Read out of the installed `three@0.185.1` source in this working tree. File and line given. |

A **SEO-grade blog is not a source in this document.** Several of the
highest-ranking search results for every query below ("WebGPU is
production-ready. All major browsers support it." —
[utsubo.com](https://www.utsubo.com/blog/webgpu-threejs-migration-guide)) make
confident maturity claims with no measurement behind them and are contradicted
by the upstream issue tracker in the same week. They are cited only where they
are the claim being disputed.

---

## 1. The headline

**Two of the three symptoms are documented upstream, one of them with a fix
that already shipped in a release we are not on. The third is documented by the
browser vendor's own best-practices page, to the minute.**

| Our symptom | What the literature says | Confidence |
| --- | --- | --- |
| 1 · `setIndexBuffer … not of type 'GPUBuffer'` after a `dispose()` | **Confirmed, reproduced by a third party, accepted by the maintainer, fixed in r186** (#34285 → PR #34287). A separate report (#34053) states our exact `needsRefresh` analysis on r185 and was closed *"Can't repro"*. | High |
| 2 · ~11–12 s world switch, pipeline compilation, `compileAsync` changed nothing | **Confirmed as a class**, and the specific reason our warm-up failed was explained by the maintainer in 2025 and given an API — `PassNode.compileAsync()` — that is **already in our installed tree and that we are not calling**. | High on the cause, medium on the remedy |
| 3 · Device loss, then `requestAdapter()` refused for the origin | **Documented exactly**, including the two-minute window, by Brandon Jones' WebGPU best practices, and corroborated by Chrome's own troubleshooting page. Our measurement reproduced the documented policy. | High |

**The single most consequential finding is that we are one minor version behind
the fix for symptom 1.** r186 shipped on 2026-09-08; we run 0.185.1.

---

## 2. Is `WebGPURenderer` production-ready at r185?

**Claim: "production-ready" is a marketing sentence that the upstream issue
tracker does not support, and three.js's own maintainers do not use it. What is
true is narrower and more useful: it is shipped, it is default-on in the
library, and it has a known, open, high-priority performance defect and an
actively churning materials layer.**

### What three.js itself says

The official reference page is careful and says almost nothing:

> "This renderer is the new alternative of `WebGLRenderer`." … "By default, the
> renderer tries to use a WebGPU backend if the browser supports WebGPU. If
> not, `WebGPURenderer` falls backs to a WebGL 2 backend."
> — [WebGPURenderer docs](https://threejs.org/docs/pages/WebGPURenderer.html)

There is no maturity statement, no performance guidance and no lifecycle
guidance on that page. (I could not retrieve the prose manual page's text
directly — it is client-rendered and both the site URL and the repository path
404 — so I do not quote the widely-repeated *"`WebGLRenderer` is still
maintained and the recommended choice for pure WebGL 2 applications"* line. It
appears in search summaries; I could not confirm it at source, and it is not
load-bearing below.)

### What the tracker says

**UPSTREAM.** [#30560, *"WebGPURenderer: Current UBO system has severe
performance issues with many render items"*](https://github.com/mrdoob/three.js/issues/30560),
filed 2025-02-19, labelled **High priority** and **Needs Investigation**, is
**still open** as of 2026-09-21. Twenty thousand non-instanced cubes: ~60 fps on
`WebGLRenderer`, ~15 fps on `WebGPURenderer`.
[#31055](https://github.com/mrdoob/three.js/issues/31055) (r175, 3 000 cubes,
~10× slower) was closed as a duplicate of it.

On the forum, Mugen87 is direct about the cause and the workaround:

> "There is an distinct performance issue in `WebGPURenderer` which affects
> applications with many draw calls." … "The workaround right now is to use
> instancing and batching whenever possible."
> — [three.js forum, 2025-11-06](https://discourse.threejs.org/t/webgpu-performance-issue/87939)

and earlier, on the mechanism:

> "All 20.000 cubes share the same node builder state but each cube uses a UBO
> for its object scope uniforms (like the world matrix). This ends up in many
> `setBindGroup()` / `bindBufferBase()` as well as `writeBuffer()` /
> `bufferData()` calls which significantly slow down the renderer."
> — [three.js forum](https://discourse.threejs.org/t/why-webgpurenderer-performance-significantly-lower-than-webglrenderer/77629)

### What the last four weeks say

Three data points, all from August–September 2026, all upstream:

- **UPSTREAM.** [#34386, *"TSL performance optimizations"*](https://github.com/mrdoob/three.js/issues/34386),
  opened by **mrdoob himself** on 2026-08-27 (milestone r187), reports that
  `LightsNode.analyze()` double-analyses the whole lighting stack, that
  `ContextNode.setup()` causes every `If()` body and `TextureNode` clone to
  execute twice, and that fixing the first alone cuts fragment WGSL from
  **16.5 KB to 10.3 KB (−38 %)**. Mugen87's reply: *"Point 1 and 2 should
  definitely be fixed. I would consider them as real bugs."*
- **UPSTREAM.** [#34434](https://github.com/mrdoob/three.js/issues/34434),
  2026-09-02, **open**: `Node.getNodeType()` is unmemoised recursion, so
  `NodeBuilder.build()` cost is proportional to the number of *paths* through
  the node graph, not the number of nodes. The reporter's graph never returned
  from `build()` — *"over 168 million `getDataFromNode` calls were counted
  before the tab was killed."*
- **UPSTREAM.** [#34597](https://github.com/mrdoob/three.js/issues/34597),
  2026-09-17, closed by [PR #34610](https://github.com/mrdoob/three.js/pull/34610)
  and [PR #34601](https://github.com/mrdoob/three.js/pull/34601): the WebGPU
  renderer's **WebGL2 fallback never deleted a GL program, shader or VAO** —
  `Backend.destroyProgram` was implemented twice and called by nothing.

### What it means for us

**The node/WebGL2 fallback path, which
[`threejs-scene-architecture.md`](../knowledge/frontend/threejs-scene-architecture.md)
records as roughly a fifth of visitors before the 2026-09-19 reversal, was
leaking every GL program it ever compiled, in every version up to and including
ours.** That is not a symptom we were chasing and it is worth knowing before the
next fallback measurement is interpreted.

And the honest framing for the three symptoms: they are not a sign that this
repo is holding the renderer wrong. Three separate classes of defect were found
and fixed upstream in the eight weeks before this document, two of them by the
lead maintainer and one by the project's founder. **`WebGPURenderer` at r185 is
a renderer under active repair, not a settled one**, and an app on it should
budget for tracking releases rather than for a one-time migration.

---

## 3. The disposal class of bug — symptom 1

**Claim: our analysis is right, it is upstream, it was accepted, and it is
fixed in a release we are not running. But the fix that shipped is narrower than
our analysis, and the difference matters.**

### The history, in four upstream records

**UPSTREAM, 2025-01-26.**
[#30398, *"WebGPU Fatal Error on Mesh Geometry Assignment"*](https://github.com/mrdoob/three.js/issues/30398)
— r172. Dispose a geometry and assign a new one to a mesh that is off-camera,
and the second assignment throws our exact string. Closed by
[PR #30409](https://github.com/mrdoob/three.js/pull/30409) in **r173**, which
added a geometry-id comparison to `NodeMaterialObserver` so
`Geometries.updateForRender()` actually runs on a swap.

**UPSTREAM, 2026-07-15.**
[#34053](https://github.com/mrdoob/three.js/issues/34053) — filed against
**r185 (`three@0.185.1`), Chrome/Chromium with the Vulkan backend, Windows 11**,
which is our exact configuration. Its body states our root cause almost word for
word:

> "In `Renderer._renderObjectDirect()` the geometry attribute upload is gated
> behind `needsRefresh` … The node material observer dedups `needsRefresh` per
> material per renderId. When the same material is consumed first by another
> pass in the same frame — the shadow depth pass is the typical case, and it
> uploads only `position` — a main-pass render object whose attribute caches
> were just (re)built draws **without its remaining attributes ever reaching
> the GPU**. The backend then calls `setVertexBuffer( slot, undefined )`, which
> *unbinds* the slot → validation error → the whole command buffer is rejected.
> Next frame nothing has changed, so it repeats forever."

and names the missing guard:

> "`WebGPUBackend.draw()` binds whatever `this.get( vertexBuffer ).buffer`
> returns. `undefined` silently unbinds the slot and poisons the entire command
> buffer (and for the index buffer, `setIndexBuffer( undefined, … )` throws —
> #30398's signature)."

**It was closed the next day as `Can't repro`.** Mugen87 examined only the
reporter's *first* proposed cause — stale `vertexBuffers` / `drawParams` on
`RenderObject.setGeometry()` — and rejected it on the merits:

> "I've checked this claim today and it does not hold up. Given the current
> flow in the renderer, a defect is not possible because: a) `drawParams` is
> just cached but set with fresh values every time `getDrawParameters()` is
> called. b) Before `vertexBuffers` is used anywhere, the update of the geometry
> attributes would create a new value for this variable so it is never stale. …
> Sorry, but without a reproduction test case no fix is going to happen."

The **missing draw-time guard was never addressed**, in that thread or since.

**UPSTREAM, 2026-08-18.**
[#34285, *"WebGPURenderer: disposed geometry and texture are not recreated when
still in use"*](https://github.com/mrdoob/three.js/issues/34285) — a
**reproducible** case, with a live fiddle: two visible meshes sharing one
`BoxGeometry` and one `CanvasTexture`; click a button that calls
`sharedGeometry.dispose()`; get

```txt
Uncaught TypeError: Failed to execute 'setIndexBuffer' on
'GPURenderPassEncoder': parameter 1 is not of type 'GPUBuffer'.
```

Mugen87 accepted it the same day:

> "This is another latent bug in `NodeMaterialObserver` that has been revealed
> with #34162. When geometries and texture are disposed of, the observer is not
> able to detect this state. Fortunately, the fix is easy by adding custom event
> listener to the `dispose` event. I'll file a PR."

**UPSTREAM, fix.**
[PR #34287, *"NodeMaterialObserver: Monitor dispose for geometries and
textures"*](https://github.com/mrdoob/three.js/pull/34287), merged 2026-08-18,
milestone **r186**, `+106/−7` in
`src/materials/nodes/manager/NodeMaterialObserver.js`. It adds a `dispose`
listener on each geometry and texture that increments a cached `_version`, so
the next `needsRefresh()` returns true and the gated
`this._geometries.updateForRender( renderObject )` actually runs. r186 was
released **2026-09-08**.

### The detail that keeps this from being a clean "just upgrade"

**UPSTREAM.** [PR #34162](https://github.com/mrdoob/three.js/pull/34162), by
Mugen87, is the change that *revealed* #34285, and its description is the most
important sentence in this whole section:

> "In general, certain logic relied on the fact the render ID check in each
> observer triggered a full refresh. This approach was too extensive and has
> masked existing bugs in the update checks."

So on **r185 — our version — the disposal-detection gap is present but
partially masked** by the coarser refresh. #34285's reproduction was filed
against `dev`, i.e. after #34162 removed the mask. This means our crash on r185
is a *harder* one to explain than #34285's: something in our app is defeating
even the coarse refresh. That is consistent with our own memory record's
statement that four reproduction attempts produced zero uncaught errors.

**VERIFIED HERE**, so the gate is not taken on trust —
`node_modules/three/src/renderers/common/Renderer.js:3708-3732`:

```js
const needsRefresh = this._nodes.needsRefresh( renderObject );

if ( needsRefresh ) {
    this._nodes.updateBefore( renderObject );
    this._geometries.updateForRender( renderObject );
    this._nodes.updateForRender( renderObject );
    this._bindings.updateForRender( renderObject );
}

this._pipelines.updateForRender( renderObject );

if ( this._pipelines.isReady( renderObject ) ) {
    this.backend.draw( renderObject, this.info );
    ...
}
```

The upload is inside the gate. The draw is not. That is exactly what the brief
said, and no upstream change has altered it — **PR #34287 fixes the gate, not
the draw.**

### Is the behaviour a contract violation or misuse?

The reporter of #34285 argues it is a violation, citing three.js's own disposal
guide: *"According to the disposal guide, disposed internal resources should be
recreated when they are used again. Disposing resources that are still in use
should not cause a runtime error, although a temporary performance cost is
expected."*
([three.js manual — How to dispose of objects](https://threejs.org/manual/en/how-to-dispose-of-objects.html))
Mugen87's reply, labelling it `Bug` + `WebGPURenderer` and shipping a fix,
accepts that reading.

The field disagrees about the *practice*. On the forum thread
[*"Web GPU — [Buffer (unlabeled)] used in submit while destroyed"*](https://discourse.threejs.org/t/web-gpu-buffer-unlabeled-used-in-submit-while-destroyed/87393),
a developer who migrated from `WebGLRenderer` to `WebGPURenderer` "for
NodeMaterials" hit this repeatedly even after writing a resource manager to
avoid disposing live geometries; a later reply (byDezign, January 2026) states
flatly that *"the call to `dispose()` is the issue"*, **especially in
development when components cycle quickly before rendering**, and recommends
timeouts or leaving it to the garbage collector.

**That last clause is the one that should worry us.** Our crash was first seen
in development, on a React component tree, and the memory record notes six Fast
Refresh cycles among the reproduction attempts. The field's advice — do not call
`dispose()` at all on the WebGPU path — is bad engineering advice (it trades a
crash for a leak, and #34597 shows the leaks are real) but it is an accurate
description of what people found workable.

### What this means for symptom 1

1. **Upgrading to r186 is the single highest-value action this literature
   supports**, and it is cheap to falsify: if the crash survives r186, PR #34287
   was not our bug, and the remaining suspect is the ungated `backend.draw`.
2. **r186 is not risk-free.** The same release carries `Renderer.dispose()`
   going async (#34364), `Dispose render objects when the renderer is disposed`
   (#34327), a `DirectRenderPipeline` (#34166) and the refresh-type rework
   (#34162) — the last of which *unmasked* a latent bug for someone else. A
   renderer upgrade here is a graphics change, not a dependency bump.
3. **The draw-time guard is ours to add or to live without.** Nobody upstream
   has committed to it, and #34053's proposed version — on an `undefined`
   buffer, null the render object's attribute caches and skip drawing *this*
   object for one frame so it self-heals next frame — is exactly the shape of
   `graphicsRenderFailure.ts`, one layer lower. It was measured by its author at
   no observable steady-state cost (~137 fps with and without), against ~26 fps
   for the naive unconditional `updateForRender`.
4. **r185 gives us a hook we are not using.** **VERIFIED HERE:**
   `src/renderers/webgpu/WebGPUBackend.js:277` wires `device.onuncapturederror`
   into `renderer.onError`, whose own docstring says applications can override
   it *"to surface errors in their own UI without letting them escalate to a
   device loss."* Symptom 1's failure mode, per #34053, is a **self-sustaining
   per-frame validation flood** that discards every command buffer while the
   loop runs at full cost. `onError` is where that becomes detectable on the
   first frame rather than on the tenth thousand.

---

## 4. Pipeline and shader compilation cost — symptom 2

**Claim: the cost is real, it is universal across engines, and the spec authors
deliberately left the only durable fix to the browser. Our specific failure —
"`compileAsync` was built and measured to change nothing" — has a named cause
that the three.js maintainer wrote down in 2025 and an API we already have and
do not call.**

### The spec deferred the cache on purpose, and still has not brought it back

**PRIMARY.** The WebGPU design document is explicit that pipeline caching was
considered and postponed:

> "How do we take advantage of the pipeline caching present in D3D12 and
> Vulkan? Do we expose it to the application or is it done magically in the
> WebGPU implementation? **Answer: deferred to post-MVP.**"
> — [gpuweb/design/Pipelines.md](https://github.com/gpuweb/gpuweb/blob/main/design/Pipelines.md)

What the specification does instead is state an *expectation* of the
implementation, in § 2.2.4 User Agent State:

> "it is expected that user agents will have compilation caches for the result
> of expensive compilation like `GPUShaderModule`, `GPURenderPipeline` and
> `GPUComputePipeline`. These caches are important to improve the loading time
> of WebGPU applications after the first visit."
> — [W3C WebGPU](https://www.w3.org/TR/webgpu/)

with a privacy caveat in the same section: because the timing of
`createComputePipelineAsync()` is observable, *"this can leak information across
origins … so user agents should follow the best practices in storage
partitioning."*

**There is no application-visible pipeline cache in the web API.** The contrast
with native is stark: `wgpu` has an explicit
[`PipelineCache`](https://docs.rs/wgpu/latest/wgpu/struct.PipelineCache.html)
with `get_data()` intended to be persisted to disk, added because
[Vello on Android took ~2 s to start](https://github.com/gfx-rs/wgpu/issues/5293),
*"the vast majority of this startup time … spent in calls to
`wgpu::Device::create_compute_pipeline`"*. On the web we get whatever the
browser does and no handle on it.

### The browser cache is real, and measurable — which is a second-order problem

**PRIMARY/FIELD.** Chrome has shipped pipeline caching since at least Chrome
117: *"Pipelines created with `createRenderPipeline({ layout: "auto" })` now
take advantage of caching mechanisms in Chrome. It means that these pipelines
will be created more efficiently and will use less memory."*
([What's New in WebGPU, Chrome 117](https://developer.chrome.com/blog/new-in-webgpu-117/))

And a 2026 measurement study establishes that the cache is not only real but
*persistent across boundaries*: **pipeline cold/warm separability reaches AUROC
0.986** on AMD/RDNA-3 and 0.961 on NVIDIA/Lovelace, with positive cross-origin,
cross-profile and cross-browser rows.
([Santos-Grueiro, *What Browsers Do in the Shaders: A Measurement Study of
WebGPU Privacy*, arXiv:2606.26412, 2026-06-24](https://arxiv.org/html/2606.26412))

mrdoob's own issue puts the same fact in engine terms: on Metal, the pipeline
compile for one lit cube is *"≈ 180 ms (visible only when the shader isn't
already in Metal's on-disk cache)"*.
([#34386](https://github.com/mrdoob/three.js/issues/34386))

**This partially answers an open question in our own research.**
[`webgpu-persistent-device-resource-lifecycle-research.md` §17](../research/webgpu-persistent-device-resource-lifecycle-research.md)
lists *"whether Dawn's own pipeline cache contributes anything across a device
destruction"* as unestablished. The literature says the driver-side cache
exists, persists, and is measurable from JavaScript. **It does not follow that
it helps us**, and §4.5's measurement that the warm-switch saving does not
survive a page reload is not contradicted by it — because the cost we measured
is split, and only one half is cacheable:

| Half | Cached by the browser across sessions? | Evidence |
| --- | --- | --- |
| TSL → WGSL node build, in JavaScript | **No.** It is our JS running in our tab. | #34386: JS build 16.5 ms cold / 3 ms warm for one light; #34434: `getNodeType()` recursion; our memory record's `nodeBuilderCache.delete()` chain |
| WGSL → driver microcode + PSO | **Yes, apparently.** | arXiv 2606.26412; Chrome 117; #34386's "already in Metal's on-disk cache" |

### Every engine hits this, and every engine's answer is "move it to a loading screen"

- **melonJS.** [Issue #1644](https://github.com/melonjs/melonJS/issues/1644):
  *"shader and pipeline construction, done lazily on first use, on the render
  thread"* — the delay *"scales with the number of shader/pipeline variants
  rather than triangle count"*. WebGPU calls the **synchronous**
  `createRenderPipeline` mid-frame on a cache miss. Proposed fix: a public
  `renderer.warmUp(container)` invoked from level load while the loop is
  stopped.
- **Babylon.js.** Shipping GLSL and translating to WGSL at runtime cost
  *"over 3 seconds"*; Deltakosh, 2024-03-22: *"this is a pain. We need to
  support backward compat so shaders need to be in webgl for now."*
  ([forum](https://forum.babylonjs.com/t/webgpu-loads-significantly-slower/48980))
  Their per-frame answer, **snapshot rendering**, is worth reading precisely
  because of what it does *not* claim:
  > "It works by recording the draw calls during one frame and by replaying this
  > recording for all subsequent frames." … "**The performance improvement is on
  > the JavaScript side only: GPU performance will be more or less the same with
  > or without SR enabled.**"
  > — [Babylon.js docs](https://doc.babylonjs.com/setup/support/webGPU/webGPUOptimization/webGPUSnapshotRendering)
  and *"Adding or removing meshes won't work. You will need to disable the SR
  mode if you want to add/remove meshes."*
- **WebKit.** As recently as **2026-09-14**, WebKit merged
  [PR #73881](https://github.com/WebKit/WebKit/pull/73881), *"WebGPU async
  pipeline creation stalls rendering"*: their `createRenderPipelineAsync` was
  compiling Metal libraries with the **synchronous** API. So on Safari, until
  that ships, the async pipeline API was not async.
- **Unity.** WebGPU left experimental in 6000.6, but its documented limitations
  still include no async compute and no synchronous GPU readback
  ([Unity manual](https://docs.unity3d.com/6000.3/Documentation/Manual/WebGPU-limitations.html)),
  with open tracker entries for shader-compiler errors on Web/WebGPU builds.
- **three.js, before TSL.** [#26820](https://github.com/mrdoob/three.js/issues/26820)
  (2023, r156, Windows, RTX 3090): four materials, scene visible after 1.6 s,
  *"about 400+ ms per material"* in `WGSLNodeBuilder`. This is the thread where
  the **machine-dependence** of these numbers is starkest: sunag measured
  **~0.15 ms** for the same first render on an M1 and ~0.6 ms on a Windows
  Ryzen laptop, while the reporter saw two seconds of black on both a 3090 and
  a MacBook. mrdoob's guess at the time — *"Maybe the shader compiler on
  Windows is super slow compared to the one in MacOS?"* — is the same axis our
  own measurements sit on.

### The specific reason our `compileAsync` warm-up did nothing

This is the finding that most directly changes what we could do next.

**UPSTREAM, 2025-06.** [#31220, *"Calling `renderer.compileAsync` before a MRT
breaks the renderer"*](https://github.com/mrdoob/three.js/issues/31220).
Mugen87's diagnosis:

> "The MRT setting is done on scene pass level so when calling
> `renderer.compileAsync()`, you precompile your materials **without MRT
> output**. … The `compileAsync()` API on renderer level was introduced in
> `WebGLRenderer` and **without RTT/MRT in mind**. We adopted `compileAsync()`
> to `WebGPURenderer` in the same fashion so the same limitations we face with
> `WebGLRenderer` are now present in `WebGPURenderer`."

**That is our memory record's Contradiction 2, written by the maintainer
fifteen months earlier.** Our record derived from source that a family mounting
`NodePostEffects` never draws its scene into the canvas target while
`compileAsync` compiles against `this._renderTarget || this._outputRenderTarget`,
with the target's sample count, colour space and formats all in the pipeline
cache key — so the warm-up builds a set nobody uses. Correct, and already known.

**The fix shipped too.**
[PR #31501, *"PassNode: Add `compileAsync()`"*](https://github.com/mrdoob/three.js/pull/31501),
merged 2025-07-25, milestone **r179**:

```js
async compileAsync( renderer ) {
    const currentRenderTarget = renderer.getRenderTarget();
    const currentMRT = renderer.getMRT();
    renderer.setRenderTarget( this.renderTarget );
    renderer.setMRT( this._mrt );
    await renderer.compileAsync( this.scene, this.camera );
    renderer.setRenderTarget( currentRenderTarget );
    renderer.setMRT( currentMRT );
}
```

**VERIFIED HERE:** this method is present in our installed tree at
`node_modules/three/src/nodes/display/PassNode.js:749`. Our memory record
describes hand-building *"a `RenderTarget` described by precisely what
`PassNode.setup()` reads"* and setting it for the length of the compile — the
same idea, reconstructed, where the library will hand us the pass's *actual*
`renderTarget` and `_mrt`.

**FIELD, corroborating.**
[jjgroenendijk/sunset-driver #323](https://github.com/jjgroenendijk/sunset-driver/issues/323)
— a separate three.js/WebGPU project, profiling 2-second freezes mid-session:
*"Nine WGSL programs and seven render pipelines built in one frame, about 240 ms
each"*, 758 ms of one 2074 ms freeze inside `getUniforms` in `WGSLNodeBuilder`.
Their conclusion about `compileAsync` is ours: it compiles *"only what that
camera can see in the passes it draws"*, so the water mirror's camera, the
shadow cascades and the post chain each need their own warm-up. Their measured
p99 was 32.4 ms against a max frame of 1955 ms — the distribution shape of a
compilation stall, not of a load problem. (I could not verify this project's
independence from ours; treat it as a consistent second reading rather than as
confirmation.)

### What the literature does *not* explain about symptom 2

**Nothing found anywhere accounts for 119 WebGPU pipelines against 59 WebGL
programs for the same scene.** Searches for prior art on node-material pipeline
counts, on MRT/sample-count contributions to the pipeline cache key, and on
node-vs-classic program-count comparisons returned nothing. The closest
adjacent finding is
[#32735](https://github.com/mrdoob/three.js/issues/32735) (open since
2026-01-12): three.js keys the **compute** pipeline cache on `computeNode.id`
rather than on shader source plus binding layout, so *"Three.js compiles and
creates 1,000 separate `GPUComputePipeline` objects"* for a thousand objects
running identical logic. That is a cache-key-granularity defect of exactly the
class that would produce a 2× render-pipeline count — **but it is about compute
pipelines, and extending it to render pipelines is my inference, not anyone's
finding.**

### What this means for symptom 2

1. **`PassNode.compileAsync( renderer )` is the concrete next experiment**, and
   it is falsifiable in one run. Our record measured pipelines held after the
   warm-up as *identical* — `universe · node/WebGPU 24 → 24`. **Prediction: with
   `PassNode.compileAsync` called after `setMRT()` and `getTextureNode()`, that
   number rises.** If it stays at 24, the pass-level API does not reach our
   chain either and the compile-ahead route is exhausted at the library level.
2. **It will not be enough on its own,** and the literature says why: our record
   counts 14 render targets for the universe and 18 for the forest, one per
   effect pass, each with pipelines of its own, and `PassNode.compileAsync`
   covers the **scene** pass. Bloom's eleven targets and GTAO's are fullscreen
   quads inside `RenderPipeline`, not in any scene graph. Expect it to move a
   third, not the whole.
3. **Snapshot rendering is not available to us, and would not have helped.**
   Babylon's own documentation says the gain is JavaScript-side only and that
   adding or removing meshes breaks it. Our problem is driver-side compilation
   on a scene that is being built, which is the one case it explicitly excludes.
   three.js's nearest equivalent,
   [`BundleGroup`](https://threejs.org/docs/pages/BundleGroup.html), has the
   same shape and the same exclusion.
4. **Reducing the shader, not hiding the compile, is the lever the upstream
   project itself is pulling.** #34386's four fixes are output-neutral and cut
   GPU compile time 209 → 185 ms, 250 → 208 ms, 404 → 333 ms across three test
   scenes. That is ~18 %, upstream, for free, in r187 — against our ~70 ms per
   pipeline × 119. A 18 % cut is 1.4 s of our 11 s. **Worth taking and not
   worth waiting for.**

---

## 5. Browser-level hazards — symptom 3

**Claim: the "second crash in two minutes blocks the origin" behaviour is not
folklore and is not ours to discover. It is written down, by name, with the
exact window, by the engineer who writes Chrome's WebGPU best practices — and
our measurement reproduced the published policy exactly.**

### The policy, verbatim

**PRIMARY.** From
[toji.dev — WebGPU Device Loss best practices](https://toji.dev/webgpu-best-practices/device-loss.html)
(Brandon Jones; the page carries a notice asking that any AI summary tell the
reader to go read the original — **do that**, it is short and better than this
paragraph):

> "The first time the GPU process crashes you should be able to get a new
> adapter/device.
> If the GPU process crashes a second time within two minutes of the first
> crash, your page won't be able to get a new adapter. This limit is reset if
> the page is refreshed.
> If the GPU process crashes three times within two minutes then all pages will
> be blocked from getting new adapters/devices. The only way to reset this limit
> is to wait for two minutes or restart the browser.
> There's a platform-specific crash frequency (something like 3-6 times within 5
> minutes) beyond which the GPU process stops trying to come back at all. …
> These limits can be avoided by starting the browser with the command line
> arguments `--disable-domain-blocking-for-3d-apis --disable-gpu-process-crash-limit`."

Our own §11.2 measurement — kill the GPU process by PID three times; the second
kill makes `requestAdapter()` return `null`; the same two flags make all three
recoverable — **is the published policy, reproduced.** One discrepancy worth
recording: the page says the two-crash limit *"is reset if the page is
refreshed"*; our measurement says *"after a full page reload, `requestAdapter`
still `null`"*. Either we crossed into the three-crash tier, or the behaviour
has drifted. **I could not resolve which**, and it changes what a recovery UI
should tell the user ("reload" vs "restart the browser").

Chrome's own troubleshooting page corroborates the effect without the numbers,
listing *"The GPU process has crashed multiple times recently"* among the causes
of `requestAdapter()` returning null
([Chrome for Developers](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips)),
and Chromium's `content/browser/gpu/fallback.md` documents the mechanism —
crashes counted in `GpuProcessHost::RecordProcessCrash()`, *"one crash is
forgiven per interval elapsed since the last crash"* via `GetForgiveMinutes()`,
with the limit in `kGpuFallbackCrashCount`
([chromium source docs](https://chromium.googlesource.com/chromium/src/+/60b3c74b7f2ca17a28907fb0b40d9dabeaa48326/content/browser/gpu/fallback.md)).

### Device loss: what the same page says to build

Three rules, all of which this repo either follows or should:

> "Always get a new adapter right before you request a device! Don't hold onto
> adapter objects any longer than necessary."

> "When a device is lost the `GPUDevice` object and any objects created with it
> all become unusable. … Doesn't matter if you've been using the device for
> rendering, only compute, or a mix. All of it is gone."

> "If this happens after a device loss, consider recommending that the user
> restart their browser or possibly device. … That said, please be careful to
> not recommend that users restart simply because they don't have WebGPU
> support."

The last one is a UX rule with teeth for us: `rendererSelection.ts` distinguishes
"no WebGPU at all" from "WebGPU died", and toji's page says those two must
produce different messages. It also names a hazard our research does not:
**Chrome has a watchdog on the GPU process that kills it if the driver takes too
long, "10 seconds or so"** — which means a long enough pipeline-compilation
storm is itself a device-loss mechanism, linking symptoms 2 and 3.

### The OS-level freeze

**This one I could not source properly, and the honest answer is that the
literature documents the mechanism but not our instance of it.**

- The mechanism is Windows' Timeout Detection and Recovery: a GPU that does not
  respond within the timeout is reset, and a driver that cannot recover takes
  the OS with it
  ([Bug Check 0x117 VIDEO_TDR_TIMEOUT_DETECTED](https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x117---video-tdr-timeout-detected)).
- A WGSL snippet freezing the browser *and* the GPU on Windows while working on
  macOS is on record as
  [gpuweb#4107](https://github.com/gpuweb/gpuweb/issues/4107) (2023, closed) —
  so "valid WGSL, Windows-only hard freeze" is an acknowledged category.
- What #34053 documents is **not** an OS freeze but a canvas one: *"the entire
  frame is discarded — the canvas freezes on the last good frame while the
  render loop keeps running at full cost. The state is self-sustaining."*

**I found no source that documents a WebGPU validation-error loop freezing
Windows for tens of seconds.** The highest-ranking results for that query are
AI-written SEO pages (`tech-champion.com`, `superchargebrowser.com`) with
invented CVE numbers and no primary references; I am naming them so nobody
re-finds them and mistakes them for corroboration. Our observation stands as
ours, unreplicated in public.

---

## 6. Who stayed, who hedged, who left

**Claim: nobody has publicly documented shipping WebGPU and reverting. What
everybody documents instead is building a fallback and never taking it out —
which is the same conclusion arrived at by a route that does not admit defeat.**

**Figma stayed, and said what it cost.**
[*Figma Rendering: Powered by WebGPU*](https://www.figma.com/blog/figma-rendering-powered-by-webgpu/)
is the most valuable single source in this document because it is the only one
from a team at scale. What they had to build: a graphics interface with explicit
draw-call arguments (WebGL's global state binding does not survive the
translation), a custom GLSL→WGSL shader processor on top of Naga, batched
uniform uploads because *"allocating GPU memory and uploading data to a buffer
are both expensive operations"*, Dawn integrated for native builds, and —
the sentence that matters most for us —

> "a dynamic fallback system where we could start a session with WebGPU-based
> rendering, and fall back to WebGL-based rendering later as needed"

triggered by mid-session failures. They then **blocklisted devices by their
average fallback rate**, *"since falling back from WebGPU to WebGL can cause a
hitch, which we'd like to avoid"*. Their result is deliberately unexciting:

> "We saw a performance improvement when using WebGPU on some classes of
> devices, and more neutral results on others, but no regressions."

Cost: *"a year of hard work."*

**Everyone else hedged, permanently.** deck.gl's maintainer states the default
will be `best-available`, *"meaning WebGPU if available and WebGL if not"*
([discussion #9171](https://github.com/visgl/deck.gl/discussions/9171)).
PlayCanvas ships both backends. Babylon.js keeps `WebGPUEngine` opt-in.
three.js's own answer is a WebGL2 backend inside `WebGPURenderer`.

**The hedge is the failure point, not the safety net.** PixiJS
[#10906](https://github.com/pixijs/pixijs/issues/10906) is open and "Pending
Triage": WebGPU fails, the fallback does not fire, and *"complete rendering
failure"* results — *"In case WebGPU fails, we would expect a fallback to WebGL
(even with preference set to webgpu in init)."*

### What this means for us

Our `rendererSelection.ts` already does start-of-session selection with a
`navigator.gpu` hardware check and recovers onto the classic `WebGLRenderer`
(`graphicsDeviceLoss.ts`, `graphicsRenderFailure.ts`). Against Figma's design,
**the piece we have and they explicitly built for is mid-session fallback**, and
the piece we lack is **the blocklist fed by observed fallback rates**. That
second one is a data question, not an engineering one, and the data would come
from the analytics field that already counts which backend really drew.

Nothing in the literature argues for abandoning WebGPU here. It argues for
treating the WebGL path as a permanent, exercised, measured product surface —
which is the opposite of how a fallback usually decays.

---

## 7. Where the sources contradict each other

Recorded rather than resolved, because each one is a place a decision could go
wrong quietly.

1. **"WebGPU is production-ready" vs the tracker.** The migration guides say
   production-ready with ~95 % coverage
   ([utsubo](https://www.utsubo.com/blog/webgpu-threejs-migration-guide)); the
   three.js tracker has an open, high-priority, 4×-slowdown issue (#30560) and
   the founder filing shader-architecture bugs (#34386). Both are true of
   different things — the *API* is shipped, the *engine's use of it* is not
   finished. Nobody writing the first sentence says which they mean.
2. **Windows shader compilation: catastrophic or negligible.** #26820's reporter
   measured ~400 ms per material on Windows with a 3090; sunag measured ~0.6 ms
   on a Windows Ryzen laptop and ~0.15 ms on an M1, for the same scene. Same
   engine, same year, three orders of magnitude apart. **This is why our own
   numbers are the only ones that decide anything here**, and why
   `project_performance_bar_and_hardware` insists on the real GPU.
3. **Is `createRenderPipelineAsync` actually asynchronous?** MDN says it
   *"fulfills … once the pipeline can be used without any stalling"* and is
   *"generally preferable"*
   ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/createRenderPipelineAsync));
   WebKit was still compiling Metal libraries synchronously behind it until
   September 2026 (PR #73881). The API contract and one shipping implementation
   disagreed for three years.
4. **Does a page reload reset the two-crash block?** toji.dev says yes; our
   §11.2 measurement says no. Unresolved, and it decides what the recovery UI
   should say.
5. **Is `dispose()`-while-in-use a bug or misuse?** The three.js manual and
   Mugen87's fix say bug; the practitioners on the forum say *"the call to
   `dispose()` is the issue"* and recommend not calling it. Both camps are
   describing the same behaviour with different expectations of who should
   change.

---

## 8. What this changes about the current plan

Read [`../plans/frontend/webgpu-graphics-upgrade-roadmap.md`](../plans/frontend/webgpu-graphics-upgrade-roadmap.md)
after this, not before — its §0 and §0b already list seven corrected claims, and
this document adds context to two of them rather than overturning any.

- **It adds a gate the roadmap does not have: a three.js version gate.** Every
  stage in that plan is gated on a measurement; none is gated on a release. The
  r186 disposal fix (#34287) and the r187 TSL shader-size fixes (#34386) are
  both changes to the *cause* of stages that plan proposes to work around.
- **It does not reopen §0b item 2's routed-around forest fallback**, but it
  supplies the reason that path was leaking: #34597's never-deleted GL programs
  were in every version that measurement was taken on.
- **It turns memory-record Contradiction 2 from "unreachable" into "reachable
  by a different API".** The record concluded *"nor is there an asynchronous
  route to them"* about the post chain's passes. That remains true of
  `RenderPipeline`'s own passes; it is **not** true of the scene pass, which
  `PassNode.compileAsync()` reaches. §16 item 1 is not dead; it was aimed at the
  wrong object.
- **It leaves §16 item 6 — give a family's materials a lifetime longer than its
  mount — untouched and still the strongest untried idea**, and adds one
  argument for it: since the driver-side cache survives but the JS-side node
  build does not, keeping the *materials* alive is the only lever that keeps the
  half the browser will not keep for us.
- **It adds nothing to the licence question**, because it proposes adopting
  nothing. `three@0.185.1` is MIT, verified in `node_modules/three/LICENSE`
  ("The MIT License / Copyright © 2010-2026 three.js authors") and in
  `package.json` (`"license": "MIT"`). r186 is the same package under the same
  licence.

### What would falsify this document

Stated specifically enough to be contradicted:

1. **Upgrade to r186 and the `setIndexBuffer` crash still reproduces.** Then
   #34287 was not our bug, and §3 is over-confident.
2. **Call `PassNode.compileAsync( renderer )` after the chain is configured, and
   the held-pipeline count is still identical before and after.** Then §4's
   central recommendation is wrong and the compile-ahead route is closed at the
   library level, not at our call site.
3. **Instrument `renderer.onError` and see no uncaptured error before the
   canvas freezes.** Then #34053's mechanism is not ours, and the ungated
   `backend.draw` is being reached some other way.
4. **Measure a return visit to a family within one session and find the
   driver-side compile measurably cheaper.** Then the split in §4's table is
   right and the JS half is the whole remaining problem. If it is *not* cheaper,
   the browser cache is not reaching us at all and §4's second row is wrong.
5. **Reload the page after two GPU-process crashes and get an adapter.** Then
   toji.dev is right, our §11.2 is a three-crash artefact, and the recovery copy
   should say "reload", not "restart Chrome".

---

## 9. Sources

**three.js — issues and PRs** (read via the GitHub API, 2026-09-21)

- [#26820 — WebGPU Node system extremely slow startup](https://github.com/mrdoob/three.js/issues/26820) (2023, closed)
- [#30398 — WebGPU Fatal Error on Mesh Geometry Assignment](https://github.com/mrdoob/three.js/issues/30398) · [PR #30409](https://github.com/mrdoob/three.js/pull/30409) (r173)
- [#30560 — Current UBO system has severe performance issues with many render items](https://github.com/mrdoob/three.js/issues/30560) (**open**, High priority)
- [#31055 — WebGPU Renderer much slower than WebGL](https://github.com/mrdoob/three.js/issues/31055) (closed as duplicate of #30560)
- [#31220 — compileAsync before a MRT breaks the renderer](https://github.com/mrdoob/three.js/issues/31220) · [PR #31501 — PassNode: Add `compileAsync()`](https://github.com/mrdoob/three.js/pull/31501) (r179)
- [PR #31798 — WebGPU: Fix `Renderer` not being garbage collected](https://github.com/mrdoob/three.js/pull/31798) (r181)
- [#32735 — Inefficient compute pipeline caching mechanism in webGPU](https://github.com/mrdoob/three.js/issues/32735) (**open**)
- [#34053 — Vertex buffer slot N was not set flood (r185)](https://github.com/mrdoob/three.js/issues/34053) (closed `Can't repro`)
- [PR #34162 — Introduce refresh types for render objects](https://github.com/mrdoob/three.js/pull/34162) (r186)
- [#34285 — disposed geometry and texture are not recreated when still in use](https://github.com/mrdoob/three.js/issues/34285) · [PR #34287](https://github.com/mrdoob/three.js/pull/34287) (r186)
- [#34386 — TSL performance optimizations](https://github.com/mrdoob/three.js/issues/34386) (r187)
- [#34434 — getNodeType() is unmemoized recursion](https://github.com/mrdoob/three.js/issues/34434) (**open**)
- [#34597 — WebGL2 fallback never deletes a GL program, shader or VAO](https://github.com/mrdoob/three.js/issues/34597) · [PR #34601](https://github.com/mrdoob/three.js/pull/34601) · [PR #34610](https://github.com/mrdoob/three.js/pull/34610)
- Releases: [r184](https://github.com/mrdoob/three.js/releases/tag/r184) (2026-04-16, *"Make `compileAsync()` truly non-blocking. #32984"*) · [r185](https://github.com/mrdoob/three.js/releases/tag/r185) (2026-07-01) · [r186](https://github.com/mrdoob/three.js/releases/tag/r186) (2026-09-08)

**three.js — forum and docs**

- [Web GPU — [Buffer (unlabeled)] used in submit while destroyed](https://discourse.threejs.org/t/web-gpu-buffer-unlabeled-used-in-submit-while-destroyed/87393)
- [Why WebGPURenderer performance significantly lower than WebGLRenderer?](https://discourse.threejs.org/t/why-webgpurenderer-performance-significantly-lower-than-webglrenderer/77629)
- [WebGPU performance issue (r181)](https://discourse.threejs.org/t/webgpu-performance-issue/87939)
- [WebGPURenderer: Shader compilation time is long with models with a lot of morphs](https://discourse.threejs.org/t/webgpurenderer-shader-compilation-time-is-long-with-models-with-a-lot-of-morphs/60446)
- [WebGPURenderer docs](https://threejs.org/docs/pages/WebGPURenderer.html) · [BundleGroup docs](https://threejs.org/docs/pages/BundleGroup.html) · [How to dispose of objects](https://threejs.org/manual/en/how-to-dispose-of-objects.html)

**Specification and browser vendors**

- [W3C WebGPU](https://www.w3.org/TR/webgpu/) — § 2.2.4 User Agent State (compilation caches, storage partitioning)
- [gpuweb/design/Pipelines.md](https://github.com/gpuweb/gpuweb/blob/main/design/Pipelines.md) — pipeline caching *"deferred to post-MVP"*
- [gpuweb#4107 — WGSL u32 critical browser/GPU freeze on Windows](https://github.com/gpuweb/gpuweb/issues/4107)
- [MDN — `createRenderPipelineAsync()`](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/createRenderPipelineAsync)
- [toji.dev — WebGPU Device Loss best practices](https://toji.dev/webgpu-best-practices/device-loss.html) — **read the original**
- [Chrome for Developers — WebGPU troubleshooting tips](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips)
- [What's New in WebGPU (Chrome 117)](https://developer.chrome.com/blog/new-in-webgpu-117/)
- [Chromium — content/browser/gpu/fallback.md](https://chromium.googlesource.com/chromium/src/+/60b3c74b7f2ca17a28907fb0b40d9dabeaa48326/content/browser/gpu/fallback.md)
- [Microsoft — Bug Check 0x117 VIDEO_TDR_TIMEOUT_DETECTED](https://learn.microsoft.com/en-us/windows-hardware/drivers/debugger/bug-check-0x117---video-tdr-timeout-detected)
- [WebKit PR #73881 — WebGPU async pipeline creation stalls rendering](https://github.com/WebKit/WebKit/pull/73881)

**Other engines**

- [Figma — Figma Rendering: Powered by WebGPU](https://www.figma.com/blog/figma-rendering-powered-by-webgpu/)
- [Babylon.js — WebGPU Snapshot Rendering](https://doc.babylonjs.com/setup/support/webGPU/webGPUOptimization/webGPUSnapshotRendering) · [Why WebGPU backend is slower?](https://forum.babylonjs.com/t/why-webgpu-backend-is-slower/24091) · [WebGPU loads significantly slower](https://forum.babylonjs.com/t/webgpu-loads-significantly-slower/48980)
- [melonJS#1644 — shader and pipeline compilation stalls the first frames](https://github.com/melonjs/melonJS/issues/1644)
- [wgpu#5293 — Pipeline caching between program executions](https://github.com/gfx-rs/wgpu/issues/5293) · [`wgpu::PipelineCache`](https://docs.rs/wgpu/latest/wgpu/struct.PipelineCache.html)
- [Unity — Limitations of the WebGPU graphics API](https://docs.unity3d.com/6000.3/Documentation/Manual/WebGPU-limitations.html)
- [deck.gl#9171 — fallback to WebGL where WebGPU is not supported](https://github.com/visgl/deck.gl/discussions/9171)
- [PixiJS#10906 — WebGPU→WebGL fallback doesn't occur in some instances](https://github.com/pixijs/pixijs/issues/10906)
- [jjgroenendijk/sunset-driver#323 — three.js builds WGSL programs on the frame thread](https://github.com/jjgroenendijk/sunset-driver/issues/323) (independence unverified)

**Academic**

- Santos-Grueiro, [*What Browsers Do in the Shaders: A Measurement Study of WebGPU Privacy*](https://arxiv.org/html/2606.26412), arXiv:2606.26412, 2026-06-24

**Read in this working tree, 2026-09-21**

`node_modules/three@0.185.1`: `src/renderers/common/Renderer.js:3708-3732`
(the ungated draw), `:1247` (`_onError`), `:606`;
`src/renderers/webgpu/WebGPUBackend.js:277` (`device.onuncapturederror` →
`renderer.onError`); `src/nodes/display/PassNode.js:749`
(`PassNode.compileAsync`); `LICENSE`; `package.json`.

---

## 10. What this does NOT settle

Everything below is a question a web search cannot answer for us. Each one needs
a measurement on this machine, and none of it should be written into a plan as
though it were known.

1. **Why 119 pipelines.** No source anywhere explains a node-renderer scene
   needing roughly twice the WebGL program count. #32735's cache-key-granularity
   defect is the only adjacent finding and it is about *compute* pipelines.
   Whether the extra pipelines are MRT/sample-count variants, colour-space
   duplicates, shadow variants, or simply real distinct materials is **entirely
   unanswered by the literature**, and the answer decides whether the fix is a
   cache-key change, a material-count change, or nothing.
2. **Whether r186 fixes our crash.** #34287 fixes a reproducible shared-resource
   case on `dev`. Ours reproduces four times out of four as "not at all", on
   r185, where #34162's coarse refresh still masks part of it. **Nobody
   upstream has our repro and neither do we.**
3. **Whether the ungated `backend.draw` can be reached after r186.** #34053's
   author says yes and nobody upstream has agreed or disagreed with that half of
   the report. It was closed on the other half.
4. **Whether `PassNode.compileAsync` moves our number at all.** The API exists
   and is aimed at our exact failure. That is an argument for trying it, not
   evidence that it works on an eight-pass chain with 14–18 render targets.
5. **What fraction of our 11 s is JS node building vs driver compilation.** The
   literature gives both — #34386 measures 16.5 ms JS against 209 ms GPU for one
   light on Metal; #26820 measures 400 ms of JS per material on Windows — and
   they imply opposite priorities. **Our split is unmeasured.**
6. **Whether Dawn's cache reaches us across a world change or a reload.** The
   arXiv paper proves the cache exists and persists; our §4.5 says the warm
   saving does not survive a reload. Both can be true if the JS half dominates.
   Nothing here measures which.
7. **Whether a page reload clears the two-crash adapter block.** toji.dev and
   our §11.2 disagree, and the answer is the difference between a recovery
   message that works and one that wastes the user's time.
8. **Whether the OS-level freeze is a real, reproducible Chrome/Windows
   behaviour.** No credible public source describes it. It may be TDR, it may be
   our driver, it may be the watchdog killing a GPU process that a compilation
   storm has held for ten seconds. **Unreplicated anywhere, including here.**
9. **Our real device-loss rate.** Still the gap §11.4 named. No amount of prior
   art substitutes for the counter we have not added.
10. **Whether `sunset-driver#323` and `three.js#34053` are independent
    observers.** Both read like reports from agent-assisted projects with
    measurement conventions close to ours. If either turns out to share an
    origin with this repo, §3 and §4 lose a corroborating source each and the
    remaining evidence is #34285, #30398, #31220 and the maintainer's own words
    — which is still enough, but it is less.
