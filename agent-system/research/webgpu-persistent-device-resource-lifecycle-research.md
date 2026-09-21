# Persistent WebGPU device & GPU resource lifecycle — research

> **Document status:** Research. Nothing here is approved and nothing here is built.
> **Written:** 2026-09-20
> **Branch measured:** `fix/fe/webgpu-runtime-stability` at `9fc4a36`
> **Predecessor:** [`webgpu-full-migration-feasibility-2026.md`](webgpu-full-migration-feasibility-2026.md) — this
> document continues §17, §24 and §26 of that report and does not repeat them.

## How to read the claims in here

Four kinds of statement, kept apart on purpose:

| Marking | Means |
| --- | --- |
| **VERIFIED** | Read out of the installed source or the repository. A file and a line number is given. |
| **MEASURED** | A number produced on this machine, this session, against a production build. The method is stated. |
| **INFERENCE** | Follows from the two above, but was not itself observed. |
| **UNVERIFIED** | Named because it is load-bearing and nobody has checked it. |

---

## 1. Executive summary

**The hypothesis this research was commissioned to test is wrong, and the measurement that
disproves it also names the real cause.**

The brief assumed that a world change is slow because the canvas remount destroys the `GPUDevice`,
losing the pipeline cache, and that a persistent device would therefore make world switching smooth.
The first half of that is true and irrelevant. The second half does not follow.

Measured on a production build with the real GPU, one forest world change costs **10.0 seconds** from
click to the transition finishing. Of that:

| Segment | Cost | What it is |
| --- | --- | --- |
| click → renderer built | 852 ms | the departure animation, 620 ms of it by design |
| renderer built → **scene drawn and revealed** | 963 ms | mounting the destination: assets, materials, first frame |
| **scene drawn → hold ends** | **7413 ms** | the arrival still capture — **and, behind it, ~113 of the forest's 123 pipelines** |
| hold ends → finished | 795 ms | the arrival animation, 620 ms of it by design |

The destination world draws its first frame and is revealed after 1.8 seconds. The visitor then looks
at a loading mark for another 7.4 seconds, which `WorldTransition` spends waiting for the arrival
still — a photograph of the world behind the loader.

**That photograph is the messenger, not the cost, and Phase 0 had to be built to tell the two apart.**
`e2e/arrival-still-cost.spec.ts` reads three's pipeline cache either side of one capture. On a settled
scene a capture costs **11–74 ms and adds zero pipelines**. On a scene that has not drawn yet it costs
**9061 ms and adds 123 pipelines** — because the capture is simply the first thing that draws the whole
scene. Divide the two:

```txt
forest   · node/WebGPU   9061 ms / 123 pipelines  =  73.7 ms each
universe · node/WebGPU   1487 ms /  32 pipelines  =  46.5 ms each
```

**A world change costs what its pipeline count costs.** The forest needs **123 pipelines on the node
renderer against 59 programs on the classic one** for the same scene, at roughly 70 ms of driver time
each. That is the nine seconds, and §24.3 of the feasibility report predicted exactly it: *"pipeline
creation for a scene with many distinct materials could be worse, not better."*

So removing the capture would not remove one millisecond — it would move the same work into the
visible frames, trading a loader for a crawling forest. **A shared `GPUDevice` would not remove it
either, and neither would a persistent canvas.** What removes it is fewer pipelines, or the same
pipelines created asynchronously inside the hold that already exists to cover them (§13.3).

**Separately, and independently verified from three.js's own source: sharing a `GPUDevice` across
renderers is the worst of the four architectures considered, not the best.** three.js 0.185.1 builds
every one of its caches inside `Renderer.init()` (`three.webgpu.js:59991-60002`) and reuses **nothing**
between two renderers on the same device — while `Renderer.dispose()` frees its maps with
`DataMap.dispose()`, whose entire body is `this.data = new WeakMap()`
(`src/renderers/common/DataMap.js:82-86`). With an externally supplied device, `WebGPUBackend.dispose()`
also skips `device.destroy()` (`three.webgpu.js:86615`), which is the only thing that was reclaiming
anything. So Architecture C buys a guaranteed unbounded GPU leak in exchange for zero pipeline reuse.

**Recommendation: NO-GO on a persistent `GPUDevice` as a performance measure. GO on a persistent
canvas and renderer — but as phase three of a sequence, behind two changes that are larger wins,
cheaper, and independently correct.** §15 and §16.

---

## 2. Current architecture

```txt
app/page.tsx  (create)            app/worlds/[worldId]/page.tsx        ShareWorldView, AmbientBackdrop
      │  previewScene                    │  world.variants[n]                  │
      └───────────────┬─────────────────┘──────────────────────────────────────┘
                      ▼
            components/UniverseCanvas.tsx        ← the ONLY <Canvas> in the app
                      │
      key = canvasRemountKey = `${seed}-${cameraY}-${cameraZ}-${fov}${rendererSuffix}`
                      │
                      ▼
            @react-three/fiber <Canvas gl={…}>
                      │
       ┌──────────────┴───────────────┐
       ▼                              ▼
  classic path                   node path   (NEXT_PUBLIC_NODE_RENDERER=every-visitor)
  fiber builds a                 async gl factory →
  WebGLRenderer from             nodeRendererForCanvas(canvas, …)
  a plain options object           → new WebGPURenderer({…, forceWebGL?})
                                   → await renderer.init()      ← adapter + device HERE
                                   → watchGraphicsDevice(…)
                                   → scheduleNodeRendererRelease(canvas)
                      │
                      ▼
            <Suspense>  scene-renderers/registry.ts → forest | ocean | solar-system | fallback
                        NodePostEffects | PostEffects          (ocean mounts neither)
                        SceneStillBridge          (node path only)
                        NodePipelineWarmUpBridge  (not the forest)
                        SceneReadySignal          → onSceneReady()
                      │
                      ▼
            NodeRendererRelease (inside the tree) → scheduleNodeRendererRelease on unmount
```

**VERIFIED.** One `<Canvas>` element exists in `src/` (`UniverseCanvas.tsx:693`), mounted from four
places: `app/page.tsx:780`, `app/worlds/[worldId]/page.tsx:408`, `components/AmbientBackdrop.tsx:56`,
`features/share/ShareWorldView.tsx:107`.

---

## 3. Canvas / renderer / GPUDevice lifecycle

### 3.1 What changes the canvas key

> **SUPERSEDED 2026-09-21.** This section describes the architecture as it stood when the research was
> taken, and the whole of it is now history: the `<Canvas>` is no longer keyed on the world. What was
> `canvasRemountKey` is split into `sceneInstanceKey`, which keys the scene contents and still changes
> for every field below, and `graphicsHostKey`, which is the renderer suffix and nothing else.
> Measured after the split, on the create page's own flow: **one GPU device requested and none
> destroyed** across three world changes and three form edits, against six and five before it.
> §6.5's correction is the part to read before assuming what that bought.

**VERIFIED**, `UniverseCanvas.tsx:590`:

```ts
const canvasRemountKey = `${seed}-${cameraPosition[1].toFixed(2)}-${cameraPosition[2].toFixed(2)}-${cameraFieldOfView}${rendererRemountSuffix(rendererDecision)}`;
```

`seed` is `scene.seed`, and for every preview that is `previewSeedFromInputs(input)`
(`lib/scene.ts:641`, used at `scene.ts:705`, `forestScene.ts:1083`, `oceanScene.ts:1413`):

```ts
return ["preview", input.nickname.trim(), input.preferredWorldStyle, input.mood,
        input.interests.join("-"), input.traits.join("-"), input.favoriteColors.join("-")].join("|");
```

**So every form field on the create page rebuilds the entire renderer** — nickname, mood, each
interest chip, each trait, each colour, the style. Plus the camera pose and the field of view, and
`rendererRemountSuffix` (`rendererSelection.ts:370`), which is empty for every ordinary choice and
non-empty only after a device loss, deliberately: the remount **is** the device-loss recovery.

### 3.2 Where the device is created and destroyed

**VERIFIED** in `three.webgpu.js`, read from the installed 0.185.1:

- The `WebGPURenderer` constructor (`:86810-86860`) does no GPU work; it picks a backend class.
- `Renderer.init()` (`:59948-60021`) awaits `backend.init(this)` and then constructs
  `_nodes, _animation, _attributes, _background, _geometries, _textures, _pipelines, _bindings,
  _objects, _renderLists, _bundles, _renderContexts` — **every cache in the renderer, per renderer**
  (`:59991-60002`).
- `WebGPUBackend.init` (`:83909-84010`) calls `navigator.gpu.requestAdapter()` at `:83929` and
  `adapter.requestDevice()` at `:83958` — **but only when `parameters.device === undefined`**
  (`:83921`). The `GPUAdapter` is a local `const` and is never stored; there is no
  `backend.adapter` and no `parameters.adapter`.
- `WebGPUBackend.dispose()` (`:86588-86621`) calls `this.device.destroy()` at `:86617`, guarded by
  `if ( this.parameters.device === undefined && this.device !== null )` at `:86615`.

In this app, `renderer.dispose()` is reached from exactly one place — `nodeRendererOwnership.ts:164`,
scheduled by `NodeRendererRelease.tsx:31` and by the orphan check in the `gl` factory
(`UniverseCanvas.tsx:889`), both through `scheduleNodeRendererRelease` with a 750 ms delay so a
StrictMode remount is told apart from a real unmount by `canvas.isConnected`.

### 3.3 Can a renderer or device survive a world change today?

**No.** The `gl` factory runs once per `<canvas>` element and the renderer is memoised on that element
(`nodeRendererOwnership.ts:121`, `rendererByCanvas = new WeakMap()`). A new key gives React a new
`<canvas>`, so it correctly gets a new renderer and a new device.

### 3.4 Does anything rely on the remount?

**Yes, two things**, and both must be preserved by any change here:

1. **Device-loss recovery.** `rendererRemountSuffix` returning `"-recovered"` is the whole of the
   recovery path (`rendererSelection.ts:370-375`, `graphicsDeviceLoss.ts`). Nothing about a renderer
   can change without a new `<Canvas>`.
2. **Resource collection.** `UniverseCanvas.tsx:533-537`: fiber's unmount runs `dispose(state.scene)`,
   "the only thing that actually collects this scene graph today".

### 3.5 Development-only behaviour

**VERIFIED.** `reactStrictMode` is on, so development double-invokes effects and double-mounts.
`nodeRendererOwnership.ts:96-119` exists because of it, and `NODE_RENDERER_RELEASE_DELAY_MILLISECONDS`
is 750 ms so that a StrictMode remount does not destroy the device the remount is about to reuse.
**Every number in this document is from a production build**; development numbers are not evidence.

The `Cannot read properties of null (reading 'addEventListener')` the owner reported is this same
window seen from fiber's side: `Provider` calls `state.events.connect(divRef.current)` from
`onCreated` after awaiting the `gl` factory, and React has already nulled the ref
(`@react-three/fiber@9.7.0`, `events-156d8d12.esm.js:15373`). Our half — a renderer nothing owns — is
closed at `UniverseCanvas.tsx:889`. The `THREE.Clock: This module has been deprecated` warning is also
fiber's: it constructs `new THREE.Clock()` in its store at `events-156d8d12.esm.js:1016`, and
three deprecated `Clock` in r183 (`three.core.js:56272`). Neither is actionable from this repo.

