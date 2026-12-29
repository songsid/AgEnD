/**
 * M-5888 (from the phone walk M-5874): the question card listed its options twice and hid its answers, an answered question
 * didn't say what was chosen, and messages, the reply bar, toasts and the actions sheet named an agent by its id.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";
import { remoteCardChatView, remoteCardPrompt } from "../src/remote-card-prompt.js";
import { setLocale } from "../src/locale.js";

const LONG = "Allow this command and every other command of the same kind for the rest of the session";
const card = (over: Record<string, unknown> = {}) => ({ kind: "question", identity: "q", title: "Permission", question: "Execute `npm run deploy`", page: "options",
  options: [{ n: 1, title: "Allow once", recommended: true, description: "Runs this command only." }, { n: 2, title: LONG, recommended: false, description: null }, { n: 3, title: "Deny", recommended: false, description: null }],
  freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, acpPermission: true, ...over }) as any;

describe("the question card on the dashboard", () => {
  it("its text has the question and who may answer, never the options its buttons already hold", () => {
    const p = remoteCardPrompt("api-gateway", card(), "API gateway");
    expect(p.webMessage).toBe("🔐 API gateway asks for permission to run a tool:\nExecute `npm run deploy`\nOnly a Fleet admin can answer. The agent is waiting.");
    // Nothing the list said is lost: the whole title is on the button (the chat's is cut), and what it means under it.
    expect(p.choices.map((c) => [c.webLabel ?? c.label, c.hint])).toEqual([["1. Allow once (recommended)", "Runs this command only."], [`2. ${LONG}`, undefined], ["3. Deny", undefined]]);
  });
  it("zh-TW: on the dashboard the recommended mark follows the title with no space; Discord and Telegram keep theirs", () => {
    setLocale("zh-TW");
    try {
      const p = remoteCardPrompt("api-gateway", card(), "API gateway");
      expect(p.choices[0]!.webLabel).toBe("1. Allow once（建議）"); expect(p.message).toContain("1. Allow once （建議） — Runs this command only.");
      expect(remoteCardChatView(p, { page: 1 }).message).toContain("1. Allow once （建議） — Runs this command only.");
    } finally { setLocale("en"); }
  });
  it("Discord and Telegram keep the list and the cut buttons", () => {
    const p = remoteCardPrompt("api-gateway", card(), "API gateway"), v = remoteCardChatView(p, { page: 1 });
    expect(p.message).toContain(`2. ${LONG}`); expect(v.message).toContain("1. Allow once (recommended) — Runs this command only.");
    expect(v.choices[1]!.label.length).toBe(60); expect(v.choices.every((c) => Object.keys(c).join() === "action,label")).toBe(true);
  });
  it("a card with its own dashboard form keeps its text", () => {
    expect(remoteCardPrompt("w", card({ usageCreditsPrompt: { reason: "limit" } })).webMessage).toBeUndefined();
    expect(remoteCardPrompt("w", card({ options: [] })).webMessage).toBeUndefined();
  });
});

const pages: AppPage[] = [];
afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } });
/** The Fleet chat on a phone with the agent `docs-site`, shown as "Docs site"; `toasts`: what the page says. */
async function chat() {
  vi.resetModules();
  const harness = await import("./helpers/app-harness.js");
  const p = harness.page({ storage: { agend_tour_done: "1" } }); pages.push(p);
  (globalThis as any).matchMedia = (q: string) => ({ matches: /max-width: 899px|pointer:\s*coarse/.test(q), addEventListener() {}, removeEventListener() {} });
  const app = await import("/assets/app-store.js" as string), nav = await import("/assets/instance-nav.js" as string);
  const panel = await import("/ui/js/panel-chat.js" as string);
  const toasts: string[] = [], subs = new Map<string, Array<(d: any) => void>>();
  const stream = { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
  const messages = [{ boot: "b", id: 1, instance: "docs-site", sender: "docs-site", role: "agent", text: "The page is ready.", ts: new Date().toISOString() }];
  const answers = { wait: false, open: [] as Array<(r: unknown) => void> };                  // wait: each /ui/prompt answers when the test says (an Error: never)
  const fetch = async (path: string) => {
    const r = path === "/ui/prompt" && answers.wait ? await new Promise<unknown>((done) => answers.open.push(done)) : path === "/ui/prompt" ? { answered: true } : path.startsWith("/ui/history") ? { messages } : {};
    if (r instanceof Error) throw r;
    return { ok: true, status: 200, json: async () => r };
  };
  stream.on("status", app.applyStatus);
  const store = panel.boot({ stream, boot: null, deps: { fetch, toast: (text: string) => { toasts.push(text); }, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
  let up = 1;
  const status = (display_name?: string) => stream.emit("status", { uptime: ++up, instances: [
    { name: "docs-site", status: "running", execution_state: "working", backend: "claude-code", ...(display_name ? { display_name } : {}) },
    { name: "api-gateway", status: "running", backend: "claude-code", display_name: "API gateway" }] });
  status("Docs site");
  await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "docs-site" }, navKey: "chat|w" })));
  await settle(10);
  return { p, harness, nav, stream, store, toasts, answers, status, sender: () => p.root.querySelector(".msg.agent .sender")?.textContent };
}

