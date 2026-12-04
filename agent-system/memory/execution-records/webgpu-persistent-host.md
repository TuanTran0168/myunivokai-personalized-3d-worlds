# WebGPU persistent graphics host — execution record

> **Document status:** Historical record
> **Last source review:** 2026-11-06

The round that implemented
[webgpu-persistent-device-resource-lifecycle-research.md](../../research/webgpu-persistent-device-resource-lifecycle-research.md)
in its own ranked order, on `fix/fe/webgpu-runtime-stability`.

**Three of its predictions were contradicted by measurement, and the two that
matter are about the same thing: what keeping a renderer alive actually keeps.**
The research's §16 ranked a persistent host as *"the only lever that makes a
RETURN visit to a family free"*. It is not a lever on speed at all. That
sentence is now struck through in §16 with a pointer here, and §6.5 carries the
source chain that explains it.

---

## Contradiction 1 — a persistent host buys no speed

### What was predicted

[§16](../../research/webgpu-persistent-device-resource-lifecycle-research.md#16-go--no-go),
ranked fourth:

> **Make the canvas and renderer persistent** — the only lever that makes a
> RETURN visit to a family free, because the pipeline cache lives on the
> renderer (§6.5). For a visitor who switches worlds repeatedly, which is the
> reported behaviour, this is the largest available win.

### What was measured

`e2e/world-change-cost.spec.ts` on the `webgpu` project, production build, RTX
4060 Laptop. Click to arrival, driving the create page's own sequence — Forest,
Ocean, Universe, Forest, the fourth being a family already visited:

| world change | canvas keyed on the world | persistent host |
| --- | --- | --- |
| Forest | 11049 ms | 12288 ms |
| Ocean | 6503 ms | 5939 ms |
| Universe | 9039 ms | 8076 ms |
| Forest (second visit) | 12213 ms | 12780 ms |

Nothing moved, and the return visit is no cheaper than the first in either
column. **A second measurement in the same run explains why it never could
be**: the baseline column already shows the second forest costing more than the
first, so nothing was carrying over even before the host was made persistent.

### Why the premise is only half true

Keeping the renderer keeps the cache OBJECT. It does not keep its contents,
because every entry is reference-counted against the render objects that use it
and released when the last one goes. All in `three.webgpu.js` 0.185.1:

```txt
material.dispose() / geometry.dispose()
  -> RenderObject.dispose()                 :30570-30583
  -> renderObject.onDispose()               :30784-30792
       pipelines.delete( renderObject )     -> usedTimes--, at 0:
           caches.delete( cacheKey )        :32414-32416, :32575-32579
       nodes.delete( renderObject )         -> usedTimes--, at 0:
           nodeBuilderCache.delete( key )   :55564-55568
```

So the two caches that would make a return visit cheap — the compiled pipeline,
and the TSL → WGSL build behind it, which is JavaScript time rather than driver
time — are both emptied by exactly the per-resource disposal the research ranks
THIRD and calls the precondition for this item. **Item 3 is what makes item 4
worthless**, and the plan ranked them as if they composed.

### What it did buy, which is not a duration

| | before | after |
| --- | --- | --- |
| renderers built per world change | 1 | **0** |
| GPU devices per session | 6 (5 destroyed) | **1** (0 destroyed) |
| WebGPU validation errors | 0 | 0 |
| `scene-parity` forest / universe / ocean-shallow / ocean-surface | 4.12 / 0.24 / 0.31 / 0.02 | unchanged, to the digit |

That is a failure class removed rather than time saved, and §11.2's measurement
is what makes it worth having: a page gets exactly **one** free GPU-process
crash before Chrome answers `requestAdapter()` with null for the origin, and a
host that built six devices to show four worlds was spending that budget on
nothing.

### What it cost, which was not predicted anywhere

**The app stopped healing itself.** A renderer left unable to draw used to be
thrown away at the next click — new canvas, new device, every cache rebuilt. It
is not any more, so the same fault now ends the session with a page that looks
rendered and answers nothing. It was reported from development as:

```txt
Uncaught TypeError: Failed to execute 'setIndexBuffer' on 'GPURenderPassEncoder':
parameter 1 is not of type 'GPUBuffer'.
```

**The cause is open.** Four reproduction attempts against the development server
it was reported from — twelve world changes, a nickname and six form chips, six
Fast Refresh cycles over the forest's own modules, and a resize sweep that could
not run because the server was gone — produced zero uncaught errors, and the
whole `webgpu` project on a production build reports zero validation errors.

What shipped is a floor, not a cure: `graphicsRenderFailure.ts` turns a refused
frame into a host rebuild, budgeted at two before falling back to WebGL2, using
the same mechanism `graphicsDeviceLoss.ts` already uses one layer down.

**It also kept a fault that a fresh renderer had always reset: the scene still
capture froze the canvas for the rest of the session.** Found 2026-11-06 while
diagnosing "extremely laggy when clicking over to forest and ocean".

`SceneStillBridge.captureOneFrame` restored only the OUTPUT render target. The
ocean has no post chain, so its capture draws through `renderer.render()`
directly. `_renderScene` ends with `setRenderTarget( outputRenderTarget )`, where
`outputRenderTarget` is `this._renderTarget || this._outputRenderTarget`
(`Renderer.js:1544`, `:1776` in 0.185.1). That call left `_renderTarget` on the
capture target. Every frame after it resolved there first: drawn and submitted
at full rate, never presented. While the canvas was rebuilt per world, the next
renderer started with `_renderTarget` null and nobody saw it. Since `27e7071`
nothing resets it.

Measured on the real GPU (RTX 4060 Laptop, production build,
`world-change-cost.spec.ts` with the present counter added in the same change):

```txt
                      canvas presents per 1000 ms
                   first world   Forest   Ocean   Universe   Forest
restore removed            169      149       0   (test fails here)
restore in place           168       92     169        167      158
```

An earlier probe on three 0.186.0 showed the same thing from the GPU side: zero
presents and the final pass drawing 167 times a second into
`rgba8unorm 1440x900`, which is the capture target. **The freeze trips on the
first visit to the ocean, and any world after it inherits it.** To the visitor
the click "does nothing": the previous world stays on screen under the new
world's labels. Neither existing assertion in `world-change-cost.spec.ts` (renderers
built, forest residency) moved, which is why the present counter was added.