---

## 4. World transition lifecycle, and where the time actually goes

### 4.1 The intended sequence

**VERIFIED**, `worldChangeStages.ts` and `WorldTransition.tsx`:

```txt
click
 └─ setWorldFamily(next)                       the picker moves immediately
 └─ await captureSceneStill(container)          a still of the world being LEFT
 └─ setTransitionRequest({still, …})            depart begins
     │
     ├─ depart 620 ms   canvas rAF warp; destination NOT mounted, main thread free
     │   └─ onDeparted → setRenderedWorldFamily(next) → the destination mounts
     │
     ├─ hold  ≥420 ms   DOM/CSS only, runs on the compositor
     │   ├─ waits for isHoldFinished(elapsed, isDestinationReady)
     │   └─ THEN awaits captureSceneStill(container) — a still of the world ARRIVING
     │
     └─ arrive 620 ms   canvas rAF warp of that still
```

The stated rule is *"NOTHING THAT RUNS ON THE MAIN THREAD MAY OVERLAP THE MOUNT"*, and the ordering
delivers it. The design is sound. What was never measured is the second `captureSceneStill`.

### 4.2 MEASURED — the real breakdown

**Method.** Production standalone build (`npm run build` + `scripts/serveStandaloneBuild.mjs` on
127.0.0.1:41399), Playwright `chromium` channel with `--disable-dawn-features=use_dxc
--force-device-scale-factor=1`, viewport 1440×900, RTX 4060 Laptop, `NEXT_PUBLIC_NODE_RENDERER=every-visitor`,
no parity harness. One browser session, families clicked in the order shown. Timestamps come from a
`MutationObserver` installed at document start:

- **renderer built** — a `<canvas>` first receives `data-engine`.
- **scene ready** — the canvas wrapper flips to `opacity-100`, which `UniverseCanvas.tsx:635` drives
  from `isSceneReady`, the same signal `WorldTransition` waits on.
- **hold ends** — `.world-loader-stage`'s `data-mark-visible` flips to `false`, which
  `WorldLoaderStage.tsx:41` writes from `phase === "holding"`.
- **arrival capture** = `hold ends` − `max(hold started + 420 ms floor, scene ready)`.

All times in milliseconds after the click.

| World change | renderer built | **scene ready** | hold ends | finished | **arrival capture** |
| --- | --- | --- | --- | --- | --- |
| forest, cold | 852 | **1815** | 9228 | 10023 | **7413** |
| ocean, cold | 750 | **1328** | 1354 | 2437 | **26** |
| universe | 723 | **3230** | 4367 | 5279 | **1137** |
| forest, already visited | 719 | **1179** | 4600 | 8171 | **3421** |
| ocean, already visited | 834 | **1120** | 1202 | 2038 | **11** |

Two things in that table are worth reading twice.

**The forest scene is ready in 1815 ms.** Not eight seconds. The mount is not the problem.

**The arrival capture is 26 ms on the ocean and 7413 ms on a cold forest** at the same pixel size, on
the same device, in the same session. The readback is not the cost — the scene is.

### 4.3 MEASURED — what the main thread is doing

`longtask` totals for the same window: forest cold **1100 ms**, forest warm **766 ms**, ocean **138 ms**,
universe **138 ms**. Sampled frame rate immediately after arrival: **155–165 fps** on a 165 Hz panel,
worst inter-frame gap 7 ms (cold forest) and 188 ms (warm forest).

**The tab is not frozen.** For most of the ten seconds the main thread is largely idle, the compositor
is delivering frames at panel rate, and the finished world is sitting behind an opaque loader.

`longtask` counts tasks of 50 ms or more, so this is a floor on main-thread cost rather than the whole
of it — React's concurrent renderer yields constantly. The rAF sampling is the check on that, and it
agrees.

### 4.4 MEASURED — asset loading is not the cost either

A cold forest change issues **22 `.glb` requests totalling 3986 KB, the last finishing at 1274 ms**
after the click. Everything after that is local work.

### 4.5 MEASURED — where the "warm" saving actually lives

| Forest change | click → transition finished |
| --- | --- |
| cold, first in this browser | 9085 ms |
| warm, same page, after an ocean detour | 6882 ms |
| after a **full page reload** | 8511 ms |

The device is destroyed and rebuilt in all three cases. The warm saving largely **does not survive a
page reload**, which places it in the page — drei's process-wide `useLoader` cache holding parsed
GLTFs and decoded textures — rather than in the GPU process. **INFERENCE:** whatever Dawn caches
across devices is not what makes the second visit cheaper.

### 4.6 Why a world change used to build two canvases

Already fixed on this branch (`6920514`) and recorded in
[`knowledge/frontend/threejs-scene-architecture.md`](../knowledge/frontend/threejs-scene-architecture.md).
Picking a family also reset the world style, the style is in `previewSeedFromInputs`, and the payload
is debounced by 300 ms — so the canvas was torn down and rebuilt mid-departure. `useValueHeldWhile`
(`lib/useDebouncedValue.ts`) holds the payload while `worldFamily !== renderedWorldFamily`, and
`e2e/world-change-cost.spec.ts` asserts the count. The measurements above are all **after** that fix:
every row reports exactly one renderer.

### 4.7 Does the transition already assume a persistent canvas?

**No — it assumes the opposite.** `worldChangeStages.ts` schedules the two rAF animations into the
windows where the main thread is free *because* mounting a scene blocks it. A persistent canvas would
not invalidate that design; it would shrink the thing the design exists to hide.

---

## 5. GPU resource inventory

Full per-file inventory was taken across `src/features/scene-renderers/**` and `UniverseCanvas.tsx`.
The summary that matters for this question:

### 5.1 What is already shared across worlds (survives a canvas remount)

| Cache | File:line | Holds | Evicted? | Disposed? |
| --- | --- | --- | --- | --- |
| soft-circle sprite | `shared/softCircleTexture.ts:13` | one 64² `CanvasTexture` | never | never |
| light shaft | `shared/lightShaftTexture.ts:16` | one 64×256 `CanvasTexture` | never | never |
| nebula cloud atlas | `shared/nebulaCloudTexture.ts:222` | one 768×256 `CanvasTexture` | never | never |
| pond ripple normal | `forest/ForestPondWater.tsx:182` | one 256² `DataTexture` + mips | never | never |
| gas giant surfaces | `solar-system/gasGiantTexture.ts:208` | ≤12 × 1024×512 | oldest-first `:231` | on eviction only |
| planet rings | `solar-system/planetRingTexture.ts:75` | ≤12 × 256×4 | `:96` | on eviction only |
| ocean landmark geometry | `ocean/oceanLandmarkGeometry.ts:513` | `BufferGeometry` per `${kind}:${seed}` — **unbounded** | never | never |
| fish body archetypes | `ocean/oceanRigBodies.ts:837` | 7 `BufferGeometry` masters | never | hands out clones |
| node material modules | `shared/nodeMaterials.ts:56` | the `three/webgpu` + `three/tsl` namespaces | never | n/a |
| renderer per canvas | `shared/nodeRendererOwnership.ts:121` | the renderer, hence the `GPUDevice` | on real unmount `:162` | **yes**, `:164` |
| drei `useLoader` (not ours) | every `useGLTF`/`useTexture`/`useEnvironment` site | GLTF scenes, 8K planet jpgs, forest 1K maps, `.hdr` | **never** — no `useGLTF.clear()` in `src/` | **no** |

### 5.2 What is owned per world, and whether it is freed

| Family | Model |
| --- | --- |
| **ocean** | An explicit disposables registry — `oceanRig.ts:292`, drained at `:904-909` from `OceanRenderer.tsx:297`, with sub-registries in terrain, framing, drifters, flora, fauna and fish-skin textures. **This is the pattern the other two families do not have.** |
| **solar-system** | Component-level effect cleanups, ~9 of them, plus the two evicting texture caches. |
| **forest** | **Nothing.** `grep -rn dispose src/features/scene-renderers/forest/` returns one hit and it is a comment (`ForestRenderer.tsx:138`). Roughly 20 `useMemo`-built resources — ground geometry and its colour attribute, the sky dome, pond and river geometries, every cloned GLB geometry, every tinted material clone, two clones of the ripple texture, every `InstancedMesh`'s matrix buffers — have no cleanup at all. |

Across the app the ratio is roughly **16 disposed to 20 not disposed**, and the undisposed set is
essentially the whole forest.

Today that is survivable because fiber's unmount runs `dispose(state.scene)` and, on the node path,
`renderer.dispose()` destroys the device. **Both of those disappear under a persistent renderer.**

### 5.3 The biggest items

| Item | Constant | Size |
| --- | --- | --- |
| 8K planet/sun/skybox textures | `solar-system/planetTextureCatalog.ts:5,6,44,45,54,59,60` | 8192×4096 = **134 MB RGBA decoded, each**, before mipmaps (`UniverseCanvas.tsx:544`) |
| forest shadow map | `forest/ForestRenderer.tsx:61` `SHADOW_MAP_SIZE = 3072` | ~36 MB |
| ocean shadow map | `ocean/oceanRig.ts:409` | ~16 MB |
| gas giant cache, resident | `gasGiantTexture.ts:19-20,:44` | up to 24 MB |
| ocean surface grid | `oceanRig.ts:514` | 280² quads ≈ 157 k triangles |
| seabed grid | `oceanRig.ts:155` `SEABED_SEGMENTS_HIGH = 300` | 90 000 quads |
| forest ground | `ForestTerrain.tsx:40` `GROUND_SEGMENTS_PER_SIDE = 160` | 25 600 quads |

### 5.4 The rule that becomes unsafe

`knowledge/frontend/threejs-scene-architecture.md:1079-1102` — *"A component that merely uses a cached
texture must not dispose it"* — justifies leaving the shared HDRI and its per-renderer PMREM alone
with: *"Nothing leaks by leaving it alone: the GPU copy belongs to the renderer, and the renderer is
now disposed in full when its canvas goes."*

**That justification is conditional on the renderer being disposed per canvas.** Under a persistent
renderer the escape hatch disappears and the HDRI, its PMREM, every drei-cached GLTF and every 8K
planet texture become permanent GPU residency. This document has to be revised in the same change
that makes the renderer persistent.

---

## 6. three.js disposal semantics — the section that decides the architecture

All **VERIFIED** against the installed `three@0.185.1`.

### 6.1 `Renderer.dispose()` in full — `three.webgpu.js:61714-61748`

```js
dispose() {
    if ( this._initialized === true ) {
        this.info.dispose();
        this.backend.dispose();
        this._animation.dispose();
        this._objects.dispose();
        this._geometries.dispose();
        this._pipelines.dispose();
        this._nodes.dispose();
        this._bindings.dispose();
        this._renderLists.dispose();
        this._renderContexts.dispose();
        this._textures.dispose();
        for ( const canvasTarget of this._frameBufferTargets.keys() ) { canvasTarget.dispose(); }
        Object.values( this.backend.timestampQueryPool ).forEach( queryPool => { … } );
    }
    this.setRenderTarget( null );
    this.setAnimationLoop( null );
}
```

Following each call:

