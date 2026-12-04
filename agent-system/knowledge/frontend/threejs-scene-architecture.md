# three.js in Myunivokai — Principles and scene renderer architecture

> **Document status:** Active
> **Last source review:** 2026-07-19

This document explains how three.js works, how this repo uses it, and how to
customize/extend it. The registry pattern below is no longer hypothetical: the
**forest/nature family is the real second renderer** (see
[forest-render-mechanism.md](forest-render-mechanism.md)). City is now the
approved third family, but remains planned source; its contract and delivery
order are in [../vision/city-service-plan.md](../../plans/services/city-service-plan.md).

## 1. three.js fundamentals

Three.js is a 3D rendering library on top of WebGL. Everything revolves around
four concepts:

### Scene graph

A 3D scene is a tree. When a parent node rotates/moves, all children follow.

```txt
Scene
├── Sun (mesh + point light)
├── Group (orbit inclination)      <- rotating this group tilts the whole orbit
│   ├── OrbitPath (faint ring)
│   └── Group (planet anchor)       <- position changes each frame = planet orbits
│       ├── Group (axial tilt)      <- rotation.z = axial tilt
│       │   ├── Planet mesh         <- rotation.y increases = self rotation
│       │   └── Ring mesh
│       └── Html label
└── Points (background stars)
```

This is exactly why the code in `solar-system/` nests multiple `<group>`
elements: each level owns one transform, keeping orbit / axial tilt / spin
independent of each other.

### Mesh = Geometry + Material

- **Geometry**: the shape (vertices, faces). `sphereGeometry`, `ringGeometry`, etc.
- **Material**: how the surface reacts to light.
  - `meshStandardMaterial`: real lighting (planets — the side facing the sun is lit, the far side is dark).
  - `meshBasicMaterial`: self-lit, ignores lights (sun, orbit rings, skybox).
- **Texture**: an image mapped onto the surface via UV coordinates. three.js
  spheres ship with world-map-style UVs, so an equirectangular image (like NASA
  textures) wraps straight into a planet.

### Render loop

three.js redraws about 60 times per second. Each frame, code may mutate
position/rotation before drawing — that IS animation. In React Three Fiber
(R3F), the `useFrame((state, delta) => ...)` hook runs every frame:

```tsx
useFrame(({ clock }) => {
  const orbitAngle = orbitPhase + clock.elapsedTime * orbitSpeed;
  orbitAnchor.position.set(Math.cos(orbitAngle) * orbitRadius, 0, Math.sin(orbitAngle) * orbitRadius);
});
```

Key rule: **never call setState inside useFrame** (it would re-render React at
60fps). Mutate through a `ref`, as above.

### Camera, lights, interaction

- `PerspectiveCamera(fov, aspect, near, far)` — the viewer's eye. The repo reads
  `distance`/`fov` from the BE config.
- Lights: a `pointLight` at the sun shines in all directions (planets get
  day/night sides), plus a weak `ambientLight` so the dark side stays visible.
- Mouse interaction: three.js uses **raycasting** — a ray is shot from the
  camera through the cursor to find the mesh it hits. R3F wraps this as
  `onClick` / `onPointerOver` props on the mesh.

### React Three Fiber (R3F)

R3F turns the scene graph into JSX: `<mesh>`, `<group>`, `<pointLight>` are
tree nodes. React manages the tree; three.js does the drawing. On top of that:

- `useLoader(TextureLoader, url)` — loads textures and suspends, so wrap in `<Suspense>`.
- `@react-three/drei` — ready-made utilities: `OrbitControls` (mouse rotate/zoom),
  `Html` (DOM anchored to a 3D position).
- `@react-three/postprocessing` — post effects; the repo uses `Bloom`
  (bright spots bleed light — the sun blazes).

## 2. The repo's scene renderer architecture

Principle: **one scene = one renderer**, plugged in through a registry. The
universe is just the first renderer; City will be a new renderer, never a
modification of the old one.

```txt
apps/myunivokai-personalization/src/
├── components/UniverseCanvas.tsx          <- shell: Canvas + camera + bloom + hover overlay
└── features/scene-renderers/
    ├── types.ts                           <- SceneRendererProps: the contract every renderer implements
    ├── registry.ts                        <- sceneType-first resolution: resolveSceneTypeRenderer(scene) THEN theme
    ├── planetIdentity.ts                  <- identity key for selectable objects
    ├── shared/                            <- usable by every scene type
    │   ├── CameraRig.tsx                  <- OrbitControls + fly-to-selected-object animation
    │   ├── PlanetPositionTracker.ts       <- Map of key -> Vector3: renderers write, CameraRig reads
    │   ├── StarParticleField.tsx          <- background stars via BufferGeometry + Points
    │   └── PostEffects.tsx                <- Bloom, intensity from config.postFX
    ├── solar-system/                      <- the solar system renderer
    │   ├── SolarSystemRenderer.tsx        <- composes Sun + planets + orbits + skybox
    │   ├── Sun.tsx                        <- sun texture + glow + pointLight (the only light source)
    │   ├── SolarPlanet.tsx                <- surface texture, axial tilt, spin, ring, label
    │   ├── OrbitPath.tsx                  <- faint orbit ring
    │   ├── Skybox.tsx                     <- inside-out sphere with the milky-way texture
    │   └── planetTextureCatalog.ts        <- texture catalog + per-style axial tilt
    ├── forest/                            <- the forest/nature renderer (sceneType "forest")
    │   ├── ForestRenderer.tsx             <- composes terrain + trees + wildlife + weather + landmarks
    │   ├── forestModels.ts                <- GLB catalog + instancing/animation helpers
    │   ├── forestMath.ts                  <- terrain height sampler, path/blend helpers
    │   └── Forest*.tsx                    <- Terrain/Trees/Wildlife/WeatherEffects/GroundDecor/SkyDome/...
    └── fallback/FallbackUniverseRenderer.tsx <- abstract scene when no config exists (landing preview)
```

### Data flow from backend to pixels

```txt
BE returns a scene config (JSON)
  -> lib/api.ts normalizes onto lib/types.ts types
  -> lib/scene.ts: safe readers for palette/planets/background (+ isForestScene)
  -> UniverseCanvas: registry resolves the renderer sceneType-FIRST
       resolveSceneTypeRenderer(scene)  // "forest" -> ForestRenderer
       else resolveSceneRenderer(theme) // universe themes -> SolarSystemRenderer
  -> the renderer reads its config sections and animates in useFrame
```

The backend decides the **data** (how many planets, orbits, speeds — derived
from Personality DNA + seed). The frontend decides the **presentation**
(textures, lighting, effects).

### Determinism

The same seed must always draw the same scene. Every "random" FE value
(star positions, orbit inclinations) comes from `randomFromSeed(seed)` in
`lib/scene.ts` (an xorshift PRNG) — `Math.random()` is forbidden in scene code.

### One material, two shader systems

Since §26 Phase 7 began, a material that customises its shader exists **twice**,
and both ship at once. This is not a transitional inconvenience — it is what
makes the migration checkable.

- `WebGLRenderer` draws GLSL. Custom shading is a `ShaderMaterial`, or a stock
  material patched through `onBeforeCompile` and `shared/shaderChunkPatch.ts`.
- The node renderer (`WebGPURenderer`, on either the WebGPU or the WebGL2
  backend) assembles shaders from a **node graph**. There is no GLSL string to
  patch — `onBeforeCompile` does not exist on a node material — and
  `WebGLRenderer` cannot draw one.

**The node path is all-or-nothing**: one raw GLSL `ShaderMaterial` left in a
scene is a scene that cannot run on the node renderer. So the port proceeds
material by material with both implementations live, `scene-parity.spec.ts`
renders the same scene through both, and the difference is the remaining debt.

The machinery is `shared/nodeMaterials.ts` and `shared/useNodeMaterialModules.ts`:

```txt
UniverseCanvas's async `gl` factory
  -> loadNodeMaterialModules()        caches three/webgpu + three/tsl, once
  -> fiber awaits the factory before mounting ANY child
  -> useNodeMaterialModules()         synchronous from then on, null on the classic path
  -> createSomeMaterial(source, nodeModules)   picks its implementation
```

Three rules, each of which has already cost something:

- **The two implementations read ONE set of constants.** Declared separately
  they drift, the frames differ by an amount too small to notice and too large
  to be right, and nothing throws. `forestFoliageMaterial.ts` is the reference
  shape: constants at the top, a `…Glsl()` builder and a node builder below
  them, and a test asserting the shader string contains no numeric literal the
  module does not declare.
