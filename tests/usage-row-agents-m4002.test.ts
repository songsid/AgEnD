/**
 * M-4002 (the user, 12-01: 「訂閱用量 旁邊可以氣泡框 裡面寫目前用這個 profile 的 instance」): every login's row in the AI usage panel
 * has the shared ⓘ (info-tip.js); its bubble lists the agents on that login — Fleet and ClassicBot, display name and state —
 * or says none is. The agents come from the page's own status frame: each instance's `backend` and `credential_profile`
 * (list_instances' account label), matched with the usage row's `backend` and `profile`. A guest's frame keeps neither.
 * /api/ai-usage is a scripted fake: no server, no vendor call.
 */
import { USAGE_KEYS_GENERATION } from "../src/usage/key-generation.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { guestStatus } from "../src/web-guest-access.js";
import { usageRowBackend } from "../src/usage/providers.js";
import { USAGE_I18N_KEYS } from "../src/usage/i18n-keys.js";

const pct = (label: string, used: number) => ({ type: "percent", label, used, windowMs: 168 * 3_600_000 });
const PROVIDERS = [
  { id: "claude", name: "Claude (default)", defaultLogin: true, backend: "claude-code", status: "ok", metrics: [pct("Weekly", 30)] },
  { id: "claude:Han2", name: "Claude (Han2)", profile: "Han2", backend: "claude-code", status: "ok", metrics: [pct("Weekly", 60)] },
  { id: "claude:spare", name: "Claude (spare)", profile: "spare", noAgents: true, backend: "claude-code", status: "ok", metrics: [pct("Weekly", 5)] },
  { id: "codex:wii", name: "Codex (wii)", profile: "wii", backend: "codex", status: "ok", metrics: [pct("Weekly", 45)] },
  { id: "grok", name: "Grok", plan: "SuperGrok", backend: "grok", status: "ok", metrics: [pct("Weekly", 12)] },
];
const INSTANCES = [
  { name: "web-dev", display_name: "Web dev", backend: "claude-code", credential_profile: "Han2", status: "running" },
  { name: "reviewer", display_name: "Reviewer", backend: "claude-code", credential_profile: "Han2", status: "paused" },
  { name: "general", display_name: "General", backend: "claude-code", credential_profile: "default", status: "running" },
  { name: "room-a", display_name: "classic: room A", backend: "claude-code", credential_profile: "default", status: "stopped" },
  { name: "codex-dev", display_name: "Codex dev", backend: "codex", credential_profile: "wii", status: "running" },
  // Another CLI's profile of the same name, and a Windows agent (its login on its own computer: no account in the frame).
  { name: "kiro-han2", display_name: "Kiro", backend: "kiro-cli", credential_profile: "Han2", status: "running" },
  { name: "win-agent", display_name: "Windows agent", backend: "claude-code", runtime: "windows", status: "running" },
];

let usage: any, agents: any, store: any, i18n: any, htm: any, pg: AppPage | null = null;
beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  p0.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
  usage = await import("/assets/usage-dialog.js");
  agents = await import("/assets/usage-agents.js");
  store = await import("/assets/app-store.js");
  i18n = await import("/assets/app-i18n.js");
  htm = await import("/assets/app-html.js");
  p0.restore();
});
afterEach(async () => {
  if (pg) { await pg.unmount(); pg.restore(); pg = null; }
  usage?.usageViewStore.set({ compact: false });
  store?.applyStatus({ instances: [] });
  i18n?.setLang("en");
});
async function mount(lang: "en" | "zh-TW", compact: boolean, instances: unknown[] = INSTANCES, providers: unknown[] = PROVIDERS,
  accountReport?: (query: URLSearchParams) => unknown) {
  pg = page({ storage: { agend_tour_done: "1" } });
  i18n.setLang(lang);
  usage.usageViewStore.set({ compact });
  store.applyStatus({ instances });
  (globalThis as any).fetch = async (url: string) => ({
    ok: true, status: 200, headers: { get: () => null }, json: async () => url.startsWith("/ui/usage-report?")
      ? accountReport?.(new URL(url, "http://localhost").searchParams)
      : { fetchedAt: new Date().toISOString(), providers },
  });
  await pg.mount(htm.html`<${usage.UsageBody} owner="" />`);
  await settle(20);
  return pg;
}
const rowOf = (p: AppPage, name: string) => [...p.root.querySelectorAll(".u-crow")].find((r: any) => r.querySelector(".u-crow-name")?.textContent === name) as any;
const tipOf = (el: any) => el.querySelector(".u-agents-tip");
const open = async (el: any) => { fire(tipOf(el).querySelector(".info-tip-btn"), "click"); await settle(); return tipOf(el).querySelector(".info-tip-body"); };
// M-4801: a login whose agents the page can't list still has its ⓘ for "Manage this account" — and nothing about agents.
const onlyManage = async (row: any) => {
  const body = await open(row);
  expect(body.querySelectorAll(".u-agents-row, .u-agents-title")).toHaveLength(0);
  expect(body.textContent.trim()).toBe("Manage this account");
};
const rowsIn = (body: any) => [...body.querySelectorAll(".u-agents-row")].map((r: any) => [r.querySelector(".u-agents-name").textContent, r.querySelector(".u-agents-state")?.textContent ?? null]);
const hourlyReport = (q: URLSearchParams, total: number, changes: Record<string, string | number> = {}) => ({
  range: { hours: { fromMs: Number(q.get("fromMs")), toMs: Number(q.get("toMs")), backend: q.get("backend"), profile: q.get("profile"), ...changes } },
  totals: { total },
  rows: [{ key: "web-dev", total }],
});

describe("which agents a row lists", () => {
  it("a profile's row: that CLI's agents on that profile; the default row: the shared sign-in's; never another CLI's or a Windows agent", () => {
    const names = (p: unknown) => agents.agentsOnRow(p, INSTANCES).map((a: any) => a.name);
    // Running first, then paused, then stopped; by display name within each (the user: 「要，執行中排前面」).
    expect(names(PROVIDERS[1])).toEqual(["web-dev", "reviewer"]);   // Web dev (running), Reviewer (paused)
    expect(names(PROVIDERS[0])).toEqual(["general", "room-a"]);     // General (running), classic: room A (stopped)
    expect(names(PROVIDERS[2])).toEqual([]);
    expect(names(PROVIDERS[3])).toEqual(["codex-dev"]);
  });
  it("a CLI without profiles (its label null) is the CLI's only row", () => {
    expect(agents.agentsOnRow(PROVIDERS[4], [{ name: "g", backend: "grok", credential_profile: null, status: "running" }]).map((a: any) => a.name)).toEqual(["g"]);
  });
  it("unknown (null) when the row names no CLI, or the frame carries no account at all (a guest's, an older fleet's)", () => {
    expect(agents.agentsOnRow({ id: "x", name: "X" }, INSTANCES)).toBeNull();
    expect(agents.agentsOnRow(PROVIDERS[1], INSTANCES.map(({ credential_profile: _c, ...i }: any) => i))).toBeNull();
  });
});

