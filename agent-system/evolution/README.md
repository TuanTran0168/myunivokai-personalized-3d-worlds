# Evolution — why the direction changed

> **Document status:** Reference
> **Last source review:** 2026-08-29

Research and business analysis. **Nothing here is approved and nothing here is
built.** These are the documents that moved the target before a plan existed to
describe the new one — the layer between "we noticed something" and "we decided
something".

Each one graduates: when its conclusion is accepted it produces a document in
[../plans/](../plans/README.md), and the copy here stays as the argument for it.

| Document | What it produced |
| --- | --- |
| [ocean-family-research.md](ocean-family-research.md) | Graduated 2026-08-14 into `plans/services/ocean-service-plan.md`. Why depth is Ocean's axis, the reuse inventory read file by file, verified CC0 assets and public-domain audio — and the licence wall that re-scoped City. |
| [ocean-visual-direction-research.md](ocean-visual-direction-research.md) | The look the ocean family was aiming at. |
| [ocean-demo-port-ba.md](ocean-demo-port-ba.md) | Business analysis written after reading both sides, before the depth rig was ported into the app. |
| [ocean-fauna-ecosystem-ba.md](ocean-fauna-ecosystem-ba.md) | The fauna expansion argument. |
| [ocean-seabed-props-research.md](ocean-seabed-props-research.md) | The shipwreck and the glowing vent. Measured: exactly one CC0 wreck exists on Sketchfab and its GLB is larger than the whole ocean catalogue, and no CC0 vent exists at all. Also what a black smoker really emits, which is not what the request assumed. |
| [ocean-underwater-audio-research.md](ocean-underwater-audio-research.md) | Bubble and reef sound. The Minnaert relation makes bubble pitch a function of depth, which hands this family its own axis for free; snapping shrimp are the loudest thing on a real reef. |
| [platform-evolution-research.md](platform-evolution-research.md) | How the platform's shape should change as it grows. |
| [rust-adoption-research.md](rust-adoption-research.md) | Whether to introduce Rust at all — the reasoning behind `services/telemetry-service`. |
| [telemetry-architecture-research.md](telemetry-architecture-research.md) | How large systems actually do telemetry; extends into `plans/services/telemetry-service-plan.md`. |
| [frontend-modernization-research.md](frontend-modernization-research.md) | The Next/React upgrade path, down to the exact change three files needed. |
| [webgpu-production-readiness-prior-art.md](webgpu-production-readiness-prior-art.md) | What other people have already paid for, checked against the three symptoms on `fix/fe/webgpu-runtime-stability`. The dispose-while-in-use crash is upstream, accepted, and fixed in r186 — a release we are not on; the failed `compileAsync` warm-up has a maintainer's explanation from 2025 and an API already in our tree; the "second GPU crash blocks the origin" rule is published policy, not our discovery. |

## Reading order

Research first, plan second — never the reverse. A plan states a decision; the
research states the alternatives that were rejected and why, which is the only
thing that tells you whether a new constraint invalidates that decision.
