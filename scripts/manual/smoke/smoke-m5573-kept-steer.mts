// M-5573: a chat drawn from the browser's saved copy and then from the server's answer, in a real browser: messages that waited for the agent, were
// interjected or still wait stand in the same place, with the same marks and the same height. Every frame is read from inside the page. Made-up fleet, loopback only.
//   PW_ENGINE=webkit PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir for the pictures> [JUDGE=1] npx tsx scripts/manual/smoke/smoke-m5573-kept-steer.mts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix } from "../smoke-fixture/index.mts";
const OUT = process.env.OUT!, JUDGE = process.env.JUDGE === "1", ANSWER = Number(process.env.ANSWER_MS ?? 900); mkdirSync(OUT, { recursive: true });
const IDLE = "report-writer-t100000000000000001", BUSY = "release-notes-t100000000000000002";
const fx = await bootFixture({ port: 0, roster: [{ name: IDLE, displayName: "Report Writer", backend: "antigravity" }, { name: BUSY, displayName: "Release Notes", backend: "antigravity" }] as any });
let bad = 0; const ok = (what: string, pass: boolean, seen?: unknown) => { if (!pass) bad++; console.log(`${pass ? "ok  " : "FAIL"} ${what}${seen === undefined ? "" : ` — ${JSON.stringify(seen)}`}`); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Both agents run over ACP; one of them is working. Nothing is started: the page only reads it.
for (const n of [IDLE, BUSY]) fx.fm.fleetConfig.instances[n].cli_adapter = "acp";
fx.fm.instanceRunsAcp = (n: string) => n === IDLE || n === BUSY; const state = fx.fm.getInstanceExecutionState?.bind(fx.fm); fx.fm.getInstanceExecutionState = (n: string) => (n === BUSY ? "working" : n === IDLE ? "idle" : state?.(n) ?? null);
// The turns as they happened: typed at `at` seconds, handed over at `sent`.
const hist = fx.fm.webChatHistory, T0 = Date.now() - 3_600_000, ts = (s: number) => new Date(T0 + s * 1000).toISOString();
for (const n of [IDLE, BUSY]) {
  let k = 0; const user = (text: string, at: number, more: any = {}) => { const messageId = `web-m5573-${n.slice(0, 6)}-${++k}`; const m = hist.record({ instance: n, sender: "Sam", text, ts: ts(at), messageId, ...more }); return { m, messageId }; }, agent = (text: string, at: number) => hist.record({ instance: n, sender: n === IDLE ? "Report Writer" : "Release Notes", role: "agent", text, ts: ts(at) });
  for (let i = 0; i < 4; i++) { const u = user(`Please check section ${i + 1} of the report.`, i * 60); hist.setDelivery(n, u.messageId, "delivered"); agent(`Section ${i + 1} is fine. Two numbers were rounded differently; I corrected them.`, i * 60 + 30); }
  const first = user("Now write the summary.", 300); hist.setDelivery(n, first.messageId, "delivered");
  const waited = user("And add a table with the totals.", 310); hist.setDelivery(n, waited.messageId, "queued"); hist.setDelivery(n, waited.messageId, "delivered"); waited.m.sentAt = ts(345);
  const added = user("Keep it under one page.", 320, { steer: "added" }); hist.setDelivery(n, added.messageId, "delivered");
  agent("The summary is done and fits on one page.", 340); agent("The table with the totals is in.", 380);
  if (n === BUSY) { const w = user("Then send me the final version.", 400); hist.setDelivery(n, w.messageId, "queued"); }
}
/** In the page: each frame's messages as [key, top, height, marks], read when it is about to be painted. */
const RECORD = `(() => { const log = (window.__frames = []); let last = "";
  const read = (ms) => { const now = { kept: !!document.querySelector(".kept-line"), work: document.querySelectorAll(".p-chat .thread [class*=act-group], .p-chat .thread .activity").length, buttons: document.querySelectorAll(".p-chat .msg button.send-now").length,
      rows: [...document.querySelectorAll(".p-chat .msg[data-key]")].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.key, Math.round(r.top * 10) / 10, Math.round(r.height * 10) / 10, [...e.querySelectorAll(".steer-mark, .queue-mark")].map((x) => x.textContent).join("|")]; }) };
      const s = JSON.stringify(now); if (now.rows.length && s !== last) { last = s; log.push({ ms, ...now }); } };
  const frame = () => { requestAnimationFrame(frame); if (!document.body) return; const ms = Math.round(performance.now()), eye = new ResizeObserver(() => { eye.disconnect(); read(ms); }); eye.observe(document.body); };
  requestAnimationFrame(frame); })();`;
// The answers come late from the server itself: a delay set in the browser missed the page's requests in some sessions (probably once the app's service worker is there).
let hold = false; const DATA = new Set(["/ui/history", "/ui/themes", "/ui/events", "/ui/stream"]), srv = fx.fm.healthServer, answers = srv.listeners("request") as Array<(...a: any[]) => void>; srv.removeAllListeners("request");
srv.on("request", (req: any, res: any) => { const go = () => { for (const f of answers) f.call(srv, req, res); }; if (hold && DATA.has(String(req.url).split("?")[0]!)) setTimeout(go, ANSWER); else go(); });
for (const c of matrix(process.env.CASES ?? "phone-light-en,phone-dark-zh-TW,desk-light-zh-TW")) for (const [n, way] of [[IDLE, "idle"], [BUSY, "busy"]] as const) {
  const tag = `${c.device}-${c.theme}-${c.lang}-${way}`, path = `/ui/chat/${encodeURIComponent(n)}`, { ctx, page } = await fx.page(c, { path }); console.log(`\n== ${tag}`);
  await page.waitForSelector(".p-chat .steer-mark", { timeout: 20_000 }); await wait(4_500);                    // seen, and kept
  await ctx.addInitScript({ content: RECORD }); hold = true;
  await page.goto(fx.base + path, { waitUntil: "commit" }); await page.waitForSelector(".p-chat .msg[data-key]"); await page.screenshot({ path: join(OUT, `${tag}-1-copy.png`) });
  await page.waitForFunction(() => !document.querySelector(".kept-line") && !!document.querySelector(".p-chat .msg[data-key]"), null, { timeout: 20_000 }); await wait(1_200); hold = false;
  await page.screenshot({ path: join(OUT, `${tag}-2-server.png`) });
  const frames = await page.evaluate("window.__frames") as any[], kept = frames.filter((f) => f.kept), answer = await page.evaluate("Math.round(performance.getEntriesByType('resource').find((e) => e.name.includes('/ui/history'))?.duration ?? 0)") as number;
  const end = frames.at(-1); writeFileSync(join(OUT, `${tag}-frames.json`), JSON.stringify(frames, null, 1));
  const by = (f: any, i: number) => JSON.stringify(f.rows.map((r: any) => r[i])), moved = (f: any) => Math.max(0, ...f.rows.map((r: any) => { const e = end.rows.find((x: any) => x[0] === r[0]); return e ? Math.abs(e[1] - r[1]) : 9999; }));
  const taller = (f: any) => f.rows.flatMap((r: any) => { const e = end.rows.find((x: any) => x[0] === r[0]); return e && Math.abs(e[2] - r[2]) > 0.5 ? [[r[0], r[2], e[2]]] : []; });
  ok("the copy was on screen before the answer", kept.length > 0, { answer, frames: frames.length, kept: kept.length });
  ok("the same order from the copy as from the server", frames.every((f) => by(f, 0) === by(end, 0))); ok("the same marks", frames.every((f) => by(f, 3) === by(end, 3)), end.rows.map((r: any) => r[3]).filter(Boolean));
  ok("every message has its final height", frames.every((f) => taller(f).length === 0), frames.flatMap(taller).slice(0, 4)); ok("no button on a message from the copy", kept.every((f) => f.buttons === 0));
  if (way === "idle") ok("no message moves", frames.every((f) => moved(f) <= 0.5), Math.max(...frames.map(moved)));
  else { ok("'Send now' is there once the server has answered", end.buttons === 1, end.buttons); console.log(`     moved at most ${Math.max(...frames.map(moved))} px (said, not judged: the running turn's own block comes in above the waiting message)`); }
  await ctx.close();
}
console.log(bad ? `\n${bad} differ` : "\nall ok"); await fx.close(); process.exit(JUDGE && bad ? 1 : 0);