- **`null` node modules is the ordinary answer, not an error.** It is what
  every visitor gets until Phase 9. A material factory that throws or falls
  back loudly on the classic path is wrong.
- **Decide on the RENDERER, not on the graphics API.** `WebGPURenderer` with
  `forceWebGL: true` is still a node renderer — it draws node graphs through a
  WebGL2 backend — and that is the configuration ~20% of users land on after
  the swap. `isNodeRenderer` therefore tests for `renderer.backend`, the same
  question `ParityHarnessBridge.describeBackend` asks.
- **A sized point is a QUAD on the node path, and its per-instance attributes
  must be `InstancedBufferAttribute`s.** WebGPU has no point size at all, so
  `SizedStarPoints` and `NebulaCloudPoints` are a `Points` on the classic path
  and an instanced `Sprite` on the node one — the only port so far where the
  dual path changes the SCENE GRAPH and not just the shader. Build the per-item
  values with `perInstanceAttribute()` from `shared/nodeMaterials.ts`; see the
  trap below for why the obvious spelling does not work.

### `positionLocal` stops being the geometry attribute the moment you set `positionNode`

GLSL's `position` is the vertex attribute and nothing ever overwrites it. TSL's
`positionLocal` looks like the same thing and is not: `NodeMaterial.setupPosition`
does `positionLocal.assign( this.positionNode )` (`NodeMaterial.js:804`), so from
then on it holds the DEFORMED result. The attribute is `positionGeometry`
(`Position.js:33`, literally `attribute('position','vec3')`).

Any port whose vertex shader both moves the vertex and reads `position` for
something else — a normal, a local height, a radius — has to use
`positionGeometry` for the second use. That is most of them: a sprite, a
billboard, a shell and a deformed mesh all do it.

**It fails by shading, not by geometry, which is why a number will not catch
it.** The ocean's bubbles are drawn rim-only — `1 - |dot(normal, viewDir)|` with
the normal taken from the sphere's own outward direction — so feeding that term
the bubble's world position instead makes it near-constant across the sprite and
the bubbles render as **solid white discs instead of rings**. Parity moved by
0.15 of 255, comfortably inside the ocean's recorded headroom, and the suite
stayed green. What caught it was cropping the two frames side by side: every
bubble was in exactly the right place and none of them was the right shape.

The same trap does not apply to `positionView`, which is what GLSL's
`modelViewMatrix * vec4(world,1.0)` produces and is correct to use for near-plane
and depth work — `sizedStarPointsMaterial.ts` and `nebulaCloudPointsMaterial.ts`
both rely on that and both are right.

### `instancedBufferAttribute()` does not make an attribute instanced

Given a raw `Float32Array` or a plain `BufferAttribute` — the two shapes its own
JSDoc lists first — three's `instancedBufferAttribute()` returns a node the GPU
steps **once per vertex**. It does not warn, the shader compiles, and nothing
throws. Three lines have to agree and only one input makes all three agree:

1. `createBufferAttribute`'s general return is
   `new BufferAttributeNode(...).setUsage(usage)` — **`.setInstanced()` is never
   called** (`BufferAttributeNode.js:387`). Only its `mat3`/`mat4` branches call
   it, so the `true` the function's name promises is dropped for every `float`,
   `vec2` and `vec3`.
2. The one surviving route into `node.instanced` is the constructor reading it
   off the value: `this.instanced = value.isInstancedBufferAttribute` (`:146`).
3. A raw array is worse: `setup()` wraps it in a plain `InterleavedBuffer` and
   sets the flag on the ATTRIBUTE (`:355`), but for an interleaved attribute both
   backends read it off the BUFFER — `WebGPUAttributeUtils.js:307` and
   `WebGLBackend.js:2555`. three's own `@TODO: Add a possible:
   InstancedInterleavedBufferAttribute` on the line above is the admission.

So pass a real, non-interleaved `InstancedBufferAttribute`. WebGPU then takes
`WebGPUAttributeUtils.js:312` and emits `stepMode: 'instance'`; the WebGL2
backend takes `WebGLBackend.js:2551` and calls `vertexAttribDivisor`.

**What it looks like when it is wrong is a white screen, nowhere near the
cause.** A per-vertex step makes all N instances re-read elements 0..3 of the
instance buffer as the quad's four corners. Those are star world positions,
hundreds of units across, so every sprite becomes a pair of screen-filling
triangles — and the bloom chain downsamples the whole frame through a mip
pyramid and returns it white. `count = 1` draws one such quad and the frame
survives, which is why bisecting on `count` found the boundary while bisecting
on the shader maths never could: nothing in the shader was wrong.

`nodeMaterials.test.ts` asserts all of this against three's real code, so a
version bump that fixes `createBufferAttribute` fails a unit test in a second
rather than a screenshot in ten minutes.

### A finished port is not a matching frame

Two families now have no hand-written shader left, and both still differ from
the classic renderer:

| family | fully ported | WebGPU vs WebGL | WebGPU vs forceWebGL |
|---|---|---|---|
| forest | yes | 19.49 | 1.24 |
| universe | yes | 12.22 | 0.45 |
| ocean, underwater | no, the god rays remain | 63.35 | 0.15 |
| ocean, above water | **yes, nothing left** | **0.31** | **0.02** |

The universe is the sharper data point because its number **did not move**:
12.19 before its two point shaders were ported, 12.22 after. What was eliminated
by measurement, using `ParityHarnessBridge.readSceneState()`, is that at the
pinned moment all three backends agree on the clock (6.0000), the camera
(identical to four decimals) and the scene graph (50 drawn objects, world
position checksum 26.501) — so the renderers are handed the same arrangement.
What is left is a frame that sits systematically brighter in the shadows and
midtones while the saturated highlights match, which is the signature of the
**post chain**: pmndrs' `EffectComposer` and three's TSL nodes are two
implementations of the same six passes. No shader port closes that, and Phase 10
cannot judge the fallback until it is attributed.

### A refused material is not drawn wrong — it is drawn with default render state

When `NodeBuilder` meets a material it cannot convert it logs
`Material "ShaderMaterial" is not compatible` and substitutes `new NodeMaterial()`
(`NodeBuilder.js:3145`). The substitute carries none of the original's render
state: not `side`, not `depthWrite`, not `blending`, not `transparent`.

The consequence is the opposite of what the message suggests. A refused
`BackSide` dome that the camera sits inside — the ocean's backdrop, its god rays
— becomes `FrontSide`, is back-face culled, and **is not drawn at all**. So the
node path's frame is not a mess of wrongly-shaded surfaces; it is a frame with
holes in it, and the holes are invisible wherever something behind them happens
to be the right colour.

That is why every material port in this migration is accompanied by a test
comparing `side`, `depthWrite`, `transparent` and `fog` between the two paths.
The colour is the easy half.

### The two paths encode at different times, and additive layers are where that shows

This is the open architectural question of the ocean's port, and it is not a
tuning detail.

**The classic path encodes per material.** A `ShaderMaterial` that ends with
`#include <tonemapping_fragment>` and `<colorspace_fragment>` applies ACES and
sRGB itself; one that does not, writes raw linear values straight into an
already-encoded framebuffer.

**The node path encodes once, for the whole frame.** `Renderer.needsFrameBufferTarget`
(`Renderer.js:2446`) is true whenever `toneMapping` is not `NoToneMapping` or the
output colour space differs from the working one; the renderer then draws the
scene into a linear target and runs one output transform over it
(`Renderer.js:1778`). `UniverseCanvas.tsx:618` sets `renderer.toneMapping` to
ACES on the `WebGPURenderer` for this family, so both conditions hold. The ocean
mounts no post chain on either path — `isOceanFamilyScene ? null :` — so this
renderer pass is the only encode there is.

For every ordinary material the two are equivalent: one encode either way.

**For ADDITIVE materials they are not.** The ocean's drifters and its god rays
deliberately write `gl_FragColor` with no includes, because encoding a
near-additive layer inflates it about two and a half times — linear 0.15 encodes
to 0.40. The god ray shader carries the measurement in its own comment: encoded,
the rays clipped the entire visible band of a 14 m reef to pure white, 100% of
measured pixels. On the node path those same layers go through the frame-wide
transform and ARE encoded.

