// M-4050: Settings → Hub "Shared agents" on the real dashboard (smoke fixture, pairing and exposures answered with fixture data as in
// scripts/manual/hub-share-lapse-m3543), today and with the design mock injected. No CLI, tmux, Hub or account.
import { mkdirSync } from "node:fs"; import { join, resolve } from "node:path";
const REPO = resolve(process.env.REPO!), OUT = resolve(process.env.OUT!); mkdirSync(OUT, { recursive: true });
const { bootFixture, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts");
const { COPY, injectSettings } = await import("./copy.mts");
const fx = await bootFixture({ port: 0, instances: 4, classic: false });
try {
  fx.fm.fleetConfig.hub_member = { ...(fx.fm.fleetConfig.hub_member ?? {}), enabled: true };
  const pairing = { state: "paired", binding: "fixture-binding", link: "online", hub: { hubId: "11111111-2222-4333-8444-555555555555", name: "Example Hub", webOrigin: "https://hub.example.test", memberOrigin: "https://hub.example.test:8443", fingerprint: { digest: "ab".repeat(32) } } };
  const row = (agent: string, display: string, extra: Record<string, unknown> = {}) => ({ agent, display, exposureId: "aaaaaaaa-1111-4222-8333-44444444444" + agent.length, revision: 1, state: "published", contactLimit: true, contactLimitNotice: false, enforceable: true, policy: { dataView: "agent", tools: [] }, choices: { dataViews: [{ id: "agent", label: display }], tools: [] }, pending: null, ...extra });
  const exposures = [row("notes", "Notes"), row("mira", "Mira")];
  for (const c of matrix()) {
    const { ctx, page } = await fx.page(c, { path: "/settings/hub" });
    try {
      await ctx.route("**/api/settings/hub/membership**", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: true, connectionCardV1: true, pairing }) }));
      await ctx.route("**/api/hub/member/pairing**", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ pairing }) }));
      await ctx.route("**/api/hub/member/exposures", (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ exposures }) }));
      await page.reload(); await page.locator(".hub-exposure-list").waitFor({ timeout: 15000 });
      await page.locator(".hub-exposure-list").scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
      await page.locator(".hub-exposure-list").screenshot({ path: join(OUT, `settings-today-${caseName(c)}.png`) });
      if (c.device === "phone") await page.setViewportSize({ width: 390, height: 1500 }); await page.evaluate("globalThis.__name=(f)=>f"); await page.evaluate(injectSettings, { c: COPY[c.lang] }); await page.waitForTimeout(200);
      await page.locator(".hub-exposure-list").screenshot({ path: join(OUT, `settings-new-${caseName(c)}.png`) });
      console.log("ok", caseName(c), await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    } finally { await ctx.close(); }
  }
} finally { await fx.close(); }