describe("the bubble", () => {
  it.each([["en", true], ["en", false], ["zh-TW", true], ["zh-TW", false]] as const)("lists a profile's agents with their state (%s, compact=%s)", async (lang, compact) => {
    const p = await mount(lang, compact);
    const host = compact ? rowOf(p, "Han2") : [...p.root.querySelectorAll(".u-provider")].find((s: any) => s.querySelector(".u-profile-name")?.textContent === "Han2");
    const btn = tipOf(host).querySelector(".info-tip-btn");
    expect(btn.getAttribute("aria-label")).toBe(lang === "en" ? "Agents on Han2" : "Han2 的 Agent");
    const body = await open(host);
    expect(body.hasAttribute("hidden")).toBe(false);
    expect(body.querySelector(".u-agents-title").textContent).toBe(lang === "en" ? "Running 1 / 2" : "執行中 1 / 共 2");
    expect(rowsIn(body)).toEqual(lang === "en" ? [["Web dev", "Running"], ["Reviewer", "Paused"]] : [["Web dev", "執行中"], ["Reviewer", "已暫停"]]);
    expect(body.querySelector(".u-agents-state.is-running")).toBeTruthy();
    if (compact) expect(usage && p.root.querySelector(".u-provider"), "the ⓘ's tap opens no card").toBeNull();
  });
  it.each(["en", "zh-TW"] as const)("the default row, an unused profile and a one-login CLI (%s)", async (lang) => {
    const p = await mount(lang, true);
    const def = await open(rowOf(p, lang === "en" ? "default" : "預設"));
    expect(def.querySelector(".u-agents-title").textContent).toBe(lang === "en" ? "Running 1 / 2" : "執行中 1 / 共 2");
    expect(rowsIn(def)).toEqual(lang === "en" ? [["General", "Running"], ["classic: room A", "Stopped"]] : [["General", "執行中"], ["classic: room A", "已停止"]]);
    fire(p.document, "keydown", { key: "Escape" }); await settle();
    const spare = await open(rowOf(p, "spare"));
    expect(spare.textContent).toContain(lang === "en" ? "No agents on this profile" : "此帳號目前沒有 Agent");
    expect(tipOf(rowOf(p, "spare")).className).toContain("is-empty");
    fire(spare.querySelectorAll('[role="tab"]')[1], "click"); await settle();
    expect(spare.querySelector(".u-local-usage").textContent).toContain(lang === "en" ? "Past 7 days" : "過去 7 天");
    fire(spare.querySelectorAll('[role="tab"]')[0], "click"); await settle();
    fire(p.document, "keydown", { key: "Escape" }); await settle();
    // Grok: its only login; the ⓘ after the plan's badge.
    const grok = rowOf(p, "Grok"), head = grok.querySelector(".u-crow-head");
    expect([...head.children].map((c: any) => c.className.split(" ")[0])).toEqual(["u-crow-open", "pill", "info-tip", "icon-btn"]);
    expect((await open(grok)).textContent).toContain(lang === "en" ? "No agents use this account" : "此帳號目前沒有 Agent");
  });
  it("running first, then paused, then stopped, by name in each; twelve names, then \"and N more\"; the title counts the running", async () => {
    // Fifteen, their states mixed and their names out of order: stopped, paused and running in turn.
    const states = ["stopped", "paused", "running"];
    const many = Array.from({ length: 15 }, (_, i) => ({ name: `a${String(i).padStart(2, "0")}`, display_name: `Agent ${String(14 - i).padStart(2, "0")}`, backend: "codex", credential_profile: "wii", status: states[i % 3] }));
    const p = await mount("en", true, many);
    const body = await open(rowOf(p, "wii"));
    expect([body.querySelectorAll(".u-agents-row").length, body.querySelector(".u-agents-more").textContent, body.querySelector(".u-agents-title").textContent])
      .toEqual([12, "and 3 more", "Running 5 / 15"]);
    expect(rowsIn(body).map(([n, s]) => `${s}:${n}`)).toEqual([
      "Running:Agent 00", "Running:Agent 03", "Running:Agent 06", "Running:Agent 09", "Running:Agent 12",
      "Paused:Agent 01", "Paused:Agent 04", "Paused:Agent 07", "Paused:Agent 10", "Paused:Agent 13",
      "Stopped:Agent 02", "Stopped:Agent 05"]);
    await pg!.unmount(); pg!.restore(); pg = null;
    const z = await mount("zh-TW", true, many);
    expect((await open(rowOf(z, "wii"))).querySelector(".u-agents-title").textContent).toBe("執行中 5 / 共 15");
  });
  it("the bubble follows the status frame (an agent paused, or moved to another profile) without refetching rolling windows", async () => {
    const p = await mount("en", true);
    const reads: string[] = []; const was = (globalThis as any).fetch; (globalThis as any).fetch = async (...a: unknown[]) => { reads.push(String(a[0])); return was(...a); };
    store.applyStatus({ instances: INSTANCES.map((i: any) => i.name === "web-dev" ? { ...i, credential_profile: "spare" } : i) }); await settle();
    expect(rowsIn(await open(rowOf(p, "spare")))).toEqual([["Web dev", "Running"]]);
    expect(reads).toEqual([]);
  });
  it("keeps simultaneous rolling pool reports separate and links to their exact reads", async () => {
    const requests: string[] = [];
    const provider = { ...PROVIDERS[1], backend: "antigravity", name: "Antigravity (Han2)",
      metrics: ["Gemini", "Argon"].map(label => ({ ...pct("Weekly", 25), pool: { label } })) };
    const p = await mount("en", true, INSTANCES, [provider], q => {
      requests.push(q.toString());
      return hourlyReport(q, q.get("pool") === "Gemini" ? 11000 : 22000, { pool: q.get("pool")! });
    });
    const body = await open(rowOf(p, "Han2"));
    fire(body.querySelectorAll('[role="tab"]')[1], "click"); await settle();
    const windows = [...body.querySelectorAll(".u-local-window")];
    expect(requests).toHaveLength(2);
    expect(windows).toHaveLength(2);
    for (const [index, row] of windows.entries()) {
      expect(row.textContent).toContain(index ? "22k" : "11k");
      expect(row.querySelector("a").getAttribute("href")).toBe("/ui/fleet/usage?" + requests[index]);
    }
  });
  it.each(["en", "zh-TW"] as const)("prefetches both windows, reuses the report without a hover read and remembers the selected tab (%s)", async lang => {
    const requests: URLSearchParams[] = [];
    const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const provider = { ...PROVIDERS[1], metrics: [
      { ...pct("Session", 20), windowMs: 5 * 3_600_000, resetsAt },
      { ...pct("Weekly", 60), resetsAt },
    ] };
    const p = await mount(lang, true, INSTANCES, [provider], query => {
      requests.push(query);
      return hourlyReport(query, 49000);
    });
    expect(requests).toHaveLength(2);
    expect(requests.every(q => q.get("backend") === "claude-code" && q.get("profile") === "Han2")).toBe(true);
    const row = rowOf(p, "Han2");
    const body = await open(row);
    expect(body.querySelector(".u-local-usage")).toBeNull();
    const tabs = [...body.querySelectorAll('[role="tab"]')];
    expect(tabs.map(tab => tab.textContent)).toEqual(lang === "en" ? ["Agents", "Token use"] : ["Agent", "Token 用量"]);
    fire(tabs[1], "click"); await settle();
    expect(body.querySelector(".u-local-usage").textContent).toContain("49k");
    expect(body.querySelectorAll(".u-local-window")).toHaveLength(2);
    expect(body.querySelector("[data-agent]")).toBeNull();
    fire(p.document, "keydown", { key: "Escape" }); await settle();
    const again = await open(row);
    expect(again.querySelector('[role="tab"][aria-selected="true"]').textContent).toBe(lang === "en" ? "Token use" : "Token 用量");
    expect(again.querySelector(".u-local-usage").textContent).toContain("49k");
    expect(requests).toHaveLength(2);
  });
  it("keeps reports for different backends and profiles apart when their windows start together", async () => {
    const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const metrics = [{ ...pct("Weekly", 25), resetsAt }];
    const accounts = [
      { ...PROVIDERS[1], metrics, total: 11000 },
      { ...PROVIDERS[2], metrics, total: 22000 },
      { ...PROVIDERS[3], id: "codex:Han2", name: "Codex (Han2)", profile: "Han2", metrics, total: 33000 },
    ];
    const p = await mount("en", false, INSTANCES, accounts, query => {
      const account = accounts.find(a => a.backend === query.get("backend") && a.profile === query.get("profile"))!;
      return hourlyReport(query, account.total);
    });
    for (const account of accounts) {
      const card = [...p.root.querySelectorAll(".u-provider")].find(el => el.querySelector(".u-head strong")?.getAttribute("title") === account.name);
      const bubble = await open(card);
      fire(bubble.querySelectorAll('[role="tab"]')[1], "click"); await settle();
      const total = bubble.querySelector(".u-local-window [aria-live]").textContent;
      expect(total).toContain(`${account.total / 1000}k`);
      fire(p.document, "keydown", { key: "Escape" }); await settle();
    }
  });
  it.each(["profile", "window"] as const)("does not display a report that echoes a different %s", async mismatch => {
    const resetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const provider = { ...PROVIDERS[1], metrics: [{ ...pct("Weekly", 25), resetsAt }] };
    const p = await mount("en", true, INSTANCES, [provider], query => hourlyReport(query, 99000,
      mismatch === "profile" ? { profile: "spare" } : { fromMs: Number(query.get("fromMs")) - 3_600_000 }));
    const bubble = await open(rowOf(p, "Han2"));
    fire(bubble.querySelectorAll('[role="tab"]')[1], "click"); await settle();
    expect(bubble.querySelector(".u-local-usage").textContent).toContain("Account usage not recorded");
    expect(bubble.querySelector(".u-local-usage").textContent).not.toContain("99k");
  });
  it("a guest's frame (no account): only what the row showed before — the server's no-agents mark, nothing else", async () => {
    const guest = guestStatus({ instances: INSTANCES }, new Set(INSTANCES.map(i => i.name)));
    expect(guest.instances.some(i => "credential_profile" in i || "credential_profile_unknown" in i)).toBe(false);
    expect(agents.agentsOnRow(PROVIDERS[1], guest.instances)).toBeNull();
    const p = await mount("en", true, guest.instances);
    await onlyManage(rowOf(p, "Han2"));
    expect(tipOf(rowOf(p, "spare")).querySelector(".info-tip-btn").getAttribute("aria-label")).toBe("No agents on this profile");
  });
});