So the two paths do not merely differ in where the encode happens; they
composite additively in different spaces. Classic adds linear values onto
sRGB-encoded ones, which is physically wrong and is what the look was tuned
against. The node path adds in linear and then tone maps, which is correct and
is a different picture.

**There is no per-material opt-out from a frame-wide pass**, so this cannot be
closed by porting harder. It is a decision about which compositing model the
ocean should have, and therefore a look decision.

#### The decision, and the arithmetic that made it rather than taste

Made 2026-09-17. **No compensating scalar exists**, and that is arithmetic
rather than an opinion. Matching the two spaces needs `E(b + r') = E(b) + r`, so
the node-path correction is `r' = r / E'(b)` — the reciprocal derivative of the
encode AT THE BACKDROP. For sRGB, `E'(x) = 0.4396 · x^(-0.5833)`:

    backdrop 0.05 (deep water)     E' = 2.54
    backdrop 0.10 (midwater)       E' = 1.68
    backdrop 0.20 (lit shallows)   E' = 1.12

One shaft crosses all three in the same frame. A single constant fits one row
and is wrong by more than a factor of two at the others, and a constant chosen
to make one measurement agree is an invented lever dressed as physics.

So the god rays were ported FAITHFULLY, and the difference is stated instead:
on the node path the rays read brighter where the water is darkest, and their
tops read softer because ACES rolls off a sum the classic path let clip. The
node path's model is also the physically correct one — light adds in linear, and
adding a linear quantity to an sRGB-encoded one is an error rather than a
convention. The shipped shader carries the receipt in its own comment history:
the strength was halved to 1.05 and put back to 2.2, and a hard 0.62 ceiling was
added and then removed once the renderer's ACES was back to do the roll-off
"properly". Both are the tuning of an additive layer against the encode it lands
in. The lever, if the classic look is wanted back, is
`GOD_RAY_STRENGTH_MULTIPLE` — one number, and it moves both paths.

#### And it is now 9.6 of 255, measured rather than argued

Porting the god rays took `ocean-shallow` from **63.35 to 9.90** against the
classic renderer — five sixths of the gap, on one material that was being
refused and drawn nowhere. What is left isolates the compositing difference,
because two ocean fixtures differ in exactly one structural way:

| fixture | additive layers | post chain | GLSL left | node vs classic |
| --- | --- | --- | --- | --- |
| ocean, above water | none | no | none | **0.31** |
| ocean, underwater | five | no | none | **9.90** |

The five are the god rays, three marine-snow layers plus the bioluminescent
fourth, the jellyfish and the bubbles. **So 9.6 of 255 is what the
additive-compositing-space difference costs on a scene built out of it.** Not
proven: these are two different scenes rather than one scene with its additive
layers switched off, and this does not apportion the 9.90 between the layers.

### The node renderer cannot preserve its drawing buffer, so the still is RENDERED

Measured 2026-09-17 (§26 Phase 9) and re-measured 2026-09-18 with colour counted
separately from alpha, sampling the canvas the way the production sites sample
it, same fixture, three renderers:

| renderer | carrying alpha | carrying colour | `toDataURL` length |
| --- | --- | --- | --- |
| `WebGLRenderer` | **256/256** | **256/256** | 1.6-3.4 MB |
| `WebGPURenderer` / WebGPU | **0/256** | **0/256** | 38 KB |
| `WebGPURenderer` / WebGL2 | **0/256** | **0/256** | 38 KB |

**BOTH NODE BACKENDS FAIL, WHICH IS WHAT RULES OUT WEBGPU PRESENT-TIME
SEMANTICS.** The WebGL2 backend is the same graphics API as the working row.
What differs is one option that does not exist: `preserveDrawingBuffer` appears
twice in `three.module.js` (`:16074` reads it from the parameters, `:16372`
hands it to `getContext`) and **zero times in `three.webgpu.js`**.
`WebGPURendererParameters` does not declare it, so passing it is a typecheck
error rather than a silent no-op — the one piece of luck here. And counting
colour separately settles WHICH defect it is: the buffer is **cleared**, not
transparent, so there was never a one-parameter fix to find.

**Stage 0 of the graphics upgrade roadmap, built 2026-09-19, stops reading the
canvas.** `SceneStillBridge.tsx` mounts inside the canvas on the node path and
registers a source; `captureSceneStill` asks that source before it touches a
canvas. **On the classic path nothing registers and the canvas scrape is
unchanged** — the one path every visitor is on was not put at risk to fix the
one nobody is on yet.

#### `setOutputRenderTarget`, not `setRenderTarget`

The obvious shape is wrong and wrong quietly. `Renderer.isOutputTarget` is
`this._renderTarget === this._outputRenderTarget || this._renderTarget === null`
(`three.webgpu.js:61704`), and both `currentToneMapping` and
`currentColorSpace` collapse to `NoToneMapping` and the working colour space
whenever it is false (`:61681`, `:61693`). So a scene rendered through
`setRenderTarget` comes back **linear and un-tone-mapped** — a dark, flat,
entirely plausible picture.

`setOutputRenderTarget( target )` leaves `_renderTarget` null, so three treats
the target exactly as it treats the canvas: `_getFrameBufferTarget()` builds the
half-float intermediate (`:60625`), the scene renders into it, and
`_renderOutput()` writes the tone-mapped, converted result into the target
(`:60957`). The capture target itself is `LinearSRGBColorSpace` for the
matching reason: `_renderOutput` encodes in the shader, and a target carrying
`SRGBColorSpace` would be created as `rgba8unorm-srgb` (`:77805`) and encode
a second time in hardware.

#### The two node backends disagree about what a readback IS

| | row order | row padding |
| --- | --- | --- |
| WebGPU, `copyTextureToBuffer` | top-down | **padded to 256 bytes** (`:77012-77015`) |
| WebGL2, `gl.readPixels` | **bottom-up** | none, rows are tight (`:70159`) |

Read the WebGPU buffer as if it were tight and the picture shears progressively
down its own height; forget the WebGL flip and it is upside down. Both mistakes
survive every non-blank check there is. `sceneStillCapture.ts` carries both
corrections and `sceneStillCapture.test.ts` tests them as arithmetic, including
the width at which a missing de-pad would pass unnoticed.

#### The capture is asynchronous, because there is no synchronous readback

`Renderer.readRenderTargetPixelsAsync` (`:62244`) is the whole of it — there
is no synchronous twin anywhere in the file. `captureSceneStill` is therefore a
promise, and the three call sites whose synchrony was load-bearing each hold
their ordering across the `await`: the create page sets `worldFamily` before it
and `renderedWorldFamily` after it, the world transition extends its HOLD until
the readback lands rather than moving the capture, and the gallery reveal waits
before it has drawn anything and carries a cancellation flag.

`lib/exportImage.ts`'s blank-canvas guard is gone with it. It was correct while
the node path could not produce a picture and became a dead download button the
moment it could.

#### AN EXTRA FRAME IS NOT FREE IN THIS APP, and that is the surprise

The capture renders one more frame, and comparing it against the frame BEFORE it
read 16 to 21 of 255 on the universe and the forest. Stale canvas, drifting
scene, post chain and readback were each ruled out by measurement. What answered
it was asking the canvas to repaint itself at the clock it is already at: a zero
delta gives every `useFrame` nothing to integrate, so the scene cannot move —
and **the repainted canvas still differs from the frame before it by 16 to 36 of
255, on the classic renderer as much as on the node ones.**

Something in this app advances per FRAME rather than per DELTA. It has not been
tracked down, and it matters to anything that assumes two renders of one pinned
moment are the same picture. Compared like with like — capture against repaint —
the still lands between **0.01 and 0.11 of 255** on all twelve legs, which is
what `e2e/scene-still-capture.spec.ts` asserts, with each leg's own one-frame
cost as its budget.

### Which renderer a visitor gets, and the one direction the WebGPU probe is trusted

Since 2026-09-19 the node renderer is what EVERY visitor gets. `rendererSelection.ts`
decides, as a pure function, in this order — and on the shipped default only the
first three can change the answer, because the fourth is reached on the
`where-webgpu-is-real` setting alone:

1. **the parity harness**, which only exists in a build that sets
   `NEXT_PUBLIC_PARITY_HARNESS` and is the only caller allowed to name a renderer
2. **the kill switch** — `NEXT_PUBLIC_NODE_RENDERER` set to `0`, `off`, `false`,
   `no` or `disabled` — which outranks device loss, because a deploy switching the
   node path off to stop an incident must not have it handed back by a lost
   `GPUDevice` whose recovery IS the node path
