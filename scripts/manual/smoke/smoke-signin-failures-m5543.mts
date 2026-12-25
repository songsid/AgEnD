// Synthetic sign-in failures only. Seed the real store without exercising a login breaker.
import assert from "node:assert/strict";
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
import { bindGatewayRequest } from "../../../src/web-request-context.js";

const fx = await bootFixture({ port: 0, instances: 3, classic: false });
try {
  const audit = fx.fm.webSigninFailures;
  const link = { headers: { "cf-connecting-ip": "2001:db8:abcd:efff:1000:2000:3000:4000" }, socket: { remoteAddress: "127.0.0.1" } };
  bindGatewayRequest(link, { surface: "gateway", named: true, exposureId: "fixture", expectedOrigin: "https://example.test", isCurrent: () => true });
  for (const state of ["empty", "recent", "full"]) {
    if (state === "full") for (let i = 0; i < 100; i++) audit.record(link, "code", "invalid");
    if (state !== "empty") {
      audit.record(link, "code", "invalid");
      audit.record({ headers: {}, socket: { remoteAddress: "192.0.2.7" } }, "code", "guest");
      audit.record(link, "authenticator", "paused");
    }
    for (const c of matrix()) {
      if (state !== "recent" && (c.theme !== "light" || c.lang !== "zh-TW")) continue;
      const { ctx, page } = await fx.page(c, { path: "/settings/access", host: true });
      try {
        const card = page.locator("#ovFailures");
        await card.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(await card.locator("li").count(), state === "empty" ? 0 : state === "full" ? 100 : 3);
        if (state !== "empty") assert.ok((await card.innerText()).includes(link.headers["cf-connecting-ip"]));
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await card.evaluate((el: HTMLElement) => el.scrollIntoView({ block: "center", behavior: "instant" }));
        assert.ok(await card.evaluate((el: HTMLElement) => [el, ...el.querySelectorAll("li")].every(e => e.scrollWidth <= e.clientWidth + 1)));
        await page.screenshot({ path: shotPath("m5543", c, state) });
        console.log("PASS", caseName(c), state);
      } finally { await ctx.close(); }
    }
  }
} finally { await fx.close(); }