describe("an agent whose account the fleet could not work out (Prism on #4659)", () => {
  const unresolved = { name: "room-x", display_name: "classic: room X", backend: "claude-code", credential_profile_unknown: true, status: "running" };
  it("alone, and beside a known agent of another CLI: every login of its CLI is unknown; the other CLI's rows still list theirs", () => {
    expect(PROVIDERS.slice(0, 3).map((p) => agents.agentsOnRow(p, [unresolved]))).toEqual([null, null, null]);
    const mixed = [unresolved, { name: "codex-dev", display_name: "Codex dev", backend: "codex", credential_profile: "wii", status: "running" }];
    expect(PROVIDERS.slice(0, 3).map((p) => agents.agentsOnRow(p, mixed)), "never \"No agents on this profile\" for a Claude login").toEqual([null, null, null]);
    expect(agents.agentsOnRow(PROVIDERS[3], mixed).map((a: any) => a.name)).toEqual(["codex-dev"]);
  });
  it("beside known agents of the same CLI: no partial list or count for any of its logins", () => {
    expect(PROVIDERS.slice(0, 3).map((p) => agents.agentsOnRow(p, [...INSTANCES, unresolved]))).toEqual([null, null, null]);
    expect(agents.agentsOnRow(PROVIDERS[3], [...INSTANCES, unresolved]).map((a: any) => a.name)).toEqual(["codex-dev"]);
  });
  it("a Windows agent (no account in the frame, no flag) is simply not listed — its login is on its own computer", () => {
    expect(agents.agentsOnRow(PROVIDERS[1], INSTANCES).map((a: any) => a.name)).toEqual(["web-dev", "reviewer"]);
    expect(INSTANCES.find((i: any) => i.name === "win-agent")).not.toHaveProperty("credential_profile_unknown");
  });
  it("on the page: the unknown CLI's rows show only the server's no-agents mark (if any); a guest's frame keeps neither field", async () => {
    const p = await mount("en", true, [...INSTANCES, unresolved]);
    await onlyManage(rowOf(p, "Han2"));
    expect(tipOf(rowOf(p, "spare")).querySelector(".info-tip-btn").getAttribute("aria-label")).toBe("No agents on this profile");
    expect(rowsIn(await open(rowOf(p, "wii")))).toEqual([["Codex dev", "Running"]]);
    const guest = guestStatus({ instances: [...INSTANCES, unresolved] }, new Set([...INSTANCES, unresolved].map(i => i.name)));
    expect(guest.instances.some(i => "credential_profile_unknown" in i || "credential_profile" in i)).toBe(false);
  });
});

it("each usage row names its CLI from the usage spec's provider id", () => {
  expect(["claude", "claude:Han2", "codex:wii", "grok", "muse", "kiro", "antigravity:x", "nope"].map(usageRowBackend))
    .toEqual(["claude-code", "claude-code", "codex", "grok", "muse", "kiro-cli", "antigravity", null]);
});