3. **a lost `GPUDevice`**, one-way for the page's lifetime, recovering onto the
   CLASSIC renderer — **reversed on 2026-09-19 from `WebGPURenderer` with
   `forceWebGL`**, because the third of §18.3(b)'s three reasons was "the WebGL2
   backend ships anyway to ~20% of visitors" and the rollout ended that. With
   nobody on that backend, recovering onto it would answer a dead GPU with a
   13593 ms forest first mount where the classic renderer's is 3596 ms. The
   remount key therefore carries a `-recovered` suffix, because the classic
   renderer's own suffix is empty and React would otherwise keep the dead
   canvas
4. **`navigator.gpu`**, on the `where-webgpu-is-real` setting only — `hardware`
   builds the node renderer, and `none`, `absent` or `software` build the
   classic one. **The shipped default never reaches this step**: it builds the
   node renderer for everybody, so a browser without WebGPU gets
   `WebGPURenderer` on its WebGL2 backend, with the 13.6 s forest first mount
   that entails

**The probe is a veto and never a promise, and that is what makes it compatible
with §17's rejection of runtime renderer selection.** §17 is right that a
pre-flight cannot guarantee WebGPU will work: `requestDevice()` can reject after
`requestAdapter()` succeeded, and Phase 0 measured that machine. Nothing here
relies on it. An answered `hardware` still hands the fallback decision to three,
exactly as before. What the probe buys is the other answer — no adapter means the
WebGL2 backend for certain, and that backend is the 13.6 s forest in the table
below.

`software` is refused for a separate reason: Chrome falls back to SwiftShader for
WebGPU on configurations where WebGL is still hardware-accelerated, so shipping
the node path there moves a visitor from the GPU onto the CPU.

**The canvas does not mount until the answer arrives.** A renderer is built by
R3F's `gl` factory, once per `<Canvas>`, and cannot be changed afterwards — so
mounting early and correcting later means a remount, which is this app's most
expensive operation. The wait is one `requestAdapter()` (1–15 ms in Phase 0's
numbers), bounded by `WEBGPU_ADAPTER_PROBE_TIMEOUT_MILLISECONDS` at 1.5 s so a
wedged driver cannot hold the canvas forever, and invisible because the canvas is
already held at `opacity-0` until the scene signals ready. The answer is memoised
at module scope, so the app's many canvas remounts — one per world, per variant,
per interest chip — ask the driver once.

`e2e/default-renderer-rollout.spec.ts` is the only spec that pins no renderer, and
therefore the only one that measures this: SwiftShader draws `webgl2`, the real
driver draws `webgpu`, and neither draws `webgl`. **The first of those had never
been checked before this** — the parity harness's forced-WebGL2 leg runs only on
the real-driver project, so nothing had ever put the node renderer on a stack
with no WebGPU at all and asked whether it reaches a frame.

**A CANVAS READ BACK WITH `drawImage` IS EMPTY ON THIS RENDERER, AND THAT NOW
REACHES THE TEST SUITE.** `preserveDrawingBuffer` does not exist on
`WebGPURenderer`, so `context.drawImage(canvas, …)` returns a CLEARED image
rather than throwing — `ocean-look-down` computed statistics over one and
reported "the frame has lost its colour to a pale layer" with a mean saturation
of exactly 0 on five fixtures at once. Anything in `e2e/` that needs pixels must
take a screenshot, which goes through the compositor, or go through the Stage 0
capture bridge. The app's own still capture was already moved off the canvas by
Stage 0; the suite had not been.

**AND `toBeVisible` PASSES ON AN `opacity: 0` CANVAS**, which every screenshot
spec was relying on a fast renderer to hide. See `e2e/sceneReveal.ts`, which
also records why `scene-baseline` deliberately does NOT use the wait.

### The two backends of one renderer disagree about the first mount, in opposite directions

Measured 2026-09-17 (§26 Phase 11). Main-thread time BLOCKED during a first
mount — the unit `UniverseCanvas.tsx:398-450` measures and the one a visitor
feels:

| fixture | `WebGLRenderer` | node · WebGL2 | node · WebGPU |
| --- | --- | --- | --- |
| universe | 2410 ms | 2547 ms | **1046 ms** |
| forest | 3596 ms | **14660 ms** | **890 ms** |
| ocean, underwater | 1069 ms | **4947 ms** | **734 ms** |
| ocean, above water | 203 ms | 257 ms | **144 ms** |

**Re-measured 2026-09-19 on the same instrument, after the rollout and after the
GTAO backend gate.** The shape is unchanged and the fallback's forest is a third
smaller:

| fixture | `WebGLRenderer` | node · WebGL2 | node · WebGPU |
| --- | --- | --- | --- |
| universe | 2122 ms | 2556 ms | **981 ms** |
| forest | 3532 ms | **10524 ms**, was 15916 before the gate | **851 ms** |
| ocean, underwater | 1086 ms | **4781 ms** | **679 ms** |
| ocean, above water | 207 ms | 288 ms | **147 ms** |

**GTAO is free on WebGPU and costs 5612 ms on WebGL2**, measured by disabling
the pass and re-enabling it with nothing else changed. The WebGL2 backend
creates pipelines synchronously, so a large shader is a stall there and is not
one on the backend designed for asynchronous creation. `NodePostEffects` skips
it when `backend.isWebGPUBackend` is not true; the forest's fallback loses its
ambient occlusion, which `scene-parity` records as a deliberate 4.12 of 255.

The WebGPU backend blocks LESS than the classic renderer on every fixture, and
the forest — this app's worst first mount — drops from 3.6 s in three long tasks
to 0.9 s in one. That is the freeze this repo has spent sprints on, measurably
smaller, and it is the migration's only performance argument holding up in the
app rather than in a probe.

**The same change makes the WebGL2 backend four times worse on the heavy
scenes**, while leaving the light ones alone. The cost is not "the node path" —
it is the node path's pipeline creation running synchronously on a backend with
no async pipeline API to use.

**Roughly a fifth of visitors have no WebGPU, and since 2026-09-19 they get the
CLASSIC renderer rather than this backend** (see the selection section above).
That contains the cost without reducing it: the numbers in this table are
unchanged, and anything that later routes ordinary traffic onto the WebGL2
backend — `every-visitor`, or a change of policy — gets them back in full.

**Corrected 2026-09-17 by §26 Phase 13: the WebGL2 backend DOES have an
asynchronous pipeline API, and the app was not asking for it.** The section below
replaces the explanation in this paragraph; the numbers in the table above stand
as what was measured before the warm-up existed.

Wall-clock time for the same sixty frames is higher on the node path everywhere
(the forest: 3488 ms classic, 7677 ms on WebGPU), because the pipelines are
still being built inside those frames. Both are true and they measure different
things. Neither is a steady-state frame rate: the harness draws with
`frameloop="never"` precisely so that it never measures one, and every page is a
cold shader cache.

### The asynchronous pipeline path was asked for again, and the second ask worked on three families of four

§26 Phase 13, built 2026-09-17, **reverted 2026-09-18**, and **rebuilt 2026-09-20** for every family but the forest. The correction above still stands — the
sentence "a backend with no async pipeline API to use" was wrong. three's WebGL backend holds
`KHR_parallel_shader_compile` (`three.webgpu.js:71353`) and both backends branch on one array:

| backend | what `render()` gets | what `compileAsync()` gets |
| --- | --- | --- |
| WebGPU | `device.createRenderPipeline` | `createRenderPipelineAsync` |
| WebGL2 | link status read inline | `COMPLETION_STATUS_KHR` polled from rAF |

`Renderer._compilationPromises` is that array and it is non-null only inside `compileAsync`.

**AND THE APP DOES NOT CALL IT, BECAUSE CALLING IT FAILS THE PARITY RATCHET.** Two versions were
tried. Compiling through `PassNode.compileAsync` — which is what the render-context caching says is
correct — runs before `PassNode.setup()` has given the pass's target its half-float type, and the
WebGL2 backend reuses those pipelines: **the forest rendered nothing at all on that backend** while
the renderer reported success. Compiling through `renderer.compileAsync( scene, camera )` instead
draws correctly and still moves pixels: the universe's two node backends went from 0.45 to 0.88 of
255 on a worst block of 52 against a tolerance of 40. Removing the warm-up restores every recorded
number exactly.

