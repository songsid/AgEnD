// M-5152 (the user, iPhone home-screen app, beta.4): in the app switcher, a keyboard's height of blank under the composer
// with no keyboard open; not reproducible. Coming back iOS shows no keyboard — even with a field still focused — and the
// view may report nothing new, so a keyboard state from before (M-4054's stand-in after a turn, or a keyboard reading the
// page never saw go) kept the shell a keyboard short. Now the way back (visibilitychange, pageshow, the window's focus)
// drops every keyboard state and measures the view afresh.
// A real browser on the shared fixture (in-process FleetManager, scratch home, loopback only, fake agents), a phone
// (390×844, touch) posing as an iPhone home-screen app (its user agent, navigator.standalone); window.visualViewport is a
// stand-in installed before the app loads (as smoke-phone-kb-steady), and document.visibilityState too, so the real
// Shell's keyboard detector and fit run on their readings. Per case, in an agent's chat:
//   1-turned  — a keyboard seen (the view 480 px), put away; turned to landscape and back; the box focused again: the
//               stand-in's gap (no keyboard reported). Away and back: the box was let go (S-1616), the whole screen.
//   2-silent  — the box focused, the keyboard up (480 px); away; the view grows back with no event reaching the page; back
//               with the box let go: the whole screen, no kb-open.
// Run it on the base too (REPO=<base checkout> SMOKE_NAME=…-before): both cases FAIL there (the gap stays).
// PW_ENGINE=webkit runs it in WebKit (Safari's engine), as CI's keyboard-suite job does.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [MATRIX=…] [PW_ENGINE=webkit] scripts/manual/smoke/run.sh smoke-phone-kb-gap-back-m5152.mts
// ui-gate: {"name": "Phone keyboard gap gone on the way back (M-5152)", "hp": 19715}
import { bootFixture, caseName, freshPage, matrix, mounted, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = process.env.SMOKE_NAME ?? "smoke-phone-kb-gap-back-m5152";
const WEBKIT = process.env.PW_ENGINE === "webkit";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
// The stand-in visual viewport (as smoke-phone-kb-steady): window.__vv(height) sets a reading and fires resize;
// window.__vvQuiet(height) sets one with no event (a change while the page was hidden; null: the window's own size again);
// window.__vvResize() fires resize
// alone (the width read live after a viewport change). window.__away(true|false): document.visibilityState and its event.
// An iPhone home-screen app: its user agent and navigator.standalone.
const INIT = `(() => {
  const t = new EventTarget();
  let set = null;
  const vv = { get width() { return innerWidth; }, get height() { return set ?? innerHeight; }, offsetTop: 0, offsetLeft: 0, pageTop: 0, scale: 1,
    addEventListener: t.addEventListener.bind(t), removeEventListener: t.removeEventListener.bind(t) };
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
  window.__vv = (height) => { const resized = height !== vv.height; set = height; if (resized) t.dispatchEvent(new Event("resize")); };
  window.__vvQuiet = (height) => { set = height; };
  window.__vvResize = () => { set = null; t.dispatchEvent(new Event("resize")); };
  let away = false;
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (away ? "hidden" : "visible") });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => away });
  window.__away = (on) => { away = on; document.dispatchEvent(new Event("visibilitychange")); };
  Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => ${JSON.stringify(IPHONE_UA)} });
  Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
})();`;
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 49130), instances: 3 });
const name = fx.instances[1]!.name;
const cases = matrix(process.env.MATRIX ?? "phone-light-en,phone-dark-zh-TW").filter((c) => c.device === "phone");
const results: Array<{ name: string; ok: boolean; failed: string[] }> = [];
try {
  for (const c of cases) {
    const failed: string[] = [];
    const need = (ok: boolean, what: string) => { if (!ok) failed.push(what); };
    const p = await freshPage(fx, c, { account: "operator", path: `/ui/chat/${encodeURIComponent(name)}`, beforeNavigate: async (ctx: any) => {
      await ctx.addInitScript({ content: "window.__name = (f) => f;" + INIT });
      await ctx.route("**/ui/authorization", (r: any) => r.request().method() === "GET"
        ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ state: "verified", until: Date.now() + 3_600_000 }) }) : r.continue());
    } });
    const page = p.page;
    const errs: string[] = []; page.on("pageerror", (e: any) => { const m = String(e); if (!(WEBKIT && /ResizeObserver loop completed/.test(m))) errs.push(m.slice(0, 200)); });
    try {
      need(await mounted(page, 30000), "the app mounted");
      await page.waitForSelector("#msgIn", { timeout: 20000 }); await page.waitForTimeout(800);
      const read = () => page.evaluate(() => {
        const shell = document.querySelector(".shell") as HTMLElement;
        return { kb: shell.classList.contains("kb-open"), shellH: shell.style.height || null, focused: document.activeElement?.id || "" };
      });
      const call = (fn: string, arg?: unknown) => page.evaluate(([f, a]: [string, unknown]) => (window as any)[f](a), [fn, arg] as [string, unknown]);
      const full = (r: any) => !r.kb && (r.shellH === null || r.shellH === "844px");
      // 1-turned: a keyboard seen and learned, put away, a turn, the box again: the stand-in's gap. Away and back.
      await page.locator("#msgIn").tap(); await page.waitForTimeout(200);
      await call("__vv", 480); await page.waitForTimeout(1000);
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur()); await call("__vv", 844); await page.waitForTimeout(1000);
      // A real view follows the window: the stand-in's reading is let go first, so the window's own resize (measured too,
      // M-5152) reads the turned view, as the view's resize after it does.
      await call("__vvQuiet", null); await page.setViewportSize({ width: 844, height: 390 }); await call("__vvResize"); await page.waitForTimeout(300);
      await call("__vvQuiet", null); await page.setViewportSize({ width: 390, height: 844 }); await call("__vvResize"); await page.waitForTimeout(300);
      await page.locator("#msgIn").tap(); await page.waitForTimeout(1200);
      const stood = await read();
      need(stood.kb && stood.shellH === "480px", `1-turned: the stand-in's gap before leaving (as M-4054) (${JSON.stringify(stood)})`);
      await call("__away", true); await page.waitForTimeout(200); await call("__away", false); await page.waitForTimeout(600);
      const back1 = await read();
      need(back1.focused !== "msgIn" && full(back1), `1-turned: back, the box let go (S-1616) — the whole screen, no kb-open (${JSON.stringify(back1)})`);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "1-turned") });
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur()); await page.waitForTimeout(600);
      // 2-silent: the keyboard up; away; the view grows back with no event; back with the box let go.
      await page.locator("#msgIn").tap(); await page.waitForTimeout(200);
      await call("__vv", 480); await page.waitForTimeout(1000);
      const up = await read();
      need(up.kb && up.shellH === "480px", `2-silent: the keyboard up (${JSON.stringify(up)})`);
      await call("__away", true); await call("__vvQuiet", 844); await page.waitForTimeout(200);
      await call("__away", false); await page.waitForTimeout(600);
      const back2 = await read();
      need(back2.focused !== "msgIn" && full(back2), `2-silent: back, the box let go (S-1616) — the whole screen, no kb-open (${JSON.stringify(back2)})`);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "2-silent") });
      need(errs.length === 0, `page errors: ${errs.join(" | ")}`);
    } catch (err) {
      failed.push(`threw: ${String(err).slice(0, 300)}`);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "error") }).catch(() => {});
    }
    results.push({ name: caseName(c), ok: failed.length === 0, failed });
    await p.ctx.close();
  }
} finally {
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.failed.length ? " — " + r.failed.join("; ") : ""}`);
  await fx.close();
}
process.exit(results.length === cases.length && results.every((r) => r.ok) ? 0 : 1);
