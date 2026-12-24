// M-5491: what a chat page shows from its first frame to its last, in a real browser at a phone's size: every frame is read from inside the page while a
// slow connection is played (each file and answer a little late). Run it on two checkouts to compare them (it judges only with JUDGE=1: the older one is
// expected to fail). WebKit has no home-screen mode: the black before the first paint is measured here as the time to that paint.
//   PW_ENGINE=webkit PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir for the pictures> [JUDGE=1] npx tsx scripts/manual/smoke/smoke-m5491-first-paint.mts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix, seedChat } from "../smoke-fixture/index.mts";
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";          // a picture doesn't wait for the page's fonts, so not for its style sheets either
const OUT = process.env.OUT!, JUDGE = process.env.JUDGE === "1"; mkdirSync(OUT, { recursive: true });
const NAME = "report-writer-t100000000000000001", SHOWN = "Report Writer";
const fx = await bootFixture({ port: 0, roster: [{ name: NAME, displayName: SHOWN, backend: "claude-code" }, { name: "helper", displayName: "Helper", backend: "codex" }] as any });
fx.seedTheme(NAME, { accent: "#d9a13b", colors: { dark: { bg: "#18140c", surface: "#2a2318", text: "#f2e9d8", text2: "#cdbf9f", accent: "#d9a13b", agentBubble: "#221c12" }, light: { bg: "#fffaf0", surface: "#f5ecd9", text: "#1d1608", text2: "#5c4a26", accent: "#8a5a00", agentBubble: "#fbf3e2" } } });
await seedChat(fx, [NAME] as any, 29);          // the last one is a message; its "status" rows lack the server's mark for one between agents, so the copy leaves them out
/** Said, never judged: when the first frame came depends on the machine and on what WebKit has in memory. What a person sees is judged. */
const note = (what: string, seen: unknown) => console.log(`note ${what} — ${JSON.stringify(seen)}`);
let bad = 0; const ok = (what: string, pass: boolean, seen?: unknown) => { if (!pass) bad++; console.log(`${pass ? "ok  " : "FAIL"} ${what}${seen === undefined ? "" : ` — ${JSON.stringify(seen)}`}`); };

/**
 * In the page: one line per frame that differs from the one before, read as it is about to be painted. An observer made in the frame's own callback runs
 * after the layout and after every observer the app has, so also after the chat's scroll to its end, and before the paint.
 */
const RECORD = `(() => { const log = (window.__frames = []); let last = "";
  const colour = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && c !== "transparent" && !/, 0\\)$/.test(c)) return c; } return "none"; };
  const seen = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden" ? e : null; };
  const at = (e, side) => (e ? Math.round(e.getBoundingClientRect()[side]) : null);
  const read = (ms) => { const msgs = [...document.querySelectorAll(".p-chat .msg[data-key]")], newest = msgs.at(-1), head = seen(".panel-head") || seen(".fp-head") || seen(".sk-boot-head"), box = seen(".composer-box") || seen(".fp-box");
      const now = { first: !!seen(".fp") || !!seen(".sk-boot"), head: head ? colour(head) : null, headH: head ? Math.round(head.getBoundingClientRect().height) : null, title: seen(".panel-head h1")?.textContent.trim() ?? null, search: !!seen(".panel-head .sb-search"),
        middle: colour(seen(".chat-main") || seen(".chat-to-come") || seen(".fp") || document.body), messages: msgs.length, newest: newest?.dataset.key ?? null, bottom: at(newest, "bottom"), box: at(box, "top"), boxColour: box ? colour(box) : null,
        composer: !!seen(".p-chat textarea"), tools: document.querySelectorAll(".p-chat .msg.agent .msg-tools").length, kept: !!seen(".kept-line"), accent: getComputedStyle(document.querySelector(".p-chat") || document.documentElement).getPropertyValue("--accent").trim() };
      const s = JSON.stringify(now); if (s !== last) { last = s; log.push({ ms, ...now }); } };
  const frame = () => { requestAnimationFrame(frame); if (!document.body) return; const ms = Math.round(performance.now()), eye = new ResizeObserver(() => { eye.disconnect(); read(ms); }); eye.observe(document.body); };
  requestAnimationFrame(frame); })();`;
const LATE = Number(process.env.LATE_MS ?? 120), ANSWER = Number(process.env.ANSWER_MS ?? 900), wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ASSETS = (u: URL) => u.pathname.startsWith("/assets/") || u.pathname.startsWith("/ui/js/"), DATA = (u: URL) => ["/ui/history", "/ui/themes", "/ui/events", "/ui/stream"].includes(u.pathname);
/** When the page's first style sheet was there, in ms from its start; -1: none yet. */
const sheetAt = (p: any) => p.evaluate("(() => { const e = performance.getEntriesByType('resource').filter((x) => /[.]css/.test(x.name) && x.responseEnd > 0).map((x) => Math.round(x.responseEnd)); return e.length ? Math.min(...e) : -1; })()") as Promise<number>;
const settled = async (p: any) => { await p.waitForFunction(() => !document.querySelector(".kept-line") && !!document.querySelector(".p-chat .msg[data-key]") && !!document.querySelector(".p-chat textarea"), null, { timeout: 20_000 }); await wait(1_200); };
/** `slow`: no file is ever stored, so each is asked for again and held LATE ms (a first visit, or after an update). Else the browser has them from the visit before. */
const newContext = fx.browser.newContext.bind(fx.browser); let slow = false, late = 0;
(fx.browser as any).newContext = async (o: any) => { const ctx = await newContext(o); if (slow) await ctx.route(ASSETS, async (r: any) => {
  try { const res = await r.fetch(); await wait(late); await r.fulfill({ response: res, headers: { ...res.headers(), "cache-control": "no-store" } }); } catch { /* the page is gone */ } }); return ctx; };