The likely mechanism is that `compileAsync` advances the node frame — `nodeFrame.renderId ++` and
`nodeFrame.update()` — and the node post chain's film grain is a function of `time`. That explains
the direction and not the magnitude, so the debts were not re-recorded against it.

**THE PIXEL DELTA WAS EXPLAINED ON 2026-09-20, AND THE WARM-UP IS BACK FOR THREE FAMILIES.**

The named mechanism was right and is now proven. `Renderer.compileAsync` preserves its render tree
with care — `renderId`, the render context, the object function, the compilation promises, all
restored (`three.webgpu.js:60206-60213`) — and does not preserve the clock. Between saving and
restoring it calls `nodeFrame.update()`, which is `frameId++`, `deltaTime` from `performance.now()`,
`lastTime = now`, `time += deltaTime`. The node chain's film grain is
`screenUV.mul( float( 1 ).add( time ) )`, so a warm-up re-rolls every grain sample.

`compileWithoutAdvancingTheNodeClock` puts `frameId`, `renderId`, `time` and `deltaTime` back, and
sets `lastTime` to NOW rather than to its old value — restoring the old one would charge the whole
warm-up to the first real frame's delta, which is the same displacement arriving one frame later.

| comparison | no warm-up | warm-up, clock advancing | warm-up, clock restored |
| --- | --- | --- | --- |
| universe · WebGPU against forceWebGL | 0.25 | **0.88** | **0.24** |
| ocean-shallow · WebGPU against forceWebGL | 0.31 | — | 0.31 |
| ocean-surface · WebGPU against forceWebGL | 0.02 | — | 0.02 |
| **forest · WebGPU against forceWebGL** | **4.12** | — | **4.98** |

**THE FOREST IS EXCLUDED, AND ON 2026-09-20 THE REASON CHANGED FROM PIXELS TO COST.**

The reason first recorded here was a second, unexplained effect: with the warm-up the forest's two
node backends read 4.98 of 255 against a tolerance of 4.532. **Part of that was the instrument.**
`scene-parity` drove its sixty pinned frames without waiting for the warm-up to settle, while
`nodePipelineWarmUp.ts`'s own header says the canvas holds its frames "rather than racing it" — a
rule the harness, which owns the frames under `frameloop="never"`, was never made to follow. On the
WebGPU backend, where pipeline creation is the asynchronous thing the warm-up exists to use, whether
a given object's pipeline exists when it is first drawn then depends on timing. With the wait added
(`readPipelineWarmUp`, the same one `first-mount-cost` already used) the forest reads 4.60 rather
than 4.98.

**But what settles it is not about pixels at all.** Giving the forest a warm-up and measuring the
first mount again:

| forest, with the warm-up | |
| --- | --- |
| node · WebGL2, blocked | 10524 ms -> **22485 ms**, warm-up TIMED OUT at 10008 ms |
| node · WebGPU, to first frame | ~900 ms -> **7089 ms** |

A warm-up that does not finish inside its own ceiling is not work skipped: the frames then build
every pipeline again, the old way, and the tab pays for both. Twice the freeze, on the family that
already had the worst one. So the forest keeps the synchronous path
(`warmsUpNodePipelines` in `UniverseCanvas`) and its price is now known rather than guessed — the
answer for that family is fewer pipelines, not earlier ones. See "The forest's first frame is cheap
and its next sixty are not" below.

What the other three are worth, blocked main-thread time, measured 2026-09-20:

| fixture | renderer | without | with | change |
| --- | --- | --- | --- | --- |
| universe | node · WebGL2 | 2731 ms | **1661 ms** | −39% |
| universe | node · WebGPU | 982 ms | **657 ms** | −33% |
| ocean, underwater | node · WebGL2 | 4866 ms | **2740 ms** | −44% |
| ocean, underwater | node · WebGPU | 850 ms | **665 ms** | −22% |
| ocean, above water | node · WebGL2 | 302 ms | 216 ms | −28% |
| classic `WebGLRenderer` | every fixture | — | — | unchanged, no warm-up mounted |

**It is not free in wall clock, and the trade is deliberate.** The warm-up itself takes 1.9 to 2.5
seconds, and the canvas holds its frames until it settles — the universe's fallback goes from 832 ms
to 1578 ms before its first registration. The scene arrives later and the main thread is free while
it does, instead of arriving sooner and freezing the tab. For a page whose whole complaint was
"loads extremely laggy and freezes", that is the right way round.

**The route through `PassNode.compileAsync` is gone rather than fixed.** It ran before
`PassNode.setup()` had given the pass's target its half-float type, the WebGL2 backend reused those
pipelines, and the forest drew nothing at all. One route, for every family that gets a warm-up,
through `renderer.compileAsync( scene, camera )`.

### The node path's equivalent of a chunk patch is a subclass, not a node assignment

This is the finding of §26 Phase 7 and it cost a wrong port before it was
understood.

Nine materials in this app INJECT into a shader three otherwise assembles
itself. The kelp bends `transformed` and keeps three's lighting; the seabed
multiplies `diffuseColor` and keeps three's texture; the caustics add to
`gl_FragColor` and keep three's fog. None of them replaces anything, and on the
classic path `onBeforeCompile` plus a `#include` marker is exactly an injection.

**`positionNode` and `outputNode` are not the node-path spellings of those
markers.** Both REPLACE the value three computed, and what they replace is
load-bearing:

- `NodeMaterial.setupPosition` applies instancing at `NodeMaterial.js:796` and
  reads `positionNode` at `:802` — **after** it — then does
  `positionLocal.assign(...)`, which discards the instance matrix outright. A
  kelp bed ported that way does not sway wrongly. Every blade collapses onto the
  world origin, because each instance's position WAS that matrix.
- `outputNode` is read at `:545`, after `setupOutput` has already folded fog
  into the result, so a multiply expressed there scales the fog as well as the
  surface. The classic patches all sit at `<tonemapping_fragment>`, which three's
  fragment shaders place BEFORE `<fog_fragment>` (`meshphysical.glsl.js`, last
  six lines).

The mechanism that does inject is the one three documents on `setupOutput`
itself (`NodeMaterial.js:1160-1178`): **subclass the node material, override the
setup step, modify the ambient property node, and hand control back to
`super`.** That puts the change exactly where the chunk marker puts it and keeps
everything three does around it. `shared/nodeMaterialChunkPatch.ts` is that
subclass, with the three injection points named:

    <begin_vertex>          ->  localPositionOffset     (setupPosition)
    <map_fragment>          ->  diffuseColorMultiplier  (setupDiffuseColor)
    <tonemapping_fragment>  ->  litColorAdjustment      (setupOutput)

**Two things get shorter rather than longer on the node path.**
`positionWorld` and `normalWorld` are always available in the fragment stage and
are already instanced — `Instance.js:213` and `:237` assign through
`positionLocal` and `normalLocal`. The caustics patch's entire vertex stage, two
varyings and an `#ifdef USE_INSTANCING` branch exist only because three's
`<worldpos_vertex>` hides its `worldPosition` behind
`#if defined(USE_ENVMAP) || ...` and may not emit it at all. None of that is
needed here.

### A dropped patch is worse than a refused material, because nothing reports it

A refused `ShaderMaterial` prints `Material "ShaderMaterial" is not compatible`
and drops the draw. **`onBeforeCompile` does not exist on a node material**:
assigning it is legal JavaScript, the property sits on the object, three never
reads it, and the effect is simply gone. No refusal, no console line, no thrown
error — the kelp stops swaying, the seabed stops being rock, the sand stops
having caustics on it, and the frame still looks like a frame.

So every patch site in this app goes through `applyClassicShaderPatch`, which
refuses to attach to a node material and says which patch was dropped, and
`shaderChunkPatchSites.test.ts` scans the source the bundler builds so the next
patch cannot be written without a node arm.

**The same shape bites the uniforms.** Three of the caustics' four values are
written AFTER the material exists — `tintSeabed` supplies strength, colour and
depth once the world's water and lighting are known, and the frame loop writes
the clock. A node uniform initialised from the same number at build time holds
the placeholder forever, and for strength the placeholder is ZERO: a seabed with
no caustics, on the node path only, indistinguishable from a seabed in water too
deep for them. Every ported uniform set that has a late write therefore hands
back a `synchronise()` the frame loop must call, in the same shape and for the
same reason `waveUniformNodes` hands back `setElapsedSeconds`.