it.each([
  ["en", "Refresh usage for Claude (Han2)", "Renew usage sign-in", "This may use a little of your quota."],
  ["zh-TW", "重新整理 Claude (Han2) 的用量", "立即更新用量登入", "這可能會用掉少量額度。"],
] as const)("discloses renewal and cost on the eligible refresh button (%s)", async (lang, label, renew, cost) => {
  const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true };
  const p = await mount(lang, false, INSTANCES, [a]);
  const button = p.root.querySelector(".u-account-refresh")!;
  for (const attr of ["title", "aria-label"]) {
    for (const text of [label, renew, cost]) expect(button.getAttribute(attr)).toContain(text);
  }
  expect(button.getAttribute("title")).toContain("Claude Haiku");
  expect(button.getAttribute("title")).toContain(lang === "en" ? "quota. AgEnD" : "額度。AgEnD");
  expect(p.root.querySelector(".u-account-renew")).toBeNull();
  const post = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, json: async () => ({ providers: [a] }) }));
  (globalThis as any).fetch = post;
  fire(button, "click"); await settle(20);
  expect(post).toHaveBeenCalledOnce();
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({ id: a.id, action: "renew-usage-signin" });
});

it.each([true, false])("requests renewal only in full mode and keeps compact refresh free (compact %s)", async compact => {
  const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true };
  const p = await mount("en", compact, INSTANCES, [a]);
  const button = p.root.querySelector(".u-account-refresh")!;
  const calls: unknown[] = [];
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  (globalThis as any).fetch = async (url: string, opts: RequestInit) => {
    calls.push([url, JSON.parse(String(opts.body))]);
    await wait;
    return { ok: true, json: async () => ({ providers: [a], result: "pending" }) };
  };
  fire(button, "click"); await settle();
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(p.root.querySelector(".u-account-result")?.textContent).toBe("Updating…");
  release(); await settle(20);
  expect(calls).toEqual([[`/ui/accounts/usage-refresh?keys=${USAGE_KEYS_GENERATION}`, compact ? { id: a.id } : { id: a.id, action: "renew-usage-signin" }]]);
  for (const attr of ["title", "aria-label"]) {
    expect(button.getAttribute(attr)?.includes("quota")).toBe(!compact);
    expect(button.getAttribute(attr)?.includes("Renew usage sign-in")).toBe(!compact);
  }
  expect(!!rowOf(p, "Han2")).toBe(compact);
  const result = p.root.querySelector(".u-account-result")!;
  expect(result.querySelector("button")).toBeFalsy();
  expect(result.textContent).toContain("No new usage reading.");
  expect(result.textContent?.includes("Renewal is still pending")).toBe(!compact);
});

it("keeps a compact account free even after its individual card expands", async () => {
  const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true };
  const p = await mount("en", true, INSTANCES, [a]);
  fire(rowOf(p, a.profile!).querySelector(".u-crow-open"), "click");
  await settle(20);
  const button = p.root.querySelector(".u-provider .u-account-refresh")!;
  expect(button.getAttribute("title")).not.toContain("quota");
  const post = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, json: async () => ({ providers: [a] }) }));
  (globalThis as any).fetch = post;
  fire(button, "click"); await settle(20);
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({ id: a.id });
});

it("keeps brief renewal feedback on the right account across other presses and stale polls", async () => {
  const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true }, b = PROVIDERS[2]!;
  const intervals = vi.spyOn(globalThis, "setInterval");
  const p = await mount("en", false, INSTANCES, [a, b]).catch(error => { intervals.mockRestore(); throw error; });
  const tick = intervals.mock.calls.find(([, ms]) => ms === 60_000)?.[0] as () => void;
  intervals.mockRestore();
  const posts: unknown[] = [];
  let fail = false;
  let providers: unknown[] = [a, b];
  (globalThis as any).fetch = async (url: string, opts: RequestInit) => {
    if (url.startsWith("/api/ai-usage")) return { ok: true, json: async () => ({ providers, fetchedAt: new Date().toISOString() }) };
    const body = JSON.parse(String(opts.body));
    posts.push(body);
    const target = body.id === a.id ? a : b;
    return { ok: !fail, json: async () => ({ providers: [target], result: target === a ? "pending" : null }) };
  };
  const renew = async () => {
    const button = [...p.root.querySelectorAll(".u-account-refresh")].find(el => el.getAttribute("title")?.includes(a.name));
    fire(button!, "click"); await settle(20);
  };
  const refreshOther = async () => {
    fire(p.root.querySelectorAll(".u-account-refresh")[1]!, "click"); await settle(20);
  };
  const pending = () => expect(p.root.textContent).toContain("Renewal is still pending");
  await renew();
  pending();
  await refreshOther();
  pending();
  expect(posts).toEqual([{ id: a.id, action: "renew-usage-signin" }, { id: b.id }]);
  fail = true;
  await refreshOther();
  pending();
  fail = false;
  const poll = async (rows: unknown[]) => {
    providers = rows;
    tick(); await settle(20);
  };
  await poll([b, { ...a, via: "usage-signin", stale: true }]);
  pending();
  const buttons = p.root.querySelectorAll(".u-account-refresh");
  // M-4931: the poll reversed the response, but the stale card and
  // renewal action stay together in their original first position.
  expect(buttons[0]!.getAttribute("title")).toContain("Refresh usage for Claude (Han2)");
  expect(buttons[1]!.getAttribute("title")).toBe("Refresh usage for Claude (spare)");
  expect(p.root.querySelectorAll(".u-provider")[0]!.classList.contains("is-stale")).toBe(true);
  await renew();
  expect(posts.at(-1)).toEqual({ id: a.id, action: "renew-usage-signin" });
  await poll([b, { ...a, via: "usage-signin" }]);
  expect(p.root.querySelector(".u-account-result")).toBeFalsy();
  await renew();
  pending();
  await poll([b]);
  await poll([a, b]);
  expect(p.root.querySelector(".u-account-result")).toBeFalsy();
});

it("reports a renewed login separately from a throttled read without repeating the request", async () => {
  const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true };
  const p = await mount("en", false, INSTANCES, [a]);
  const post = vi.fn(async () => ({ ok: true, json: async () => ({
    providers: [PROVIDERS[1]], result: "renewed", retryAfterSec: 17,
  }) }));
  (globalThis as any).fetch = post;
  const button = p.root.querySelector(".u-account-refresh")!;
  fire(button, "click"); fire(button, "click"); await settle(20);
  expect(post).toHaveBeenCalledOnce();
  expect(p.root.querySelector(".u-account-result")?.textContent).toContain("Usage sign-in renewed. Try refreshing again in 17 seconds.");
});