describe("the chat names an agent as its header does", () => {
  it("its messages, also after a rename; the instance name when the person chose that one", async () => {
    const c = await chat();
    expect(c.sender()).toBe("Docs site");
    c.status("Handbook"); await settle(6); expect(c.sender()).toBe("Handbook");
    c.nav.namesStore.set({ primary: "instance" }); await settle(6); expect(c.sender()).toBe("docs-site");
    c.nav.namesStore.set({ primary: "display" }); await settle(6); expect(c.sender()).toBe("Handbook");
    c.status(); await settle(6); expect(c.sender()).toBe("docs-site");
  });
  it("the reply bar, the Stop toast and a question's toast", async () => {
    const c = await chat();
    c.store.startReply("docs-site", { boot: "b", id: 1, sender: "docs-site", text: "The page is ready." }); await settle(6);
    expect(c.p.root.querySelector(".reply-bar .reply-label")!.textContent).toBe("Replying to Docs site");
    await c.store.cancelReply("docs-site"); expect(c.toasts.at(-1)).toBe("Docs site: Stopping…");
    c.stream.emit("prompt", { instance: "api-gateway", nonce: "n1", text: "May I?", actions: [{ id: "opt-1", label: "1. Yes" }] }); await settle(4);
    expect(c.toasts.at(-1)).toBe("API gateway: May I?");
  });
  it("the actions sheet's title", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js"), p = harness.page({ storage: { agend_tour_done: "1" } }); pages.push(p);
    const { AgentSheet } = await import("/assets/agent-sheet.js" as string), nav = await import("/assets/instance-nav.js" as string);
    nav.namesStore.set({ primary: "display" });
    await p.mount(harness.h(AgentSheet, { name: "docs-site", inst: { name: "docs-site", display_name: "Docs site", backend: "claude-code" }, current: "chat", onClose() {} })); await settle(6);
    expect(p.root.querySelector("dialog")!.textContent).toContain("Docs site: more"); expect(p.root.querySelector("dialog")!.textContent).not.toContain("docs-site");
  });
});

describe("an answered question says what was chosen", () => {
  const done = (nonce: string, actor = "someone on the dashboard") => ({ nonce, result: "answered", decision: { actor, at: Date.now() } });
  /** The chat with a permission question; each press waits for `reply(...)`; `event`: the live stream's result, as app.js takes it. */
  async function asked(nonce: string) {
    const c = await chat(), { showPromptResult } = await import("/assets/prompt-words.js" as string);
    c.answers.wait = true;
    c.stream.emit("prompt", { instance: "docs-site", nonce, text: "May I?", actions: [{ id: "opt-1", label: "1. Allow once (recommended)" }, { id: "opt-2", label: "2. Deny" }, { id: "text", label: "Answer in words", input: true }] }); await settle(6);
    const before = c.toasts.length;
    return { ...c, press: async (n: number) => { fire(c.p.root.querySelectorAll(".prompt .acts button")[n] as any, "click"); await settle(6); },
      event: (d: unknown) => { showPromptResult(d, (x: string) => c.toasts.push(x)); }, reply: async (r: unknown) => { c.answers.open.shift()!(r); await settle(6); },
      all: () => c.toasts.slice(before) };
  }
  it("this page's press won, the live event first: the choice, without its number or mark, once its own answer is in", async () => {
    const c = await asked("w1"); await c.press(0);
    c.event(done("w1")); expect(c.all(), "whose it is, only its answer says").toEqual([]);
    await c.reply({ answered: true, completion: done("w1") }); expect(c.all()).toEqual(["You chose “Allow once”."]);
  });
  it("this page's press won, its answer first: the choice, said once", async () => {
    const c = await asked("w2"); await c.press(1);
    await c.reply({ answered: true, completion: done("w2") }); c.event(done("w2")); expect(c.all()).toEqual(["You chose “Deny”."]);
  });
  it.each([["the live event first", true], ["its refusal first", false]])("another admin won (%s): who answered and when, never this page's press", async (_how, eventFirst) => {
    const c = await asked("l1"); await c.press(1);
    if (eventFirst) c.event(done("l1", "Alex"));
    await c.reply({ reason: "unknown", gone: true, completion: done("l1", "Alex") });
    if (!eventFirst) c.event(done("l1", "Alex"));
    expect(c.all()).toHaveLength(1); expect(c.all()[0]).toMatch(/^Alex answered at /);
  });
  it("a press that failed, then a typed answer: who answered and when", async () => {
    const c = await asked("f1"); await c.press(1); await c.reply({ reason: "failed" });
    expect(c.all()).toEqual(["The answer could not be sent. Try again."]);
    const typed = c.store.answerPrompt(c.store.state.prompts.f1, "text", "Only on staging"); await settle(6);
    c.event(done("f1")); await c.reply({ answered: true, completion: done("f1") }); await typed;
    expect(c.all()).toHaveLength(2); expect(c.all()[1]).toMatch(/^someone on the dashboard answered at /);
  });
  it("no answer to the press at all, and the event says it was answered: who and when; answered elsewhere: the same", async () => {
    const c = await asked("n1"); await c.press(0); c.event(done("n1", "Alex")); await c.reply(new Error("Failed to fetch"));
    expect(c.all()[0]).toMatch(/^Alex answered at /); expect(c.all().join()).not.toContain("You chose");
    c.event(done("n2")); expect(c.all().at(-1)).not.toContain("You chose");
  });
});