/** What one visit showed, frame by frame. */
async function judge(p: any, c: any, tag: string) {
  const frames = await p.evaluate("window.__frames") as any[], v = await p.evaluate("window.__csp || []") as string[], paint = await p.evaluate(() => Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1)), end = frames.at(-1), sheet = await sheetAt(p);
  // As text: tsx gives a named function in here a helper that the page doesn't have.
  const links = await p.evaluate(`(() => { const l = [...document.querySelectorAll('link[rel="stylesheet"]')];
    return { body: l.filter((x) => !document.head.contains(x)).length, order: ["tokens", "app", "loading", "chat-work-bar"].map((n) => l.findIndex((x) => x.getAttribute("href").includes("/" + n + ".css"))) }; })()`) as { body: number; order: number[] };
  writeFileSync(join(OUT, `${tag}-frames.json`), JSON.stringify(frames, null, 1)); for (const f of frames) console.log("    ", JSON.stringify(f));
  const chat = frames.filter((f) => f.title !== null), titles = [...new Set(chat.map((f) => f.title))], shown = frames.filter((f) => f.messages > 0), drawn = frames.filter((f) => f.head);
  const same = (rows: any[], k: string) => [...new Set(rows.map((f) => f[k]))];
  console.log(`     first frame ${frames[0]?.ms} ms, first style sheet ${sheet} ms, first contentful paint ${paint} ms, messages ${shown[0]?.ms} ms, final ${end?.ms} ms`);
  note(slow ? "were the style sheets held back" : "did the browser have the style sheets", { yes: slow ? sheet >= LATE : sheet >= 0 && sheet < LATE, sheet });
  ok("the raw id is never the title", !titles.some((t) => t.includes(NAME)), titles); ok("no search icon that goes again", c.device !== "phone" || !chat.some((f) => f.search));
  ok("the header's and the middle's colours are the final ones from the first frame", same(drawn, "head").length === 1 && same(drawn, "middle").length === 1, { head: same(drawn, "head"), middle: same(drawn, "middle") });
  ok("the accent is the agent's as soon as there are messages", same(shown, "accent").length === 1, same(shown, "accent")); ok("the box is there with the messages", shown.every((f) => f.composer));
  const kept = shown.filter((f) => f.newest === end.newest); ok("the newest message does not move", same(kept, "bottom").length === 1, same(kept, "bottom")); ok("nor the box", same(drawn.filter((f) => f.box !== null), "box").every((y) => Math.abs(y - end.box) <= 1), same(drawn, "box"));
  ok("nor the header's height", same(drawn, "headH").length === 1, same(drawn, "headH")); ok("no blocked script or style", v.length === 0, v);
  ok("the first frame is the page's own", !!frames[0]?.first); note("the first frame", { frame: frames[0]?.ms, sheet });
  ok("the style sheets end in the head, in their order, so that what is linked later wins", links.body === 0 && links.order.every((x: number, k: number) => x >= 0 && (!k || x > links.order[k - 1])), links);
}

for (const c of matrix(process.env.CASES ?? "phone-dark-zh-TW,phone-light-en,desk-dark-en")) for (const way of ["slow", "stored"]) {
  const tag = `${c.device}-${c.theme}-${c.lang}-${way}`; slow = way === "slow"; late = 0; const { ctx, page } = await fx.page(c, { path: `/ui/chat/${encodeURIComponent(NAME)}` }); console.log(`\n== ${tag}`);
  await page.waitForSelector(".p-chat textarea", { timeout: 20_000 }); await page.waitForSelector(".p-chat .msg[data-key]"); await wait(5_500);          // seen, kept and remembered
  // The next visits, from the app's start address, like the home-screen app; the server's answers take ANSWER ms. Measured without a picture: taking one
  // slows the page down, and in WebKit it adds a style of its own, which the page's policy reports.
  await ctx.addInitScript({ content: RECORD }); late = LATE;
  await ctx.route(DATA, async (r: any) => { await wait(ANSWER); await r.continue().catch(() => {}); });
  const visit = async (p: any) => { await p.goto(`${fx.base}/ui`, { waitUntil: "commit" }); await settled(p); };
  if (!slow) await visit(page);                                                      // the same page again has the files
  await visit(page); await judge(page, c, tag);
  if (slow) {
    // The very first frame, in a page of its own: no style sheet and no script arrives while the picture is taken. Then the start as a row of pictures.
    late = 3_000; const p = await ctx.newPage(); await p.goto(`${fx.base}/ui`, { waitUntil: "commit" }); await wait(700);
    const first = await p.screenshot({ timeout: 1_500 }).catch(() => null), there = await sheetAt(p); if (first) writeFileSync(join(OUT, `${tag}-first.png`), first);
    console.log(`     picture of the first frame: ${first ? "taken" : "not possible"}, ${there < 0 ? "before any style sheet" : `NOT held: a style sheet was there after ${there} ms`}`); late = LATE;
    const q = await ctx.newPage(), go = q.goto(`${fx.base}/ui`, { waitUntil: "commit" }).catch(() => {}), t0 = Date.now(); await go;
    for (let k = 0; k < 10; k++) { try { const png = await q.screenshot({ timeout: 3_000 }); writeFileSync(join(OUT, `${tag}-${String(Date.now() - t0).padStart(5, "0")}.png`), png); } catch { /* the page is moving on */ } await wait(120); }
  }
  await ctx.close();
}
console.log(bad ? `\n${bad} differ` : "\nall ok"); await fx.close(); process.exit(JUDGE && bad ? 1 : 0);