it("keeps the add sign-in note in the last account’s info bubble only", async () => {
  const p = await mount("zh-TW", true, INSTANCES, [PROVIDERS[1], { ...PROVIDERS[2], needsUsageSignin: true }]);
  expect(p.root.querySelector(".u-account-result")).toBeNull();
  expect((await open(rowOf(p, "Han2"))).textContent).not.toContain("新增用量登入");
  expect((await open(rowOf(p, "spare"))).textContent).toContain("新增用量登入");
  expect(p.root.querySelectorAll(".u-signin-advice")).toHaveLength(1);
});

it.each([true, false])("keeps the last usage sign-in meters and offers renewal only in full mode (compact %s)", async compact => {
  const row = { ...PROVIDERS[1]!, noAgents: true, via: "usage-signin", canRenewUsageSignin: true,
    stale: true, staleCause: "transient", cachedAt: new Date().toISOString() };
  const p = await mount("zh-TW", compact, [], [row]);
  expect(p.root.textContent).toContain("60%");
  expect(p.root.querySelector(".u-account-refresh")?.getAttribute("title")?.includes("額度")).toBe(!compact);
  expect(p.root.textContent).not.toContain("新增用量登入");
  expect(p.root.textContent).not.toContain("還沒有讀數");
});

it("replaces the no-meters hint from the renewal response without a poll", async () => {
  const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true, metrics: [], hint: "Saved credentials have no subscription meters.", read: { source: "none", result: "empty" } };
  const p = await mount("en", false, INSTANCES, [a]);
  expect(p.root.querySelector(".u-read-details")).toBeNull();
  expect(p.root.textContent).toContain("no subscription meters");
  expect(p.root.querySelector(".u-account-refresh")?.getAttribute("title")).toContain("quota");
  const post = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, json: async () => ({
    providers: [{ ...PROVIDERS[1]!, via: "usage-signin", plan: "Team" }], result: "renewed", updated: true,
  }) }));
  // The renewed meter starts a local rolling-window read. Keep that separate from the account refresh and reject a panel poll.
  const read = (globalThis as any).fetch;
  const windows: string[] = [];
  (globalThis as any).fetch = (url: string, init: RequestInit) => {
    if (!url.startsWith("/ui/usage-report?")) return post(url, init);
    windows.push(url);
    return read(url, init);
  };
  fire(p.root.querySelector(".u-account-refresh")!, "click");
  await settle(20);
  expect(windows).toHaveLength(1);
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0]![0]).toBe(`/ui/accounts/usage-refresh?keys=${USAGE_KEYS_GENERATION}`);
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({ id: a.id, action: "renew-usage-signin" });
  expect(p.root.textContent).not.toContain("no subscription meters");
  expect(p.root.textContent).toContain("60%");
  expect(p.root.textContent).toContain("Usage sign-in renewed. Usage updated.");
  expect(p.root.querySelector(".u-account-refresh")?.getAttribute("title")).not.toContain("quota");
});

it.each([
  ["en", true, false], ["zh-TW", true, true], ["en", false, true], ["zh-TW", false, false],
] as const)("shows the waiting hint in %s (compact %s, missing sign-in %s)", async (lang, compact, needsUsageSignin) => {
  const row = { ...PROVIDERS[1]!, metrics: [], needsUsageSignin, hint: "fallback", hintI18n: { key: "usage.hint.claude_token_waiting" } };
  const p = await mount(lang, compact, INSTANCES, [row]);
  expect(p.root.textContent).toContain(lang === "en" ? "Usage will appear here" : "使用這個帳號的 Agent 回覆並回報用量後");
  if (needsUsageSignin) expect((await open(p.root)).textContent).toContain(lang === "en" ? "add a usage sign-in" : "新增用量登入");
});

it.each([true, false])("points to adding a missing usage sign-in without a quota warning (compact %s)", async compact => {
  const p = await mount("en", compact, INSTANCES, [{ ...PROVIDERS[1]!, needsUsageSignin: true, metrics: [] }]);
  expect((await open(p.root)).textContent).toContain("add a usage sign-in in Settings");
  expect(p.root.querySelector(".u-account-refresh")?.getAttribute("title")).not.toContain("quota");
});

it.each([true, false])("keeps the missing sign-in instructions after a successful empty refresh (compact %s)", async compact => {
  const row = { ...PROVIDERS[1]!, metrics: [], needsUsageSignin: true };
  const p = await mount("zh-TW", compact, INSTANCES, [row]);
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ providers: [row], result: null }) });
  fire(p.root.querySelector(".u-account-refresh")!, "click");
  await settle(20);
  expect(p.root.querySelector(".u-account-result")?.textContent).not.toContain("新增用量登入");
  expect((await open(p.root)).textContent).toContain("新增用量登入");
  expect(p.root.textContent).not.toContain("無法更新，顯示上次的數據");
});

it.each([
  ["zh-TW", true, "minutes", 409], ["en", false, "hours", 503], ["en", true, "now", 0],
] as const)("explains a rejected setup-token statusline refresh (%s, compact %s, %s)", async (lang, compact, age, status) => {
  const row = { ...PROVIDERS[1]!, metrics: [pct("Weekly", 0)], observedAt: "2026-12-15T03:27:37.515Z",
    hint: "last reading", hintI18n: { key: "usage.hint.statusline_token_" + age, args: ["demo", 25] } };
  const p = await mount(lang, compact, INSTANCES, [row]);
  const post = vi.fn(async (_url: string, _init: RequestInit) => {
    if (!status) throw new Error("offline");
    return { ok: false, status, json: async () => ({ error: "usage_unavailable" }) };
  });
  (globalThis as any).fetch = post;
  fire(p.root.querySelector(".u-account-refresh")!, "click");
  await settle(20);
  expect(p.root.querySelector(".u-account-result")?.textContent).toContain(lang === "en" ? "usage sign-in" : "用量登入");
  expect(p.root.textContent).toContain("0%");
  expect(post).toHaveBeenCalledOnce();
  expect(JSON.parse(String(post.mock.calls[0]![1].body))).toEqual({ id: row.id });
});

it("renders the local usage hint with the retained view dictionary", async () => {
  // A tab opened before this feature has the shared dictionary but no new hint.
  expect(i18n.t("view.usageAddSignin")).toBe("view.usageAddSignin");
  const p = await mount("zh-TW", false, INSTANCES, [{ ...PROVIDERS[1]!, needsUsageSignin: true, metrics: [] }]);
  expect((await open(p.root)).textContent).toContain("新增用量登入");
  expect(p.root.textContent).not.toContain("usageAddSignin");
});

