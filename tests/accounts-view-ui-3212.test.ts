/**
 * #3212 PR 1: Settings → Agents → Accounts (src/ui/accounts-view.js, the real module over a faked GET /ui/accounts).
 * One card per CLI: the default sign-in and named accounts with which account each is (masked), who uses it and its
 * weekly usage; Sign in opens the existing dialog; "Move agents here" stages each chosen agent's account (its other
 * backend options kept); the fleet default stages a defaults change; a paired computer's rows are read-only under its
 * name; the Agent dialog's Account field lists signed-in accounts and disables a signed-out one; both languages.
 * Fixtures only (example.com).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const VIEW = { clis: [
  { backend: "claude-code", profiles: true, installed: true, fleetDefault: null, agents: [{ name: "dev", profile: "work" }, { name: "rev", profile: null }, { name: "ops", profile: null }],
    rows: [
      { scope: { kind: "host" }, backend: "claude-code", profile: null, state: "usable", signIn: true, identity: { maskedEmail: "ab***@example.com", plan: "max" }, usedBy: { agents: ["ops", "rev"], classic: [], fleetDefault: true }, usageGroups: [{ windows: [{ kind: "weekly", percent: 37, windowMs: 604800000 }] }] },
      { scope: { kind: "host" }, backend: "claude-code", profile: "personal", state: "not_signed_in", signIn: true, usedBy: { agents: [], classic: [], fleetDefault: false } },
      { scope: { kind: "host" }, backend: "claude-code", profile: "work", state: "usable", signIn: true, identity: { maskedEmail: "cd***@corp.example", plan: "team" }, usedBy: { agents: ["dev"], classic: ["room1"], fleetDefault: false }, usageGroups: [{ windows: [{ kind: "weekly", percent: 82, windowMs: 604800000 }] }], usageStale: true },
      { scope: { kind: "machine", id: "m1", name: "Desk PC", online: false, readOnlyReason: "offline" }, backend: "claude-code", profile: "home", state: "usable", signIn: false, usedBy: { agents: [], classic: [], fleetDefault: false } },
    ] },
  { backend: "codex", profiles: true, installed: true, fleetDefault: null, agents: [{ name: "gpt", profile: "team2" }],
    rows: [
      { scope: { kind: "host" }, backend: "codex", profile: null, state: "usable", signIn: true, usedBy: { agents: [], classic: [], fleetDefault: true } },
      { scope: { kind: "host" }, backend: "codex", profile: "team2", state: "usable", signIn: false, hostCommand: "CODEX_HOME=/x codex login", usedBy: { agents: ["gpt"], classic: [], fleetDefault: false } },
    ] },
] };
let view: unknown = VIEW;
const fetchFake = async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).startsWith("/ui/accounts") ? view : { login: null, targets: [] }) });
let p: AppPage, A: any, S: any, i18n: any, shell: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19281/settings/agents", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  S = await import("/ui/js/backend-signin.js");
  A = await import("/ui/js/accounts-view.js");
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  await p.unmount(); i18n.setLang("en", { store: false }); view = VIEW;
  A.accountsStore.set({ loaded: false, failed: false, view: null });
  S.signInStore.set({ loaded: false, login: null, targets: [], structured: null }); shell.shellStore.set({ dialog: null });
});
const INSTANCES = { dev: { backend_options: { "claude-code": { credential_profile: "work" } } }, rev: {}, ops: { backend_options: { codex: { speed: "fast" } } }, gpt: { backend: "codex" } };
async function mount(props: Record<string, unknown> = {}) {
  const staged: unknown[] = [], defaults: unknown[] = [];
  await p.mount(h(A.AccountsView, { instances: INSTANCES, stageAgent: (n: string, i: unknown, patch: unknown) => staged.push([n, patch]), stageDefault: (b: string, prof: unknown) => defaults.push([b, prof]), ...props }));
  await settle(8);
  return { staged, defaults };
}
const card = (backend: string) => p.root.querySelector(`.s-account-card[data-backend="${backend}"]`);
const rowOf = (backend: string, acct: string) => card(backend).querySelector(`.s-account-row[data-account="${acct}"]`);
const text = (el: any) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("Settings → Agents → Accounts (#3212)", () => {
  it.each([false, true])("Default setup-token keeps its users and shows only sourced meters (connected %s)", async connected => {
    i18n.setLang("en", { store: false });
    view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[0],
      credential: { source: "managed", kind: "setup-token", state: "verified" },
      usageSignin: { connected, defaultTarget: "@default-12345678-1234-1234-1234-123456789abc-3",
        ...(connected ? { plan: "team", meterSource: "subscription", unconfirmed: true } : {}) },
    }] }] };
    await mount();
    const el = card("claude-code");
    expect(text(el)).toContain("Usage sign-in");
    expect(text(el)).toContain(connected ? "Disconnect" : "Connect");
    expect(text(el)).not.toContain("@default");
    expect(text(el)).not.toContain("Renew now");
    expect(text(el).includes("37%")).toBe(connected);
    if (connected) expect(text(el)).toContain("AgEnD can't confirm");
  });

  it.each(["en", "zh-TW"])("an expired access token with a refresh grant offers sign-in again while renewal is pending (%s)", async language => {
    i18n.setLang(language, { store: false });
    view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[2],
      credential: { source: "managed", kind: "setup-token", state: "verified" },
      usageSignin: { connected: false, renewalPending: true, canRenew: true, keepAlive: true, plan: "team", lastOutcome: "transient" },
    }] }] };
    await mount();
    const line = rowOf("claude-code", "work").querySelector("[data-usage-signin=pending]");
    expect(text(line?.querySelector(".s-auth-state"))).toBe(language === "en" ? "Renewal pending" : "等待更新");
    expect(text(line.querySelector(".s-actions"))).toContain(language === "en" ? "Sign in again" : "重新登入");
    expect(text(line.querySelector("[data-usage-signin-pending]"))).toContain("Claude");
    expect(text(line.querySelector("[data-usage-renew]"))).toBe(language === "en" ? "Renew now" : "立即更新");
    expect(text(line.querySelector("[data-usage-renew-hint]"))).toContain("OK");
    const actions = line.querySelector(".s-actions");
    const buttons = [...actions.querySelectorAll(".btn")];
    expect(text(actions.querySelector("[data-usage-renew-hint] small"))).toBe(language === "en" ? "This uses a little of your quota." : "這會用掉少量額度。");
    expect(buttons.map(button => button.className)).toEqual(["btn btn-sm btn-primary", "btn btn-sm", "btn btn-sm btn-ghost"]);
    expect(buttons[0]).toBe(line.querySelector("[data-usage-renew]"));
    expect(text(line.querySelector(".s-account-title-left small"))).toContain("team");
    for (const selector of ["[data-usage-signin-pending]", "[data-usage-renew-hint]"]) {
      const help = line.querySelector(selector);
      const tip = help.querySelector('[role="tooltip"]');
      expect(tip.hidden).toBe(true);
      fire(help.querySelector(".info-tip-btn"), "click"); await settle(2);
      expect(tip.hidden).toBe(false);
      fire(p.document, "keydown", { key: "Escape" }); await settle(2);
      expect(tip.hidden).toBe(true);
    }
    expect(line.querySelector(".s-usage-signin-keep .check input").checked).toBe(true);
    expect(line.querySelector(".s-usage-signin-keep .check .info-tip")).toBeNull();
    expect(line.querySelector("[data-usage-signin-ended]")).toBeNull();
  });
  it("hides the cost and renewal hint when renewal is unavailable", async () => {
    view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[2],
      credential: { source: "managed", kind: "setup-token", state: "verified" },
      usageSignin: { connected: false, canRenew: false },
    }] }] };
    await mount();
    const line = rowOf("claude-code", "work").querySelector("[data-usage-signin=none]");
    expect(text(line.querySelector(".btn-primary"))).toBe("Connect");
    expect(line.querySelector("[data-usage-renew]")).toBeNull();
    expect(line.querySelector("[data-usage-renew-hint]")).toBeNull();
    expect(text(line)).not.toContain("quota");
  });
  it("only a Renew now press posts the manual request and pending exposes Sign in again", async () => {
    view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[2],
      credential: { source: "managed", kind: "setup-token", state: "verified" },
      usageSignin: { connected: true, canRenew: true, keepAlive: true },
    }] }] };
    const sent: unknown[] = [];
    (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
      if (url !== "/ui/accounts/claude-usage") return fetchFake(url);
      sent.push(JSON.parse(String(init?.body)));
      return { ok: true, json: async () => ({ result: "pending" }) };
    };
    try {
      await mount();
      const line = () => rowOf("claude-code", "work").querySelector("[data-usage-signin]");
      expect(sent).toEqual([]);
      expect(text(line())).not.toContain("Sign in again");
      fire(line().querySelector("[data-usage-renew]"), "click");
      await settle(8);
      expect(sent).toEqual([{ profile: "work", renew: true }]);
      expect(text(line())).toContain("Sign in again");
    } finally { (globalThis as any).fetch = fetchFake; }
  });
  it.each(["en", "zh-TW"])("labels an external setup-token without hiding the account meter (%s)", async language => {
    i18n.setLang(language, { store: false });
    view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[0], envSetupToken: true, usageSubscription: "ended" }] }] };
    await mount();
    const row = rowOf("claude-code", "default");
    expect(text(row.querySelector(".s-auth-state"))).toBe(language === "en" ? "connected" : "已連接");
    expect(text(row.querySelector(".s-account-meta-bar .tag"))).toBe(language === "en" ? "Agents: setup-token" : "Agent：setup-token");
    expect(text(row.querySelector("[data-usage-subscription]"))).toBe(language === "en" ? "Usage needs a sign-in" : "查看用量需要登入");
    expect(text(row.querySelector(".s-account-usage"))).toBe(language === "en" ? "7d37%" : "本週37%");
    expect(row.querySelector(".s-account-signout")).toBeNull();
  });
  it("M-2825: an ended sign-in's badge says to reconnect — 「需要重新連接」 / needs reconnecting — not just 'not connected'", async () => {
    view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[1], profile: "helenwu", reconnect: true }, VIEW.clis[0]!.rows[1]] }] };
    await mount();
    expect([text(rowOf("claude-code", "helenwu").querySelector(".s-auth-state")), text(rowOf("claude-code", "personal").querySelector(".s-auth-state"))]).toEqual(["needs reconnecting", "not connected"]);
    await p.unmount(); i18n.setLang("zh-TW", { store: false }); A.accountsStore.set({ loaded: false, failed: false, view: null });
    await mount();
    expect([text(rowOf("claude-code", "helenwu").querySelector(".s-auth-state")), text(rowOf("claude-code", "personal").querySelector(".s-auth-state"))]).toEqual(["需要重新連接", "尚未連接"]);
  });
  it("one card per CLI; each account says which it is, who uses it, its week; states in words", async () => {
    await mount();
    expect(p.root.querySelectorAll(".s-account-card").map((c: any) => c.getAttribute("data-backend"))).toEqual(["claude-code", "codex"]);
    const def = rowOf("claude-code", "default"), work = rowOf("claude-code", "work"), off = rowOf("claude-code", "personal");
    expect([text(def.querySelector(".s-account-title-left strong")), text(def.querySelector(".s-account-identity")), text(def.querySelector(".s-account-used")), text(def.querySelector(".s-account-usage"))])
      .toEqual(["Default connection", "ab***@example.com · Max", "used by 2 agents", "7d37%"]);
    expect(text(def.querySelector(".s-account-title-left .s-account-default-tag"))).toBe("fleet default");     // the tag is in the title bar, not in the used-by pill
    expect([text(work.querySelector(".s-account-title-left strong")), text(work.querySelector(".s-account-used")), text(work.querySelector(".s-account-usage"))])
      .toEqual(["Account “work”", "used by 1 agent · 1 ClassicBot room", "7d82%(stale)"]);
    expect([text(off.querySelector(".s-auth-state")), text(off.querySelector(".s-account-used"))]).toEqual(["not connected", "used by no agent"]);
    expect(text(off.querySelector(".s-actions button"))).toBe("Connect");
    expect(off.querySelector(".s-actions").textContent).not.toContain("Move agents here");      // a signed-out account takes no agents
    const team2 = rowOf("codex", "team2");
    expect(team2.querySelector(".s-actions button")?.textContent ?? null).toBe("Move agents here");   // (the box layout drops the trailing "…")
    expect(text(team2.querySelector("details"))).toContain("Send /login in chat");
    expect(team2.querySelector("details code")).toBeNull();
  });

  it("an offline computer's accounts are drawn read-only under its name, with the reason (the machine scope)", async () => {
    await mount();
    const m = card("claude-code").querySelector(".s-account-machine");
    expect(text(m.querySelector("strong"))).toBe("On Desk PC");
    expect(text(m.querySelector(".s-account-why"))).toBe("Desk PC is offline. Start its Runtime to manage its accounts.");   // #3190 Part 3c words the server's reason code
    expect(m.querySelectorAll("button")).toHaveLength(0);
  });

  it("Sign in opens the existing sign-in dialog for that account", async () => {
    await mount();
    fire(rowOf("claude-code", "personal").querySelector(".s-actions button"), "click"); await settle(4);
    const dialog = shell.shellStore.get().dialog;
    expect(dialog && dialog.props).toMatchObject({ backend: "claude-code", profile: "personal" });
  });

  it("Move agents here stages each chosen agent onto the account, keeping its other backend options", async () => {
    const { staged } = await mount();
    const move = [...rowOf("claude-code", "work").querySelectorAll(".s-actions button")].find((b: any) => b.textContent === "Move agents here");
    fire(move, "click"); await settle(6);
    const items = [...p.root.querySelectorAll(".s-account-move li")] as any[];
    expect(items.map((li) => [text(li.querySelector("span")), text(li.querySelector("small"))])).toEqual([["rev", "now: Default connection"], ["ops", "now: Default connection"]]);   // dev is already on it
    const box = items[1].querySelector("input"); box.checked = true; fire(box, "change"); await settle(4);
    const stageBtn = [...p.root.querySelectorAll("dialog button, .dlg button")].find((b: any) => b.textContent === "Stage") as any;
    fire(stageBtn, "click"); await settle(6);
    expect(staged).toEqual([["ops", { backend_options: { codex: { speed: "fast" }, "claude-code": { credential_profile: "work" } } }]]);
  });

  it("the fleet default: lists signed-in accounts, stages the change and keeps showing it until Save", async () => {
    const { defaults } = await mount();
    const sel = card("claude-code").querySelector(".s-account-default select");
    expect([...sel.querySelectorAll("option")].map((o: any) => o.value ?? o.getAttribute("value") ?? "")).toEqual(["", "work"]);   // not the signed-out one
    sel.value = "work"; fire(sel, "change"); await settle(4);
    expect(defaults).toEqual([["claude-code", "work"]]);
    expect(card("claude-code").querySelector(".s-account-default select").value).toBe("work");
  });

  it("the fleet default's backend_options: the whole map, two CLIs' choices adding up, null when back to what is saved", () => {
    const saved = { codex: { speed: "fast" }, "claude-code": { prompt_cache_ttl: "1h" } };
    const one = A.defaultsBackendOptions(saved, undefined, "claude-code", "work");
    expect(one).toEqual({ codex: { speed: "fast" }, "claude-code": { prompt_cache_ttl: "1h", credential_profile: "work" } });
    const two = A.defaultsBackendOptions(saved, one, "codex", "team2");
    expect(two).toEqual({ codex: { speed: "fast", credential_profile: "team2" }, "claude-code": { prompt_cache_ttl: "1h", credential_profile: "work" } });
    expect(A.defaultsBackendOptions(saved, one, "claude-code", null)).toBeNull();                    // back to what is saved
    expect(A.defaultsBackendOptions({ "claude-code": { credential_profile: "work" } }, undefined, "claude-code", null)).toEqual({});   // the CLI's entry goes
    expect(saved).toEqual({ codex: { speed: "fast" }, "claude-code": { prompt_cache_ttl: "1h" } });   // not changed in place
  });

  it("in zh-TW", async () => {
    i18n.setLang("zh-TW", { store: false });
    await mount();
    expect([text(rowOf("claude-code", "default").querySelector(".s-account-title-left strong")), text(rowOf("claude-code", "work").querySelector(".s-account-used"))])
      .toEqual(["預設連接", "使用者：1 個 Agent · 1 個 ClassicBot 房間"]);
  });

  it("the Agent dialog's Account field: the fleet default first, signed-in accounts choosable, a signed-out one disabled", async () => {
    let picked = "";
    await p.mount(h(A.AccountSelect, { id: "ag-account", backend: "claude-code", value: "", onChange: (v: string) => { picked = v; } }));
    await settle(8);
    const opts = [...p.root.querySelectorAll("#ag-account option")] as any[];
    expect(opts.map((o) => [o.value ?? o.getAttribute("value") ?? "", text(o), !!o.disabled])).toEqual([["", "Fleet default (default connection)", false], ["default", "Default connection", false], ["personal", "personal — not connected", true], ["work", "work", false]]);
    const sel = p.root.querySelector("#ag-account"); sel.value = "work"; fire(sel, "change"); await settle(2);
    expect(picked).toBe("work");
  });

  it("no Account field for a CLI without accounts, and the view says when it could not be read", async () => {
    await p.mount(h(A.AccountSelect, { id: "ag-account", backend: "grok", value: "", onChange: () => {} })); await settle(8);
    expect(p.root.querySelector("#ag-account")).toBeNull();
    await p.unmount(); A.accountsStore.set({ loaded: false, failed: false, view: null });
    (globalThis as any).fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: "accounts_need_a_local_admin" }) });
    // Ridge #3321 S07: the section keeps its heading, and the shared error state offers Retry.
    try { await mount(); const alert = p.root.querySelector("[role=alert]");
      expect([text(alert).startsWith("Could not read the accounts."), text(p.root.querySelector(".s-accounts h3")), !![...p.root.querySelectorAll(".s-accounts button")].find((b: any) => text(b) === "Try again")])
        .toEqual([true, "Accounts", true]); }
    finally { (globalThis as any).fetch = fetchFake; }
  });
});

it.each(["en", "zh-TW"])("Default usage card agrees with the dialog after a failed renewal (#5675, %s)", async lang => {
  i18n.setLang(lang, { store: false });
  view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[0],
    credential: { source: "managed", kind: "setup-token", state: "verified" },
    usageSignin: { connected: false, defaultTarget: "@default-12345678-1234-1234-1234-123456789abc-3",
      renewalPending: true, keepAlive: true, meterSource: "agent", lastOutcome: "transient" },
  }] }] };
  await mount();
  const line = card("claude-code").querySelector("[data-usage-signin]");
  // M-5059: a pending Default sign-in reads as a named one's ("Renewal pending"), no longer "Sign in again".
  expect(text(line.querySelector(".s-auth-state"))).toBe(lang === "en" ? "Renewal pending" : "等待更新");
  expect(text(line.querySelector(".btn-primary"))).toBe(lang === "en" ? "Sign in again" : "重新登入");
  expect(line.querySelector("[data-usage-renew]")).toBeNull();
});

it.each(["en", "zh-TW"])("a due Default usage sign-in offers Renew now, as a named one (M-5059, %s)", async lang => {
  i18n.setLang(lang, { store: false });
  view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[0],
    credential: { source: "managed", kind: "setup-token", state: "verified" },
    usageSignin: { connected: false, defaultTarget: "@default-12345678-1234-1234-1234-123456789abc-3",
      renewalPending: true, canRenew: true, keepAlive: true, meterSource: "agent" },
  }] }] };
  await mount();
  const line = card("claude-code").querySelector("[data-usage-signin]");
  expect(text(line.querySelector(".s-auth-state"))).toBe(lang === "en" ? "Renewal pending" : "等待更新");
  expect(text(line.querySelector("[data-usage-renew]"))).toBe(lang === "en" ? "Renew now" : "立即更新");
  expect(line.querySelector("[data-usage-renew]").classList.contains("btn-primary")).toBe(true);
  expect(line.querySelector("[data-usage-renew-hint]")).not.toBeNull();
});

it.each(["en", "zh-TW"])("an ended Default usage sign-in still asks to sign in again (M-5059, %s)", async lang => {
  i18n.setLang(lang, { store: false });
  view = { clis: [{ ...VIEW.clis[0], rows: [{ ...VIEW.clis[0]!.rows[0],
    credential: { source: "managed", kind: "setup-token", state: "verified" },
    usageSignin: { connected: false, ended: true, defaultTarget: "@default-12345678-1234-1234-1234-123456789abc-3", keepAlive: true },
  }] }] };
  await mount();
  const line = card("claude-code").querySelector("[data-usage-signin]");
  expect(text(line.querySelector(".s-auth-state"))).toBe(lang === "en" ? "Sign in again" : "需要重新登入");
  expect(line.querySelector("[data-usage-renew]")).toBeNull();
});
