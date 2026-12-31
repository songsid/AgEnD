// S-1549: a link that jumps to a card uses scrollIntoView, which scrolled every frame around the card, also the page's own (.main): a phone's top bar
// left the screen. In a real headless Chrome on the shared fixture (scratch home, loopback only, made-up agents): on each page the last element is
// brought to the top, first as the page is, then as on the Hub's pages: their body isn't positioned, so a hidden label far down it makes the frame longer
// than the screen. The page's body may scroll; the top bar stays where it was and no frame around the body moves. Without the clip, the second one fails.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/smoke/smoke-top-bar-stays-s1549.mts
// ui-gate: {"name": "The top bar stays when a page jumps to a card", "hp": 19823}
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
const SMOKE = "smoke-top-bar-stays-s1549", PAGES = ["/settings/agents", "/settings/hub", "/settings/access", "/ui/needs"];
const bad: string[] = [], out: Record<string, unknown> = {}; let looked = 0, scrolled = 0;
const LOOK = `(() => { const bar = [...document.querySelectorAll(".main .panel-head")].find((e) => e.getClientRects().length), box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(","); };
  return { bar: bar ? box(bar) : null, main: box(document.querySelector(".main")), body: Math.max(0, ...[...document.querySelectorAll(".main .panel-body")].map((e) => Math.round(e.scrollTop))),
    around: ["html", "body", ".app-root", ".shell", ".main", ".main > .panel"].map((s) => [s, Math.round(document.querySelector(s)?.scrollTop ?? 0)]).filter(([, top]) => top) }; })()`;
const JUMP = `(() => { const body = [...document.querySelectorAll(".main .panel-body")].find((e) => e.getClientRects().length); for (const d of body.querySelectorAll("details")) d.open = true;
  const all = [...body.querySelectorAll("*")].filter((e) => e.getClientRects().length); all.at(-1)?.scrollIntoView({ block: "start" }); })()`;
const LABEL = `(() => { const body = [...document.querySelectorAll(".main .panel-body")].find((e) => e.getClientRects().length), tall = document.createElement("div"), label = document.createElement("span"), end = document.createElement("p"); body.style.position = "static";
  tall.style.height = "3000px"; label.textContent = "."; label.style.cssText = "position:absolute;width:1px;height:1px;overflow:hidden"; end.textContent = "."; body.append(tall, label, end); })()`;
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 19823), instances: 4, classic: false });
for (const c of matrix(process.env.MATRIX ?? "phone-light-en,phone-dark-zh-TW,desk-light-en")) {
  const { ctx, page, csp } = await fx.page(c), errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(String(e.message).slice(0, 200)));
  for (const path of PAGES) {
    const key = `${caseName(c)} ${path}`, seen: string[] = [];
    try {
      await page.goto(fx.base + path); await page.locator(".main .panel-body").first().waitFor({ timeout: 15_000 }); await page.waitForTimeout(500);
      const before: any = await page.evaluate(LOOK); if (!before.bar) seen.push("no top bar to look at");
      const check = async (what: string) => { await page.evaluate(JUMP); await page.waitForTimeout(150); const now: any = await page.evaluate(LOOK); looked++; if (now.body) scrolled++;
        if (now.bar !== before.bar) seen.push(`${what}: the top bar went from ${before.bar} to ${now.bar}`); if (now.around.length) seen.push(`${what}: scrolled ${now.around.map((a: any) => a.join(" ")).join(", ")}`); return now; };
      const asIs = await check("as it is"); if (seen.length) await page.screenshot({ path: shotPath(SMOKE, c, `${path.split("/").at(-1)}-bar-gone`) });
      await page.evaluate(LABEL); if (!(await page.evaluate(`(() => { const m = document.querySelector(".main"); return m.scrollHeight > m.clientHeight + 1000; })()`))) seen.push("the frame is not longer than the screen: nothing was checked"); const long = await check("with a label far down"); if (!long.body) seen.push("the page's body did not scroll: nothing was checked");
      out[key] = { before, asIs, long };
    } catch (e) { seen.push(String(e).split("\n").slice(0, 2).join(" | ")); }
    if (seen.length) bad.push(key); console.log(seen.length ? "FAIL" : "ok  ", key, seen.join("; "));
  }
  const said = [...errors, ...(await csp())]; if (said.length) { bad.push(caseName(c)); console.log("FAIL", caseName(c), said.join(" | ")); }
  await ctx.close();
}
console.log(JSON.stringify(out)); console.log(bad.length ? `FAILED ${bad.length}, ${looked} looks` : `all ok, ${looked} looks, the body had scrolled in ${scrolled}`); await fx.close(); process.exit(bad.length ? 1 : 0);
