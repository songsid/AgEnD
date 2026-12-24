/** M-5487 PR 2: the "Finish setup" card. Who sees it, what its buttons ask of the host, and that it keeps its place. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { appStore, applyStatus } from "/assets/app-store.js";
import { setLang } from "/assets/app-i18n.js";
import { SetupFinishCard } from "/ui/js/setup-finish-card.js";

let p: AppPage, calls: string[], host: { status: number; body: Record<string, unknown> };
const realFetch = globalThis.fetch;
const frame = (setup?: unknown) => applyStatus({ instances: [{ name: "helper" }, { name: "other" }], ...(setup ? { setup } : {}) });
const open = { state: "open", agent: "helper", line: "Ask helper for a short answer now?", later: false };
beforeEach(() => {
  p = page({}); setLang("en"); calls = []; host = { status: 200, body: open };
  globalThis.fetch = (async (url: string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${url}`); return { ok: host.status < 400, status: host.status, json: async () => host.body } as Response; }) as typeof fetch;
});
afterEach(async () => { await p.unmount(); globalThis.fetch = realFetch; appStore.set({ setup: null }); delete p.document.body.dataset.tier; });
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
  it("nor anyone the host refuses, as over the public link", async () => {
    host = { status: 403, body: { error: "admin_only" } }; frame({ agent: "helper", later: false }); await show(); expect(card()).toBeNull();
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
  it("the answer: it keeps its place although the frame no longer names a setup, until it is closed; then it doesn't come back", async () => {
    await show(); host.body = { state: "answered", agent: "helper", line: "helper answered. Setup is complete." };
    fire(primary(), "click"); await settle(); frame(); await settle();
    expect(card().textContent).toContain("Setup is complete."); expect(buttons().map(b => b.textContent)).toEqual(["Close"]);
    fire(primary(), "click"); await settle(); expect(card()).toBeNull();
    await p.unmount(); await show(); expect(card()).toBeNull();
  });
  it("speaks the page's language, and asks the host for it", async () => {
    setLang("zh-TW"); await show(); expect(card().textContent).toContain("完成設定"); expect(calls).toEqual(["GET /ui/setup-check?lang=zh-TW"]);
  });
});

it("one fixed height, whatever it says", () => {
  const css = readFileSync("src/ui/shared/app.css", "utf8"), rows = [...css.matchAll(/\.setup-finish-row \{[^}]*\}/g)].map(m => m[0]);
  expect(rows).toHaveLength(2); for (const row of rows) expect(row).toMatch(/[; ]height: [\d.]+rem;/);
  expect(css).toMatch(/\.setup-finish-words \{[^}]*max-height: 100%; overflow-y: auto/);
});