it.each([true, false])("reports ordinary account presses even when meters do not change (compact %s)", async compact => {
  const row = PROVIDERS[1]!;
  const p = await mount("en", compact, INSTANCES, [row]);
  const status = () => p.root.querySelector(".u-account-result")?.textContent;
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  let answer: object = { updated: true };
  (globalThis as any).fetch = async () => {
    await wait;
    return { ok: true, json: async () => ({ providers: [row], result: null, ...answer }) };
  };
  const click = async () => { fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20); };
  await click();
  expect(status()).toBe("Updating…");
  release(); await settle(20);
  expect(status()).toBe("Usage updated.");
  answer = { retryAfterSec: 17 }; await click();
  expect(status()).toBe("Try refreshing again in 17 seconds.");
  answer = { retryAfterSec: 1 }; await click();
  expect(status()).toBe("Try refreshing again in 1 second.");
  answer = { inProgress: true }; await click();
  expect(status()).toBe("Another refresh is in progress.");
  answer = { providers: [{ ...row, observedAt: new Date(2026, 1, 3, 4, 58).toISOString() }] }; await click();
  expect(status()).toMatch(/Showing the reading from .*2026.*04:58/);
  answer = { providers: [{ ...row, stale: true }] }; await click();
  expect(status()).toContain("Couldn't refresh");
});

it("shows the local observation time instead of the later cache write in zh-TW", async () => {
  const row = PROVIDERS[1]!;
  const p = await mount("zh-TW", true, INSTANCES, [row]);
  const at = new Date();
  at.setHours(4, 58, 42, 993);
  const saved = { ...row, stale: true, observedAt: at.toISOString(), cachedAt: new Date(at.getTime() + 950_000).toISOString() };
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ providers: [saved], result: null }) });
  fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20);
  expect(p.root.querySelector(".u-account-result")?.textContent).toBe("顯示的是 04:58 的用量。");
});

it.each(["en", "zh-TW"] as const)("makes no claim of a recent read on sibling cooldown or failed 429 (%s)", async lang => {
  const a = PROVIDERS[1]!, b = PROVIDERS[2]!;
  const p = await mount(lang, true, INSTANCES, [a, b]);
  const blocked = { ...a, status: "error", error: "Rate limited", metrics: [] };
  (globalThis as any).fetch = async (_url: string, opts: RequestInit) => {
    const first = JSON.parse(String(opts.body)).id === a.id;
    return { ok: true, json: async () => ({ providers: [first ? blocked : b], retryAfterSec: first ? 90 : 89 }) };
  };
  for (const button of p.root.querySelectorAll(".u-account-refresh")) {
    fire(button, "click"); await settle(20);
  }
  expect([...p.root.querySelectorAll(".u-account-result")].map(el => el.textContent)).toEqual(
    [90, 89].map(n => lang === "en" ? `Try refreshing again in ${n} seconds.` : `請在 ${n} 秒後再重新整理。`));
});

it.each(["reading", "stale", "empty"])("keeps a result on reorder but removes it on a superseding %s poll", async mode => {
  const a = { ...PROVIDERS[1]!, observedAt: "2026-01-01T04:58:00Z" }, b = PROVIDERS[2]!;
  const intervals = vi.spyOn(globalThis, "setInterval");
  const p = await mount("en", false, INSTANCES, [a, b]).catch(error => { intervals.mockRestore(); throw error; });
  const tick = intervals.mock.calls.find(([, ms]) => ms === 60_000)?.[0] as () => void;
  intervals.mockRestore();
  let replacement: object = { ...a };
  (globalThis as any).fetch = async (url: string) => ({ ok: true, json: async () => url.startsWith("/api/ai-usage")
    ? { providers: [b, replacement], fetchedAt: new Date().toISOString() }
    : { providers: [a], updated: mode !== "reading" } });
  fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20);
  const status = () => p.root.querySelector(".u-account-result")?.textContent;
  const initial = status();
  expect(initial).toContain(mode === "reading" ? "Showing the reading" : "Usage updated");
  tick(); await settle(20);
  expect(status()).toBe(initial);
  replacement = mode === "reading" ? { ...a, observedAt: "2026-01-02T04:58:00Z" }
    : mode === "stale" ? { ...a, stale: true } : { ...a, metrics: [] };
  tick(); await settle(20);
  expect(status()).toBeUndefined();
});

describe("provider instructions on usage cards", () => {
  const keys = USAGE_I18N_KEYS.filter(key => /^usage\.(hint|error)\./.test(key));
  it.each(["en", "zh-TW"] as const)("renders every hint and error key in %s with only commands in code", async lang => {
    expect(keys).toContain("usage.error.token_rejected");
    expect(keys).toContain("usage.hint.claude_api_key");
    const args = ["agy", "2", "3"];
    const providers = keys.map(key => ({
      id: key, name: key, metrics: [],
      ...(key.startsWith("usage.error.")
        ? { status: "error", error: "fallback", errorI18n: { key, args } }
        : { status: "ok", hint: "fallback", hintI18n: { key, args } }),
    }));
    const p = await mount(lang, false, [], providers);
    const cards = [...p.root.querySelectorAll(".u-provider")];
    expect(cards).toHaveLength(keys.length);
    for (const key of keys) {
      const card = cards.find(el => el.querySelector(".u-head strong")?.getAttribute("title") === key)!;
      const line = card.querySelector(key.startsWith("usage.error.") ? ".u-err" : ".note")!;
      const text = args.reduce((s, a, i) => s.replaceAll(`{${i}}`, a), i18n.t(`view.${key}`));
      expect(line.textContent, key).toBe(text.replaceAll("`", ""));
      expect([...line.querySelectorAll("code")].map(el => el.textContent), key)
        .toEqual(text.split("`").filter((_: string, i: number) => i % 2));
    }
  });

  it("keeps fallback text inert, including markup and an unmatched backtick", async () => {
    const hint = "Try `<img src=x>` or `grok login` and keep `";
    const p = await mount("en", false, [], [
      { ...PROVIDERS[0], metrics: [], status: "no-credentials", hint },
      { ...PROVIDERS[1], metrics: [], status: "error", transient: true, error: hint },
      { ...PROVIDERS[2], stale: true, cachedAt: new Date().toISOString(), staleCause: "error", hint },
    ]);
    expect(p.root.querySelectorAll(".u-provider code")).toHaveLength(6);
    expect(p.root.querySelector(".u-provider .note img")).toBeNull();
    expect(p.root.querySelector(".u-stale-detail")?.textContent).toBe("Try <img src=x> or grok login and keep `");
    expect(p.root.querySelector(".u-stale")?.getAttribute("title")).toBe("Try <img src=x> or grok login and keep `");
  });

  it("formats the compact error and keeps its native tooltip plain", async () => {
    const p = await mount("zh-TW", true, [], [{ ...PROVIDERS[0], status: "error", metrics: [],
      error: "fallback", errorI18n: { key: "usage.error.token_rejected", args: ["agy"] } }]);
    const note = p.root.querySelector(".u-crow-note")!;
    expect(note.querySelector("code")?.textContent).toBe("agy");
    expect(note.getAttribute("title")).toBe("Token 已被拒絕。請執行一次 agy 以更新登入。");
  });
});

