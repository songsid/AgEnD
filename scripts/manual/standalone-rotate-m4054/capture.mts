// M-4054 real-app captures: the user's iPhone recording (home-screen app, 注音) — typing is fine, the phone is turned to
// landscape and back, and the next keyboard covers the composer while the header stays put: iOS neither shrinks the visual
// viewport nor pans (WebKit 218983 / 259902). The shared fixture (in-process FleetManager, loopback, fake agents), a phone
// (390×844, touch); no headless browser raises a keyboard, so a stand-in iOS is installed before the app loads:
//   - a home-screen app (display-mode: standalone, navigator.standalone) or a Safari tab;
//   - a keyboard (a dark block, 364 px with its bars) that iOS reports (the view 844 → 480, a resize) or, after a turn in a
//     home-screen app, does not report (the view stays 844, no event) — the recording.
// Frames: the keyboard before the turn, landscape, portrait again, the keyboard after the turn (typed text in the box);
// M-4055: a long draft with the keyboard up, in portrait and landscape, and the same after a touch drag inside the box.
// Checks: before and after the turn the composer's bottom is above the keyboard's top. BASELINE=1 (the base): the
// home-screen app's after-turn frame has the composer under the keyboard (the recording).
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [PW_ENGINE=webkit] [BASELINE=1] FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/standalone-rotate-m4054/capture.mts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, shotPath } from "../smoke-fixture/index.mts";
import { freshPage, mounted } from "../smoke-fixture/from-defaults.mts";

const SMOKE = process.env.SMOKE_NAME ?? "standalone-rotate-m4054", REPO = process.env.REPO!, OUT = process.env.OUT!;
const BASELINE = process.env.BASELINE === "1";
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean),
  engine: process.env.PW_ENGINE === "webkit" ? "webkit" : "chromium", baseline: BASELINE, checks: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };

const IOS = (standalone: boolean) => `(() => {
  const STANDALONE = ${standalone};
  const mm = window.matchMedia.bind(window);
  window.matchMedia = (q) => (STANDALONE && /display-mode:\\s*standalone/.test(q)) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q);
  if (STANDALONE) Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
  // An iPhone, in both modes (the stand-in for the keyboard is armed only on iOS: Prism #4689).
  Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" });
  const t = new EventTarget();
  let height = null, kbTop = null;
  const vv = { get width() { return innerWidth; }, get height() { return height ?? innerHeight; }, offsetTop: 0, offsetLeft: 0, pageTop: 0, scale: 1,
    addEventListener: t.addEventListener.bind(t), removeEventListener: t.removeEventListener.bind(t) };
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
  const fire = (n) => t.dispatchEvent(new Event(n));
  window.addEventListener("resize", () => fire("resize"));
  const draw = () => {
    let kb = document.getElementById("ios-kb");
    if (!kb && document.body) { kb = document.createElement("div"); kb.id = "ios-kb"; document.body.append(kb);
      Object.assign(kb.style, { position: "fixed", left: "0", right: "0", height: "900px", background: "#3a3a3c", zIndex: "2147483647", pointerEvents: "none", borderTop: "44px solid #c7c7cc" }); }
    if (kb) { kb.style.top = (kbTop ?? innerHeight) + "px"; kb.style.display = kbTop == null ? "none" : ""; }
  };
  // The keyboard with its candidate and accessory bars: 364 px in portrait, 60% of the height in landscape.
  const K = () => innerWidth > innerHeight ? Math.round(innerHeight * 0.6) : 364;
  window.__kbOpen = (reported) => { kbTop = innerHeight - K(); draw(); if (reported) { height = innerHeight - K(); fire("resize"); } };
  window.__kbClose = () => { kbTop = null; height = null; draw(); fire("resize"); };
  window.__kbTop = () => kbTop;
})();`;