| Call | What it actually does |
| --- | --- |
| `this._objects.dispose()` | `this.chainMaps = {}` (`:30758`). **Does not iterate render objects**, so none of their `onDispose` (`:30784-30792`) fire. |
| `this._geometries.dispose()` | Removes the `'dispose'` listeners (`:31410-31416`). **Deletes no attribute.** Also means `geometry.dispose()` frees nothing afterwards. |
| `this._pipelines.dispose()` | `this.caches = new Map(); this.programs = {…}` (`:32449-32454`). No GPU object touched. |
| `this._textures.dispose()` | `Textures` has **no override** → `DataMap.dispose()`. No `GPUTexture.destroy()`. |
| `this._bindings.dispose()` | `Bindings` has **no override** → `DataMap.dispose()`. `_destroyBindings` (`:32874`) never runs, so no `GPUBuffer.destroy()` for uniforms. |
| `this._attributes` | **Not in the list at all.** The only route to `WebGPUAttributeUtils.destroyAttribute` → `data.buffer.destroy()` (`:81300`) is never taken. |

### 6.2 `DataMap.dispose()` — `src/renderers/common/DataMap.js:82-86`

```js
dispose() {
    this.data = new WeakMap();
}
```

**It destroys nothing.** And because the map was the only route back to those handles, they can never
be destroyed afterwards either.

### 6.3 So what does free GPU memory today?

**`device.destroy()`, and essentially nothing else** — `three.webgpu.js:86617`, guarded at `:86615` by
`this.parameters.device === undefined`.

Everything else in `dispose()` frees JS bookkeeping. The only other explicit destructions are the
occlusion-query resolve buffers (`:86597`) and the timestamp query pool (`:83532-83546`).

### 6.4 The per-resource path, which DOES work

**VERIFIED** — when a geometry, material, texture or render target is disposed *individually*, on a
live renderer, real GPU objects are destroyed:

| Disposing | Path | Ends at |
| --- | --- | --- |
| `geometry.dispose()` | `:31211-31248` → `Attributes.delete` (`:30946`) → `destroyAttribute` | **`data.buffer.destroy()`** (`:81300`) |
| `material.dispose()` | `:29958` → `RenderObject.dispose()` (`:30570`) → `onDispose` (`:30784`) → `Bindings.deleteForRender` → `_destroyBindings` (`:32874`) | **`uniformBufferData.buffer.destroy()`** (`:86181`), sampler destroyed (`:85876`) |
| `texture.dispose()` | `:34370` → `Textures._destroyTexture` (`Textures.js:592`) → `destroyTexture` | **`textureData.texture.destroy()`** (`:76691`) |
| `renderTarget.dispose()` | `:34150` → `_destroyRenderTarget` (`Textures.js:550`) | its colour and depth textures, as above |

**This is the finding that makes a persistent renderer viable and a persistent-device-with-fresh-renderers
not.** Explicit, per-resource disposal on a *live* renderer genuinely frees GPU memory. Renderer-level
disposal does not.

`GPURenderPipeline` has no `destroy()` in the WebGPU API at all; `Pipelines.delete` (`:32406`) is
refcounted and drops the JS wrapper. Pipelines are reclaimed only when the device goes.

### 6.5 Cross-renderer reuse on one device — the decisive answer

**VERIFIED: none.** Three storage layers, none keyed on the `GPUDevice`:

1. `Pipelines.caches` — keyed by `stageVertex.id + ',' + stageFragment.id + ',' + backend.getRenderCacheKey(renderObject)`
   (`:32563-32566`), where the stage ids come from a module-level counter (`:32088`). **A fresh
   renderer mints fresh ids, so the keys are not content-addressable across renderers.**
2. `Backend.data` — the `WeakMap` holding the actual `GPURenderPipeline` (`:82517`) and
   `GPUShaderModule` (`:86015-86023`). It dies with the `WebGPUBackend` instance.
3. `WebGPUBindingUtils._bindGroupLayoutCache` (`:81584`) and `_samplerCache` (`:76398`) — per backend,
   cleared in `dispose()`.

A module-level inventory of `three.webgpu.js` finds no map keyed by a `GPUDevice` and no static device.
`GPUPipelineLayout` is created fresh on **every** pipeline creation and never cached (`:82458`).

**So: dispose renderer A, create renderer B on the same device, and three.js rebuilds every shader
module, bind-group layout, pipeline layout and render pipeline from scratch.** Whatever Dawn caches
internally may still help, but three.js contributes nothing — and §4.5 measured that the browser-side
saving does not survive a page reload, which is where it would have to live.

#### Correction, 2026-09-21: keeping the RENDERER does not keep the pipelines either

The sentence below this section — *"Keeping the device would not keep the pipelines. Only keeping the
**renderer** would"* — is the premise §16 ranks a persistent host on, and it is **half true**. Keeping
the renderer keeps the cache OBJECT. It does not keep what is in it, because every entry is
reference-counted against the render objects that use it and released when the last one goes.

**VERIFIED**, one chain, all in `three.webgpu.js`:

```txt
material.dispose() / geometry.dispose()
  -> RenderObject.dispose()                    :30570-30583
  -> renderObject.onDispose()                  :30784-30792, set at creation
       pipelines.delete( renderObject )        -> usedTimes--, and at 0:
           _releasePipeline()                  :32414-32416, :32575-32579
               caches.delete( pipeline.cacheKey )
           _releaseProgram()                   for each stage at 0 usedTimes
       nodes.delete( renderObject )            -> nodeBuilderState.usedTimes--, and at 0:
           nodeBuilderCache.delete( cacheKey ) :55564-55568
```

So the two caches that would make a return visit cheap — `Pipelines.caches` (the compiled pipeline)
and `Nodes.nodeBuilderCache` (the TSL → WGSL build, which is JavaScript time, not driver time) — are
both emptied by exactly the per-resource disposal §6.4 recommends and the forest was given on
2026-09-20.

This is not an argument against the disposal. Without it the resources leak, which is the failure the
previous persistent-canvas prototype was reverted for. It is a correction to what a persistent host
buys:

| kept across a world change by a persistent host | freed anyway, by our own disposal |
| --- | --- |
| the `GPUAdapter` and `GPUDevice` | every render pipeline the world used |
| the canvas context configuration | every TSL node build behind them |
| the backend's default textures and samplers | every buffer, texture and bind group |
| `PMREMNode`'s prefiltered environment maps (bounded: 3 HDRIs exist) | |
| whatever Dawn caches per device or per process | |

A **return** visit to a family is therefore free only to the extent that Dawn's own caches make
`createRenderPipeline` cheap the second time the same WGSL is handed to the same device. That is a
measurement, not a reading, and nothing in this repository has taken it.

The lever that would make it free by construction is different and is not in §16: **give a family's
materials a lifetime longer than its mount**, so the pipelines are never released in the first place.
Bounded by the number of distinct materials a family has, not by the number of visits.

#### The brief's hypothesis, answered directly

> *"The working hypothesis is that remounting destroys the previous `GPUDevice`, causing the GPU
> pipeline/cache state to be lost."*

**True as a statement of fact, and false as an explanation of the lag.**

- Remounting *does* destroy the device (`three.webgpu.js:86617`) and the pipeline cache *is* lost —
  but the cache would be lost anyway, because three.js rebuilds every cache per renderer regardless of
  the device (§6.5). **Keeping the device would not keep the pipelines.** Only keeping the *renderer*
  would.
- And the lag is not pipeline creation. **MEASURED (§4.2):** the forest's destination is drawn and
  revealed 963 ms after its renderer is built. The 7413 ms that follow are the arrival still capture
  (§13.3), on a main thread that is not blocked, behind an opaque loader, with the finished world
  already on screen.

The hypothesis pointed at a real inefficiency and at the wrong order of magnitude.

### 6.6 The classic renderer, for comparison

`WebGLRenderer.dispose()` (`three.module.js:17068-17091`) is the same shape: `properties.dispose()` is
`properties = new WeakMap()` (`:8098`), and only VAOs (`:2097`) and UBO buffers (`:15983`) are actually
deleted. `programCache.dispose()` (`:8039`) disposes only `_customShaders` — **`WebGLProgram`s are
leaked**. The difference is that WebGL has `forceContextLoss()` (`:16589`) as a supported escape hatch
and a real restore path (`onContextRestore`, `:17105-17125`); the WebGPU renderer has neither.

---

## 7. Architecture comparison

| | **A — today**<br>canvas → renderer → device, all recreated | **B — persistent canvas + renderer + device**<br>world resources recreated | **C — persistent device**<br>new renderer per world | **D — B, retaining several worlds' resources** |
| --- | --- | --- | --- | --- |
| Startup cost | unchanged | unchanged | unchanged | unchanged |
| World-switch cost | full teardown + rebuild | no device, no context, no renderer caches rebuilt; **measured 2108 → 401 ms on the WebGL prototype** (`UniverseCanvas.tsx:434-436`) | device kept, **every three.js cache rebuilt anyway** (§6.5) | best possible |
| Pipeline reuse | none | **real** — `Pipelines.caches` survives | **none** (§6.5) | real |
| GPU memory | bounded by `device.destroy()` | bounded **only if** every world disposes its own resources (§6.4) | **unbounded** — `dispose()` frees nothing and `device.destroy()` is skipped (`:86615`) | unbounded by design |
| Resource-lifetime complexity | none | one registry per family; ocean already has one | same as B **plus** nothing to gain | highest |
| Disposal safety | fiber's `dispose(scene)` covers it | needs the forest's ~20 sites (§5.2) and the HDRI rule revised (§5.4) | same, with no upside | same |
| React integration | trivial | camera pose, tone curve and `samples` must move off the key; `samples` is **constructor-only** on the node renderer (`:61642`) | trivial | hard |
| three.js compatibility | supported | supported | `parameters.device` **is** documented (`:83780`) — the leak is ours, not three's | supported |
| WebGL2 fallback | identical | identical (§7.1) | identical | identical |
| Device loss | **the remount is the recovery** (`rendererSelection.ts:370`) | needs an explicit rebuild path (§10) | needs it, and a device shared by N renderers loses N renderers | needs it |
| Production suitability | shipping | **candidate** | **no** | no |
| **Verdict** | keep until B is safe | **the only viable target** | **rejected on source evidence** | rejected |

The measured evidence against C is in §6.5 and §6.2 together: zero reuse, unbounded leak. The
measured evidence *for* B's ceiling is already in the repo — `UniverseCanvas.tsx:434-436` records a
persistent-canvas prototype taking a family switch from 2108 ms to **401 ms**, with `texSubImage2D`
gone from the profile entirely.

And the measured evidence for why B was reverted is at `:441-443`:

```txt
six family switches   geometries  58 -> 323, textures 37 -> 214, programs  26 -> 361
ten form edits        geometries  58 -> 518, textures 37 -> 105, programs  26 -> 215
```

with the tenth form edit costing 2185 ms — worse than the remount it replaced. The stated cause is
that fiber frees a removed object via `disposeOnIdle` at React's IdlePriority, and a continuously
rendering scene never yields an idle slot.

**INFERENCE, and it is the one that changes the verdict on B:** that leak is a *scheduling* failure,
not a three.js limitation. §6.4 shows that explicit per-resource disposal on a live renderer destroys
real GPU objects. The prototype leaked because nothing disposed explicitly — not because disposal does
not work.

### 7.1 WebGL2 fallback compatibility

The app must keep serving WebGL2, and the question is whether one persistent rendering host can carry
both backends or whether they need materially different lifecycles. **They do not — with three named
exceptions.**

