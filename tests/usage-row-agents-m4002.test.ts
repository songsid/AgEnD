/**
 * M-4002 (the user, 12-01: 「訂閱用量 旁邊可以氣泡框 裡面寫目前用這個 profile 的 instance」): every login's row in the AI usage panel
 * has the shared ⓘ (info-tip.js); its bubble lists the agents on that login — Fleet and ClassicBot, display name and state —
 * or says none is. The agents come from the page's own status frame: each instance's `backend` and `credential_profile`
 * (list_instances' account label), matched with the usage row's `backend` and `profile`. A guest's frame keeps neither.
 * /api/ai-usage is a scripted fake: no server, no vendor call.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { guestStatus } from "../src/web-guest-access.js";
import { usageRowBackend } from "../src/usage/providers.js";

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
async function mount(lang: "en" | "zh-TW", compact: boolean, instances: unknown[] = INSTANCES, providers: unknown[] = PROVIDERS) {
  pg = page({ storage: { agend_tour_done: "1" } });
  i18n.setLang(lang);
  usage.usageViewStore.set({ compact });
  store.applyStatus({ instances });
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ fetchedAt: new Date().toISOString(), providers }) });
  await pg.mount(htm.html`<${usage.UsageBody} owner="" />`);
  await settle(20);
  return pg;
}
const rowOf = (p: AppPage, name: string) => [...p.root.querySelectorAll(".u-crow")].find((r: any) => r.querySelector(".u-crow-name")?.textContent === name) as any;
const tipOf = (el: any) => el.querySelector(".u-agents-tip");
const open = async (el: any) => { fire(tipOf(el).querySelector(".info-tip-btn"), "click"); await settle(); return tipOf(el).querySelector(".info-tip-body"); };
const rowsIn = (body: any) => [...body.querySelectorAll(".u-agents-row")].map((r: any) => [r.querySelector(".u-agents-name").textContent, r.querySelector(".u-agents-state")?.textContent ?? null]);

describe("which agents a row lists", () => {
  it("a profile's row: that CLI's agents on that profile; the default row: the shared sign-in's; never another CLI's or a Windows agent", () => {
    const names = (p: unknown) => agents.agentsOnRow(p, INSTANCES).map((a: any) => a.name);
    expect(names(PROVIDERS[1])).toEqual(["reviewer", "web-dev"]);   // by display name: Reviewer, Web dev
    expect(names(PROVIDERS[0])).toEqual(["room-a", "general"]);     // classic: room A, General (localeCompare)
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
    expect(body.querySelector(".u-agents-title").textContent).toBe(lang === "en" ? "Agents on this account (2)" : "使用這個帳號的 Agent（2）");
    expect(rowsIn(body)).toEqual(lang === "en" ? [["Reviewer", "Paused"], ["Web dev", "Running"]] : [["Reviewer", "已暫停"], ["Web dev", "執行中"]]);
    expect(body.querySelector(".u-agents-state.is-running")).toBeTruthy();
    if (compact) expect(usage && p.root.querySelector(".u-provider"), "the ⓘ's tap opens no card").toBeNull();
  });
  it.each(["en", "zh-TW"] as const)("the default row, an unused profile and a one-login CLI (%s)", async (lang) => {
    const p = await mount(lang, true);
    const def = await open(rowOf(p, lang === "en" ? "default" : "預設"));
    expect(def.querySelector(".u-agents-title").textContent).toBe(lang === "en" ? "Agents on the default sign-in (2)" : "使用預設登入的 Agent（2）");
    expect(rowsIn(def)).toEqual(lang === "en" ? [["classic: room A", "Stopped"], ["General", "Running"]] : [["classic: room A", "已停止"], ["General", "執行中"]]);
    fire(p.document, "keydown", { key: "Escape" }); await settle();
    const spare = await open(rowOf(p, "spare"));
    expect([spare.textContent, tipOf(rowOf(p, "spare")).className]).toEqual([lang === "en" ? "No agents on this profile" : "此帳號目前沒有 Agent", expect.stringContaining("is-empty")]);
    fire(p.document, "keydown", { key: "Escape" }); await settle();
    // Grok: its only login; the ⓘ after the plan's badge.
    const grok = rowOf(p, "Grok"), head = grok.querySelector(".u-crow-head");
    expect([...head.children].map((c: any) => c.className.split(" ")[0])).toEqual(["u-crow-open", "pill", "info-tip"]);
    expect((await open(grok)).textContent).toBe(lang === "en" ? "No agents use this account" : "此帳號目前沒有 Agent");
  });
  it("twelve names, then \"and N more\"", async () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ name: `a${String(i).padStart(2, "0")}`, display_name: `Agent ${String(i).padStart(2, "0")}`, backend: "codex", credential_profile: "wii", status: "running" }));
    const p = await mount("en", true, many);
    const body = await open(rowOf(p, "wii"));
    expect([body.querySelectorAll(".u-agents-row").length, body.querySelector(".u-agents-more").textContent, body.querySelector(".u-agents-title").textContent])
      .toEqual([12, "and 3 more", "Agents on this account (15)"]);
  });
  it("the bubble follows the status frame (an agent paused, or moved to another profile) with no new read", async () => {
    const p = await mount("en", true);
    let reads = 0; const was = (globalThis as any).fetch; (globalThis as any).fetch = async (...a: unknown[]) => { reads++; return was(...a); };
    store.applyStatus({ instances: INSTANCES.map((i: any) => i.name === "web-dev" ? { ...i, credential_profile: "spare" } : i) }); await settle();
    expect(rowsIn(await open(rowOf(p, "spare")))).toEqual([["Web dev", "Running"]]);
    expect(reads).toBe(0);
  });
  it("a guest's frame (no account, no CLI): only what the row showed before — the server's no-agents mark, nothing else", async () => {
    const guest = guestStatus({ instances: INSTANCES }, new Set(INSTANCES.map(i => i.name)));
    expect(guest.instances.some(i => "credential_profile" in i || "backend" in i)).toBe(false);
    const p = await mount("en", true, guest.instances);
    expect(tipOf(rowOf(p, "Han2"))).toBeNull();
    expect(tipOf(rowOf(p, "spare")).querySelector(".info-tip-btn").getAttribute("aria-label")).toBe("No agents on this profile");
  });
});

it("each usage row names its CLI from the usage spec's provider id", () => {
  expect(["claude", "claude:Han2", "codex:wii", "grok", "muse", "kiro", "antigravity:x", "nope"].map(usageRowBackend))
    .toEqual(["claude-code", "claude-code", "codex", "grok", "muse", "kiro-cli", "antigravity", null]);
});
