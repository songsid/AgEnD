/**
 * M-5884: a phone's line above the box never cuts the context's percentage. Its words are parts of their own, so the style sheet can let them go whole,
 * one after the other; all of them stay in the page. Where they go is the browser's to work out: measured there (the PR), not here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const css = readFileSync(join(import.meta.dirname, "..", "src/ui/shared/chat-work-bar.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }), calls: string[] = [];
let auth: Record<string, unknown> = {}, asked: Record<string, unknown> = {};                 // what the server says of this browser, and to Authorize
const answer = async (path?: unknown, init?: any) => reply(!String(path).startsWith("/ui/authorization") ? {} : init?.method === "POST" ? asked : auth);
let p: AppPage | null = null, chat: any;
beforeAll(async () => {
  // @ts-expect-error -- a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const dom = installDom({ storage: { agend_tour_done: "1" } }); (globalThis as any).fetch = answer;
  // @ts-expect-error -- a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: (path: string) => { calls.push(path); return new Promise(() => {}); } } }); dom.restore();
});
afterEach(async () => { await p?.unmount(); (await import("/assets/app-i18n.js")).setLang("en", { store: false }); (await import("/assets/web-authorize.js")).resetWebAuthorization(); p?.restore(); p = null; calls.length = 0; auth = {}; asked = {}; });
const line = async (inst: Record<string, unknown>, lang = "en") => {
  p = page({ url: `http://127.0.0.1:19280/ui/chat/dev-${lang.toLowerCase()}`, storage: { agend_tour_done: "1" }, matchNarrow: true }); (globalThis as any).fetch = answer; (await import("/assets/app-i18n.js")).setLang(lang, { store: false });
  const { startRouter } = await import("/assets/app-nav.js"), { applyStatus } = await import("/assets/app-store.js"), { Shell } = await import("/assets/app-shell.js");
  startRouter(p.window); applyStatus({ instances: [{ name: `dev-${lang.toLowerCase()}`, status: "running", backend: "claude-code", model: "opus", effort: "high", context_pct: 72, ...inst }] });
  await p.mount(h(Shell, { panels: new Map([["chat", { load: async () => chat.ChatPanel }]]), onNewInstance() {} })); await settle(8);
  return (sel: string) => p!.root.querySelector(`.p-chat ${sel}`) as any;
};
const parts = (el: any) => [...el.children].map((c: any) => c.textContent);

it("working: the word, the time and the percentage are three parts, in reading order, the separator with the part before it", async () => {
  const $ = await line({ execution_state: "working" }), fit = $(".chat-meta-doing .chat-meta-fit"), said = parts(fit);
  expect(said.at(-1)).toBe("72%"); expect(said[0]).toMatch(/^Working( · | )$/); expect(said.join("")).toMatch(/^Working( \d+:\d\d)? · 72%$/);
});
it.each([["stuck", /^Looks stuck/], ["idle", /^Opus · high$/]])("%s: the text may be cut, the percentage is beside it, not in it", async (execution_state, text) => {
  const $ = await line({ execution_state }), [cut, pct, ...rest] = parts($(".chat-meta-left .chat-meta-text"));
  expect(cut).toMatch(text); expect(cut).not.toContain("%"); expect(pct).toBe(" · 72%"); expect(rest).toEqual([]); expect($(".chat-meta-doing")).toBeNull();
});
it("no percentage known: no empty part, no separator left over", async () => {
  const $ = await line({ execution_state: "working", context_pct: null }); expect($(".chat-meta-fit").textContent).toMatch(/^Working( \d+:\d\d)?$/);
});
it.each([["en", "Stop", " reply"], ["zh-TW", "停止", "回覆"]])("Stop is a word and its rest (%s), and still stops", async (lang, word, rest) => {
  const $ = await line({ execution_state: "working" }, lang), stop = $(".chat-meta-stop"); expect(parts(stop)).toEqual([word, rest]);
  fire(stop, "click"); await settle(4); expect(calls).toContain(`/ui/cancel/dev-${lang.toLowerCase()}`);
});
it.each([["sent", { ok: true, expiresInMs: 300_000 }, "Sent — confirm it in your DM within 5 minutes.", "pending"], ["refused", { ok: false, refusal: "dm_unavailable" }, "Couldn't send you a DM. Open your DMs with the bot, then try again.", "none"]])(
  "Authorize, %s: the answer has a line of its own, not the working line's room, and can be closed", async (_, body, said, state) => {
    auth = { state: "none", reason: "not_authorized" }; asked = body; const $ = await line({ execution_state: "working" }); expect($(".chat-meta-said")).toBeNull();
    fire($(".chat-meta .webauth-ask"), "click"); await settle(8);
    const own = $(".work-line > .chat-meta-said"); expect(own.querySelector('[role="status"]').textContent).toBe(said); expect($(".chat-meta .webauth-notice")).toBeNull(); expect($(".chat-meta .webauth-row").dataset.state).toBe(state);
    const close = own.querySelector("button"); expect(close.getAttribute("aria-label")).toBe("Dismiss"); fire(close, "click"); await settle(4); expect($(".chat-meta-said")).toBeNull(); expect($(".chat-meta .webauth-row").dataset.state).toBe(state);
  });
/** Every word 40 px, everything else on the line 100; the line as wide as asked. */
const shown = async (inst: Record<string, unknown>, width: number, lang = "en") => {
  const $ = await line(inst, lang), row = $(".work-line"), words = () => [...row.querySelectorAll(".chat-meta-word, .chat-meta-time, .chat-meta-more, .webauth-more"), row.querySelector(".focus-switch > span"), row.querySelector(".webauth-ask")?.parentElement.querySelector(".note")].filter(Boolean) as any[];
  $(".chat-meta").getBoundingClientRect = () => ({ right: 100 + 40 * words().filter((w) => !w.hasAttribute("data-gone")).length }); row.getBoundingClientRect = () => ({ right: width });
  chat.fitPhoneLine(row); return words().filter((w) => !w.hasAttribute("data-gone")).map((w) => w.textContent.trim());
};
it("the words that fit are shown, the most needed first: Not verified, Focus, reply, the time, Working", async () => {
  auth = { state: "none", reason: "not_authorized" }; const inst = { execution_state: "working" }, all = ["Not verified ·", "Focus", "reply"];
  for (const [i, width] of [[0, 139], [1, 140], [2, 180], [3, 220]] as const) { expect((await shown(inst, width)).sort(), String(width)).toEqual(all.slice(0, i).sort()); await p!.unmount(); p!.restore(); (await import("/assets/web-authorize.js")).resetWebAuthorization(); }
  const $ = await line(inst); expect($(".webauth-ask").textContent).toBe("Authorize");
});
it("a word that doesn't fit leaves its room to the next that does, and room that comes back brings the words back", async () => {
  auth = { state: "none", reason: "not_authorized" }; const $ = await line({ execution_state: "working" }), row = $(".work-line"), note = $(".webauth-row .note"), focus = $(".focus-switch > span"), more = $(".chat-meta-more");
  const w = new Map<any, number>([[note, 90], [focus, 30], [more, 40]]); let width = 145;
  $(".chat-meta").getBoundingClientRect = () => ({ right: 100 + [...w].reduce((n, [el, px]) => n + (el.hasAttribute("data-gone") ? 0 : px), 0) }); row.getBoundingClientRect = () => ({ right: width });
  const gone = () => [note, focus, more].map((el) => el.hasAttribute("data-gone")); chat.fitPhoneLine(row); expect(gone()).toEqual([true, false, true]); width = 500; chat.fitPhoneLine(row); expect(gone()).toEqual([false, false, false]);
});
it("the agent starts, then looks stuck: Authorize's answer stays, and nothing keeps a mark that was another word's", async () => {
  auth = { state: "none", reason: "not_authorized" }; asked = { ok: false, refusal: "dm_unavailable" }; const $ = await line({ execution_state: "idle" }), right = $(".chat-meta-right"), { applyStatus } = await import("/assets/app-store.js");
  const be = async (execution_state: string) => { applyStatus({ instances: [{ name: "dev-en", status: "running", backend: "claude-code", model: "opus", effort: "high", context_pct: 72, execution_state }] }); await settle(8); };
  fire($(".webauth-ask"), "click"); await settle(8); expect($(".chat-meta-said")).toBeTruthy(); await be("working"); expect($(".chat-meta-fit")).toBeTruthy(); expect($(".chat-meta-right")).toBe(right); expect($(".chat-meta-said")).toBeTruthy();
  for (const w of $(".chat-meta-fit").children) w.setAttribute("data-gone", ""); await be("stuck"); expect($(".chat-meta-left").textContent).toMatch(/^Looks stuck.* · 72%$/); expect($(".chat-meta-left [data-gone]")).toBeNull();
  $(".chat-meta-cut").setAttribute("data-gone", ""); chat.fitPhoneLine($(".work-line")); expect($(".chat-meta-cut").hasAttribute("data-gone")).toBe(false);
});
it("web authority off: Settings may give way, Not verified and its reason stay", async () => {
  auth = { state: "none", reason: "disabled" }; const $ = await line({ execution_state: "working" }), row = $(".work-line"); $(".chat-meta").getBoundingClientRect = () => ({ right: 2 }); row.getBoundingClientRect = () => ({ right: 1 });
  chat.fitPhoneLine(row); expect($(".webauth-more").hasAttribute("data-gone")).toBe(true); expect($(".webauth-why").hasAttribute("data-gone")).toBe(false); expect($(".webauth-why").textContent).toBe("Not verified");
});
it("the style sheet: a word that is gone takes no room but stays in the page, and the percentage never shrinks", () => {
  const rule = (sel: string) => { const i = css.indexOf(`  ${sel} {`); expect(i, sel).toBeGreaterThan(-1); return css.slice(i, css.indexOf("}", i)); };
  const gone = rule(".work-line:has(> .chat-meta) [data-gone]:not(:focus-within)"); expect(gone).toMatch(/position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset\(50%\);/); expect(gone).not.toMatch(/display|visibility/);
  expect(rule(".chat-meta-text")).toContain("grid-template-columns: minmax(0, max-content) auto;"); expect(rule(".work-line:has(> .chat-meta)")).toContain("grid-template-columns: minmax(min-content, 1fr);");
  expect(rule(".work-line:has(> .chat-meta):has(> .subagent-progress)")).toContain("max-content minmax(min-content, 1fr)");
  // The leader's condition: without "Not verified ·", Authorize is there in its amber.
  expect(rule(".chat-meta-right .webauth-row :is(button, a)")).toMatch(/min-width: var\(--tap\);[^}]*color: var\(--warn\)/);
  expect(rule(".chat-meta-said")).toMatch(/order: -1; grid-column: 1 \/ -1;/); expect(rule(".chat-meta-said-close")).toMatch(/min-width: var\(--tap\); min-height: var\(--tap\);/);
});
it("M-5936: the running time a second further, as long as before, needs no measuring; anything else does", () => {
  const change = (cls: string, was: string, now: string, type = "characterData") => ({ type, oldValue: was, target: { data: now, parentElement: { classList: { contains: (c: string) => c === cls } } } });
  const only = (...c: unknown[]) => (chat as any).onlyTimeMoved(c);
  expect([only(change("chat-meta-time", "0:12", "0:13")), only(change("chat-meta-time", "0:59", "1:00"))]).toEqual([true, true]);
  expect(only(change("chat-meta-time", "9:59", "10:00")), "a digit more").toBe(false);
  expect(only(change("chat-meta-word", "Work", "Stop")), "another word").toBe(false);
  expect(only(change("chat-meta-time", "0:12", "0:13"), change("chat-meta-time", "", "", "childList")), "something came or went").toBe(false);
  expect([only(), (chat as any).onlyTimeMoved(undefined)], "nothing said: measure").toEqual([false, false]);
  expect(css, "digits of one width").toContain(".chat-meta-time { font-variant-numeric: tabular-nums; }");
});
