/**
 * #3292: Settings → Accounts → Keep sign-in alive (src/ui/accounts-keepalive.js, hooked into accounts-view.js's Row) —
 * the real modules over a faked GET /ui/accounts. A line under each Claude Code / Codex host row that has the part:
 * the switch, what it does (no model request), Claude Code's fallback once on, the plan and the last check (M-2932: no end
 * date — a Claude login's stored one is not a deadline); a paired computer's rows and rows without the part draw none. Switching
 * POSTs /ui/accounts/keep-alive and reads the view again fresh. Both languages; its own stylesheet linked once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const DAY = 86_400_000;
const soon = new Date(Date.now() + 3 * DAY).toISOString(), later = new Date(Date.now() + 30 * DAY).toISOString();
const used = { agents: [], classic: [], fleetDefault: false };
const VIEW = () => ({ clis: [
  { backend: "claude-code", profiles: true, installed: true, fleetDefault: null, agents: [],
    rows: [
      { scope: { kind: "host" }, backend: "claude-code", profile: null, state: "usable", signIn: true, usedBy: used, keepAlive: { enabled: false, fallback: false, endsAt: later } },
      { scope: { kind: "host" }, backend: "claude-code", profile: "work", state: "usable", signIn: true, usedBy: used,
        keepAlive: { enabled: true, fallback: false, endsAt: soon, lastAt: new Date().toISOString(), lastOutcome: "not_renewed" } },
      { scope: { kind: "machine", id: "m1", name: "Desk PC", online: true }, backend: "claude-code", profile: "home", state: "usable", signIn: false, usedBy: used, keepAlive: { enabled: true } },
    ] },
  { backend: "codex", profiles: true, installed: true, fleetDefault: null, agents: [],
    rows: [
      { scope: { kind: "host" }, backend: "codex", profile: null, state: "usable", signIn: true, usedBy: used, keepAlive: { enabled: true, planType: "free", lastAt: new Date().toISOString(), lastOutcome: "refreshed" } },
      { scope: { kind: "host" }, backend: "codex", profile: "team2", state: "usable", signIn: true, usedBy: used },
    ] },
  { backend: "kiro-cli", profiles: true, installed: true, fleetDefault: null, agents: [],
    rows: [{ scope: { kind: "host" }, backend: "kiro-cli", profile: null, state: "usable", signIn: true, usedBy: used }] },
] });
let view: any, posts: Array<{ url: string; body: any }>, reads = 0, postOk = true;
const fetchFake = async (url: string, init?: { method?: string; body?: string }) => {
  if (url === "/ui/accounts/transcript-copies") {
    const body = JSON.parse(init!.body!);
    posts.push({ url, body });
    const until = body.action === "clean" ? Date.now() + 604800000 : null;
    return { ok: true, status: 200, json: async () => ({ total: until ? 0 : 2048,
      rows: [{ id: "r1", agent: "writer", profile: "old", bytes: 2048, modified: Date.now(), until }] }) };
  }
  if (init?.method === "POST") { posts.push({ url: String(url), body: JSON.parse(init.body!) }); return { ok: postOk, status: postOk ? 200 : 500, json: async () => (postOk ? {} : { error: "write" }) }; }
  if (String(url).startsWith("/ui/accounts")) reads++;
  return { ok: true, status: 200, json: async () => (String(url).startsWith("/ui/accounts") ? view : { login: null, targets: [] }) };
};
let p: AppPage, A: any, S: any, i18n: any, shell: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19282/settings/agents", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  S = await import("/ui/js/backend-signin.js");
  // #3313 review P2-7: the page's event stream, faked: the view listens for "backend_login".
  const store = await import("/assets/app-store.js");
  store.appStore.set({ streamOn: (name: string, fn: () => void) => { (streamHandlers[name] ??= []).push(fn); return () => {}; } });
  A = await import("/ui/js/accounts-view.js");
});
const streamHandlers: Record<string, Array<() => void>> = {};
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  await p.unmount(); i18n.setLang("en", { store: false }); view = VIEW(); posts = []; reads = 0; postOk = true;
  A.accountsStore.set({ loaded: false, failed: false, view: null });
  S.signInStore.set({ loaded: false, login: null, targets: [], structured: null }); shell.shellStore.set({ dialog: null });
});
async function mount() { await p.mount(h(A.AccountsView, { instances: {}, stageAgent: () => {}, stageDefault: () => {} })); await settle(8); }
const card = (backend: string) => p.root.querySelector(`.s-account-card[data-backend="${backend}"]`);
const rowOf = (backend: string, acct: string) => card(backend).querySelectorAll(".s-account-row").find((r: any) => r.getAttribute("data-account") === acct);
const text = (el: any) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const ka = (backend: string, acct: string) => rowOf(backend, acct)?.querySelector(".s-account-keepalive") ?? null;

describe("Keep sign-in alive on the Accounts rows (#3292)", () => {
  it("drawn on host rows that carry it; never on a paired computer's row or a row without it", async () => {
    await mount();
    expect([ka("claude-code", "default"), ka("claude-code", "work"), ka("codex", "default")].every(Boolean)).toBe(true);
    expect([ka("claude-code", "home"), ka("codex", "team2"), ka("kiro-cli", "default")]).toEqual([null, null, null]);
  });
  it("says what it does, the plan and the last check — and no end date, even from an older server that still sends one (M-2932)", async () => {
    await mount();
    const off = ka("claude-code", "default"), on = ka("claude-code", "work"), cx = ka("codex", "default");
    expect(text(off.querySelector("label"))).toBe("Keep connection alive");
    expect(off.querySelector('input[type="checkbox"]').checked).toBe(false);
    expect(text(off.querySelector('[role="tooltip"]'))).toContain("No model request");
    expect(off.querySelector(".s-keepalive-fallback")).toBeNull();                         // the fallback only once it is on
    expect([off.querySelector(".s-keepalive-ends"), on.querySelector(".s-keepalive-ends")]).toEqual([null, null]);   // the rows still carry endsAt
    expect(text(on.querySelector(".s-keepalive-fallback"))).toContain("smallest model");
    // M-4316: a check that left the token unmoved is no alarm (Claude Code renews it on use): neutral, not red.
    expect(on.querySelector(".s-keepalive-last").className).not.toContain("is-bad");
    expect(text(on.querySelector(".s-keepalive-last"))).toMatch(/^Last check .+: checked, Claude Code renews it when next used$/);
    expect(text(cx.querySelector('[role="tooltip"]'))).toContain("Codex's own refresh");
    expect([text(cx.querySelector(".s-keepalive-plan")), cx.querySelector(".s-keepalive-ends"), cx.querySelector(".s-keepalive-fallback")]).toEqual(["Plan: free", null, null]);
  });
  it("switching POSTs the setting (profile null for the default) and reads the view again", async () => {
    await mount();
    const before = reads;
    { const box = ka("claude-code", "default").querySelector('input[type="checkbox"]'); box.checked = true; fire(box, "change"); }
    await settle(8);
    expect(posts).toEqual([{ url: "/ui/accounts/keep-alive", body: { backend: "claude-code", profile: null, enabled: true, fallback: false } }]);
    expect(reads).toBeGreaterThan(before);
    { const box = ka("claude-code", "work").querySelector(".s-keepalive-fallback input"); box.checked = true; fire(box, "change"); }
    { const box = ka("codex", "default").querySelector('input[type="checkbox"]'); box.checked = false; fire(box, "change"); }
    await settle(8);
    expect(posts.slice(1)).toEqual([
      { url: "/ui/accounts/keep-alive", body: { backend: "claude-code", profile: "work", enabled: true, fallback: true } },
      { url: "/ui/accounts/keep-alive", body: { backend: "codex", profile: null, enabled: false } },
    ]);
  });
  it("a refused write reads nothing again", async () => {
    await mount();
    postOk = false;
    const before = reads;
    { const box = ka("codex", "default").querySelector('input[type="checkbox"]'); box.checked = false; fire(box, "change"); }
    await settle(8);
    expect(posts.length).toBe(1);
    expect(reads).toBe(before);
  });
  it("an answer after the row is gone (the page left) shows no toast and reads nothing again (#3313 review P3)", async () => {
    const T = await import("/assets/ui-toast.js");
    const K = await import("/ui/js/accounts-keepalive.js");
    const { useState } = await import("/assets/app-html.js");
    let hide: () => void = () => {}, saved = 0, release: (v: unknown) => void = () => {};
    (globalThis as any).fetch = (url: string, init?: { method?: string }) => init?.method === "POST" ? new Promise(r => { release = r; }) : fetchFake(url, init as never);
    const row = { backend: "codex", profile: null, scope: { kind: "host" }, keepAlive: { enabled: false } };
    function Host() { const [shown, set] = useState(true); hide = () => set(false); return h("div", {}, shown ? h(K.KeepAliveControl, { row, onSaved: () => { saved++; } }) : null, h(T.Toasts, {})); }
    await p.mount(h(Host, {})); await settle(4);
    const box = p.root.querySelector(".s-account-keepalive input"); box.checked = true; fire(box, "change"); await settle(2);
    const texts = () => [...p.root.querySelectorAll(".toast")].map((t: any) => t.textContent);
    const before = texts();
    hide(); await settle(2);
    release({ ok: true, status: 200, json: async () => ({}) }); await settle(6);
    expect(texts().filter(x => !before.includes(x))).toEqual([]);
    expect(saved).toBe(0);
    (globalThis as any).fetch = fetchFake;
  });
  it("Codex never promises a takeover time while the old process may still hold it", async () => {
    const row = view.clis[1].rows[0];
    row.usedBy = { agents: [], classic: [], fleetDefault: false };
    row.keepAlive.lastOutcome = "in_use";
    await mount();
    const k = ka("codex", "default");
    expect(text(k.querySelector(".s-keepalive-last"))).toBe("An agent is still using this account.");
    expect(k.querySelector(".s-keepalive-takeover")).toBeNull();
  });
  it("#3313 review P2-7: a finished check (the server's backend_login event) reads the view again — no refresh call of the test's own", async () => {
    await mount();
    expect(streamHandlers.backend_login?.length).toBe(1);
    const before = reads;
    view = VIEW(); view.clis[1].rows[0].keepAlive = { enabled: true, planType: "pro", lastAt: new Date().toISOString(), lastOutcome: "refreshed" };
    streamHandlers.backend_login![0]!();
    await settle(8);
    expect(reads).toBe(before + 1);
    expect(text(ka("codex", "default").querySelector(".s-keepalive-plan"))).toBe("Plan: pro");
  });
  it("#3313 review P2-6: locked until the view is read again after a change (a withdrawn fallback is never sent back from a stale row)", async () => {
    view = VIEW(); view.clis[0].rows[1].keepAlive = { enabled: true, fallback: true };
    await mount();
    let releaseRead: ((ok: boolean) => void) | null = null;
    (globalThis as any).fetch = async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST") { posts.push({ url: String(url), body: JSON.parse(init.body!) }); return { ok: true, status: 200, json: async () => ({}) }; }
      if (String(url).startsWith("/ui/accounts")) return new Promise(r => { releaseRead = ok => r(ok ? { ok: true, status: 200, json: async () => view } : { ok: false, status: 500, json: async () => ({}) }); });
      return { ok: true, status: 200, json: async () => ({ login: null, targets: [] }) };
    };
    // Withdraw the fallback: acknowledged, then the view is being read (held).
    { const box = ka("claude-code", "work").querySelector(".s-keepalive-fallback input"); box.checked = false; fire(box, "change"); }
    await settle(6);
    expect(posts).toEqual([{ url: "/ui/accounts/keep-alive", body: { backend: "claude-code", profile: "work", enabled: true, fallback: false } }]);
    // While the read is held, the switch is locked: nothing is sent.
    { const box = ka("claude-code", "work").querySelector('input[type="checkbox"]'); expect(box.disabled).toBe(true); box.checked = false; fire(box, "change"); }
    await settle(4);
    expect(posts.length).toBe(1);
    // The read answers (the server's state: fallback withdrawn); the switch is free again and builds on it.
    view = VIEW(); view.clis[0].rows[1].keepAlive = { enabled: true, fallback: false };
    releaseRead!(true); await settle(8);
    expect(ka("claude-code", "work").querySelector('input[type="checkbox"]').disabled).toBe(false);
    expect(ka("claude-code", "work").querySelector(".s-keepalive-fallback input").checked).toBe(false);
    (globalThis as any).fetch = fetchFake;
    { const box = ka("claude-code", "work").querySelector('input[type="checkbox"]'); box.checked = false; fire(box, "change"); }
    await settle(8);
    expect(posts[1]).toEqual({ url: "/ui/accounts/keep-alive", body: { backend: "claude-code", profile: "work", enabled: false, fallback: false } });
  });
  it("#3313 review r2: a read from before the write answering late, then the read after it failing, never brings back the withdrawn fallback", async () => {
    view = VIEW(); view.clis[0].rows[1].keepAlive = { enabled: true, fallback: true };
    await mount();
    const stale = JSON.parse(JSON.stringify(view));                          // what the server said before the write
    const held: Array<(how: "ok" | "net") => void> = [];
    (globalThis as any).fetch = async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST") { posts.push({ url: String(url), body: JSON.parse(init.body!) }); return { ok: true, status: 200, json: async () => ({}) }; }
      if (String(url).startsWith("/ui/accounts")) return new Promise((resolve, reject) => { held.push(how => how === "ok" ? resolve({ ok: true, status: 200, json: async () => stale }) : reject(new Error("network"))); });
      return { ok: true, status: 200, json: async () => ({ login: null, targets: [] }) };
    };
    streamHandlers.backend_login![0]!();                                     // a read from before the write (held)
    await settle(2);
    { const box = ka("claude-code", "work").querySelector(".s-keepalive-fallback input"); box.checked = false; fire(box, "change"); }
    await settle(4);                                                         // the write is acknowledged; the read after it is held
    expect(held.length).toBe(2);
    held[0]!("ok"); await settle(4);                                         // the older read answers first (fallback: true)
    held[1]!("net"); await settle(8);                                        // the read after the write fails
    const k = ka("claude-code", "work");
    expect(k.querySelector('input[type="checkbox"]').disabled).toBe(false);
    expect(k.querySelector(".s-keepalive-fallback input").checked).toBe(false);
    (globalThis as any).fetch = fetchFake;
    { const box = k.querySelector('input[type="checkbox"]'); box.checked = false; fire(box, "change"); }
    await settle(8);
    expect(posts.at(-1)).toEqual({ url: "/ui/accounts/keep-alive", body: { backend: "claude-code", profile: "work", enabled: false, fallback: false } });
  });
  it("Traditional Chinese, and its stylesheet linked once", async () => {
    i18n.setLang("zh-TW", { store: false });
    await mount();
    const on = ka("claude-code", "work");
    expect(text(on.querySelector("label"))).toBe("保持連接");
    expect(text(on.querySelector(".s-keepalive-last"))).toMatch(/：已檢查，Claude Code 下次使用時會續期$/);
    expect(on.querySelector(".s-keepalive-ends")).toBeNull();
    expect(p.document.querySelectorAll('link[data-accounts-keepalive-css="1"]').length).toBe(1);
  });
});

describe("M-4296: in use, the card says keep connected is on standby, and never contradicts the row's agent line", () => {
  const inUse = (usedBy: any, extra: Record<string, unknown> = {}) => {
    const row = view.clis[0].rows[1];
    row.usedBy = usedBy;
    row.keepAlive = { enabled: true, fallback: false, lastAt: new Date().toISOString(), lastOutcome: "in_use", ...extra };
  };
  it("agents on it: the standby sentence with their names and the idle look, no 'last check: in use' line", async () => {
    inUse({ agents: [{ name: "ridge" }], classic: [], fleetDefault: false }, { keptBy: ["ridge", "cairn"], idleLookAt: new Date().toISOString() });
    await mount();
    const k = ka("claude-code", "work");
    expect(text(k.querySelector(".s-keepalive-standby"))).toBe("On standby: its agents (ridge, cairn) renew this sign-in while they work. Keep connection alive checks it once they've all been idle for an hour, and takes over when no agent uses this account.");
    expect(text(k.querySelector(".s-keepalive-idle-look"))).toMatch(/^Checked .+ while they were all idle: still signed in\.$/);
    expect(k.querySelectorAll(".s-keepalive-last").map(text).filter((s: string) => s.startsWith("Last check"))).toEqual([]);
    expect(k.querySelector(".s-keepalive-takeover")).toBeNull();
  });
  it("agents still running on it from before their setting changed (the 12/9 card): named as such beside 'used by no agent'", async () => {
    inUse({ agents: [], classic: [], fleetDefault: false }, { keptBy: ["ridge"] });
    await mount();
    const k = ka("claude-code", "work");
    expect(text(k.querySelector(".s-keepalive-standby"))).toMatch(/^On standby: ridge still run on this sign-in \(they started before their account setting changed\)/);
    expect(k.querySelector(".s-keepalive-takeover")).toBeNull();
  });
  it("no agent uses it any more: the take-over line, not 'in use' beside 'used by no agent'", async () => {
    inUse({ agents: [], classic: [], fleetDefault: false });
    await mount();
    const k = ka("claude-code", "work");
    expect(text(k.querySelector(".s-keepalive-takeover"))).toBe("No agent uses this account now. Keep connection alive takes over at its next check, within the hour.");
    expect([k.querySelector(".s-keepalive-standby"), k.querySelector(".s-keepalive-idle-look")]).toEqual([null, null]);
    expect(text(k)).not.toMatch(/in use|kept alive by its agents/);
  });
  it("a ClassicBot room still on it is a user: standby, not take-over", async () => {
    inUse({ agents: [], classic: [{ name: "room" }], fleetDefault: false });
    await mount();
    expect(ka("claude-code", "work").querySelector(".s-keepalive-takeover")).toBeNull();
    expect(text(ka("claude-code", "work").querySelector(".s-keepalive-standby"))).toMatch(/^On standby: its agents renew/);
  });
  it("zh-TW", async () => {
    i18n.setLang("zh-TW", { store: false });
    inUse({ agents: [{ name: "ridge" }], classic: [], fleetDefault: false });
    await mount();
    expect(text(ka("claude-code", "work").querySelector(".s-keepalive-standby"))).toBe("待命中：它的 Agent 運作時會自行續期這個登入。它們都閒置一小時後，保持連接會檢查這個登入，沒有 Agent 使用這個帳號時就由它接手。");
    inUse({ agents: [], classic: [], fleetDefault: false });
    await mount();
    expect(text(ka("claude-code", "work").querySelector(".s-keepalive-takeover"))).toBe("現在沒有 Agent 使用這個帳號。保持連接會在一小時內的下次檢查接手。");
  });
});

it("reviews old copies on demand, confirms a single receipt and offers restore", async () => {
  await mount();
  const panel = () => p.root.querySelector("[data-transcript-copies]");
  const click = async (label: string) => {
    const button = panel().querySelectorAll("button").find((b: any) => text(b) === label);
    expect(button).toBeTruthy();
    fire(button, "click");
    await settle(5);
  };
  expect(posts).toHaveLength(0);
  await click("Review copies");
  expect(text(panel())).toContain("writer · old · 2.0 KiB");
  await click("Clean up");
  expect(posts).toHaveLength(1);
  expect(text(panel())).toContain("restore it for 7 days");
  fire(panel().querySelector(".btn-primary"), "click");
  await settle(5);
  expect(text(panel())).toContain("Restore by");
  // M-4665 (#5329 nit): the cleaned row is still listed with Restore, so the summary must not say there are none.
  const status = () => text(panel().querySelector("[role=status]"));
  expect(status()).toBe("Nothing left to clean up. You can still restore the copies below.");
  expect(text(panel())).not.toContain("No old copies to clean up.");
  await click("Restore");
  expect(posts.map(p => p.body)).toEqual([{ action: "list" }, { action: "clean", id: "r1" }, { action: "restore", id: "r1" }]);
});