### A fully ported scene measures 0.31 between the two paths, and that attributes the rest

The ocean seen from ABOVE the water is the first scene in this app with no
hand-written GLSL left anywhere in it — the surface material is the last one it
mounts, and the god rays are `visible = !above`. Measured 2026-09-17:

| family | GLSL left | post chain | node against classic |
| --- | --- | --- | --- |
| universe | none | yes | 12.22 |
| forest | none | yes | 19.49 |
| **ocean, above water** | **none** | **no** | **0.31** |

The ocean mounts no post chain on either path — `isOceanFamilyScene ? null :` —
so this is the run with post disabled that §30.2 of the feasibility report said
it could not do, arrived at by finding a scene that already had none rather than
by adding a lever to the harness.

**It does not identify which pass, and `ocean-surface` is a different scene
rather than the universe with its chain switched off**, so the post chain is the
most obvious remaining difference and not the only possible one. What it does
settle is the question underneath: a fully ported scene reaches a third of a
unit of 255 between backends, so whatever the other two families' residuals are
made of, it is not the node path being unable to reproduce a frame.

### Four point layers were invisible on the node renderer, and no fixture could see them

§26 Phases 6-8 ported every point layer that had hand-written GLSL — the stars,
the nebula clouds, the ocean motes, the ocean drifters — and each became a
`Sprite`, because **WebGPU has no point size at all**. Four layers that used
three's stock `PointsMaterial` were left behind: the fireflies, the forest's
snow dust, the snowfall, and the whole zodiac.

They fail twice over, and fixing only the first would have left them broken:

1. **A point is one pixel.** There is no `gl_PointSize` equivalent, so
   `PointsMaterial.size` reaches nothing.
2. **The map is sampled at (0,0) on every fragment.** `PointsNodeMaterial`
   resolves a map through `uv()`, and a `Points` built from positions alone has
   no `uv`. `AttributeNode.generate` does not fail on that — it warns once and
   returns `builder.generateConst( nodeType )`, a zero vector
   (`three.webgpu.js:12123`). The corner of `softCircleTexture` is its radial
   gradient's outermost stop, `rgba(255,255,255,0)`, so the sampled alpha is
   zero everywhere. The three transparent layers multiply to nothing; the
   constellation layer carries `alphaTest` and is discarded outright.

**Nothing in this repository could have caught it, and that is the part worth
keeping.** The committed fixtures set `fireflyCount`, `snowDustCount` and
`snowflakeCountDesktop` to **zero**, so three of the four layers appear in no
screenshot this suite takes; the fourth, the zodiac, is always mounted and is
small and dim against a lit scene. The only trace was twelve
`THREE.AttributeNode: Vertex attribute "uv" not found on geometry.` lines per
page load, in a console nothing was reading. `gl-driver-errors.spec.ts` now
asserts that channel is silent, which is the guard that generalises: any future
layer that samples an attribute it does not have fails a test rather than a
frame.

Measured on the universe fixture, node renderer, before against after the port:
**3.87% of pixels differ at a mean of 0.17 of 255** — many faint dots arriving,
which is what a zodiac is. The forest fixture, whose particle counts are zero,
moved 0.01%, which is the control.

`SoftCirclePoints` carries both implementations, the same split
`SizedStarPoints` and `NebulaCloudPoints` already use.

### drei bakes the space environment with the wrong build's cube target

`<Environment frames={1}>` builds its cube with
`new WebGLCubeRenderTarget(resolution)` from the CLASSIC three build
(`core/Environment.js:110`). The node renderer has its own class for that,
`CubeRenderTarget`, and handing it the other one fails every face:

```txt
GL_INVALID_OPERATION: glFramebufferTexture2D: Invalid or unsupported texture target.
```

Six of them, one per cube face, on every universe world, on the WebGL2 backend.
`gl-driver-errors.spec.ts` had been reporting them since `every-visitor` put
that backend in front of visitors — a third pre-existing failure nobody had
attributed. Removing `<SpaceEnvironment />` took the count from 6 to 0, which is
what identified it.

A failed bake does not throw and does not stop the frame. It leaves the
environment map empty, so the solar system loses the specular response the
component exists to provide, silently, for those visitors. `SpaceEnvironment`
now builds the portal itself and picks the cube target class from the renderer;
everything else — the virtual scene, the Lightformers, the `CubeCamera`, the
single bake — is what drei was doing, and `CubeCamera` needs no branch because
both builds re-export the same class from `three.core.js`.

### Nothing disposed the node renderer, and fiber's teardown cannot

`unmountComponentAtNode` is the whole of what React Three Fiber does when a
`<Canvas>` goes away, and the whole of what it does to the renderer is three
optional calls (`@react-three/fiber@9.7.0`):

```js
state.gl?.renderLists?.dispose?.()
state.gl?.forceContextLoss?.()
if (state.gl?.xr) state.xr.disconnect()
```

**`WebGPURenderer` has none of those three properties**, so all three are no-ops
and `renderer.dispose()` — the only thing that reaches `device.destroy()` — was
never called by anybody. On the classic renderer the same code works, because
`forceContextLoss()` exists there, which is why this was invisible until
`every-visitor`.

This app remounts its canvas per world AND per form edit, so the count climbs
with use. Measured against a production build by wrapping
`GPUAdapter.requestDevice()` and `GPUDevice.destroy()` and driving the reported
sequence — open the create form, switch to forest, edit two fields, switch to
ocean, back to universe, edit again:

| | devices requested | devices destroyed |
| --- | --- | --- |
| before | 11 | **0** |
| after | 9 | **8** |

Eight of nine, and the ninth is the renderer on screen. `NodeRendererRelease`
is what calls it; it schedules the disposal and then asks whether the document
still holds the canvas, because a React remount runs the same cleanup and must
not take the device the next mount is about to use.

**A guard that had never decided anything became live with it.**
`isUnexpectedDeviceLoss` exists so an ordinary teardown does not read as a
driver failure — and until disposal existed, no `GPUDevice.lost` promise had
ever resolved, so it had never run. It now runs on every world change.

### Two renderers were being built on one canvas, and only one of them was sized

Fiber's `<Canvas>` calls `root.configure({...})` from a layout effect with **no
dependency array**, so it runs after every render. `configure()` is `async` and
decides whether to build a renderer with `if (!state.gl)`, reading a state
snapshot captured BEFORE its `await`. Any re-render while the renderer is still
being built therefore races a second `configure()` past that check.

The window here is not small: a dynamic import of a second copy of three, an
adapter request and `init()`. **A production build loses this race on an
ordinary re-render** — it was found through StrictMode's double-mount, which
makes it certain, but it is not a development-only fault.

Both renderers then call `context.configure()` on the same canvas, and only the
one whose `state.setSize` moved fiber's store is ever given a size. The other
keeps the `CanvasTarget` defaults of 300x150 it read off a fresh `<canvas>`, and
every frame it submits is rejected whole:

```txt
GPUValidationError: The depth stencil attachment [TextureView of Texture
"depthBuffer"] size (width: 300, height: 150) does not match the size of the
other attachments' base plane (width: 3200, height: 1662).
```

**1124 of them in one six-step pass over the create form** — 554 depth
mismatches, 562 invalid command buffers following from those, 9 mismatched
resolve targets. None of it throws, so every screenshot in the visual suite
still passed. Memoising the build per canvas ELEMENT is the fix, and the element
is the right key because it is what the two configures share and what a real
remount changes.

### A world change built two renderers, and the second one told the transition the first was ready

The create page defers the FAMILY the canvas draws (`renderedWorldFamily`)
behind the one the form shows, so the destination is not mounted into the
departure animation — `worldChangeStages.ts` explains at length why nothing may
run on the main thread while a scene mounts. That deferral was half the job.

Picking a family also RESETS THE WORLD STYLE, the style is part of
`previewSeedFromInputs`, the seed is part of the `<Canvas>` key, and the preview
payload is debounced by 300 ms. So a third of a second after the click — in the
middle of the departure — the debounce landed with a payload the deferred family
did not cover, the key changed, and React tore down and rebuilt **the world
being carried off the screen**.

A phase trace of one forest switch, production build, real GPU, canvases in the
document against milliseconds after the click:

```txt
canvases=0@447  canvases=1@513     the style's debounce
canvases=0@810  canvases=1@871     the real commit, at onDeparted
```

Both, on every family, in every build. **This is not StrictMode** — it was
confirmed against a production build precisely because it looks like it.

