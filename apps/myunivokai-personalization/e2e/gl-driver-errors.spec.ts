import { test, expect, type Page } from "@playwright/test";
import natureWorld from "./fixtures/nature-world.json";
import universeWorld from "./fixtures/universe-world.json";

/**
 * WHAT THE GL DRIVER SAYS WHILE A SCENE RENDERS, WHICH NOBODY WAS READING.
 *
 * A WebGL error is not an exception. `glBlitFramebuffer` with an illegal
 * argument does not throw, does not reject and does not stop the frame — it
 * writes a console line and the driver drops the operation. So the image still
 * arrives, `npm test` passes because it runs pure functions, `tsc` passes
 * because the types are fine, and the screenshot suite passes because — by its
 * own deliberate policy — it asserts nothing and asks a human to compare frames
 * "by eye for CONTENT". Every gate this repository has is pointed somewhere
 * else, and this channel had never been read.
 *
 * IT IS CLEAN, and that is the assertion. Both families that mount the post
 * chain render a scene without asking the driver for anything illegal.
 *
 * THE MEASUREMENT THAT FOUND SOMETHING, AND WHERE IT WENT. Against a
 * DEVELOPMENT server the forest reports
 *
 *   GL_INVALID_OPERATION: glBlitFramebuffer: Read and write depth stencil
 *   attachments cannot be the same image.
 *
 * 256 times in 8 seconds — about one per frame — until the driver gives up with
 * "too many errors, no more errors will be reported to the console for this
 * context". Against a PRODUCTION build of the same commit: zero. The universe is
 * zero on both, and the difference between the families is `N8AO`, which the
 * forest is the only one to mount and which needs the depth buffer the composer
 * is also writing.
 *
 * The most likely cause is `reactStrictMode` (`next.config.ts`), which
 * double-mounts every component in development: two `EffectComposer`s, each
 * allocating a depth-stencil attachment, and a blit between the two. **That is
 * an inference from where the difference lives, not a proof** — attributing it
 * properly would mean restarting the dev server with StrictMode off, and the dev
 * server here belongs to the local compose stack.
 *
 * Either way, no visitor meets it: visitors get a production build. Developers
 * do, on every forest frame, which is enough noise to bury a real error — so it
 * is written down here rather than in a scratch note.
 *
 * NOT IN CI. No GPU there, and this project runs no Playwright in CI
 * (`agent-system/rules/ci-quality-gates.md`).
 */

const SCENE_RENDER_MILLISECONDS = 8_000;

/** The message class a WebGL implementation uses for an illegal operation. */
const GL_ERROR_PATTERN = /GL_INVALID_(OPERATION|VALUE|ENUM|FRAMEBUFFER_OPERATION)/;

/**
 * THE SECOND SILENT CHANNEL, AND IT HAD BEEN CARRYING A SHIPPED BUG.
 *
 * three's node builder does not throw when a material asks for something that
 * is not there. It prints one line and substitutes a default, which means a
 * layer can be authored wrong, drawn wrong, and pass every gate this repository
 * has. Two message classes say that has happened:
 *
 *   THREE.AttributeNode: Vertex attribute "uv" not found on geometry.
 *   THREE.Material: parameter 'blending' has value of undefined.
 *
 * The first was appearing twelve times per page load. It meant four point
 * layers — the fireflies, the forest's snow dust, the snowfall and the whole
 * zodiac — were sampling their sprite texture at uv (0,0), which for
 * `softCircleTexture` is a fully transparent corner. All four were invisible on
 * the renderer every visitor now gets, and nothing else could see it: the
 * committed fixtures set `fireflyCount`, `snowDustCount` and
 * `snowflakeCountDesktop` to zero, so three of the four layers are not in any
 * screenshot this suite takes.
 *
 * DELIBERATELY NOT `/THREE\./`. `THREE.Clock: This module has been deprecated`
 * comes from inside three and drei, once per renderer, and nothing in this
 * repository can act on it — a pattern that caught it would make this assertion
 * unfixable and therefore ignorable. These two are different: both name
 * something the app wrote.
 */
const NODE_MATERIAL_COMPLAINT_PATTERN =
  /THREE\.AttributeNode: Vertex attribute|THREE\.Material: parameter '[^']+' has value of undefined/;

type DriverErrorCase = {
  name: string;
  world: unknown;
  route: string;
  path: string;
};

const CASES: DriverErrorCase[] = [
  {
    name: "universe world",
    world: universeWorld,
    route: "**/api/universe/**",
    path: `/worlds/${universeWorld.world.id}`
  },
  {
    name: "forest world",
    world: natureWorld,
    route: "**/api/nature/**",
    path: `/worlds/${natureWorld.world.id}?family=nature`
  }
];

function collectNodeMaterialComplaints(page: Page): string[] {
  const complaints: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (NODE_MATERIAL_COMPLAINT_PATTERN.test(text)) {
      complaints.push(text);
    }
  });
  return complaints;
}

function collectGlErrors(page: Page): string[] {
  const glErrors: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (GL_ERROR_PATTERN.test(text)) {
      glErrors.push(text);
    }
  });
  return glErrors;
}

/** The distinct error bodies, with driver-specific context ids removed. */
function distinctErrors(glErrors: string[]): string[] {
  return Array.from(new Set(glErrors.map((error) => error.replace(/\[\.WebGL-0x[0-9a-f]+\]\s*/, "").trim())));
}

for (const driverErrorCase of CASES) {
  test(`${driverErrorCase.name} draws without upsetting the GL driver`, async ({ page }) => {
    const glErrors = collectGlErrors(page);
    const materialComplaints = collectNodeMaterialComplaints(page);
    await page.route(driverErrorCase.route, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(driverErrorCase.world)
      });
    });
    await page.goto(driverErrorCase.path);
    await page.locator("canvas[data-engine]").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(SCENE_RENDER_MILLISECONDS);

    const distinct = distinctErrors(glErrors);
    console.log(`${driverErrorCase.name}: ${glErrors.length} GL errors, ${distinct.length} distinct`);
    for (const error of distinct) {
      console.log(`  ${error}`);
    }

    expect(
      glErrors.length,
      `The GL driver reported ${glErrors.length} illegal operations while this scene rendered:\n` +
        distinct.map((error) => `  ${error}`).join("\n") +
        "\n\nIf this appeared against a development server, read the note at the top of this file " +
        "before believing it: the forest reports 256 of these in dev and none in a production build."
    ).toBe(0);

    const distinctComplaints = Array.from(new Set(materialComplaints));
    expect(
      materialComplaints.length,
      `three's node builder complained ${materialComplaints.length} times while this scene rendered:\n` +
        distinctComplaints.map((complaint) => `  ${complaint}`).join("\n") +
        "\n\nNone of these throw and none of them stop a frame — three substitutes a default and carries on. " +
        "A missing vertex attribute becomes a zero vector, which is why four point layers were invisible on the " +
        "node renderer while every screenshot in this suite passed."
    ).toBe(0);
  });
}