A side observation from the same run: the forest holds **32 programs keyed
`[1,,rgba8unorm,depth24plus]`**. This was first recorded here as programs
compiled only for the capture target. **That was wrong.** The key is the SHADOW
pass: `ShadowNode.setupRenderTarget` (`ShadowNode.js:396-403`, 0.185.1) builds
its map with `builder.createRenderTarget()`, which defaults to a 1-sample RGBA8
colour attachment, and attaches a `DepthTexture`. The capture's own key is
`[1,srgb-linear,rgba8unorm,depth24plus]` and holds one or two programs, the
output quad. A direct open of the larger `nature-world` fixture (134 drawable
objects, 49 of them skinned) holds 96 shadow programs out of 226.

---

## Contradiction 2 — the asynchronous warm-up was unreachable, not unfinished

### What was predicted

§16's **first**-ranked item: create the pipelines asynchronously, inside the
hold. Phase 13's warm-up already existed and the forest was excluded from it
because giving it one measured 10524 → 22485 ms blocked, which read as a
tuning problem.

The hypothesis was good enough to build: a family that mounts `NodePostEffects`
never draws its scene into the canvas target — `PassNode` renders into one of
its own (`:40955-40980`) — while `compileAsync` compiles against
`this._renderTarget || this._outputRenderTarget` (`:60091`), and the target's
sample count, colour space and formats are all in the pipeline cache key
(`:85825-85854`). "Builds a full set nobody uses, then the frames build the set
again" predicts exactly the doubling that got the forest excluded.

### What was measured

A `RenderTarget` described by precisely what `PassNode.setup()` reads, set as
the render target for the length of the compile. Pipelines held after the
warm-up settled, production build:

```txt
universe · node/WebGL2     21  ->  21
universe · node/WebGPU     24  ->  24
ocean    · node/WebGPU     35  ->  35
```

Not approximately unchanged — identical. Reverted.

### Why

