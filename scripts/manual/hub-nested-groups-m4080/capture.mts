/**
 * Scratch-only acceptance for M-4080. The companyJoinRig owns its TLS listeners, SQLite and BER directory.
 * Prepare fonts with scripts/ci/prepare-ui-gate-fonts.mjs --cache-dir <cache> --output-dir <fresh-dir>.
 * Set FONTCONFIG_FILE=<fresh-dir>/fonts.conf and M4080_LAUNCH=1, then run
 * node_modules/.bin/vitest run --config scripts/manual/hub-nested-groups-m4080/vitest.capture.config.ts
 * inside the approved browser window. Omit M4080_LAUNCH to exercise just the real HTTP/LDAP preflight.
 * M4080_LOCALE can replace one locale in an existing complete capture.
 */
import { afterEach, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { companyJoinRig } from "../../../tests/support/hub-company-join-rig.js";
import { GROUP_A, GROUP_B } from "../../../tests/support/hub-group-directory-wire.js";
const dc = vi.hoisted(() => ({ port: 0 }));
vi.mock("node:tls", async (original) => {
  const real = await original<typeof import("node:tls")>();
  return { ...real, connect: (options: import("node:tls").ConnectionOptions, callback?: () => void) => real.connect({ ...options,
      ...(options.host === "127.0.0.1" && options.port === 636 ? { port: dc.port } : {}) }, callback) };
});
let rig: Awaited<ReturnType<typeof companyJoinRig>>, browser: Browser | undefined;
afterEach(async () => {
  try {
    await browser?.close();
  } finally {
    await rig?.close();
    vi.restoreAllMocks();
  }
});
it("captures nested membership via the real app and scratch directory", async () => {
  rig = await companyJoinRig(p => { dc.port = p; });
  const r = rig;
  r.wire.state.groupParents.set(GROUP_B, [GROUP_A]);
  r.wire.state.mode = "continuation";
  const admin = await r.signIn("alice");
  await r.enable(admin);
  const api = "/hub/v1/admin/group-policy";
  const read = await r.call(admin, "GET", api);
  expect(read.status).toBe(200);
  const policy = read.body.policy;
  const proposed = { ...policy, groups: policy.groups.map((row: any) => ({ ...row, includeNested: true })) };
  const proof = await r.call(admin, "POST", api + "/preview", { policy: proposed });
  expect(proof.status).toBe(200);
  expect(proof.body.impact.nestedMembership).toMatchObject({ gained: [{ login: "dan" }], lost: [] });
  if (process.env.M4080_LAUNCH !== "1")
    return;
  const out = resolve("docs/evidence/hub-nested-groups-m4080");
  mkdirSync(out, { recursive: true });
  browser = await chromium.launch({ executablePath: chromium.executablePath(), args: ["--no-sandbox", "--disable-dev-shm-usage", "--renderer-process-limit=1", "--js-flags=--max-old-space-size=192", "--no-proxy-server", "--host-resolver-rules=MAP hub.example.test 127.0.0.1"] });
  const checksFile = resolve(out, "checks.json");
  const locales = process.env.M4080_LOCALE ? [process.env.M4080_LOCALE] : ["en", "zh-TW"];
  const checks: any[] = locales.length === 1 ? JSON.parse(readFileSync(checksFile, "utf8")).checks.filter((c: any) => !locales.includes(c.lang)) : [];
  for (const lang of locales) {
    expect(["en", "zh-TW"]).toContain(lang);
    const ctx = await browser.newContext({ viewport: { width: 1120, height: 880 }, colorScheme: "light", locale: lang, ignoreHTTPSErrors: true });
    try {
      await ctx.addInitScript(l => { localStorage.setItem("agend_lang", l); localStorage.setItem("agend_tour_done", "1"); }, lang);
      await ctx.route("**/*", route => new URL(route.request().url()).origin === r.webOrigin ? route.continue() : route.abort());
      const pg = await ctx.newPage();
      const errors: string[] = [];
      pg.on("pageerror", e => errors.push(String(e)));
      await pg.goto(r.webOrigin + "/ui/hub/admin?view=manage");
      await pg.locator("#hubLogin").fill("alice");
      await pg.locator("#hubPassword").fill("Dummy-alice-only");
      await pg.locator(".hub-signin button[type=submit]").click();
      const step = pg.locator(".hub-join-step2"), toggle = step.locator(".hub-group-nested input"), preview = step.locator(".hub-join-preview");
      const frames = [];
      const saveFrame = async (state: string) => {
        await step.scrollIntoViewIfNeeded();
        await pg.evaluate(() => document.fonts.ready);
        const bytes = await step.screenshot({ path: resolve(out, lang + "-" + state + ".png") });
        frames.push({ state, file: lang + "-" + state + ".png", sha256: createHash("sha256").update(bytes).digest("hex") });
      };
      await toggle.waitFor();
      expect(await toggle.isChecked()).toBe(false);
      const cdp = await ctx.newCDPSession(pg);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const doc = await cdp.send("DOM.getDocument");
      const node = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: ".hub-group-nested" });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId: node.nodeId });
      const glyphFonts = fonts.filter(f => f.glyphCount > 0).map(f => f.familyName);
      if (lang === "zh-TW")
        expect(glyphFonts.join(" ")).toContain("Noto Sans CJK");
      await cdp.detach();
      await saveFrame("direct");
      const response = () => pg.waitForResponse(res => res.url().endsWith(api + "/preview") && res.request().method() === "POST");
      const [gained] = await Promise.all([response(), toggle.check()]);
      expect(gained.status()).toBe(200);
      expect((await gained.json()).impact.nestedMembership.gained).toMatchObject([{ login: "dan" }]);
      await preview.locator("li").filter({ hasText: "dan" }).waitFor();
      await saveFrame("gain");
      const save = preview.locator("button.btn-primary"), saved = () => pg.waitForResponse(res => res.url().endsWith(api) && res.request().method() === "PUT");
      expect((await Promise.all([saved(), save.click()]))[0].status()).toBe(200);
      await preview.waitFor({ state: "hidden" });
      const [lost] = await Promise.all([response(), toggle.uncheck()]);
      expect(lost.status()).toBe(200);
      expect((await lost.json()).impact.nestedMembership.lost).toMatchObject([{ login: "dan" }]);
      await preview.locator("li").filter({ hasText: "dan" }).waitFor();
      await saveFrame("loss");
      expect((await Promise.all([saved(), save.click()]))[0].status()).toBe(200);
      await preview.waitFor({ state: "hidden" });
      r.wire.state.chainFailure = 18;
      const [unavailable] = await Promise.all([response(), toggle.check()]);
      expect(unavailable.status()).toBeGreaterThanOrEqual(400);
      const retry = preview.getByRole("button", { name: lang === "en" ? "Check again" : "重新檢查" });
      await retry.waitFor();
      expect(await save.count()).toBe(0);
      await saveFrame("unavailable");
      r.wire.state.chainFailure = undefined;
      const [recovered] = await Promise.all([response(), retry.click()]);
      expect(recovered.status()).toBe(200);
      await preview.locator("li").filter({ hasText: "dan" }).waitFor();
      expect(errors).toEqual([]);
      checks.push({ lang, frames, glyphFonts, fixtureUser: "dan", gained: 1, lost: 1, unavailable: unavailable.status(), retry: recovered.status() });
    } finally {
      r.wire.state.chainFailure = undefined;
      await ctx.close();
    }
  }
  writeFileSync(resolve(out, "checks.json"), JSON.stringify({ browser: browser.version(), fixture: "Local sealed Hub, verified LDAPS peer, one child group within Owners, production sign-in, preview and save.", checks }, null, 2) + "\n");
}, 180000);
