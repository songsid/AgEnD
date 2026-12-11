// Chromium smoke test with the downloaded images (run tools/fetch-assets.mjs first) and a stand-in host;
// no fleet or real login credentials.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { buildGame } from "../build.mjs";

const built = buildGame();
const files = Object.assign({}, ...built.packs.map((pack) => pack.payload.files));
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--no-sandbox"] });
let checks = 0;
try {
  for (const [width, height] of [[1280, 800], [844, 390]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    const unavailable = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction("sourceAsset", (name) => { if (!files[name]) unavailable.push(name); return files[name] ?? null; });
    await page.addInitScript(() => {
      const handlers = new Map();
      window.sent = [];
      window.host = (type, message) => { for (const handler of handlers.get(type) ?? []) handler({ v: 1, type, ...message }); };
      window.AgendScene = {
        on(type, handler) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(handler); },
        send(type, message) {
          window.sent.push({ type, ...message });
          if (type === "asset.get") window.sourceAsset(message.name).then((base64) => {
            const bytes = base64 ? Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)).buffer : null;
            window.host("asset", { req: message.req, name: message.name, bytes });
          });
          if (type === "save") setTimeout(() => window.host("saved", { req: message.req, ok: true }), 0);
        },
      };
    });
    await page.route("http://scene.test/", (route) => route.fulfill({ contentType: "text/html", body: built.html }));
    await page.goto("http://scene.test/");
    await page.evaluate(({ pack, manifest }) => window.host("init", { scene: { id: "fixture", name: "Example" }, members: [], mode: "live",
      visible: true, save: null, caps: ["save", "members", "env"], pack, manifest }),
    { pack: { id: built.suite.members[0].id, files: built.suite.members.flatMap((member) => member.files) }, manifest: built.manifest });
    await page.waitForFunction(() => !document.querySelector("#new-start").disabled);
    assert.equal(await page.locator("#title-pack-status").isHidden(), true);
    checks++;

    await page.locator("#reading-settings").click();
    await page.locator("#hidden-start").click();
    assert.equal(await page.locator("#start-key-password").getAttribute("type"), "password");
    await page.locator("#start-key-account").fill("synthetic wrong account");
    await page.locator("#start-key-password").fill("synthetic wrong password");
    await page.locator("#start-key-submit").click();
    await page.waitForFunction(() => document.querySelector("#start-key-status").textContent === "此功能尚未開放");
    assert.equal(await page.locator("#start-key").evaluate((node) => node.open), true);
    await page.locator("#start-key-close").click();
    await page.locator("#reading-preferences [data-reading-close]").first().click();
    checks++;

    await page.locator("#new-start").click();
    await page.locator("#view button").filter({ hasText: "登記櫃檯" }).click();
    await page.locator('.face-roster [data-control^="character-"]').first().click();
    await page.locator('[data-control="dismiss-face-line"]').waitFor();
    await page.locator('[data-control="dismiss-face-line"]').click();
    const question = page.locator(".face-question").first();
    await question.click();
    await page.locator('[data-control="dismiss-face-line"]').waitFor();
    assert(await page.locator("#face-visible-line").textContent());
    await page.locator('[data-control="dismiss-face-line"]').click();
    checks++;

    await page.locator("#phone-button").click();
    assert.equal(await page.locator("#phone").isHidden(), false);
    await page.locator("#phone-button").click();
    await page.locator("#location-menu").click();
    await page.locator("#save-button").click();
    assert.equal(await page.locator("#save-slots").evaluate((node) => node.open), true);
    await page.locator("#save-slots-close").click();
    checks++;

    assert.deepEqual(errors, []);
    assert.deepEqual(unavailable, []);
    assert((await page.evaluate(() => window.sent.filter((message) => message.type === "asset.get").length)) > 0);
    checks++;
    console.log(`ok: ${width}x${height} title, protected-start refusal, NPC dialogue, messenger, saves and image delivery`);
    await page.close();
  }
  console.log(`${checks} browser checks passed`);
} finally { await browser.close(); }