`compileAsync( scene, camera )` walks the **scene graph**. The post chain's
passes are fullscreen quads inside three's `RenderPipeline` and are not in it:
the universe allocates 14 render targets the first time its chain draws in full
and the forest 18, one pass each, each with at least one pipeline of its own.
That is the two thirds the warm-up has never covered and cannot.

Nor is there an asynchronous route to them. `RenderPipeline.renderAsync()` looks
like one and is `await this.renderer.init(); this.render();` (`:87179-87187`),
deprecated since r181, with `render()` synchronous throughout.

The reasoning now sits beside the numbers in `nodePipelineWarmUp.ts`, because
the file's own header points at the same idea and the next reader would have had
it too.

---

## Contradiction 3 — `RenderPipeline.dispose()` frees almost nothing

### What was assumed

Not predicted in the plan — assumed everywhere, including by this repo's own
code, which called `builtPipeline?.dispose?.()` on unmount and stopped there.

### What the source says

`three.webgpu.js:87104-87108`, in full:

```js
dispose() {
  this._quadMesh.material.dispose();
}
```

That is the fullscreen quad the chain composites through. Every render target is
owned by a node, and each has a `dispose` three never calls: `PassNode` the MRT
the scene is drawn into (`:808-812`), `GTAONode` its AO target and material
(`GTAONode.js:475-481`), and `BloomNode` **eleven** — five horizontal mips, five
vertical, the bright-pass target — plus four materials
(`BloomNode.js:470-495`).

### What it measured, once the host outlived the world

`readGraphicsResidency` across Forest, Ocean, Universe, Forest:

| | before disposing the nodes | after |
| --- | --- | --- |
| forest, first visit | 979.9 MB | 970.8 MB |
| forest, second visit | 1087.7 MB (**+11.0%**) | 1004.5 MB (**+3.5%**) |
| textures across the round trip | +37 | **+7** |
| pipelines across the round trip | +55 | +40 |

Invisible while the canvas was rebuilt per world: the device was destroyed with
it and the driver took every target along whether or not anyone had asked.

**A residual remains and is unexplained** — forty pipelines and 33.7 MB a round
trip does not hand back. `world-change-cost` now prints a per-change residency
table, which narrows it: leaving the forest drops 74 pipelines, so the forest
lets go of most of its own.

---

## What this changes about the plan

- §16 item 4 is struck through in place with the measurement and a link here.
- §16 gains item 6, which is what item 4 was reaching for: **give a family's
  materials a lifetime longer than its mount**, so the pipelines are never
  released. Bounded by how many distinct materials a family has rather than by
  how many times it is visited. Not attempted.
- §6.5 gains the reference-counting chain and a table of what a persistent host
  does and does not keep.
- §3.1 is marked superseded — it describes the single canvas key, which no
  longer exists.
- The HDRI/PMREM rule in
  [threejs-scene-architecture.md](../../knowledge/frontend/threejs-scene-architecture.md)
  rested on *"the renderer is now disposed in full when its canvas goes"*, which
  stopped being true. It is rewritten as a bounded cache — three `.hdr` files
  exist — rather than a leak, with the condition that would make it one.

## What is still open

- The corruption behind the refused frame. Four attempts, no reproduction.
- The forest's shadow pass compiles a program per caster (32 on the create
  page fixture, 96 on `nature-world`), on top of the scene pass's own. Whether
  casters can share programs is unmeasured.
- The residual 40 pipelines and 33.7 MB per round trip — **now with a lead.** The breakdown added on
  2026-09-21 shows the second forest holding **161 shader programs against the first forest's 120**,
  for the same world. Ocean holds 49 and universe 95, so roughly 41 of the universe's programs are
  still resident when the forest comes back. The solar system is the family whose resource ownership
  was audited least.
- Whether Dawn's own caches make `createRenderPipeline` cheaper the second time
  the same WGSL reaches the same device. §6.5 says this is the only thing that
  could have made a return visit free by itself, and nothing here measures it.
- `@react-three/postprocessing`'s `<EffectComposer>` builds its composer in a
  `useMemo` and never disposes it — the same shape of leak on the classic path,
  which is not what ships.
