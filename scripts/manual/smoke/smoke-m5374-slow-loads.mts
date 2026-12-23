// M-5374: what is on screen while the server does not answer, in a real headless Chrome on the shared fixture (scratch home, loopback only).
// Per case: Settings and a chat, (a) with the page's code held back, (b) with its data held back. Each wait is measured 700 ms in: the panel's
// title, and the words of the wait as drawn (size, opacity, contrast with the page behind them). Then everything is let through and must arrive.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [MATRIX=quick] npx tsx scripts/manual/smoke/smoke-m5374-slow-loads.mts
import { mkdirSync } from "node:fs";
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
const SMOKE = "smoke-m5374-slow-loads";
const fx = await bootFixture({ port: 0, instances: 6 });
const agent = fx.instances[1]!.name, fail: string[] = [], out: Record<string, unknown> = {};
const SEEN = `(() => {
  const lum = (c) => { const v = c.match(/[0-9.]+/g).slice(0, 3).map((x) => { x = x / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const say = document.querySelector(".sk-say"), head = document.querySelector(".panel-head");
  if (!say) return { say: null, head: head && head.textContent.trim().slice(0, 40) };
  let opacity = 1, bg = null;
  for (let e = say; e; e = e.parentElement) { const s = getComputedStyle(e); opacity *= Number(s.opacity); if (!bg && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(s.backgroundColor)) bg = s.backgroundColor; }
  const b = say.getBoundingClientRect(), a = lum(getComputedStyle(say).color), z = lum(bg || "rgb(255,255,255)");
  const page = document.querySelector("[data-settings-section] .s-toolbar");
  return { inset: page ? Math.round(b.left - page.getBoundingClientRect().left) : null, say: say.textContent, head: head && head.textContent.trim().slice(0, 40), opacity, onScreen: b.width > 0 && b.top >= 0 && b.bottom <= innerHeight, contrast: Math.round((Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05) * 10) / 10 };
})()`;
for (const c of matrix(process.env.MATRIX ?? "quick")) {
  for (const [name, path, code, data, ready] of [
    ["settings", "/settings/agents", /\/ui\/js\/(v-[^/]+\/)?panel-settings\.js$/, /\/api\/settings\//, ".s-agent-context"],
    ["chat", `/ui/chat/${encodeURIComponent(agent)}`, /\/ui\/js\/(v-[^/]+\/)?panel-chat\.js$/, /\/ui\/history\?/, "#msgIn, .composer"]] as const)
    for (const [kind, held] of [["code", code], ["data", data]] as const) {
      const key = `${caseName(c)}-${name}-${kind}`, { ctx, page, csp } = await fx.page(c), errors: string[] = [];
      let hits = 0, open: (() => void) | undefined;
      page.on("pageerror", (e: Error) => errors.push(e.message));
      try {
      const gate = new Promise<void>((r) => { open = r; });
      await ctx.route((u: URL) => held.test(u.pathname + u.search), async (route: any) => { hits++; await gate; await route.continue().catch(() => {}); });
      await page.goto(fx.base + path, { waitUntil: "commit" });
      // Visible ones only: on a phone the first placeholder in the page is the sidebar's, inside the closed menu.
      await page.waitForSelector(".panel-head:visible, .skeleton:visible", { timeout: 15000 });
      // Measured only once something is really held (the URLs carry a version: a filter that matches nothing would prove nothing).
      for (let i = 0; i < 100 && !hits; i++) await page.waitForTimeout(50);
      await page.waitForTimeout(700);
      const seen: any = await page.evaluate(SEEN); mkdirSync(shotPath(SMOKE, c, "x").replace(/\/[^/]*$/, ""), { recursive: true });
      await page.screenshot({ path: shotPath(SMOKE, c, `${name}-${kind}`) });
      open?.(); const arrived = await page.waitForSelector(ready, { timeout: 15000 }).then(() => true, () => false); await page.waitForTimeout(300);
      const left = await page.evaluate(`document.querySelectorAll(".sk-say").length`), reports = await csp();
      out[key] = { held: hits, ...seen, arrived, left, errors, csp: reports };
      if (!hits || Math.abs(seen.inset ?? 0) > 2 || (kind === "data" && name === "settings" && seen.inset === null) || !seen.say || !seen.head || seen.opacity < 1 || !seen.onScreen || seen.contrast < 4.5 || !arrived || left || errors.length || reports.length) fail.push(key);
      } catch (e) { out[key] = { held: hits, broke: String(e).split("\n")[0] }; fail.push(key); }
      console.log(key, JSON.stringify(out[key]));   // case by case: a run that ends early still tells what it measured
      open?.(); await ctx.close();
    }
}
console.log(fail.length ? `FAIL ${fail.join(", ")}` : `PASS ${Object.keys(out).length}`);
await fx.close(); process.exit(fail.length ? 1 : 0);