**The discarded mount was worse than waste.** `onSceneReady` fires once per
canvas and the page holds ONE boolean for it, so the rebuild of the OUTGOING
world reported the DESTINATION ready. `WorldTransition` documents that exact
state: *"if it starts true the hold ends after its floor and the arrival unfolds
a world that has not drawn itself."* Which is the reported symptom word for
word — the animation plays and then the scene freezes, because the destination
is mounting AFTER the arrival instead of under the loader that exists to cover
it.

The fix holds the canvas's payload for exactly as long as its family is already
held (`useValueHeldWhile`, keyed on `worldFamily !== renderedWorldFamily` so
there is no second flag to leave switched on), and clears readiness whenever the
preview scene changes so that the next stray remount is harmless rather than the
next bug. Measured either side, production, real GPU:

| change to | click to animation finished | main thread blocked |
| --- | --- | --- |
| forest, cold | 8288 ms -> **6174 ms** | 1215 -> 1055 ms |
| forest, already visited | 8212 ms -> **5074 ms** | 1053 -> 744 ms |
| universe | 4396 -> 5057 ms | **841 -> 145 ms** |
| ocean | 2422 -> 2453 ms | **251 -> 141 ms** |

`world-change-cost.spec.ts` asserts the COUNT rather than any of those
durations: one world change, one canvas given a renderer. The numbers move with
the machine and the count does not.

### The forest's first frame is cheap and its next sixty are not, and that is where the freeze lives

Measured on the real GPU, production, `first-mount-cost.spec.ts`:

| forest-world | to first frame | sixty pinned frames | main thread blocked |
| --- | --- | --- | --- |
| `WebGLRenderer` | 310 ms | 3551 ms | 3550 ms |
| node · WebGL2 | 338 ms | 10262 ms | 10262 ms |
| node · WebGPU | **473 ms** | **8171 ms** | **815 ms** |

The WebGPU column is the shape worth reading twice. The scene is drawing within
half a second and blocks the main thread for under a second all told — and the
first sixty frames still take eight seconds of WALL CLOCK. Nothing is blocked;
the frames are waiting on the driver creating pipelines as each object is first
drawn. `SceneReadySignal` fires on frame one, so the reveal happens, the arrival
animation plays, and THEN the scene crawls. On the create page the same effect
shows as a single 1.7-second frame after the transition finishes.

**The warm-up is not the answer here, and that is measured rather than argued.**
Giving the forest `compileAsync` made it worse on both node backends:

| forest, with the warm-up | |
| --- | --- |
| node · WebGL2, blocked | 10524 ms -> **22485 ms**, warm-up TIMED OUT at 10008 ms |
| node · WebGPU, to first frame | ~900 ms -> **7089 ms** |

A warm-up that does not finish inside its ceiling is not work skipped: the
frames then build every pipeline again, the old way, and the tab pays twice. See
`warmsUpNodePipelines` in `UniverseCanvas`.

**Where the cache that would fix it actually lives: the `GPUDevice`.** Dawn
caches compiled pipelines per device, this app destroys the device on every
canvas remount, and that is why the SECOND switch to a family costs the same as
the first. three.js supports sharing one device across renderers —
`WebGPUBackend.init` takes `parameters.device`, and `dispose()` destroys the
device only when it created it (`three.webgpu.js:86615`). **It is still the
wrong trade today**: `Renderer.dispose()` frees its maps with
`DataMap.dispose()`, which assigns a fresh `WeakMap` and destroys no GPU texture
or buffer at all, so a shared device would trade a stall for unbounded GPU
memory. Anyone picking this up needs explicit per-renderer resource teardown
first, and a way to measure GPU memory to prove it.

### The water surface was spending thirty-four thousand sines a frame on a phase that never changes

A CPU profile across one world change put
`applyGerstnerSurfaceDisplacement` at **739 ms of self time** — more than five
times the next application function, and the largest single cost in the forest.

A full-size surface is 22 rings of 97 vertices plus a centre, 2135 vertices, and
the loop evaluated eight Gerstner waves over every one of them on every frame,
for the lake and for each pond. 34,160 sines and cosines per surface per frame.

Every one of them was avoidable, and the reason is in the phase:

```txt
phase = (directionX * restX + directionY * restY) * k  -  elapsed * speed * k
        \___________________ rest phase ____________/     \__ time phase __/
```

The rest phase depends only on the vertex's UNDISPLACED position, which never
changes for the life of the mesh. So `sin` and `cos` of it are computed once at
build time, and the frame turns the angle-difference identity with eight sines
and eight cosines TOTAL. Same arithmetic, not an approximation:
`scene-parity` reads the forest at **4.12 of 255, the recorded number to the
digit**, after the change.

The tables are `Float64Array` on purpose — at single precision the stored sine
carries ~1e-7 into a position the renderer keeps as float32, which is a couple
of units in the last place and an argument waiting to happen.

The same profile showed `radiusFactorAt` and its closure at 296 ms between them,
asked the same question 22 times per angle — once per ring — while building the
grid. Hoisting it out of the ring loop is bit-identical, because a `Float64Array`
stores a double exactly.

**What it was worth**, `sustained-load.spec.ts` on the forest fixture, the same
machine in the same session with only these two changes between the runs —
milliseconds per settled frame, p50:

| forest-world | before | after |
| --- | --- | --- |
| `WebGLRenderer` | 7.10 ms | 7.30 ms |
| node · WebGL2 | **1.00 ms** | **0.50 ms** |
| node · WebGPU | **1.00 ms** | **0.60 ms** |

The classic renderer does not move because its frame is 7 ms of
`EffectComposer` and half a millisecond disappears inside that. The node legs
halve.

One thing this run exposed and did not cause: **`forest-world · node · WebGL2`
reports `2 calls, 2 triangles` for its last frame in `sustained-load`, before
and after.** Its 0.50 ms is therefore not readable as the cost of drawing a
forest, and the same leg draws the scene correctly in `scene-parity`. Something
about that fixture on that backend under that harness is not rendering the
scene; it predates this branch and has its own question to answer.

### A component that merely uses a cached texture must not dispose it

`<Environment files={url} />` resolves through drei's `useEnvironment`, which is
`useLoader` — a process-wide cache — and then disposes the result on unmount
(`core/Environment.js:80`). So unmounting one forest disposes the texture every
later forest is handed straight back out of that cache.

On the node renderer that is not a cache miss, it is a corrupted frame.
`PMREMNode` keeps its prefiltered map in a cache keyed per renderer and
registers a dispose listener on the SOURCE texture, so one cached HDRI across
several renderers means one listener each — and disposing it disposes the PMREM
of the renderer currently drawing:

```txt
GPUValidationError: Destroyed texture [Texture "PMREM.cubeUv"] used in a submit.
```

React's ordering is what closes the trap rather than saving it: drei's disposal
is a passive cleanup, while the arriving scene builds its PMREM in the render
loop, so the new listener is registered first and the old mount's cleanup fires
straight through it. `SharedHdriEnvironment` resolves the texture with the same
cache and passes it as `map`, which routes drei to the branch that disposes
nothing.

**What "nothing leaks by leaving it alone" rests on, and it changed on
2026-09-21.** This paragraph used to end *"the GPU copy belongs to the renderer,
and the renderer is now disposed in full when its canvas goes"* — which was true
while the `<Canvas>` was rebuilt for every world, and stopped being true the
moment it was not (`sceneInstanceKey` in `UniverseCanvas`). The prefiltered map
now survives every world change for the life of the page.

That is a bounded cache, not a leak, and the bound is countable: `PMREMNode`
keys its cache per renderer per source texture, one renderer exists, and
`HDRI_FILES_BY_KEY` in `forestModels.ts` names **three** `.hdr` files — the only ones in the app.
So the ceiling is three prefilters of a 1k source, and it is a ceiling the app
wants to be at: the prefilter is the expensive part of an environment, and a
visitor returning to a forest they have already seen gets it back for nothing.

What would make it a leak is a source texture whose identity varies per world —
a generated environment, or an HDRI chosen by seed from an unbounded set. Adding
one means giving it a lifetime, not leaving this rule alone.

### Disposing a geometry whose object is still in the scene is unrecoverable

On the node renderer, and this is not a style rule — it is what
`Renderer._renderObjectDirect` does (`three.webgpu.js:62871-62912`):

