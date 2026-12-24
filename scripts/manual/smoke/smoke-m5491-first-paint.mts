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
let bad = 0; const ok = (what: string, pass: boolean, seen?: unknown) => { if (!pass) bad++; console.log(`${pass ? "ok  " : "FAIL"} ${what}${seen === undefined ? "" : ` — ${JSON.stringify(seen)}`}`); };

/**
 * In the page: one line per painted frame that differs from the one before. Read right after the paint (a message sent from the frame's callback): in the
 * callback itself the chat isn't laid out yet, and its scroll to the end, which comes with the layout, looked like a jump. `late`: how long after the callback.
 */
const RECORD = `(() => { const log = (window.__frames = []), after = new MessageChannel(); let last = "", asked = 0;
  const colour = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && c !== "transparent" && !/, 0\\)$/.test(c)) return c; } return "none"; };
  const seen = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden" ? e : null; };
  const at = (e, side) => (e ? Math.round(e.getBoundingClientRect()[side]) : null);
  after.port1.onmessage = () => { const late = Math.round(performance.now() - asked); if (document.body) { const msgs = [...document.querySelectorAll(".p-chat .msg[data-key]")], newest = msgs.at(-1), head = seen(".panel-head") || seen(".fp-head") || seen(".sk-boot-head"), box = seen(".composer-box") || seen(".fp-box");
      const now = { first: !!seen(".fp") || !!seen(".sk-boot"), head: head ? colour(head) : null, headH: head ? Math.round(head.getBoundingClientRect().height) : null, title: seen(".panel-head h1")?.textContent.trim() ?? null, search: !!seen(".panel-head .sb-search"),
        middle: colour(seen(".chat-main") || seen(".chat-to-come") || seen(".fp") || document.body), messages: msgs.length, newest: newest?.dataset.key ?? null, bottom: at(newest, "bottom"), box: at(box, "top"), boxColour: box ? colour(box) : null,
        composer: !!seen(".p-chat textarea"), tools: document.querySelectorAll(".p-chat .msg.agent .msg-tools").length, kept: !!seen(".kept-line"), accent: getComputedStyle(document.querySelector(".p-chat") || document.documentElement).getPropertyValue("--accent").trim() };
      const s = JSON.stringify(now); if (s !== last) { last = s; log.push({ ms: Math.round(asked), late, ...now }); } } requestAnimationFrame(frame); };
  const frame = () => { asked = performance.now(); after.port2.postMessage(0); };
  requestAnimationFrame(frame); })();`;