it.each(["en", "zh-TW"] as const)("explains a different account before and after refresh in %s", async locale => {
  const row = { ...PROVIDERS[1]!, usageSigninMismatch: true, metrics: [pct("Weekly", 0)],
    observedAt: new Date(2026, 11, 15, 11, 27).toISOString(), hint: "agent reading",
    hintI18n: { key: "usage.hint.statusline_token_minutes", args: ["demo", 25] } };
  const p = await mount(locale, locale === "zh-TW", INSTANCES, [row]);
  const mismatch = locale === "en" ? "different account" : "另一個帳號";
  const check = () => {
    const text = p.root.querySelector(".u-account-result")?.textContent;
    expect(text).toContain(mismatch);
    expect(text).toContain("11:27");
    expect(text).toContain(locale === "en" ? "disconnect" : "中斷");
    expect(p.root.textContent).toContain("0%");
  };
  check();
  const post = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, json: async () => ({ providers: [row] }) }));
  (globalThis as any).fetch = post;
  const press = async () => { fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20); };
  await press();
  check();
  post.mockRejectedValueOnce(new Error("offline"));
  await press();
  check();
  expect(post.mock.calls.map(call => JSON.parse(String(call[1].body)))).toEqual([{ id: row.id }, { id: row.id }]);
  post.mockResolvedValueOnce({ ok: true, json: async () => ({ providers: [{ ...row, usageSigninMismatch: false }] }) });
  await press();
  expect(p.root.textContent).not.toContain(mismatch);
});

it("keeps the mismatch explanation during cooldown without inventing a reading from a cache date", async () => {
  const row = { ...PROVIDERS[1]!, usageSigninMismatch: true, metrics: [], cachedAt: new Date().toISOString() };
  const p = await mount("en", false, INSTANCES, [row]);
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ providers: [row], retryAfterSec: 17 }) });
  fire(p.root.querySelector(".u-account-refresh")!, "click");
  await settle(20);
  const text = p.root.querySelector(".u-account-result")?.textContent;
  expect(text).toContain("different account");
  expect(text).toContain("17 seconds");
  expect(text).not.toContain("reading from");
});

it.each([["en", true], ["zh-TW", false]] as const)("shows separate local clocks and counts down without sending another request (%s)", async (lang, compact) => {
  const start = new Date(2026, 11, 17, 15, 14, 0).getTime();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const intervals = vi.spyOn(globalThis, "setInterval");
  try {
    const en = lang === "en";
    const a = { ...PROVIDERS[1]!, canRenewUsageSignin: true, read: {
      source: "statusline", result: "record", requestedAt: new Date(start).toISOString(),
      recordedAt: new Date(start - 60_000).toISOString(),
    } };
    const p = await mount(lang, compact, INSTANCES, [a]);
    const details = () => p.root.querySelector(".u-read-details")!.textContent!;
    expect(p.root.querySelector(".u-read-details")).toBeNull();
    const post = vi.fn(async () => ({ ok: true, json: async () => ({
      providers: [{ ...a, read: { ...a.read, result: "waiting", reason: "rate", retryAt: new Date(start + 3000).toISOString() } }],
      result: "renewed", retryAfterSec: 3,
    }) }));
    (globalThis as any).fetch = post;
    fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20);
    expect(details()).toContain(en ? "Agent status line" : "Agent 狀態列");
    expect(details()).toContain(en ? "Last successful service check —" : "上次成功查詢服務的時間 —");
    expect(details()).toContain(en ? "Requested" : "要求時間");
    expect(details()).toContain(en ? "Recorded" : "紀錄時間");
    expect(details()).toContain("15:14");
    expect(details()).toContain("15:13");
    expect(details()).toContain(en ? "The service limited requests." : "服務限制了查詢次數。");
    expect(details()).toContain(en ? "3 seconds" : "3 秒");
    const buttons = () => [...p.root.querySelectorAll(".u-account-refresh")].map(btn => btn.hasAttribute("disabled"));
    expect(buttons()).toEqual([true]);
    const tick = intervals.mock.calls.find(([, ms]) => ms === 1000)![0] as () => void;
    const poll = intervals.mock.calls.find(([, ms]) => ms === 60_000)![0] as () => void;
    (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ providers: [a] }) });
    poll(); await settle(20);
    expect(buttons()).toEqual([true]);
    clock.mockReturnValue(start + 2000); tick(); await settle(20);
    expect(details()).toContain(en ? "1 second." : "1 秒");
    clock.mockReturnValue(start + 3000); tick(); await settle(20);
    expect(buttons()).toEqual([false]);
    expect(details()).not.toContain(en ? "Try refreshing" : "請在");
    expect(post).toHaveBeenCalledOnce();
  } finally {
    intervals.mockRestore();
    clock.mockRestore();
  }
});

it.each([["en", true], ["zh-TW", false]] as const)("checks independent rows and compares service numbers and local records in %s", async (lang, compact) => {
  const at = "2026-01-01T00:00:00Z";
  const later = "2026-01-01T00:01:00Z";
  const direct = { ...PROVIDERS[3]!, read: { source: "service", result: "read", serviceAt: at, recordedAt: at } };
  const local = { ...PROVIDERS[1]!, recordOnly: true, read: { source: "statusline", result: "unchanged", recordedAt: at } };
  const p = await mount(lang, compact, INSTANCES, [direct, local]);
  const buttons = () => [...p.root.querySelectorAll(".u-account-refresh")];
  const record = () => buttons().find(b => b.getAttribute("title")?.includes("Han2"))!;
  const check = buttons().find(b => b !== record())!;
  expect(record().getAttribute("aria-label")).toBe(lang === "en" ? "Check the latest record for Claude (Han2)" : "查看 Claude (Han2) 的最新紀錄");
  let resume!: () => void;
  const held = new Promise<void>(done => { resume = done; });
  const calls: string[] = [];
  (globalThis as any).fetch = async (_: string, init: any) => {
    const id = JSON.parse(init.body).id;
    calls.push(id);
    if (id === direct.id) await held;
    const row = id === direct.id ? { ...direct, read: { ...direct.read, serviceAt: later, recordedAt: later } }
      : { ...local, read: { ...local.read, recordedAt: later } };
    return { ok: true, json: async () => ({ providers: [row], updated: id === direct.id }) };
  };
  fire(check, "click"); await settle(20);
  expect(record().hasAttribute("disabled")).toBe(false);
  fire(record(), "click"); await settle(20);
  expect(p.root.textContent).toContain(lang === "en" ? "New usage record received." : "已收到新的用量紀錄。");
  expect(p.root.textContent).not.toContain(lang === "en" ? "No newer record" : "沒有較新的紀錄");
  resume(); await settle(20);
  expect(p.root.textContent).toContain(lang === "en" ? "Checked just now. Usage is unchanged." : "剛剛已查詢，用量沒有變化。");
  fire(record(), "click"); await settle(20);
  expect(p.root.textContent).not.toContain(lang === "en" ? "New usage record received." : "已收到新的用量紀錄。");
  expect(calls).toEqual([direct.id, local.id, local.id]);
});