const fx = await bootFixture({ port: 0, instances: 3 });
const agent = fx.instances[1]!.name;
const cases = matrix(process.env.MATRIX ?? "phone-light-en,phone-dark-zh-TW,phone-light-zh-TW,phone-dark-en").filter((c) => c.device === "phone");
mkdirSync(join(OUT, SMOKE), { recursive: true });
try {
  for (const c of cases) for (const mode of ["home-screen", "safari"] as const) {
    const tag = `${caseName(c)} ${mode}`, shot = (s: string) => shotPath(SMOKE, c, `${mode}-${s}`);
    const p = await freshPage(fx, c, { account: "operator", path: `/ui/chat/${encodeURIComponent(agent)}`, beforeNavigate: async (ctx: any) => {
      await ctx.addInitScript({ content: "window.__name = (f) => f;" + IOS(mode === "home-screen") });
    } });
    const page = p.page;
    const errs: string[] = []; page.on("pageerror", (e: any) => { const m = String(e); if (!/ResizeObserver loop completed/.test(m)) errs.push(m.slice(0, 200)); });
    check(`${tag}: the app mounted`, await mounted(page, 30000));
    await page.waitForSelector("#msgIn", { timeout: 20000 }); await page.waitForTimeout(800);
    const boxBottom = () => page.evaluate(() => Math.round(document.querySelector(".composer")!.getBoundingClientRect().bottom));
    const headTop = () => page.evaluate(() => Math.round(document.querySelector(".panel-head")?.getBoundingClientRect().top ?? -1));
    // Before the turn: a keyboard iOS reports.
    await page.locator("#msgIn").tap(); await page.evaluate(() => (window as any).__kbOpen(true)); await page.waitForTimeout(900);
    await page.keyboard.type(c.lang === "zh-TW" ? "目前打字正常" : "typing is fine"); await page.waitForTimeout(300);
    const kb1 = await page.evaluate(() => (window as any).__kbTop());
    check(`${tag}: before the turn the composer is above the keyboard`, (await boxBottom()) <= kb1 + 2, { box: await boxBottom(), kb: kb1 });
    await page.screenshot({ path: shot("1-keyboard-before-turn") });
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur()); await page.evaluate(() => (window as any).__kbClose()); await page.waitForTimeout(1000);
    // Landscape and back.
    await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(700);
    await page.screenshot({ path: shot("2-landscape") });
    await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(900);
    await page.screenshot({ path: shot("3-portrait-again") });
    // After the turn: the home-screen app's keyboard goes unreported (the recording); Safari's is reported.
    await page.locator("#msgIn").tap(); await page.evaluate((r: boolean) => (window as any).__kbOpen(r), mode === "safari"); await page.waitForTimeout(1200);
    await page.keyboard.type(c.lang === "zh-TW" ? "這樣就壞了？" : " — after the turn"); await page.waitForTimeout(400);
    const kb2 = await page.evaluate(() => (window as any).__kbTop()), box2 = await boxBottom(), head2 = await headTop();
    await page.screenshot({ path: shot("4-keyboard-after-turn") });
    if (BASELINE && mode === "home-screen") check(`${tag}: BASELINE — after the turn the composer is under the keyboard (the recording)`, box2 > kb2 + 40, { box: box2, kb: kb2 });
    else check(`${tag}: after the turn the composer is above the keyboard`, box2 <= kb2 + 2 && box2 > kb2 - 120, { box: box2, kb: kb2 });
    check(`${tag}: the header stays at the top`, Math.abs(head2) <= 2 || head2 === -1, head2);
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur()); await page.evaluate(() => (window as any).__kbClose()); await page.waitForTimeout(1000);
    check(`${tag}: keyboard away — the composer back at the bottom`, (await boxBottom()) > 844 - 140, await boxBottom());
    await page.screenshot({ path: shot("5-keyboard-away") });
    // M-4055: a long draft with the keyboard up — the box keeps to the view and a drag inside it reaches the earlier lines
    // (a real touch drag, CDP Input.dispatchTouchEvent; Chromium only). Portrait, then landscape with the keyboard reported.
    if (!BASELINE && receipt.engine === "chromium") {
      const cdp = await page.context().newCDPSession(page);
      const drag = async (x: number, y0: number, y1: number) => {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
        for (let k = 1; k <= 8; k++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y0 + ((y1 - y0) * k) / 8 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(500);
      };
      const lines = Array.from({ length: 14 }, (_, i) => (c.lang === "zh-TW" ? `第 ${i + 1} 行草稿` : `draft line ${i + 1}`)).join("\n");
      for (const [tw, th] of [[390, 844], [844, 390]] as const) {
        const where = tw > th ? "landscape" : "portrait";
        await page.setViewportSize({ width: tw, height: th }); await page.waitForTimeout(700);
        await page.locator("#msgIn").tap(); await page.evaluate(() => (window as any).__kbOpen(true)); await page.waitForTimeout(900);
        await page.locator("#msgIn").fill(lines); await page.evaluate(() => { const b = document.getElementById("msgIn") as HTMLTextAreaElement; b.dispatchEvent(new Event("input", { bubbles: true })); b.scrollTop = b.scrollHeight; });
        await page.waitForTimeout(500);
        // The whole composer box (its border and corners), not only the text area inside it.
        const g = await page.evaluate(() => { const b = document.querySelector(".composer-box")!.getBoundingClientRect(), t = document.getElementById("msgIn") as HTMLTextAreaElement;
          const r = t.getBoundingClientRect();
          return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), textTop: Math.round(r.top), textBottom: Math.round(r.bottom), scrollTop: Math.round(t.scrollTop), room: t.scrollHeight - t.clientHeight, kb: (window as any).__kbTop(), head: Math.round(document.querySelector(".panel-head")?.getBoundingClientRect().top ?? -1) }; });
        // The leader's capture check (#4689): nothing above the box may have scrolled to show it (the title bar stays in view).
        const shifted = await page.evaluate(() => { const out: string[] = []; for (let n = document.getElementById("msgIn")?.parentElement; n; n = n.parentElement) if (n.scrollTop > 0 && !n.matches(".scroller, .thread")) out.push(`${n.tagName.toLowerCase()}.${String(n.className).split(" ")[0]}:${n.scrollTop}`); return out.concat(document.scrollingElement && document.scrollingElement.scrollTop ? [`page:${document.scrollingElement.scrollTop}`] : []); });
        check(`${tag} ${where}: the long draft's box is inside the view above the keyboard, and scrolls`, g.top >= 0 && g.bottom <= g.kb && g.room > 0 && g.scrollTop > 0, g);
        check(`${tag} ${where}: nothing above the box scrolled to show it (the header stays in view)`, shifted.length === 0, shifted);
        await page.screenshot({ path: shot(`6-${where}-long-draft-end`) });
        // The finger down inside the text area: toward the draft's start.
        await drag(Math.round(tw / 3), g.textTop + 4, g.textBottom - 4);
        await drag(Math.round(tw / 3), g.textTop + 4, g.textBottom - 4);
        const after = await page.evaluate(() => ({ scrollTop: Math.round((document.getElementById("msgIn") as HTMLTextAreaElement).scrollTop), page: Math.round(document.scrollingElement?.scrollTop ?? 0), head: Math.round(document.querySelector(".panel-head")?.getBoundingClientRect().top ?? -1) }));
        check(`${tag} ${where}: a drag in the box scrolls the draft toward its start; the page stays`, after.scrollTop < g.scrollTop && after.page === 0 && after.head === g.head, { before: g, after });
        await page.screenshot({ path: shot(`7-${where}-long-draft-scrolled`) });
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur()); await page.evaluate(() => (window as any).__kbClose()); await page.waitForTimeout(900);
      }
      await page.setViewportSize({ width: 390, height: 844 });
    }
    check(`${tag}: no page errors`, errs.length === 0, errs);
    await p.ctx.close();
  }
} finally {
  writeFileSync(join(OUT, SMOKE, "receipt.json"), JSON.stringify(receipt, null, 2));
  await fx.close();
}
const failed = receipt.checks.filter((x: any) => !x.ok).length;
console.log(`${receipt.checks.length - failed}/${receipt.checks.length} checks`);
process.exit(failed ? 1 : 0);