```js
const needsRefresh = this._nodes.needsRefresh( renderObject );

if ( needsRefresh ) {
  this._nodes.updateBefore( renderObject );
  this._geometries.updateForRender( renderObject );   // the ONLY re-upload path
  this._nodes.updateForRender( renderObject );
  this._bindings.updateForRender( renderObject );
}

this._pipelines.updateForRender( renderObject );

if ( this._pipelines.isReady( renderObject ) ) {
  this.backend.draw( renderObject, this.info );        // NOT gated
}
```

**The re-upload is gated on `needsRefresh`; the draw is not.** `needsRefresh` is
a `NodeMaterialObserver` asking whether this object's material, geometry or
transform values have changed since the last frame, so for a settled object on a
settled scene it is **false on most frames**.

So `geometry.dispose()` on an object that is still in the scene destroys its GPU
buffers (`Attributes.delete` → `backend.destroyAttribute` → `buffer.destroy()`)
and nothing ever puts them back. The next draw reads
`this.get( index ).buffer` out of a DataMap entry that no longer exists and
hands `undefined` to the driver:

```txt
Uncaught TypeError: Failed to execute 'setIndexBuffer' on 'GPURenderPassEncoder':
parameter 1 is not of type 'GPUBuffer'.
    at WebGPUBackend._draw
    at WebGPURenderer._renderScene
    at update   ← fiber's own render loop
```

An exception there stops the animation frame, so the canvas keeps presenting the
last frame it managed and the page looks rendered while answering nothing.

**Why this was invisible until 2026-09-21.** The `<Canvas>` was rebuilt for every
world, the `GPUDevice` destroyed with it and every buffer re-uploaded from
scratch — so a geometry disposed while still mounted healed itself at the next
click. A graphics host that outlives the world does not heal
(`sceneInstanceKey` in `UniverseCanvas`), and `graphicsRenderFailure.ts` now
rebuilds the host when a frame is refused, which is a floor rather than a cure.

**What it means for cleanup code.** A React effect cleanup is NOT by itself
evidence that the object has left the scene:

- On a real unmount it is. Fiber removes the object during the mutation phase,
  which runs before passive cleanups, so `object.parent` is already `null`.
- **Under StrictMode in development it is not.** React double-invokes effects —
  cleanup, then mount again — WITHOUT unmounting the host tree, so every
  `<primitive>` is still in the scene and still being drawn while the cleanup
  disposes what it owns.
- Nor is it when an effect's dependencies changed but the component stayed
  mounted.

So a cleanup that frees GPU memory has to establish that its objects are gone,
not assume it. `nodeRendererOwnership.ts` already takes this shape one level up —
it releases a renderer only once `canvas.isConnected` is false.

### Camera focus (NASA-Eyes style)

Clicking a planet makes `CameraRig` lerp the `OrbitControls` target toward that
planet every frame (the planet keeps moving; the camera follows). Clicking
empty space lerps back to the center. The bridge is `PlanetPositionTracker`:
each planet writes its world position into a shared Map every frame, and
CameraRig just reads it. A future renderer (city, etc.) writes building
positions into the same Map and camera focus works with zero changes to
CameraRig.

## 3. How to customize

### Tuning the current scene

Every tunable is a named constant at the top of its file (per repo coding style):

- Sun size/brightness: `SUN_SCALE_MULTIPLIER`, `SUN_LIGHT_INTENSITY` in `Sun.tsx`
- Bloom strength: `BLOOM_LUMINANCE_THRESHOLD` in `PostEffects.tsx` (lower = more things glow); `bloomIntensity` itself comes from the BE
- Planet size relative to config: `PLANET_SIZE_MULTIPLIER` in `SolarPlanet.tsx`
- Orbit inclination: `MAXIMUM_ORBIT_INCLINATION_RADIANS` in `SolarSystemRenderer.tsx`
- Star density: the BE supplies `config.particles`; fallbacks live in `StarParticleField.tsx`

### Swapping/adding planet textures

Drop a file into `apps/myunivokai-personalization/public/textures/solar-system/` and add an
entry to `planetTextureCatalog.ts` (with `axialTiltRadians`, plus
`ringTextureUrl` for ringed planets). Textures come from Solar System Scope
(CC BY 4.0) — keep the credit in `ATTRIBUTION.md`.

### Adding a new scene type (City is the approved next implementation)

The forest/nature family is the worked example — follow its shape:

1. Create `features/scene-renderers/<scene-name>/`.
2. Write the main component implementing `SceneRendererProps` (see `types.ts`) —
   draw freely with three.js: terrain via `PlaneGeometry` + displacement,
   buildings via `InstancedMesh`, sky via shaders... no limits.
3. For click-focusable objects: write positions into `PlanetPositionTracker`
   and call `onSelectPlanet`/`onHoverPlanet` (the shared contract keeps these
   names). If your config uses a different noun (forest uses `landmarks`), adapt
   it into the shared POI shape in `lib/scene.ts` (see
   `pointsOfInterestFromScene`) so HUD/hover/camera stay family-agnostic.
4. Register the renderer in `registry.ts` under its `sceneType` (resolved BEFORE
   theme), e.g. the forest maps `sceneType: "forest"` -> `ForestRenderer`.
5. A big new family is usually its own backend peer with its own scene config +
   `sceneType` discriminator (forest = nature-service, `ForestSceneConfig`); a
   small variant of the solar system can instead just add a theme.

A scene-switch is just the `sceneType`/family the config carries; old renderers
are never touched. The client already exposes this as the Universe/Forest picker
on the create form.

### Performance

- The main Canvas currently allows `dpr={[1, 3]}` for quality-first rendering;
  weak-device adaptation is **not implemented**. Per owner decision, City first
  establishes and ships its desktop high-fidelity baseline. A measured
  `PerformanceMonitor`/adaptive-DPR and effect/LOD tier follows after City is
  feature complete and must not degrade the approved high tier.
- Mobile particle counts are lower than desktop where the renderer reads the
  paired config values.
- Choose texture resolution by screen-space role and measured sharpness. City
  hero assets may justify higher source resolution than repeated background
  props; compression/tiering comes after the high-fidelity reference is locked.
- Many repeated objects (asteroids, buildings) -> use `InstancedMesh`: one draw call for thousands of objects.

### Family chunks

The registry is sceneType-first **and** lazy: `registry.ts` loads each family
renderer through `React.lazy` over a dynamic `import()`, so a visitor who opens a
forest never downloads the solar system.

Measured on `feat/fe/lazy-renderer-chunks` — `next build`, before → after:

| Route | Before | After |
| --- | --- | --- |
| `/` | 512 kB | 436 kB |
| `/gallery` | 514 kB | 438 kB |
| `/universe/share/worlds/[shareSlug]` | 514 kB | 439 kB |
| `/nature/share/worlds/[shareSlug]` | 514 kB | 439 kB |
| `/worlds/[worldId]` | 526 kB | 450 kB |

Family chunks: forest 52 kB, universe 64 kB (uncompressed on disk). Neither
appears under any route in `app-build-manifest.json`.

- three.js, fiber and drei stay in the shared chunk — both families need them.
  The ~75 kB saved is family-specific renderer code, not the engine. Expect the
  same shape from any future family: a partial win, never a halving.
- **`React.lazy`, not `next/dynamic`.** `next/dynamic` in 14.2.x does not
  suspend: its loadable runtime renders a `loading` component — `null` by
  default — while the chunk is in flight. The renderer shares its Suspense
  boundary with `SceneReadySignal`, so a non-suspending wrapper lets that signal
  mount immediately, lift the opacity veil, and show an empty canvas until the
  chunk lands. `React.lazy` throws the promise, so the existing
  `<Suspense fallback={<CanvasLoader />}>` catches it and the veil behaves as it
  did when only asset loading could suspend.
- No `ssr: false` is needed. `<Canvas>` children are rendered by the r3f
  reconciler on the client and never join the server-rendered tree.
- A chunk that starts loading only when the world response lands trades bytes for
  a round trip. `prefetchSceneRendererForFamily` exists so callers that know the
  family earlier start the chunk alongside the world request: share routes from
  the path, the world page from `?family=`, the create form from its picker.
- Adding a family = one loader + one registry entry + one `prefetch` branch.

Do not re-export a pure helper from `UniverseCanvas`. It makes this module — and
three.js behind it — a dependency of anything that only wanted the helper.
`planetIdentityKey` lives in `scene-renderers/planetIdentity` for that reason.