it("a manual batch compares each service reading and says once what came of it (#5830), a later one replacing it", async () => {
  const time = new Date().toISOString();
  const read = { source: "service", result: "read", serviceAt: time, recordedAt: time, requestedAt: time };
  const a = { ...PROVIDERS[3]!, read }, b = { ...PROVIDERS[4]!, read };
  const p = await mount("en", false, INSTANCES, [a, b]);
  const changed = { ...b, metrics: [pct("Weekly", 28)] };
  let rows: unknown[] = [changed, a];
  (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ fetchedAt: time, providers: rows }) });
  const press = async () => { fire(p.root.querySelector(".u-foot button")!, "click"); await settle(20); };
  await press();
  expect(p.root.querySelector(".u-refresh-all")!.textContent).toBe("Usage updated.");
  expect(p.root.querySelectorAll(".u-read-details")).toHaveLength(0);
  rows = [a, changed].map(row => ({ ...row, read: { ...read, result: "waiting", reason: "cooldown", retryAt: new Date(Date.now() + 25000).toISOString() } }));
  await press();
  expect(p.root.querySelector(".u-refresh-all")!.textContent).toMatch(/^Try refreshing again in 2[45] seconds\.$/);
  expect(p.root.querySelectorAll(".u-read-details")).toHaveLength(0);
  expect(p.root.textContent).not.toContain("Usage updated.");
  expect(p.root.textContent).not.toContain("Checked just now.");
});

it.each([true, false])("keeps an idle default visible and refreshable alongside a named login (compact %s)", async compact => {
  const idle = { ...PROVIDERS[3]!, id: "codex", name: "Codex (default)", profile: undefined, defaultLogin: true };
  const p = await mount("en", compact, INSTANCES, [idle, PROVIDERS[3]]);
  const buttons = [...p.root.querySelectorAll(".u-account-refresh")];
  expect(buttons).toHaveLength(2);
  const post = vi.fn(async (_url: string, _init: any) => ({ ok: true, json: async () => ({ providers: [idle], updated: true }) }));
  (globalThis as any).fetch = post;
  fire(buttons.find(b => b.getAttribute("title")?.includes("(default)"))!, "click");
  await settle(20);
  expect(JSON.parse(post.mock.calls[0]![1].body)).toEqual({ id: "codex" });
  expect(p.root.textContent).toContain("Usage updated.");
});

describe("source and result visibility", () => {
  const read = { source: "service", result: "read", serviceAt: "2026-12-17T08:00:00Z" };
  const healthy = { ...PROVIDERS[3]!, read };
  it.each([
    ["Codex 401", { status: "error", metrics: [], error: "Refresh the login.", read: { ...read, result: "failed" } }, "Refresh the login."],
    ["empty", { metrics: [], hint: "Waiting for a reply.", read: { source: "none", result: "empty" } }, "Waiting for a reply."],
    ["cached", { stale: true, hint: "Last known numbers." }, "Last known numbers."],
    ["expired", { stale: true, staleCause: "expired", cachedAt: read.serviceAt, hint: "Reconnect this account.", read: { ...read, result: "saved", reason: "expired" } }, "Reconnect this account."],
    ["failed sign-in", { status: "no-credentials", metrics: [], hint: "Sign in first." }, "Sign in first."],
  ] as const)("keeps %s advice", async (_, changes, advice) => {
    const p = await mount("en", false, INSTANCES, [{ ...healthy, ...changes }]);
    expect(p.root.querySelector(".u-read-details")?.textContent).toContain(advice);
  });

  it("keeps a failed reading visible past feedback and hides it on passive recovery", async () => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      const p = await mount("en", true, INSTANCES, [healthy]);
      let row: unknown = { ...healthy, read: { ...read, result: "failed", reason: "expired" } };
      (globalThis as any).fetch = async () => ({ ok: true, json: async () => ({ providers: [row] }) });
      fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20);
      const end = timers.mock.calls.find(([, ms]) => ms === 6000)![0] as () => void;
      end(); await settle(20);
      expect(p.root.querySelector(".u-read-details")?.textContent).toContain("Couldn’t read usage");
      row = healthy;
      const poll = intervals.mock.calls.find(([, ms]) => ms === 60_000)![0] as () => void;
      poll(); await settle(20);
      expect(p.root.querySelector(".u-read-details")).toBeNull();
    } finally { intervals.mockRestore(); timers.mockRestore(); }
  });

  it.each([true, false])("shows only the refreshed account for six seconds, compact=%s", async compact => {
    const rows = [healthy, { ...PROVIDERS[4]!, read }, { ...PROVIDERS[0]!, metrics: [], unlimited: true, read }];
    const p = await mount("en", compact, INSTANCES, rows);
    const details = () => p.root.querySelectorAll(".u-read-details");
    expect(details()).toHaveLength(0);
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      (globalThis as any).fetch = async (_: string, init: any) => ({ ok: true, json: async () => ({
        providers: rows.filter(row => row.id === JSON.parse(init.body).id), updated: true,
      }) });
      const press = async () => { fire(p.root.querySelector(".u-account-refresh")!, "click"); await settle(20); };
      await press();
      expect(details()).toHaveLength(1);
      await press();
      const ends = timers.mock.calls.filter(([, ms]) => ms === 6000).map(([fn]) => fn as () => void);
      expect(ends).toHaveLength(2);
      ends[0]!(); await settle(20);
      expect(details()).toHaveLength(1);
      ends[1]!(); await settle(20);
      expect(details()).toHaveLength(0);
    } finally { timers.mockRestore(); }
  });
});

it.each(["en", "zh-TW"] as const)("shows the Antigravity reset alongside the last reading and its time (%s)", async lang => {
  const cachedAt = new Date(Date.now() - 120_000).toISOString();
  const p = await mount(lang, false, [], [{ id: "antigravity", name: "Antigravity", status: "ok",
    stale: true, cachedAt, staleCause: "error", metrics: [pct("Weekly", 42)],
    hintI18n: { key: "usage.error.agy_cap", args: ["3d"] } }]);
  expect(p.root.querySelector(".u-stale")?.textContent).toContain(usage.usageClock(cachedAt));
  expect(p.root.querySelector(".u-stale-detail")?.textContent).toContain(lang === "en" ? "Resets in about 3d" : "約 3d 後重置");
  expect(p.root.textContent).toContain("42%");
});

it.each(["en", "zh-TW"] as const)("Default sidebar and account tip agree on re-login despite agent meters (#5675, %s)", async lang => {
  const p = await mount(lang, true, INSTANCES, [{ ...PROVIDERS[0]!, needsUsageSignin: true }]);
  const action = lang === "en" ? "Sign in again in AI accounts & keys" : "請到「AI 帳號與金鑰」重新登入";
  expect(p.root.textContent).toContain(action);
  expect((await open(p.root)).textContent).toContain(action);
});