**Why one host works.** The fallback is not a second renderer the app chooses between. It is
`WebGPURenderer` falling back to its own `WebGLBackend` when `backend.init()` rejects
(`three.webgpu.js:86822`, and `Renderer.init()`'s catch at `:59972-59973`). One class, one lifecycle,
one `dispose()`. The app's `forceWebGL` path (`rendererSelection.ts:350`) picks the backend up front
rather than adding a third shape. And there is a third renderer in play — the classic
`WebGLRenderer` — which is the device-loss recovery target and the kill-switch target, but that one is
already selected by a canvas remount and would stay that way.

| Concern | WebGPU backend | WebGL2 backend | Same host? |
| --- | --- | --- | --- |
| renderer lifetime | one `WebGPURenderer` | same object, different backend | **yes** |
| resource disposal | §6.4 — per-resource `dispose()` destroys `GPUBuffer`/`GPUTexture` | the same `Attributes`/`Textures`/`Bindings` layer, with `gl.delete*` underneath | **yes** |
| renderer-level dispose | frees JS maps only; `device.destroy()` does the work | frees JS maps only; nothing equivalent to `device.destroy()` | **yes, and both are inadequate** — which is why Phase 2 exists |
| context/device loss | `device.lost`, no recovery (§11.3) | `webglcontextlost` event on the canvas, caught by `WebGLFailureBoundary` | **no — two signals** |
| canvas persistence | swapchain reconfigured via `context.configure()` | the `WebGLRenderingContext` is bound to the element for life | **yes**, neither needs a new element |

**The three exceptions, all of which the plan already has to handle:**

1. **Multisampling is constructor-only on the node renderer** (`samples`, `three.webgpu.js:61642`), on
   both backends. A persistent host cannot change it without rebuilding the renderer. R4.
2. **Loss is two different signals.** `graphicsDeviceLoss.ts` already states this: the WebGL2 backend
   has no `GPUDevice`, so roughly a fifth of visitors reach `watchGraphicsDevice` and correctly find
   nothing, while `WebGLFailureBoundary` listens for the canvas event. A persistent host needs both
   paths wired to the same rebuild, not one.
3. **The post chain is chosen by renderer, not by backend.** `UniverseCanvas.tsx:955-984`: the node
   `RenderPipeline` cannot run on a classic `WebGLRenderer` and `EffectComposer` cannot run on a
   `GPUCanvasContext`. So a host that can switch to the classic renderer must remount anyway — which
   is exactly what `rendererRemountSuffix` already does, and is why the remount stays available as the
   recovery mechanism (§11.3).

**Conclusion:** the WebGL2 fallback does not argue against a persistent host, and it does not need a
separate design. It argues for keeping the canvas remount as an explicit, rare operation — device
loss, kill switch, renderer change — rather than as the thing that happens on every keystroke.

---

## 8. Recommended architecture

**Not a persistent `GPUDevice` as such. A persistent rendering host, reached last, after two changes
that are worth more and cost less.**

```txt
                        ┌─────────────────────────────────────────┐
  the page              │  RenderingHost   (one <Canvas>, one      │
                        │  renderer, one device, for the page's    │
                        │  whole life)                             │
                        │                                          │
                        │   camera pose ─────┐                     │
                        │   tone curve ──────┼─ applied imperatively│
                        │   DPR / quality ───┘                     │
                        └──────────────┬──────────────────────────┘
                                       │  worldInstanceId
                        ┌──────────────▼──────────────────────────┐
                        │  WorldResourceScope                      │
                        │   built on enter, disposed on leave      │
                        │   one per family, ocean's rig is the     │
                        │   working prototype (oceanRig.ts:292)    │
                        └──────────────┬──────────────────────────┘
                 ┌─────────────────────┼─────────────────────┐
                 ▼                     ▼                     ▼
            forest scope          ocean scope          universe scope
```

with three things kept **outside** any scope because they are genuinely global and small:
the sprite/shaft/nebula/ripple textures (§5.1, ~1 MB total), the `three/webgpu` module namespace, and
the DRACO worker pool.

And the 8K planet textures and GLB scenes kept in the drei cache as today — but with an explicit
owner, because §5.4 stops being true the moment the renderer is persistent.

---

## 9. Resource ownership model

| Class | Contents | Ocean → Forest | Forest → Universe | Universe → Ocean |
| --- | --- | --- | --- | --- |
| **Global** | soft-circle, light-shaft, nebula-atlas, ripple textures; node module namespaces; DRACO pool; the renderer, device and swapchain | survive | survive | survive |
| **Catalogue** | drei-cached GLTF scenes, 8K planet textures, forest 1K maps, the HDRI and its PMREM | survive, **with a stated budget and an eviction policy** — today they have neither | survive | survive |
| **World-owned** | every geometry, material, instanced buffer, procedural texture, shadow map and post-chain target built for that world | ocean scope disposed | forest scope disposed | universe scope disposed |
| **Transient** | the transition's stills and warp canvas; `SceneStillBridge`'s capture target; loader DOM | disposed with the transition | | |

The measurement that makes the catalogue class urgent: **134 MB of RGBA per 8K planet texture**
(`UniverseCanvas.tsx:544`), seven of them in `planetTextureCatalog.ts`. Under Architecture A those die
with the device. Under B they do not.

---

## 10. World transition readiness — a state model

### 10.1 The defect, stated precisely

`UniverseCanvas` already solves this internally and the create page does not.

**VERIFIED**, `UniverseCanvas.tsx:447` and `:591`:

```ts
const [lastReadyCanvasKey, setLastReadyCanvasKey] = useState<string | null>(null);
const isSceneReady = lastReadyCanvasKey === canvasRemountKey;
```

Readiness is an **identity comparison**, so a signal from a canvas that no longer exists cannot make
the current one look ready. The comment at `:444-446` says why: *"the same render that swaps the canvas
already sees isSceneReady=false"*.

The prop that leaves the component carries no identity at all (`:300`):

```ts
onSceneReady?: () => void;
```

and `page.tsx:795` turns it into a bare boolean:

```ts
onSceneReady={() => setIsSceneReady(true)}
```

That boolean is what `WorldTransition` reads as `isDestinationReady`, and `WorldTransition.tsx:41-46`
documents the consequence of getting it wrong: *"if it starts true the hold ends after its floor and
the arrival unfolds a world that has not drawn itself."*

Today the invariant holds — but it holds because *no extra remount ever happens*, which is a property
of the entire page, re-established by a fix on this branch and guarded by one e2e test. It is not a
local property of the readiness signal.

### 10.2 The model

Mint an identity where the change is requested — `page.tsx` already has the counter
(`transitionTokenReference`, `:341`) — and require the readiness signal to name what it is reporting
about.

```ts
type WorldInstanceId = string;   // family + payload seed + transition token

type WorldChangeState =
  | { phase: "idle";      shown: WorldInstanceId }
  | { phase: "departing"; shown: WorldInstanceId; requested: WorldInstanceId }
  | { phase: "holding";   mounted: WorldInstanceId; readyInstance: WorldInstanceId | null }
  | { phase: "arriving";  shown: WorldInstanceId };
```

with

```ts
onSceneReady?: (worldInstanceId: WorldInstanceId) => void;
// page:
onSceneReady={(instance) => setReadyInstance(instance)}
const isDestinationReady = readyInstance === requestedInstance;
```

**The invariant becomes unforgeable rather than merely unviolated:** `WORLD_READY` can only be accepted
from the instance currently requested, because the signal says which instance it is. This is the same
trick `UniverseCanvas` already uses one component down, which is the argument for it — it is a pattern
this codebase has, not a new abstraction.

It also removes the reset in `page.tsx:685` (`setIsSceneReady(false)` on every `previewScene` change),
which is a second piece of state that a path can forget.

### 10.3 The second readiness defect, which the model does not fix

Even with a correct signal, `isHoldFinished` returning true does **not** end the hold. The transition
then awaits the arrival still (`WorldTransition.tsx:267-283`), and §4.2 measures that at up to 7.4 s.
That is §13's problem, not this one, and it is the larger of the two.

---

## 11. Device loss and recovery

### 11.1 What the spec says

**VERIFIED** against the WebGPU specification source:

- `GPUDeviceLostReason` is `"unknown" | "destroyed"`, and `device.lost` **only ever resolves — it never
  rejects**. `"destroyed"` comes from exactly one place, `GPUDevice.destroy()`; everything else is
  `"unknown"`. So `reason !== "destroyed"` is the correct and only test for "this was not us", which is
  what `rendererSelection.ts:396` already does.
- A lost device poisons **everything** transitively: *"A device is the exclusive owner of all internal
  objects created from it: when the device becomes invalid […] it and all objects created on it […]
  become implicitly unusable."*
- **And the failure is silent.** *"After a device is lost, errors are no longer surfaced, where
  possible. […] All operations which send a message back to the content timeline will skip their usual
  steps. Most will appear to succeed"* — except `mapAsync()`. **MEASURED:** after `device.destroy()`,
  `device.createBuffer({size: 1024})` returns a `GPUBuffer` and throws nothing. A render loop on a lost
  device runs happily and draws nothing, forever. `device.lost` is the only signal there is.
- **Recovery is a full rebuild** — `requestAdapter()`, `requestDevice()`, and every buffer, texture,
  pipeline and bind group recreated. There is no restore.

### 11.2 Two findings that constrain any recovery design

**MEASURED, and this is the one that matters most.** Killing the Chrome GPU process by PID, three times
in one session:

```txt
kill 1 -> lost {reason:"unknown"} -> requestAdapter ok, requestDevice ok, device usable
kill 2 -> lost {reason:"unknown"} -> requestAdapter returned NULL
kill 3 ->                            requestAdapter returned NULL
after a full page reload, requestAdapter still NULL
```

**A page gets exactly one free GPU-process crash. A second inside two minutes makes `requestAdapter()`
return `null`, and reloading does not rescue it.** Relaunching with
`--disable-domain-blocking-for-3d-apis --disable-gpu-process-crash-limit` made all three recoverable,
which isolates the cause as **Chrome's domain-blocking policy**, not a dead driver. Any e2e test of
device-loss recovery must run with default flags, or it measures a browser nobody uses.

This is an argument *for* the app's current choice: `rendererSelection.ts:271-276` recovers onto the
**classic `WebGLRenderer`**, which needs no WebGPU adapter and therefore sidesteps the budget entirely.

**VERIFIED, second constraint: a `GPUAdapter` is consumed by one `requestDevice()`.** The spec sets its
`[[state]]` to `"consumed"`, and a second call **rejects with `OperationError`** — measured on this
machine, with Dawn's `Adapter.cpp` in the message. Separately, when the adapter has `"expired"` or the
UA cannot fulfil the request, `requestDevice()` **resolves with a device that is already lost**. So:
never cache an adapter, and always check `device.lost` rather than assume a resolved promise means a
live device. (three.js does not cache one — the adapter is a local `const` at `three.webgpu.js:83929`.)

### 11.3 What three.js does

**VERIFIED** in the installed source:

- Registration: `three.webgpu.js:83974-83987` — `device.lost.then(info => { if (info.reason ===
  'destroyed') return; renderer.onDeviceLost(deviceLossInfo); })`. The `'destroyed'` early-return is
  three's own, and this app has a second copy of the same guard in `rendererSelection.ts:396`
  (`isUnexpectedDeviceLoss`) because `device.destroy()` resolves the same promise on every ordinary
  remount.
- Default handler: `:60406-60420` — logs, sets `this._isDeviceLost = true`.
- Effect of the flag: three early-returns, at `:60067` (`compileAsync`), `:60702` (`_renderScene`) and
  `:61901` (`compute`).
- **Recovery: none.** Nothing sets `_isDeviceLost` back to false; there is no `requestDevice` retry and
  no restore path. Contrast `WebGLRenderer.onContextRestore` (`three.module.js:17105-17125`), which
  does re-initialise.

**So three.js does not recover, and this app's recovery is the remount** — `rendererRemountSuffix`
returns `"-recovered"`, the key changes, a new `<Canvas>` is built on the classic renderer
(`rendererSelection.ts:271-276`, `graphicsDeviceLoss.ts`). That path is cheap precisely *because*
Architecture A rebuilds everything anyway.

**Under Architecture B the recovery has to be written.** A lost device invalidates every `GPUBuffer`,
`GPUTexture`, `GPUBindGroup` and `GPURenderPipeline` created from it, so the host must rebuild the
renderer and every world scope. MDN's language, already quoted in `graphicsDeviceLoss.ts:15-18`: *"any
WebGPU resources created with a previous device (buffers, textures, etc.) will need to be re-created
with the new one."*

That is an argument for keeping the remount available as the recovery mechanism even after the host
becomes persistent: **the host should be able to tear itself down and rebuild**, which is what
Architecture B's `RenderingHost` does anyway when the page navigates. Phase 5 of §15.

### 11.4 What other engines had to do

Worth knowing before writing this ourselves, because two engines have already paid for it:

- **PlayCanvas**, 2026: PR #9394 *"Fix WebGPU resource cleanup on device destruction"* found the
  deferred-destroy queue was never flushed, `GPUDevice.destroy()` was never called, the canvas context
  was never unconfigured (keeping swapchain textures alive), and pipeline caches survived. PR #9397
  closes the teardown race where a `lost` handler recreates a device after the app is gone. **That is
  the same class of bug §6 found in three.js's `dispose()`, found independently by another engine.**
- **Babylon.js** implements full WebGPU context-loss restoration (PRs #14655, #14674, Jan 2024),
  rebuilding resources through `onContextRestoredObservable`.
- **Unity** WebGL builds are documented in Unity's own tracker as never recovering.

**A device living for hours is normal** — nothing expires a *device* on a timer; only *adapters*
expire. The risk is not age. It is that one device is one blast radius, and recovery becomes ours.

**UNVERIFIED and load-bearing:** how often a real visitor's device is lost in a session of this length.
Nothing in this repo measures it. `reportClientRender` counts outcomes but not device losses — and
`SystemInfo.getInfo`'s `processCrashCount` shows the data exists to be collected.

---

## 12. GPU memory measurement

**Three documents in `agent-system/` block the shared-device work on the same sentence: "whoever takes
it needs explicit per-renderer teardown and a way to measure GPU memory first." The measurement half
of that blocker is answerable, and better than those documents credit.** The teardown half is not
(§6), which is why §16 still says no — but the reason has to be stated accurately.

### Reliable

**`renderer.info` in three.js 0.185.1 counts BYTES, not just objects.**
`src/renderers/common/Info.js` tracks `attributesSize`, `indexAttributesSize`, `storageAttributesSize`,
`indirectStorageAttributesSize`, `programsSize`, `readbackBuffersSize`, `texturesSize`,
`uniformBuffersSize` and a `total`, with `_getTextureMemorySize()` and `_getAttributeMemorySize()`
computing real byte counts from format and dimensions. The accounting is **bidirectional** — every
`create*` has a matching `destroy*`, and the `destroy*` calls are wired into the real teardown paths:

| Decrement | Call site |
| --- | --- |
| `info.destroyAttribute` | `common/Attributes.js:54` |
| `info.destroyUniformBuffer` | `common/Bindings.js:262` |
| `info.destroyProgram` | `common/Pipelines.js:462` |
| `info.destroyTexture` | `common/Textures.js:648` |
| `info.destroyReadbackBuffer` | `common/Renderer.js:1964` |
| `memory.geometries--` | `common/Geometries.js:187` |
| `memory.renderTargets--` | `common/Textures.js:580` |

Two limits. It counts what three.js allocated — swapchain textures, the canvas context and Dawn's
staging are outside it, so it reads lower than the OS figure. And `Renderer.dispose()` calls
`info.dispose()` (`common/Renderer.js:2537`), which **zeroes every field rather than subtracting** —
so this instrument works for a persistent renderer and is useless for the current per-canvas one.

**Windows per-process GPU memory is a verified external ground truth.** The `GPU Process Memory`
counter set exists on this machine with per-PID instances. A falsifiable test was run: allocate
512 MB of `GPUBuffer` in a page and watch the Chrome GPU process.

```txt
baseline dedicated GPU memory          35.4 MB
after allocating 32 buffers = 512 MB  564.4 MB    delta 529.0 MB   (103% of what was asked for)
after device.destroy()                 44.1 MB    delta vs baseline 8.7 MB
```

Driven from an automated run: `browser.newBrowserCDPSession()` → `SystemInfo.getProcessInfo` → the
process with `type === "GPU"` → `Get-Counter "\GPU Process Memory(pid_<id>_*)\Dedicated Usage"`,
summed across LUID instances. Noise is roughly ±20 MB, one to two orders of magnitude finer than a
per-world texture set. Caveats: it is whole-GPU-process (fine for a dedicated Playwright browser,
meaningless against the owner's daily Chrome), Windows-only, and it measures D3D12 residency rather
than the WebGPU object graph — so a leak gate must assert a threshold, never equality.

**`renderer-lifetime.spec.ts`** already counts `requestDevice` against `destroy`. Not memory, but a
reliable ledger that pairs with the above.

### Approximation

`adapter.info.memoryHeaps` — **capacity, not usage.** Behind
`--enable-webgpu-developer-features`, this machine reports a 7956 MB device-local heap and a 16272 MB
host-visible one. **MEASURED: identical before and after 512 MB became resident**, exactly as the spec
requires (*"the GPUAdapterInfo values exposed are constant over time"*). Useful for picking a quality
tier; useless for detecting a leak, and flag-gated so no visitor ever has it. Worth knowing separately:
**without that flag, `adapter.info.description` and `.device` come back as empty strings** — which
`e2e/webgpu-adapter-probe.mjs` currently reports as its hardware identifier.

### Not available

- **No WebGPU memory API at all.** Grepping the spec source for
  `memoryHeaps|memoryUsage|budget|videoMemory|VRAM` returns zero matches in standard `GPUAdapterInfo`.
  There is no `GPUDevice.memoryUsage` and no allocation query of any kind.
- **`performance.measureUserAgentSpecificMemory()`** — measured as absent, because it needs
  cross-origin isolation the app does not have. Even with it, it estimates the **renderer** process's
  JS agent cluster. The GPU process is a different process.
- **CDP has nothing GPU-memory-related.** `Memory.*SamplingProfile` is native-heap sampling in the
  **browser** process. `SystemInfo.getInfo` returns 44 `auxAttributes` keys and **zero** matching
  `/mem|vram|budget|size/`. Its one genuinely useful field is `processCrashCount`, which reads the
  §11.2 crash budget directly. `SystemInfo.getProcessInfo` gives the PID bridge for the Windows counter.
- **`chrome://tracing` / memory-infra does not itemize WebGPU.** This was tested rather than assumed.
  The plumbing works over CDP, but with **512 MB of live WebGPU buffers** the GPU process dump listed
  allocators `cc, discardable, gpu, malloc, mojo, partition_alloc, shared_memory, skia` — **no `dawn`
  and no `webgpu`** — and accounted for ~100 MB against 564 MB actually resident. **Do not build a leak
  test on it.**

### Recommendation

Phase 0 should use **two independent instruments**: `renderer.info.memory.total` inside the page for
per-category byte attribution, and the Windows counter outside it as ground truth. Independence is
what makes a leak claim provable rather than asserted.

**UNVERIFIED and worth checking before trusting `renderer.info` as a gauge:** the `destroy*` call
sites exist in the pinned source, but nobody has confirmed that disposing a world's resources actually
drives them. If `renderer.info.memory.total` does not *fall* when a scene's textures are disposed, it
is a monotonic allocation counter rather than a gauge. One test.

---

## 13. Product UX impact — what is actually causing the lag

This is the section the brief asked for, and the measurements in §4 answer it directly.

### 13.1 What the visitor is actually experiencing

Not a frame-rate collapse. **MEASURED:** 155–165 fps on a 165 Hz panel immediately after arrival, and
`longtask` totals of 138–1100 ms across a ten-second change. What the visitor is looking at for most
of those ten seconds is `WorldLoaderStage`'s ground and mark — and `UniverseCanvas.tsx:1039-1040`
states the design intent plainly:

> *"Nothing animates during the wait on purpose. A wait that does not fidget reads as composure; the
> motion is saved for the arrival."*

A wait that does not fidget reads as composure for 400 ms. For 7.4 seconds it reads as a hang. **The
report "it plays the animation and then it freezes" is a description of a still, correct screen that
lasts too long, not of dropped frames.**

### 13.2 Cost by where it is paid

| Cost | Where it runs | Size (forest, cold) | Removable? |
| --- | --- | --- | --- |
| **arrival still capture** | GPU + driver, awaited on the main thread | **7413 ms** | **Yes — §13.3.** Largest single item by a factor of seven. |
| destination mount to first frame | main thread + driver | 963 ms | Partly — this is the pipeline/texture work a persistent renderer would shrink |
| departure animation | main thread rAF | 620 ms | No, it is the design |
| arrival animation | main thread rAF | 620 ms | No |
| asset fetch | network | 1274 ms, overlapped | Already overlapped |
| main thread blocked | main thread | 1100 ms | Partly, and it is already the smallest term |

### 13.3 The arrival capture, and why it costs what it costs

**VERIFIED.** `WorldTransition.tsx:267-283`: after `isHoldFinished`, the hold requests
`captureSceneStill(sceneContainer)` and keeps holding until the promise settles. `sceneStill.ts:19-30`
explains that the node renderer's canvas reads back empty — `preserveDrawingBuffer` does not exist on
`WebGPURendererParameters` — so `SceneStillBridge` **draws one more frame into an offscreen render
target and reads that back** (`SceneStillBridge.tsx:104-145`).

On the classic `WebGLRenderer` the same call is a `drawImage` of a canvas that still holds its last
frame. **This cost did not exist before the node renderer became the default.**

**MEASURED** ordering, across three families in one session: 11–26 ms (ocean) → 1137 ms (universe) →
3421 ms (forest, warm) → 7413 ms (forest, cold). That is exactly the order of the post-processing
chains: the ocean mounts none (`UniverseCanvas.tsx:970`), the universe mounts `NodePostEffects`, and
the forest mounts `NodePostEffects` with ambient occlusion (`:973`).

#### The mechanism — measured, and NOT what this section first inferred

The first draft of this section inferred that the capture rebuilds every pipeline because its render
target's sample count, colour space and depth-stencil format differ from the canvas target's, all
three being in three's pipeline cache key (`three.webgpu.js:85825-85854`). **Phase 0 built the
instrument and the inference is wrong.** `e2e/arrival-still-cost.spec.ts`, production build, real GPU:

| fixture · renderer | pipelines before any frame | COLD capture | added | settled | WARM 1 | WARM 2 |
| --- | --- | --- | --- | --- | --- | --- |
| universe · node/WebGL2 | 21 | 1206 ms | +29 | 50 | 74 ms | 24 ms |
| universe · node/WebGPU | 24 | 1487 ms | +32 | 57 | 11 ms | 12 ms |
| forest · node/WebGL2 | 0 | **11549 ms** | **+117** | 117 | 49 ms | 31 ms |
| forest · node/WebGPU | 0 | **9061 ms** | **+123** | 124 | 22 ms | 24 ms |
| ocean · node/WebGL2 | 35 | 547 ms | +23 | 100 | 770 ms | 22 ms |
| ocean · node/WebGPU | 35 | 980 ms | +27 | 117 | 395 ms | 15 ms |

**A capture taken into that "mismatched" target, once the scene has settled, adds +0 pipelines and
costs 11–74 ms.** The mismatch is not the mechanism, and the capture is not intrinsically expensive.

What the cold column measures is the **scene's own pipelines being created**, because the capture is
simply the first thing that draws the whole scene. Divide the two columns:

```txt
forest   · node/WebGPU   9061 ms / 123 pipelines  =  73.7 ms each
universe · node/WebGPU   1487 ms /  32 pipelines  =  46.5 ms each
```

**A world change costs what its pipeline count costs.** The forest needs **123 pipelines on the node
renderer against 59 programs on the classic one** for the same scene, at roughly 70 ms of driver time
each. That is the nine seconds.

#### What follows, and what does not

**Removing the arrival capture is now the WRONG fix**, and this section previously recommended it.
The pipeline work is real and has to happen. Today the capture concentrates it behind an opaque
loader; removing it would spread the same work across the next hundred visible frames — trading a
loader for a crawling forest. The transition is, accidentally, doing the right thing.

**What is genuinely wasteful is the warm-up, and the same measurement explains why it was reverted.**
`renderer.compileAsync(scene, camera)` compiles against
`this._renderTarget || this._outputRenderTarget` (`three.webgpu.js:60091`) — the CANVAS target. But
with `NodePostEffects` mounted the scene is never drawn there: `PassNode` renders it into its own
target (`:40962-40980`). The two contexts have different sample counts and formats, both in the cache
key, **so the warm-up builds a full set of pipelines that no frame will ever use, and the frames then
build the whole set again.** The measured cost of giving the forest that warm-up was
**10524 → 22485 ms**, which is almost exactly double — the signature of doing the work twice.

So the lever is not to remove the warm-up but to **point it at the right render context**, which would
turn ~123 synchronous pipeline creations into asynchronous ones (`createRenderPipelineAsync`,
`three.webgpu.js:82546`) inside the hold that already exists to cover them.

### 13.4 What a persistent renderer would and would not fix

**Would:** the 963 ms mount (pipelines, textures, context), every form edit's full rebuild (§3.1 — the
create page rebuilds the renderer on every keystroke after a 300 ms debounce), and the universe's
repeated 8K texture upload.

**Would not:** the arrival capture, the 620 + 620 ms of animation, or asset fetch.

**So the ordering is forced by the evidence:** fix the capture first — it is 74% of the forest's
world change and it is a regression from the renderer rollout, not an architectural limit. The
persistent host is the second-order win, worth roughly 1 second per change plus every form edit.

### 13.5 Would any of this make switching *feel* smooth?

Three terms, and only one of them is large:

```txt
620 ms depart  +  123 pipelines x ~70 ms  +  620 ms arrive
```

Everything else — the mount, the assets, the capture, the readback — is under a second combined. **So
the question is entirely "how much of 8.6 seconds of pipeline creation can be removed or overlapped",
and there are exactly three answers.**

| Lever | Effect on the forest | Evidence |
| --- | --- | --- |
| **Create them asynchronously, in the hold** | the same 8.6 s of driver work, but off the render thread and inside the wait the transition already provides; Dawn parallelises `createRenderPipelineAsync` across threads, so the wall clock should fall as well | `three.webgpu.js:82546`; the warm-up currently aims at the wrong render context (§13.3), which is why it doubled the cost instead |
| **Create fewer of them** | 123 → nearer the classic renderer's 59 would roughly halve it | tinted material clones per landmark and per animal (`ForestLandmarks.tsx:88`, `ForestWildlife.tsx:171`) each carry their own program |
| **Persistent renderer** | keeps all 123 across a world change, so the SECOND visit to a family costs nothing | §6.5 — the cache is per renderer, not per device |

The first is Phase 1 and touches one file. The third is Phase 3 and is the only one that makes a
*return* visit free. **Together they are the answer to the product question**, and none of them is the
architecture this research was asked to evaluate.

### 13.6 The split this document kept deferring, measured against the build the owner actually runs

Everything above this subsection was measured against a **production** build, on purpose and for a
good reason — `world-change-cost.spec.ts` says it in its own header: *"React's StrictMode
double-mounts in development, which makes the count two for a reason that is not this one."* Every
project in `playwright.config.ts` photographs a production build.

**So nothing in this repository had ever measured the build the owner reports against.** Every report
of "switching worlds is extremely laggy" and "it freezes" arrived from `next dev`, and every
instrument answering it was pointed somewhere else.

**METHOD.** The development server on port 41300, driven the way the create page is driven — Forest,
Ocean, Universe, Forest. Headless full Chromium (`channel: "chromium"`), RTX 4060 Laptop,
`--disable-dawn-features=use_dxc`, which is the flag `playwright.config.ts` already pins. Two
instruments at once: the CDP sampling profiler at a 200 µs interval, bucketed into 500 ms windows;
and an independent `requestAnimationFrame` chain installed before the document, counting the frames
the browser actually delivers. The second one is what turns "the main thread was idle" into a
finding instead of a guess.

#### The forest's world change is not bound by anything this repository has been optimising

**A forest REVISIT downloads nothing and costs the same as a cold one.**

```txt
family     loader shown -> hidden    requests   bytes
Forest           265 ->  9534 ms          84    8.3 MB     (cold)
Ocean            107 ->  2109 ms           1    0.0 MB
Universe          76 ->  3584 ms           0    0.0 MB
Forest           102 ->  8017 ms           0    0.0 MB     (warm)
```

The cold forest pulls 8.3 MB across 23 GLBs, two 1K JPEGs and one HDR — and **the slowest single
request is 105 ms.** The warm forest pulls nothing at all and still takes 8017 ms, which is
`WORLD_CHANGE_MAXIMUM_HOLD_MILLISECONDS` to the millisecond. **The forest never reports itself ready
inside the cap; the ocean and the universe always do.** That is the whole of why the forest is the
family that "plays the animation and then freezes": the transition gives up waiting and reveals a
world that has not drawn itself.

#### Where the seconds go, and the five of them nobody is spending

One warm forest revisit, profiled. `busy` and `idle` are milliseconds of main thread per 500 ms
window; `frames` is `requestAnimationFrame` callbacks actually delivered in that window.

```txt
window       busy   idle  frames   dominant self time
     0 ms      79    268      78   React render
   500 ms     187    327      35   forestMath.ts (scatter, height sampling)
  1000 ms     503     25       1   build @ three.webgpu.js  135 ms
  1500 ms     396    108       1   build @ three.webgpu.js  145 ms
  2000 ms      43    478       0   --
  2500 ms       0    523       0   --
  3000 ms       9    501       3   --
  3500 ms      10    491       3   --
  4000 ms       0    458       1   --
  4500 ms       5    504       1   --
  5000 ms       1    509       0   --
  5500 ms       0    513       1   --
  6000 ms      21    452      36   frames resume
  6500 ms     186    322      83   the scene, running
```

**Read the `frames` column.** Between 1000 ms and 6000 ms the browser delivers **ten frames in five
seconds**, and for most of that the main thread is executing nothing at all. A page whose main thread
is idle and which is not being asked to draw is not a page doing slow work — **it is a page that has
stopped**. That is the freeze, measured, and it is the same five seconds the owner has been
reporting.

The two seconds before it are ours: ~0.3 s of React and forest scatter, then **~0.85 s inside
`Node.build` (`three.webgpu.js:2845`), which is TSL walking the node graphs and generating WGSL.**
That part is main-thread-blocking and it is JavaScript.

**So the split this document listed as unmeasured is roughly one second of JavaScript against four to
five seconds of driver.** Neither is small, and they need different fixes.

#### The same measurement across the three families, which makes it a dose and not an anecdote

```txt
family     programs   Node.build (JS)   window with no frames   loader visible
Ocean            48             42 ms            ~0.25 s            2.2 s
Universe         90            100 ms            ~0.5  s            3.5 s
Forest          119            845 ms            ~5    s            9.3 s
```

The program counts come from §16 item 2, measured the same week. **The stall is not linear in the
program count** — the forest carries 1.3× the universe's programs and stalls ten times as long — and
the JS column says why: the forest's node graphs cost 8× the universe's merely to *generate*, so they
are correspondingly larger to compile. **Program count and program size are two levers, not one**,
and only the first has ever been counted here.

#### The WebGL2 fallback is not a graceful degradation. It is a sixteen-second freeze

Removing `--disable-dawn-features=use_dxc` reproduces the failure `playwright.config.ts` documents —
this machine enumerates the RTX 4060 and then fails `requestDevice()` — and the app falls back to
`WebGPURenderer`'s WebGL2 backend. The same warm forest change, on the same machine, same run shape:

```txt
window       busy   idle   dominant self time
  1000 ms     524      0   getProgramParameter @ native  378 ms
  1500 ms     508      0   getProgramParameter @ native  467 ms
  ...          ~500     0   (twenty-nine consecutive windows)
 15500 ms     318    212   getProgramParameter @ native  200 ms
 16000 ms      86    432   frames resume
```

**Fourteen and a half seconds of unbroken main-thread blocking**, in `getProgramParameter` — the
synchronous `LINK_STATUS` query that waits on the driver's GLSL compile. The loader stayed up for
16552 ms. `getProgramParameter`, `getUniformBlockIndex` and `texSubImage2D` do not exist on a WebGPU
backend, so the identification needs no inference.

The WebGPU path stalls the page for five seconds while the GPU process works. **The WebGL2 path
blocks the main thread for fifteen**, which is a different and worse failure: no input, no scroll, no
paint. Every visitor whose `requestDevice()` fails gets that one, and nothing in this repository
measures how many of them there are (§11.4, still open).

#### What this changes

1. **Network and asset loading are not on the critical path.** A warm forest that downloads zero
   bytes costs the same as a cold one. Any work aimed at asset size or caching is aimed away from
   the problem.
2. **The transition's 8-second cap is doing the visible damage.** It is what turns "slow" into
   "broken": the reveal happens whether or not the world can draw. Raising it would trade a freeze
   for a longer wait; making the forest ready in time is the only version of this that is not a
   choice between two bad frames.
3. **Item 1 of §16 was struck through too early.** It was struck because `compileAsync` "does
   nothing" — but the forest, the family with the worst mount, **has never been given it**
   (`UniverseCanvas.tsx:776`, `warmsUpNodePipelines = rendersWithNodePipeline && !isForestFamilyScene`).
   What was measured was the other three families, where it is worth 22–44% of blocked main-thread
   time. See §13.7.
4. **Program size joins program count.** §16 item 2 is still the largest identified block, and it is
   still invisible to a visitor. It is no longer the only one.

### 13.7 The forest is excluded from the one fix measured to work, over 0.86 of 255

`UniverseCanvas.tsx:776` reads

```ts
const warmsUpNodePipelines = rendersWithNodePipeline && !isForestFamilyScene;
```

and the commit that wrote it states the cost plainly rather than burying it: *"the family with the
worst first mount is the one not getting the saving. Whoever explains the forest's 0.86 deletes one
constant."*

What the forest is being kept out of is worth, on the other three families:

| fixture | renderer | without | with | change |
| --- | --- | --- | --- | --- |
| universe | node · WebGL2 | 2731 ms | 1661 ms | **−39%** |
| universe | node · WebGPU | 982 ms | 657 ms | **−33%** |
| ocean, underwater | node · WebGL2 | 4866 ms | 2740 ms | **−44%** |
| ocean, underwater | node · WebGPU | 850 ms | 665 ms | −22% |

It is kept out because with the warm-up the forest's two node backends move **4.12 → 4.98** of 255
against a 4.532 tolerance, its `forceWebGL` leg is byte-stable either way, and no explanation was
found. Refusing to loosen a ratchet for an unexplained change was the right call and stays the right
call. **This subsection proposes the explanation it was waiting for. It is a candidate mechanism read
out of source, not a measurement, and it is written here so the next person tests it rather than
re-derives it.**

#### The candidate: restoring `frameId` is what re-breaks the frame the clock restore fixed

`compileWithoutAdvancingTheNodeClock` (`nodePipelineWarmUp.ts:269-291`) saves four fields and puts
all four back:

```ts
nodeFrame.frameId = frameIdBefore;
nodeFrame.renderId = renderIdBefore;
nodeFrame.time = timeBefore;
nodeFrame.deltaTime = deltaTimeBefore;
nodeFrame.lastTime = now();
```

Restoring `time` and `deltaTime` is the fix that made the universe go 0.88 → 0.24. **Restoring
`frameId` is not part of that fix, and `frameId` is the key of the guard that decides whether a node
updates at all** (`NodeFrame.js:152-168`, and the same shape at `:209` for `updateBefore`):

```js
const nodeUpdateMap = this._getMaps( this.updateMap, reference );
if ( nodeUpdateMap.frameId !== this.frameId ) {
  if ( node.update( this ) !== false ) nodeUpdateMap.frameId = this.frameId;
}
```

So the sequence is:

1. Before the warm-up, `nodeFrame.frameId === N`.
2. `compileAsync` calls `nodeFrame.update()` — `frameId` becomes `N+1` — and then, for every render
   object it walks, `_nodes.updateForRender()` → `updateNode()` for each of the material's
   `updateNodes`. **Each one records `nodeUpdateMap.frameId = N+1`.**
3. The warm-up finishes and the helper restores `frameId = N`.
4. The first real frame calls `nodeFrame.update()`. `frameId` becomes `N+1` **again** — the same
   value those nodes were already marked with.
5. `nodeUpdateMap.frameId !== this.frameId` is therefore **false**, and every node that the warm-up
   touched is **skipped for the whole of the first real frame**.

Those nodes hold the values the warm-up computed, under the warm-up's `time` — which step 3 has since
rewound. **The first drawn frame is shaded with one frame's worth of stale per-frame state.** That is
the same class of displacement the clock restore was written to remove; the restore moved it from
"every grain sample re-rolled" to "one frame late", which is small, uniform, and confined to whatever
the family animates per frame.

Why it would land on the forest hardest is the rest of §13.6: the forest is the family with the most
per-frame node work — 845 ms of `Node.build` against the universe's 100 ms — so it has the most nodes
in `updateNodes` to skip. `AnalyticLightNode` alone declares `NodeUpdateType.FRAME`
(`AnalyticLightNode.js:97`), and every lit material carries one per light.

And it explains the part that was called unexplainable: **the `forceWebGL` leg is byte-stable because
it runs the same skipped frame either way** — the displacement is one frame of node state, not a
backend difference, so a leg compared against itself cannot see it.

#### What would settle it, and what it would change

One run, no product change: after a forest warm-up, log every node whose `update()` is skipped on the
first real frame, and its `updateMap` frameId. A non-empty list confirms it.

If it is confirmed, the fix is one line rather than a tolerance: **stop restoring `frameId` and
`renderId`.** They exist to gate work, not to measure time; the film-grain regression the helper was
written for is `time` and `deltaTime`, and those keep being restored. Letting the frame counter move
forward means the first real frame sees a counter it has never seen, updates everything, and is shaded
with its own state.

If it is refuted, the constant stays and this subsection is the record of one more mechanism that is
not it.

---

## 14. Risks

| # | Risk | Severity | Evidence |
| --- | --- | --- | --- |
| R1 | **Removing the arrival warp is a look change**, not just a perf change. It needs the owner's eye, not a benchmark. | Medium | §13.3 |
| R2 | A persistent renderer makes the HDRI/PMREM rule (§5.4) unsafe, and that rule was written after a `GPUValidationError` in production code. | High | `knowledge/…:1079-1102` |
| R3 | The forest disposes nothing (§5.2). Under a persistent renderer that is an immediate unbounded leak. | High | `grep dispose forest/` → 1 comment |
| R4 | `samples` is constructor-only on the node renderer, so a persistent renderer cannot change multisampling without a rebuild. | Medium | `three.webgpu.js:61642` |
| R5 | Device loss currently recovers by remounting. A persistent host must reimplement that, and a shared device loses every world at once. | Medium | §11 |
| R6 | drei's GLTF/texture cache is never cleared anywhere in `src/`. Today the device destruction hides it. | Medium | §5.1 |
| R7 | `oceanLandmarkGeometry.ts:513` caches geometry per `${kind}:${seed}` with **no bound**. Every new seed adds one, forever. Already true today. | Medium | §5.1 |
| R8 | fiber's `disposeOnIdle` at IdlePriority never drains on a continuously rendering scene — the documented cause of the prototype's leak. Any persistent host must not rely on fiber to free anything. | High | `UniverseCanvas.tsx:564-568` |
| R9 | Wall-clock on this page varies 6.2–10.0 s for identical code. Every gate must assert a count or a bounded budget, never a duration. | Medium | §4, and `world-change-cost.spec.ts` |
| R10 | **A page gets one WebGPU adapter after a GPU-process crash.** A second crash inside two minutes makes `requestAdapter()` return `null`, and reloading does not help. Any recovery that re-requests a WebGPU device has exactly one attempt. The current classic-renderer fallback sidesteps this and should be kept. | Medium | §11.2, measured |
| R11 | `e2e/webgpu-adapter-probe.mjs` reports `adapter.info.description` as its hardware identifier, and without `--enable-webgpu-developer-features` that field is an **empty string**. | Low | §12, measured |

---

## 15. Implementation plan

Sequenced so that each phase is independently shippable and independently revertible, and so the
largest measured win comes first.

**Phase 0 — Instrumentation. DONE 2026-09-20, and it refuted this document's own inference.**
`shared/graphicsResidency.ts` reads `_pipelines.caches.size` and every byte total in
`renderer.info.memory`; `ParityHarnessBridge` exposes it and a timed capture;
`e2e/arrival-still-cost.spec.ts` reads it either side of a capture taken cold, warm and warm again.
**Result: the capture adds +0 pipelines on a settled scene and costs 11–74 ms. The cost is the
scene's own pipeline creation, ~70 ms each, 123 of them on the forest** (§13.3). Still open from this
phase: whether `renderer.info.memory.total` FALLS when a scene's resources are disposed, which Phase 2
answers as a by-product.

**Phase 1 — Point the pipeline warm-up at the render context the frames actually use.
TRIED 2026-09-20, MEASURED TO DO NOTHING, REVERTED.** The hypothesis was that `compileAsync` compiles
against the canvas target while `PassNode` draws the scene into its own, so every pipeline is built
twice. Compiling against a `RenderTarget` built from exactly what `PassNode.setup()` reads — the
renderer's `getOutputBufferType()` and `samples`, a depth buffer, no stencil — left every count
identical to the digit: **24, 21 and 35 pipelines after the warm-up, before and after the change**, on
three families and both backends.

**What the same measurement found instead is structural.** `compileAsync(scene, camera)` walks the
SCENE GRAPH, and the post chain's passes are fullscreen quads inside three's `RenderPipeline` — not
objects in the scene. The universe allocates **14 render targets** the first time its chain draws in
full and the forest **18**, one pass each. So the warm-up covers 24 of the universe's 57 pipelines and
35 of the ocean's 117, and **the remaining two thirds are built synchronously on the first frames no
matter what.** There is no asynchronous route to them either: `RenderPipeline.renderAsync()` is
`await this.renderer.init(); this.render();` (`three.webgpu.js:87179-87187`), deprecated since r181.

The finding is recorded in `nodePipelineWarmUp.ts`'s header. **The lever it removes is the one this
document ranked first**, which leaves the pipeline count itself and the persistent renderer.

**Phase 2 — Explicit world resource ownership, family by family.** The ocean already has it
(`oceanRig.ts:292`). Give the forest and the solar system the same registry, and give the catalogue
class (§9) a stated owner, a budget and an eviction policy. Assert with `renderer.info` counts
returning to baseline across N mounts. *Exit: counts flat over ten world changes on the current
architecture, before anything becomes persistent.* Shippable and worth having on its own.

**Phase 3 — Persistent rendering host.** One `<Canvas>` for the page's life; move camera pose, tone
curve and DPR off the key and apply them imperatively; keep the key only for what genuinely cannot
change on a live renderer (`samples`, R4) and for device-loss recovery. Only after Phase 2 passes.
*Exit: the prototype's 2108 → 401 ms reproduced, with counts still flat.*

**Phase 4 — Form edits stop rebuilding the scene.** With the host persistent, a seed change becomes a
scene rebuild rather than a renderer rebuild. This is where the 1108/1575 ms form-edit numbers go.

**Phase 5 — Device-loss recovery for a persistent host.** Rebuild host + all scopes on an unexpected
loss; **keep the classic-renderer fallback, because §11.2 says a page gets one WebGPU adapter after a
GPU-process crash and no more.** Never cache an adapter; always check `device.lost` after a resolved
`requestDevice()`. *Exit: a forced `device.destroy()` recovers to a drawing canvas, tested with
default Chrome flags.*

**Phase 6 — Benchmarking and the roadmap's own stages.** Re-measure `first-mount-cost`,
`sustained-load`, `world-change-cost`. Only here does it become worth re-asking whether a shared
device adds anything — and §6.5 says it will not.

**Not in the plan: a shared `GPUDevice`.** §16.

---

## 16. Go / No-Go

> **For Myunivokai as a production WebGPU-first 3D application, should we move toward a persistent
> Canvas + persistent renderer/GPUDevice with explicit per-world GPU resource ownership, or should we
> keep recreating the renderer/device on world changes?**

**Split answer, because the question contains two proposals and they do not have the same verdict.**

**Persistent `GPUDevice` shared across renderers (Architecture C): NO-GO.** three.js 0.185.1 reuses
nothing between two renderers on one device — every cache is built inside `Renderer.init()`
(`three.webgpu.js:59991-60002`) and the pipeline cache key is not content-addressable across renderers
(`:32563`, `:32088`). Meanwhile `Renderer.dispose()` frees no GPU object (`DataMap.js:82-86`) and
`device.destroy()` is skipped for an externally supplied device (`:86615`). It trades a stall for an
unbounded leak and gets no cache in return.

**And the reason has to be stated accurately, because the repo currently states it wrong.** Three
documents block this work on *"explicit per-renderer teardown **and a way to measure GPU memory**"*.
The measurement half is no longer a blocker: §12 has two independent instruments, one of them
validated to 103% against a known 512 MB allocation. **The teardown half is the whole of the
objection** — and it is not a tooling gap that will close on its own, it is what three.js's
`dispose()` does and does not do.

**Persistent canvas + persistent renderer with explicit per-world ownership (Architecture B): GO — as
Phase 3, not as Phase 1.** It is the right end state: the prototype measured 2108 → 401 ms, three.js's
per-resource disposal genuinely destroys GPU objects on a live renderer (§6.4), and the reason it was
reverted was a scheduling failure that Phase 2 fixes. But it is second-order for the problem that was
actually reported.

**What should be done first is neither.** The dominant cost of a world change is **pipeline creation**:
123 pipelines on the forest at ~70 ms of driver time each, against 59 programs for the same scene on
the classic renderer. Everything else in a ten-second forest change — the mount, the assets, the two
animations, the capture, the readback — adds up to under two seconds.

Judged against the product requirement the brief states — *world switching must feel smooth and
responsive, not merely be technically correct* — the ranked answer is:

1. **Create the pipelines asynchronously, inside the hold. STRUCK THROUGH ONCE, AND PUT BACK
   2026-09-21 — for the forest only, which is the one family that never got it.** The original
   strike-through stands for the other three and is written out below it.

   `compileAsync` walks the scene graph, so the post chain's own passes are not in it. That much is
   still true. Two things have changed since:

   - **It was measured to be worth 22–44% of blocked main-thread time on the universe and the ocean**
     once `compileWithoutAdvancingTheNodeClock` stopped it re-rolling the film grain. It is shipped
     and it works.
   - **The forest is excluded from it** (`UniverseCanvas.tsx:776`), over an unexplained 0.86 of 255
     in the parity ratchet — and the forest is the family with the five-second freeze (§13.6). §13.7
     proposes the mechanism and the one run that would settle it.

   The claim that three 0.185.1 *"offers no asynchronous route"* to the post chain's passes was
   wrong and is corrected here: **`PassNode.compileAsync( renderer )` exists**
   (`node_modules/three/src/nodes/display/PassNode.js:749`, verified in this tree). It is not a free
   win — `NodePipelineWarmUpBridge.tsx` records that this repo shipped that route once and took it
   back out, because it runs before `PassNode.setup()` has given the pass target its half-float type
   and **the forest rendered nothing at all on the WebGL2 backend** while the renderer reported
   success. The route exists; the ordering is the open problem.
2. **Create fewer of them.** 123 against the classic renderer's 59 for the same forest. This is the
   only lever that makes a FIRST visit cheaper, and it is Stage 2 / Stage 5 work.

   **MEASURED 2026-09-21, and it is one axis rather than three.** `readPipelineCacheBreakdown` splits
   the cache key (`:32563`) into the shader program, the render-target state and the per-object state:

   ```txt
   Forest     127 pipelines  =  120 shader programs × 10 render-target states × 26 object states
   Ocean       53            =   49                 ×  6                      × 12
   Universe   104            =   95                 ×  7                      × 23
   ```

   **The count is the program count.** The other two axes do not multiply — almost every program
   appears in exactly one combination — so the geometry layouts are not what makes a forest expensive.

   **Grouping those programs by PASS says where they come from, and it is not material variety.**
   Each entry below is one render-target state, written as
   `samples,colourSpace,colourFormat,depthStencilFormat`:

   ```txt
   Forest     36×[4,,rgba16float,depth24plus]   35×[4,srgb-linear,rgba16float,depth24plus]   32×[1,,rgba8unorm,depth24plus]   7   4   2   1 1 1 1
   Ocean      20×[4,,rgba16float,depth24plus]   21×[4,srgb-linear,rgba16float,depth24plus]    4   3   2   1
   Universe   38×[4,,rgba16float,depth24plus]   19×[4,srgb-linear,rgba16float,depth24plus]   21×[1,srgb-linear,rgba8unorm,depth24plus]   7 4 3 1
   ```

   A forest holds ~35 DISTINCT MATERIALS and compiles them about three times over. The classic
   renderer's 59 programs for the same scene is ~35 × 2, which is the same scene minus one pass.

   **And the top two entries are the same pass twice.** Identical sample count, identical colour
   format, identical depth-stencil format — differing only in the colour space of the first colour
   attachment, which is all `getCurrentColorSpace` reads (`:74583-74593`). It costs **35 of the
   forest's 119 programs, 21 of the ocean's 48 and 19 of the universe's 90** — 29%, 44% and 21% — and
   it happens on the ocean too, which mounts no post chain at all.

   That is the largest reducible block, and reducing it changes nothing a visitor can see. What is
   still unidentified is WHICH two targets they are; naming them needs one run that prints
   `renderContext.textures[0]` per context. Everything after that — fewer materials, fewer
   InstancedMeshes — is design work that shows on screen and needs the owner's eye first.
3. **Give the forest and the solar system the ocean's resource registry.** Correct on its own merits,
   and the precondition for 4.
4. ~~**Make the canvas and renderer persistent** — the only lever that makes a RETURN visit to a family
   free, because the pipeline cache lives on the renderer (§6.5).~~ **Built, and measured to buy no
   speed at all.** Forest 11049 → 12288 ms, ocean 6503 → 5939, universe 9039 → 8076. The premise is
   half true and the conclusion does not follow: keeping the renderer keeps the cache OBJECT, not what
   is in it, because every entry is reference-counted against the render objects using it and item 3
   above is what releases them. §6.5's correction has the chain; the round is recorded in
   [../memory/execution-records/webgpu-persistent-host.md](../memory/execution-records/webgpu-persistent-host.md).
   What it DID buy is one `GPUDevice` per session instead of six, which is a failure class rather than
   a duration.
5. Revisit a shared device: **do not.**
6. **NEW, and it is what 4 was reaching for: give a family's materials a lifetime longer than its
   mount**, so the pipelines and the TSL builds behind them are never released. Bounded by how many
   distinct materials a family has rather than by how many times it is visited. Not attempted.

---

## 17. What this research could not establish

- **The exact mechanism of the arrival capture's cost.** §13.3 gives a source-supported inference and
  the single measurement that would settle it. Phase 0.
- **Real-world device-loss frequency.** Nothing in the repo measures it (§11.4).
- **Whether `renderer.info.memory.total` falls when a world's resources are disposed.** The `destroy*`
  call sites are verified to exist; that they are actually reached is not (§12). One test, Phase 0.
- **Whether the Windows counter holds its 103% fidelity for textures with mipmaps.** It was validated
  against 512 MB of plain buffers, on this machine only (§12).
- **Whether Dawn's own pipeline cache contributes anything across a device destruction.** §4.5 measured
  that the warm-switch saving largely does not survive a page reload, which argues it does not — but
  that is an inference from a page-level number, not a direct observation of the driver.
- **`forest-world · node · WebGL2` reporting 2 draw calls and 2 triangles in `sustained-load`.**
  Pre-existing, recorded in the knowledge base, still unexplained, and it makes that row's frame time
  unreadable.

## 18. References

**Installed source — the strongest evidence here.**
`three@0.185.1`: `build/three.webgpu.js` `:59948-60021` (init), `:59991-60002` (per-renderer caches),
`:60065-60248` (`compileAsync`), `:60406-60420` (device loss), `:61714-61748` (`Renderer.dispose`),
`:82326-82597` (pipeline creation), `:83909-84010` (`WebGPUBackend.init`), `:83780` (documented
`parameters.device`), `:85825-85854` (pipeline cache key), `:86588-86621` (`WebGPUBackend.dispose`);
`src/renderers/common/DataMap.js:82-86`; `build/three.module.js:17068-17091`, `:16589`, `:17105-17125`.
`@react-three/fiber@9.7.0`: `events-156d8d12.esm.js:1016`, `:15373`, `:15983`.

**First-party measurement on the target machine.** §4.2–4.5 of this document; the counters already in
`UniverseCanvas.tsx:398-450`; `e2e/first-mount-cost.spec.ts`, `e2e/sustained-load.spec.ts`,
`e2e/world-change-cost.spec.ts`, `e2e/renderer-lifetime.spec.ts`.

**Internal.** [`webgpu-full-migration-feasibility-2026.md`](webgpu-full-migration-feasibility-2026.md)
§6.2, §9, §10, §17, §24, §26; [`../knowledge/frontend/threejs-scene-architecture.md`](../knowledge/frontend/threejs-scene-architecture.md);
[`../plans/frontend/webgpu-graphics-upgrade-roadmap.md`](../plans/frontend/webgpu-graphics-upgrade-roadmap.md).

**External.**

- WebGPU specification: <https://www.w3.org/TR/webgpu/> · "lose the device":
  <https://gpuweb.github.io/gpuweb/#lose-the-device>
- MDN: [`GPUDevice.lost`](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost) (quoted in
  `graphicsDeviceLoss.ts:15-18`) ·
  [`GPUAdapter.requestDevice`](https://developer.mozilla.org/en-US/docs/Web/API/GPUAdapter/requestDevice) ·
  [`measureUserAgentSpecificMemory`](https://developer.mozilla.org/en-US/docs/Web/API/Performance/measureUserAgentSpecificMemory)
- gpuweb issue #4352, adapter reuse: <https://github.com/gpuweb/gpuweb/issues/4352>
- toji.dev, WebGPU device-loss best practices: <https://toji.dev/webgpu-best-practices/device-loss.html>
- Dawn, `device_facilities.md` (TDR, hot-unplug) and `adapter_properties.md`:
  <https://dawn.googlesource.com/dawn/+/refs/heads/main/docs/dawn/features/adapter_properties.md>
- Chromium: [GPU memory tracing](https://chromium.googlesource.com/chromium/src.git/+/HEAD/docs/memory-infra/probe-gpu.md) ·
  [`gpu_switches.cc`](https://chromium.googlesource.com/chromium/src/+/HEAD/gpu/config/gpu_switches.cc)
- Chrome: [WebGPU developer features](https://developer.chrome.com/docs/web-platform/webgpu/developer-features) ·
  [troubleshooting](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips)
- Microsoft, TDR registry keys:
  <https://learn.microsoft.com/en-us/windows-hardware/drivers/display/tdr-registry-keys>
- PlayCanvas [PR #9394](https://github.com/playcanvas/engine/pull/9394),
  [PR #9397](https://github.com/playcanvas/engine/pull/9397) · Babylon.js
  [PR #14655](https://github.com/BabylonJS/Babylon.js/pull/14655),
  [PR #14674](https://github.com/BabylonJS/Babylon.js/pull/14674) ·
  [Unity, never recovers from context loss](https://issuetracker.unity3d.com/issues/webgl-unity-player-never-recovers-from-webgl-context-loss)
