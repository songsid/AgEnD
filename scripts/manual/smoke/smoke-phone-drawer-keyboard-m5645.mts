// M-5645 (the user's iPhone recording, home-screen app, 2.5.0-beta.13): in a chat with the keyboard up, a tap on ‹ opened the
// drawer at the keyboard's height (its Settings row missing, black below), and half a second later it jumped to the whole
// screen. Now the text box is left first and the drawer has its whole height from its first frame.
// A real browser on the shared fixture (in-process FleetManager, scratch home, loopback only, fake agents), a phone (390×844,
// touch) posing as an iPhone home-screen app. The keyboard is a stand-in, as iOS was seen to do it: the visual viewport AND
// the page itself are 480 px while it is up, and both grow back only 400 ms after the tap. Every frame of the drawer is read.
//   1-plain     — opened with no keyboard: where its rows belong.
//   2-keyboard  — opened from the message box with the keyboard up: every frame has the same height and rows as 1.
// Run it on the base too (REPO=<base checkout> SMOKE_NAME=…-before): 2 FAILS there.
// PW_ENGINE=webkit runs it in WebKit (Safari's engine), as CI's keyboard-suite job does. No browser here has iOS's own keyboard:
// a real iPhone is the last word.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [MATRIX=…] [PW_ENGINE=webkit] scripts/manual/smoke/run.sh smoke-phone-drawer-keyboard-m5645.mts
// ui-gate: {"name": "Phone drawer opened with the keyboard up (M-5645)", "hp": 19737}
import { bootFixture, caseName, freshPage, matrix, mounted, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = process.env.SMOKE_NAME ?? "smoke-phone-drawer-keyboard-m5645", WEBKIT = process.env.PW_ENGINE === "webkit";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
// The stand-in visual viewport: the window's own size, its resize fired by __vvResize() once the page has its new size.
// __watch() reads the drawer on every frame while it is open; __seen() hands the readings over.
const INIT = `(() => {
  const t = new EventTarget();
  const vv = { get width() { return innerWidth; }, get height() { return innerHeight; }, offsetTop: 0, offsetLeft: 0, pageTop: 0, scale: 1, addEventListener: t.addEventListener.bind(t), removeEventListener: t.removeEventListener.bind(t) };
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
  window.__vvResize = () => { t.dispatchEvent(new Event("resize")); };
  Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => ${JSON.stringify(IPHONE_UA)} });
  Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
  let seen = [], on = false, from = 0, said = [];
  // What happened, for a run that fails: the focus events and taps, and the shell's own state on each frame (names and numbers only).
  const what = (el) => (el && el.tagName ? el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") : null);
  for (const k of ["pointerdown", "pointerup", "click", "focusin", "focusout"]) document.addEventListener(k, (e) => { if (on) said.push([Math.round(performance.now() - from), k, what(e.target), what(e.relatedTarget)]); }, true);
  const state = () => { const s = document.querySelector(".shell"); return [s.classList.contains("kb-open") ? "kb" : "", s.style.height, s.getAttribute("data-kb-left"), what(document.activeElement)]; };
  const box = (el) => { if (!el || getComputedStyle(el).display === "none") return null; const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
  const look = () => {
    if (!on) return;
    const side = document.querySelector(".sidebar.fleet-side");
    if (side && document.querySelector(".shell.sb-open")) seen.push({ ms: Math.round(performance.now() - from), page: innerHeight, side: box(side), list: box(side.querySelector("#instanceList")), filter: box(side.querySelector(".v-filter")), foot: box(side.querySelector(".side-foot")), state: state() });
    requestAnimationFrame(look);
  };
  window.__said = () => said;
  window.__watch = () => { seen = []; said = []; on = true; from = performance.now(); requestAnimationFrame(look); };
  window.__seen = () => { on = false; return seen; };
})();`;
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 49131), instances: 3 }), name = fx.instances[1]!.name;
const cases = matrix(process.env.MATRIX ?? "phone-light-en,phone-dark-zh-TW").filter((c) => c.device === "phone");
const results: Array<{ name: string; ok: boolean; failed: string[] }> = [];
try {
  for (const c of cases) {
    const failed: string[] = [], need = (ok: boolean, what: string) => { if (!ok) failed.push(what); };
    const p = await freshPage(fx, c, { account: "operator", path: `/ui/chat/${encodeURIComponent(name)}`, beforeNavigate: async (ctx: any) => { await ctx.addInitScript({ content: "window.__name = (f) => f;" + INIT }); } }), page = p.page;
    const errs: string[] = []; page.on("pageerror", (e: any) => { const m = String(e); if (!(WEBKIT && /ResizeObserver loop completed/.test(m))) errs.push(m.slice(0, 200)); });
    try {
      need(await mounted(page, 30000), "the app mounted"); await page.waitForSelector("#msgIn", { timeout: 20000 }); await page.waitForTimeout(800);
      const call = (fn: string) => page.evaluate((f: string) => (window as any)[f](), fn), size = async (height: number) => { await page.setViewportSize({ width: 390, height }); await call("__vvResize"); };
      const rows = (r: any) => JSON.stringify([r?.side, r?.list, r?.filter, r?.foot]);
      // 1-plain
      await call("__watch"); await page.locator("#sbOpen").tap(); await page.waitForTimeout(900);
      const plain: any[] = await call("__seen"), want = plain.at(-1);
      need(!!want && want.side[0] === 0 && want.side[1] === 844 && !!want.foot && want.foot[1] <= 844, `1-plain: the drawer fills the screen, its last row in view (${JSON.stringify(want)})`);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "1-plain") });
      await page.locator(".sidebar .side-collapse").first().tap(); await page.waitForTimeout(600);
      // 2-keyboard (M-6009 hides header buttons while typing in .composer-box, so open the chat's quick-reply editor input where #sbOpen stays visible)
      fx.fm.webPrefs.updateReplies(`agent:${name}`, ["Looks good"]);
      await page.reload(); need(await mounted(page, 30000), "reloaded with quick reply"); await page.waitForSelector(".dock .qr-add", { timeout: 20000 });
      await page.locator(".dock .qr-add").tap(); await page.waitForSelector(".dock .qr-edit textarea", { timeout: 10000 });
      await page.locator(".dock .qr-edit textarea").tap(); await page.waitForTimeout(150); await size(480); await page.waitForTimeout(1000);
      const up = await page.evaluate(() => { const s = document.querySelector(".shell") as HTMLElement; return { kb: s.classList.contains("kb-open"), height: s.style.height, focused: document.activeElement?.tagName?.toLowerCase() }; });
      need(up.kb && up.height === "480px" && up.focused === "textarea", `2-keyboard: the keyboard is up (${JSON.stringify(up)})`);
      await call("__watch"); await page.locator("#sbOpen").tap(); await page.waitForTimeout(150);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "2-while-it-slides-away") });
      await page.waitForTimeout(250); await size(844); await page.waitForTimeout(1300);
      const seen: any[] = await call("__seen"), late = seen.filter((r) => r.page === 480), off = seen.filter((r) => rows(r) !== rows(want));
      need(late.length >= 2 && seen.at(-1)?.page === 844, `2-keyboard: frames were read before and after the page grew back (${late.length} of ${seen.length} before)`);
      need(!off.length, `2-keyboard: every frame as in 1 — ${off.length} of ${seen.length} differ, first ${JSON.stringify(off[0])}, last ${JSON.stringify(off.at(-1))}, want ${JSON.stringify(want)}`);
      await page.screenshot({ path: shotPath(SMOKE, caseName(c), "3-after") });
      if (off.length) console.log(`${caseName(c)}: events ${JSON.stringify((await call("__said")).slice(0, 14))}`);
      console.log(`${caseName(c)}: ${seen.length} frames read, ${late.length} while the page was 480 px, ${off.length} different`);
      need(errs.length === 0, `page errors: ${errs.join(" | ")}`);
    } catch (err) { failed.push(`threw: ${String(err).slice(0, 300)}`); await page.screenshot({ path: shotPath(SMOKE, caseName(c), "error") }).catch(() => {}); }
    results.push({ name: caseName(c), ok: failed.length === 0, failed }); await p.ctx.close();
    fx.fm.webPrefs.write("operator", new Map<string, unknown>([["chat.quickReplies", null]]));
  }
} finally { for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.failed.length ? " — " + r.failed.join("; ") : ""}`); await fx.close(); }
process.exit(results.length === cases.length && results.every((r) => r.ok) ? 0 : 1);