const LATE = Number(process.env.LATE_MS ?? 120), ANSWER = Number(process.env.ANSWER_MS ?? 900), wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const c of matrix(process.env.CASES ?? "phone-dark-zh-TW,phone-light-en,desk-dark-en")) {
  const tag = `${c.device}-${c.theme}-${c.lang}`, { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${encodeURIComponent(NAME)}` }); console.log(`\n== ${tag}`);
  await page.waitForSelector(".p-chat textarea", { timeout: 20_000 }); await page.waitForSelector(".p-chat .msg[data-key]"); await wait(5_500);          // seen, kept and remembered
  // The next visit, as a phone on a slow line: from the app's start address, like the home-screen app. Measured first without a picture: taking one slows the
  // page down, and in WebKit it adds a style of its own, which the page's policy reports. Then once more for the pictures.
  await ctx.addInitScript({ content: RECORD });
  await ctx.route((u: URL) => u.pathname.startsWith("/assets/") || u.pathname.startsWith("/ui/js/"), async (r: any) => { await wait(LATE); await r.continue().catch(() => {}); });
  await ctx.route((u: URL) => ["/ui/history", "/ui/themes", "/ui/events", "/ui/stream"].includes(u.pathname), async (r: any) => { await wait(ANSWER); await r.continue().catch(() => {}); });
  const settled = async () => { await page.waitForFunction(() => !document.querySelector(".kept-line") && !!document.querySelector(".p-chat .msg[data-key]") && !!document.querySelector(".p-chat textarea"), null, { timeout: 20_000 }); await wait(1_200); };
  await page.goto(`${fx.base}/ui`, { waitUntil: "commit" }); await settled();
  const frames = await page.evaluate("window.__frames") as any[], v = await csp(), paint = await page.evaluate(() => Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1)), end = frames.at(-1);
  const sheet = await page.evaluate(() => Math.round(performance.getEntriesByType("resource").find((e) => e.name.includes("/app.css") && (e as any).responseEnd > 0)?.responseEnd ?? -1)) as number;
  // As text: tsx gives a named function in here a helper that the page doesn't have.
  const links = await page.evaluate(`(() => { const l = [...document.querySelectorAll('link[rel="stylesheet"]')];
    return { body: l.filter((x) => !document.head.contains(x)).length, order: ["tokens", "app", "loading", "chat-work-bar"].map((n) => l.findIndex((x) => x.getAttribute("href").includes("/" + n + ".css"))) }; })()`) as { body: number; order: number[] };
  const go = page.goto(`${fx.base}/ui`, { waitUntil: "commit" }).catch(() => {}), t0 = Date.now(), shots: Array<[number, Buffer]> = [];
  await go; for (let k = 0; k < 14; k++) { try { shots.push([Date.now() - t0, await page.screenshot({ timeout: 3_000 })]); } catch { /* the page is moving on */ } await wait(120); }
  // The very first frame, held: no style sheet and no script arrives while the picture is taken.
  await ctx.route((u: URL) => u.pathname.startsWith("/assets/") || u.pathname.startsWith("/ui/js/"), async (r: any) => { await wait(2_500); await r.continue().catch(() => {}); });
  await page.goto(`${fx.base}/ui`, { waitUntil: "commit" }); await wait(700);
  const first = await page.screenshot({ timeout: 1_500 }).catch(() => null); if (first) writeFileSync(join(OUT, `${tag}-first.png`), first);
  const bare = await page.evaluate("performance.getEntriesByType('resource').filter((e) => /[.]css/.test(e.name) && e.responseEnd > 0).length") as number;
  console.log(`     picture of the first frame: ${first ? "taken" : "not possible"}, style sheets there by then: ${bare}`);
  for (const [ms, png] of shots) writeFileSync(join(OUT, `${tag}-${String(ms).padStart(5, "0")}.png`), png); writeFileSync(join(OUT, `${tag}-frames.json`), JSON.stringify(frames, null, 1));
  for (const f of frames) console.log("    ", JSON.stringify(f));
  const chat = frames.filter((f) => f.title !== null), titles = [...new Set(chat.map((f) => f.title))], shown = frames.filter((f) => f.messages > 0), drawn = frames.filter((f) => f.head);
  const same = (rows: any[], k: string) => [...new Set(rows.map((f) => f[k]))];
  console.log(`     first frame ${frames[0]?.ms} ms, first contentful paint ${paint} ms, messages ${shown[0]?.ms} ms, final ${end?.ms} ms, read at most ${Math.max(...frames.map((f) => f.late))} ms after its frame`);
  ok("the raw id is never the title", !titles.some((t) => t.includes(NAME)), titles); ok("no search icon that goes again", c.device !== "phone" || !chat.some((f) => f.search));
  ok("the header's and the middle's colours are the final ones from the first frame", same(drawn, "head").length === 1 && same(drawn, "middle").length === 1, { head: same(drawn, "head"), middle: same(drawn, "middle") });
  ok("the accent is the agent's as soon as there are messages", same(shown, "accent").length === 1, same(shown, "accent")); ok("the box is there with the messages", shown.every((f) => f.composer));
  const kept = shown.filter((f) => f.newest === end.newest); ok("the newest message does not move", same(kept, "bottom").length === 1, same(kept, "bottom")); ok("nor the box", same(drawn.filter((f) => f.box !== null), "box").every((y) => Math.abs(y - end.box) <= 1), same(drawn, "box"));
  ok("nor the header's height", same(drawn, "headH").length === 1, same(drawn, "headH")); ok("no blocked script or style", v.length === 0, v);
  ok("the first frame doesn't wait for the style sheets", frames[0]?.first && sheet > 0 && frames[0].ms < sheet, { frame: frames[0]?.ms, sheet });
  ok("the style sheets end in the head, in their order, so that what is linked later wins", links.body === 0 && links.order.every((x: number, k: number) => x >= 0 && (!k || x > links.order[k - 1])), links); await ctx.close();
}
console.log(bad ? `\n${bad} differ` : "\nall ok"); await fx.close(); process.exit(JUDGE && bad ? 1 : 0);
