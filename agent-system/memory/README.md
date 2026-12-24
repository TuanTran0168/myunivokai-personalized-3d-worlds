# Memory — what happened

> **Document status:** Historical record
> **Last source review:** 2026-12-23

Records of work that is finished. **Nothing here is a current plan**, and
treating one as such is the specific mistake this folder exists to prevent.

Memory earns its place by being the only honest source for one question: *where
was the plan wrong?* A plan says what someone expected; these say what was
actually found. Where the two disagree, these win.

## execution-records/

| Document | What it records |
| --- | --- |
| [webgpu-persistent-host.md](execution-records/webgpu-persistent-host.md) | Implementing the persistent-device research in its own ranked order. Three contradictions: the persistent host that was ranked "the only lever that makes a RETURN visit free" bought no speed at all, because three refcounts pipelines to render objects and the disposal ranked above it is what releases them; the asynchronous warm-up ranked FIRST measured identical and was reverted; and `RenderPipeline.dispose()` turns out to free only the composite quad's material, leaking eighteen render targets per forest chain. |
| [forest-arrival-stall.md](execution-records/forest-arrival-stall.md) | Why opening the forest froze for up to 21 s at devicePixelRatio 2. Five contradictions. Two were in code whose comments said it was harmless: the adaptive controller read a shader compile as a slow GPU and gave resolution away for good, with fiber undoing its steps on every re-render; and the direct frames drawn "to avoid a black canvas" while the post chain loaded compiled 58 of 226 programs for nothing. The third, from a second round: pipelines first needed by a frame were thought to have to block it, and the freeze was the thread they compiled on, not how many there were. The fourth is why snow fell black: transparent draws were replacing the normals the ambient occlusion reads. The fifth: a forest frame was thought to be paying for its triangles, and was paying for leaves lit and then covered. |
| [ocean-realism-roadmap.md](execution-records/ocean-realism-roadmap.md) | The ocean roadmap, now closed. Four contradictions: a test's input path was blamed for a bug it never had, an open plan item's premise had been made false by a change two sections above it, three correct camera behaviours composed into a silent zoom loss, and the wreck's bytes were in a texture rather than in its triangles. |
| [frontend-deferred-work.md](execution-records/frontend-deferred-work.md) | Dynamic family chunks and forest fidelity metrics, both shipped — including what each plan predicted wrongly. Part B's measurement found a real mesh fold on the landmark ponds. |
| [frontend-refactor-plan.md](execution-records/frontend-refactor-plan.md) | The historical FE refactor sequence. Its checkboxes are stale — several unchecked items already exist in source, so never read its status table as a backlog. |
| [backend-refactor-plan.md](execution-records/backend-refactor-plan.md) | The historical Universe-only refactor sequence. |
| [api-gateway-historical.md](execution-records/api-gateway-historical.md) | The old HTTP peer gateway, superseded by Vision V1 on 2026-07-22. |

## archive/

Finished round plans, reference only: the original implementation plan, the
perf/render round, sky-from-DB, visual diversity, and the 3D next-steps
proposal.

## What to write here

`/record-to-memory` writes one of these, and enforces the test below before it
does. Use it rather than adding a file by hand — the folder is only worth
reading while everything in it earns its place.

Every genuinely useful entry has the same shape — a prediction, and then a
measurement that disagreed with it. When a round's measurements contradict its
plan, **the contradiction is the part worth writing down**; the part that went
as expected already belongs in [../knowledge/](../knowledge/README.md).
