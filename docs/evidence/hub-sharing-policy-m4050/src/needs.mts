// M-4050: Needs you on the real dashboard (smoke fixture, one real "Hub work held" item as in scripts/manual/hub-execution/needs-skew),
// today and with the design mock of the chooser card injected. No CLI, tmux, Hub or account.
import { mkdirSync } from "node:fs"; import { join, resolve } from "node:path";
const REPO = resolve(process.env.REPO!), OUT = resolve(process.env.OUT!); mkdirSync(OUT, { recursive: true });
const { bootFixture, freshPage, mounted, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts");
const { deriveNeedsYou } = await import(REPO + "/src/needs-you.ts");
const { COPY, injectNeeds } = await import("./copy.mts");
const fx = await bootFixture({ port: 0, instances: 2, classic: false });
try {
  const agent = fx.instances[0].name;
  const items = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], hubExecution: [{ id: "hold", kind: "hold", agent, messageId: "held", exposureId: "exposure", since: Date.now() - 120000 }], ownerOf: () => undefined });
  fx.fm.needsYouItems = () => items;
  for (const c of matrix()) {
    const p = await freshPage(fx, c, { account: "operator", reducedMotion: true, beforeNavigate: async (ctx: any) => { await ctx.addInitScript(() => { localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1"); }); } });
    try {
      await mounted(p.page);
      await p.page.evaluate(() => { const a = [...document.querySelectorAll<HTMLAnchorElement>('a[href="/ui/needs"]')].find(a => a.getBoundingClientRect().width); a!.click(); });
      await p.page.waitForSelector(".n-item"); await p.page.waitForTimeout(300);
      await p.page.screenshot({ path: join(OUT, `needs-today-${caseName(c)}.png`) });
      if (c.device === "phone") await p.page.setViewportSize({ width: 390, height: 1500 }); await p.page.evaluate("globalThis.__name=(f)=>f"); await p.page.evaluate(injectNeeds, { c: COPY[c.lang] }); await p.page.waitForTimeout(200);
      await p.page.screenshot({ path: join(OUT, `needs-new-${caseName(c)}.png`), fullPage: true });
      console.log("ok", caseName(c), await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), p.errors.length);
    } finally { await p.ctx.close(); }
  }
} finally { await fx.close(); }
