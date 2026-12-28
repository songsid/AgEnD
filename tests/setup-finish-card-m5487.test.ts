/** M-5487 PR 2: the "Finish setup" card. Who sees it, what its buttons ask of the host, and that it keeps its place. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { appStore, applyStatus } from "/assets/app-store.js";
import { setLang } from "/assets/app-i18n.js";
import { canCreateStore } from "/assets/app-shell.js";
import { SetupFinishCard } from "/ui/js/setup-finish-card.js";

let p: AppPage, calls: string[], host: { status: number; body: Record<string, unknown> };
/** The page's timers, run by hand: every one that is still set fires once per tick(). */
const timers = new Map<number, { fn: () => void; ms: number }>();
const tick = async () => { for (const { fn } of [...timers.values()]) fn(); await settle(); };
const session = (admin: boolean) => { (p.window as any).AgendAuth = { canWrite: async () => admin, sessionEnded: () => false, onSessionEnd: () => () => {} }; };
const realFetch = globalThis.fetch;
const frame = (setup?: unknown) => applyStatus({ instances: [{ name: "helper" }, { name: "other" }], ...(setup ? { setup } : {}) });
const open = { state: "open", agent: "helper", line: "Ask helper for a short answer now?", later: false };
beforeEach(() => {
  canCreateStore.set({ value: false });   // a new page doesn't know yet whose session it is
  p = page({}); session(true); setLang("en"); calls = []; timers.clear(); let id = 0;
  vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number) => { timers.set(++id, { fn, ms }); return id; }) as never);
  vi.spyOn(globalThis, "clearInterval").mockImplementation(((handle: number) => { timers.delete(handle); }) as never);
  host = { status: 200, body: open };
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${url}`); return { ok: host.status < 400, status: host.status, json: async () => host.body } as Response; }) as typeof fetch;
});
afterEach(async () => { await p.unmount(); globalThis.fetch = realFetch; appStore.set({ setup: null }); delete p.document.body.dataset.tier; delete p.document.body.dataset.publicLink; vi.restoreAllMocks(); });
const card = () => p.root.querySelector(".setup-finish");
const buttons = () => [...p.root.querySelectorAll(".setup-finish button")] as any[];
const show = async (name: string | null = "helper") => { await p.mount(h(SetupFinishCard as any, name === null ? {} : { name })); await settle(); };
const primary = () => buttons().at(-1);

describe("who sees it", () => {
  it("the first agent's chat, while setup is unfinished", async () => {
    frame({ agent: "helper", later: false }); await show();
    expect(card().textContent).toContain("Finish setup"); expect(card().textContent).toContain(open.line);
    expect(buttons().map(b => b.textContent)).toEqual(["Later", "Ask now"]); expect(calls).toEqual(["GET /ui/setup-check?lang=en"]);
  });
  it("no other agent's chat, and no fleet without an unfinished setup: nothing is asked of the host either", async () => {
    frame({ agent: "helper", later: false }); await show("other"); expect(card()).toBeNull();
    frame(); await show("helper"); expect(card()).toBeNull(); expect(calls).toEqual([]);
  });
  it("never a guest", async () => {
    p.document.body.dataset.tier = "guest"; frame({ agent: "helper", later: false }); await show(); expect(card()).toBeNull(); expect(calls).toEqual([]);
  });
  it.each([["a read-only session", () => session(false)], ["the public link, an admin's too", () => { p.document.body.dataset.publicLink = "1"; }]] as const)("nor %s: nothing is asked of the host, now or later", async (_who, become) => {
    become(); frame({ agent: "helper", later: false });
    for (const place of ["helper", null]) { await show(place); expect(card()).toBeNull(); await tick(); expect(calls).toEqual([]); expect(timers.size).toBe(0); await p.unmount(); }
  });
  it("where the host refuses all the same, it is asked once and never again", async () => {
    host = { status: 403, body: { error: "admin_only" } }; frame({ agent: "helper", later: false }); await show(); expect(card()).toBeNull();
    expect(timers.size).toBe(0); await tick(); setLang("zh-TW"); frame({ agent: "helper", later: false }); await settle(); expect(calls).toEqual(["GET /ui/setup-check?lang=en"]);
  });
  it("a refusal while it shows takes it away and ends the asking; a host that is only busy is asked again", async () => {
    frame({ agent: "helper", later: false }); await show(); expect([...timers.values()].map(t => t.ms)).toEqual([5000]);
    host.status = 503; await tick(); expect(card()).not.toBeNull(); expect(timers.size).toBe(1);
    host.status = 200; await tick(); expect(calls).toHaveLength(3);
    host.status = 403; await tick(); expect(card()).toBeNull(); expect(timers.size).toBe(0); await tick(); expect(calls).toHaveLength(4);
  });
  it("put away it is gone from the chat, and still in Settings", async () => {
    frame({ agent: "helper", later: true }); await show(); expect(card()).toBeNull();
    await show(null); expect(card()).not.toBeNull(); expect(buttons().map(b => b.textContent)).toEqual(["Ask now"]);
  });
});

describe("its buttons", () => {
  beforeEach(() => frame({ agent: "helper", later: false }));
  it("asks once; while it waits the button stays where it is and does nothing", async () => {
    await show(); host.body = { state: "waiting", agent: "helper", line: "Waiting until helper is ready…" };
    fire(primary(), "click"); await settle();
    expect(calls.filter(c => c.startsWith("POST"))).toEqual(["POST /ui/setup-check?lang=en&agent=helper"]);
    expect(card().textContent).toContain("Waiting until helper is ready…"); expect(primary().getAttribute("aria-disabled")).toBe("true");
    fire(primary(), "click"); await settle(); expect(calls.filter(c => c.startsWith("POST"))).toHaveLength(1);
  });
  it("another first agent by the time of the press: nothing is said to be under way, and the card leaves this chat", async () => {
    await show(); host.body = { state: "open", agent: "other", line: "Ask other for a short answer now?" }; fire(primary(), "click"); await settle(); frame({ agent: "other", later: false }); await settle();
    expect(card()).toBeNull(); await show("other"); expect(card().textContent).toContain("Ask other");
  });
  it("a missing sign-in: the host's own sentence, the way there, and Try again", async () => {
    host.body = { state: "failed", agent: "helper", reason: "signin", line: "helper isn't signed in." }; await show();
    expect(card().textContent).toContain("helper isn't signed in."); expect(buttons().map(b => b.textContent)).toEqual(["Later", "Try again"]);
    expect(p.root.querySelector(".setup-finish a").getAttribute("href")).toBe("/settings/accounts");
  });
  it("no way to the accounts for a reason that has nothing to do with them", async () => {
    host.body = { state: "failed", agent: "helper", reason: "no_answer", line: "helper didn't answer." }; await show(); expect(p.root.querySelector(".setup-finish a")).toBeNull();
  });
  it("Later tells the host and takes the card away", async () => {
    await show(); fire(buttons()[0], "click"); await settle(); expect(calls).toContain("POST /ui/setup-check/later?lang=en"); expect(card()).toBeNull();
  });
  it("Later that didn't reach the host keeps the card", async () => {
    await show(); host.status = 500; fire(buttons()[0], "click"); await settle(); expect(card()).not.toBeNull();
  });
  it("the answer: turns into the dismissible starter panel until Dismiss is pressed; then it doesn't come back", async () => {
    await show(); host.body = { state: "answered", agent: "helper", isGeneral: true, line: "helper answered. Setup is complete.", dismissed: false };
    fire(primary(), "click"); await settle(); frame({ agent: "helper", later: false, answered: true }); await settle();
    expect(card().textContent).toContain("Setup complete");
    expect(p.root.querySelectorAll(".setup-starter")).toHaveLength(5);
    expect(buttons()[0].textContent).toBe("Dismiss");
    host.body = { state: "answered", agent: "helper", isGeneral: true, line: "helper answered. Setup is complete.", dismissed: true };
    fire(buttons()[0], "click"); await settle();
    expect(calls).toContain("POST /ui/setup-check/dismiss?lang=en");
    expect(card()).toBeNull();
    frame(); await p.unmount(); await show(); expect(card()).toBeNull();
  });
  it("speaks the page's language, and asks the host for it", async () => {
    setLang("zh-TW"); await show(); expect(card().textContent).toContain("完成設定"); expect(calls).toEqual(["GET /ui/setup-check?lang=zh-TW"]);
  });
});

it("in-chat card aligns to --col inside .setup-guide-slot, and dialog close button grows its coarse hit area without visual resize", () => {
  const css = readFileSync("src/ui/shared/app.css", "utf8");
  expect(css).toMatch(/\.setup-guide-slot > \.setup-guide \{[^}]*max-width: var\(--col\)/);
  const coarseBlocks: string[] = [];
  for (const m of css.matchAll(/@media \(pointer: coarse\) \{/g)) {
    let i = m.index! + m[0].length, depth = 1;
    for (; i < css.length && depth > 0; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
    }
    coarseBlocks.push(css.slice(m.index! + m[0].length, i - 1));
  }
  expect(coarseBlocks.some((b) =>
    /\.dlg-head > \.icon-btn:last-child \{[^}]*position: relative;[^}]*\}/.test(b)
    && /\.dlg-head > \.icon-btn:last-child::before \{[^}]*inset: calc\(-1 \* var\(--s-1\)\);[^}]*\}/.test(b)
  )).toBe(true);
});
