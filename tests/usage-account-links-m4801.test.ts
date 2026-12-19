/**
 * M-4801 (usage spec phase 3, two-way links): a usage row's ⓘ links to its account's row in Settings → AI accounts & keys
 * ("Manage this account"), and that row's "View usage" opens the usage dialog at the account. Both sides use one id,
 * accountAnchor(backend, profile). A gone account lands on the list with a note; an account the panel doesn't list says so.
 * Fixtures only: faked /api/ai-usage and /ui/accounts, no server.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const pct = (label: string, used: number) => ({ type: "percent", label, used, windowMs: 168 * 3_600_000 });
const PROVIDERS = [
  { id: "claude", name: "Claude (default)", defaultLogin: true, backend: "claude-code", status: "ok", metrics: [pct("Weekly", 30)] },
  { id: "claude:work", name: "Claude (work)", profile: "work", backend: "claude-code", status: "ok", metrics: [pct("Weekly", 60)] },
  { id: "codex:wii", name: "Codex (wii)", profile: "wii", noAgents: true, backend: "codex", status: "ok", metrics: [pct("Weekly", 45)] },
  { id: "muse", name: "Muse", backend: "muse", status: "ok", metrics: [pct("Weekly", 10)] },
];
const none = { agents: [], classic: [], fleetDefault: false };
const VIEW = () => ({ clis: [
  { backend: "claude-code", profiles: true, installed: true, fleetDefault: null, agents: [], rows: [
    { scope: { kind: "host" }, backend: "claude-code", profile: null, state: "usable", signIn: true, usedBy: none },
    { scope: { kind: "host" }, backend: "claude-code", profile: "work", state: "usable", signIn: true, usedBy: none },
    { scope: { kind: "host" }, backend: "claude-code", profile: "spare", state: "not_signed_in", signIn: true, usedBy: none },
    { scope: { kind: "machine", id: "m1", name: "Desk PC", online: true }, backend: "claude-code", profile: "win", state: "usable", signIn: true, usedBy: none },
  ] },
  { backend: "codex", profiles: true, installed: true, fleetDefault: null, agents: [], rows: [
    { scope: { kind: "host" }, backend: "codex", profile: "wii", state: "usable", signIn: true, usedBy: none },
  ] },
] });

let accountsView: any = null;   // what /ui/accounts answers (null: VIEW())
let usage: any, agents: any, i18n: any, htm: any, A: any, S: any, shell: any, pg: AppPage | null = null;
const fake = async (url: string) => ({ ok: true, status: 200, headers: { get: () => null },
  json: async () => String(url).startsWith("/ui/accounts") ? (accountsView ?? VIEW())
    : String(url).startsWith("/api/ai-usage") ? { fetchedAt: new Date().toISOString(), providers: PROVIDERS } : { login: null, targets: [] } });
beforeAll(async () => {
  const p0 = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  p0.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
  (globalThis as any).fetch = fake;
  usage = await import("/assets/usage-dialog.js"); agents = await import("/assets/usage-agents.js");
  i18n = await import("/assets/app-i18n.js"); htm = await import("/assets/app-html.js");
  shell = await import("/assets/app-shell.js"); S = await import("/ui/js/backend-signin.js"); A = await import("/ui/js/accounts-view.js");
  p0.restore();
});
afterEach(async () => {
  accountsView = null;
  if (pg) { await pg.unmount(); pg.restore(); pg = null; }
  usage?.usageViewStore.set({ compact: false }); i18n?.setLang("en", { store: false });
});
const text = (el: any) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const cardOf = (p: AppPage, name: string) => [...p.root.querySelectorAll(".u-provider")].find((c: any) => text(c).includes(name)) as any;
const openTip = async (el: any) => { fire(el.querySelector(".u-agents-tip .info-tip-btn"), "click"); await settle(); return el.querySelector(".u-agents-tip .info-tip-body"); };

async function panel(o: { lang?: string; compact?: boolean; focus?: string; url?: string; guest?: boolean } = {}) {
  pg = page({ url: o.url ?? "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  if (o.guest) pg.document.body.setAttribute("data-tier", "guest");
  (globalThis as any).fetch = fake;
  i18n.setLang(o.lang ?? "en", { store: false });
  usage.usageViewStore.set({ compact: !!o.compact });
  await pg.mount(htm.html`<${usage.UsageBody} owner="" focus=${o.focus ?? ""} />`);
  await settle(20);
  return pg;
}

describe("the link's tap target (a phone capture measured 20 px)", () => {
  it("on a coarse pointer it is at least the tap size; the desk rule is unchanged", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain(".u-manage-account { display: block; flex-shrink: 0; }");
    const touch = /@media \(pointer: coarse\) \{ \.u-manage-account \{([^}]*)\} \}/.exec(css);
    expect(touch?.[1]).toMatch(/min-height: var\(--tap\)/);
    expect(touch?.[1]).toMatch(/display: flex; align-items: center/);
    expect(css.indexOf(touch![0])).toBeGreaterThan(css.indexOf(".u-manage-account { display: block"));   // after, so it wins
  });
});

describe("the panel → Settings", () => {
  it("one id both sides share: the CLI and the profile (empty for the default login)", () => {
    expect(agents.accountAnchor("claude-code", "work")).toBe("account:claude-code:work");
    expect(agents.accountAnchor("claude-code", null)).toBe("account:claude-code:");
    expect(agents.accountAnchor("claude-code", undefined)).toBe("account:claude-code:");
    // Settings keeps its own copy (no named import from a shared module an old tab may hold): the same ids.
    for (const [b, pr] of [["claude-code", "work"], ["claude-code", null], ["codex", ""], ["kiro-cli", "a-b"]])
      expect(A.accountAnchor(b, pr)).toBe(agents.accountAnchor(b, pr));
  });
  it("each account row's ⓘ has Manage this account, to that account's Settings row; Muse's relay row has none", async () => {
    const p = await panel();
    const link = (name: string) => cardOf(p, name)?.querySelector(".u-agents-tip") ? openTip(cardOf(p, name)).then(b => b?.querySelector(".u-manage-account")) : null;
    const work = await link("work");
    expect(text(work)).toBe("Manage this account");
    expect(work.getAttribute("href")).toBe("/settings/accounts#" + encodeURIComponent("account:claude-code:work"));
    expect((await link("default"))?.getAttribute("href")).toBe("/settings/accounts#" + encodeURIComponent("account:claude-code:"));
    expect((await link("wii"))?.getAttribute("href")).toBe("/settings/accounts#" + encodeURIComponent("account:codex:wii"));
    expect(await link("Muse") ?? null).toBeNull();
  });
  it("the compact line's ⓘ has it too, in zh-TW", async () => {
    const p = await panel({ lang: "zh-TW", compact: true });
    const row = [...p.root.querySelectorAll(".u-crow")].find((r: any) => text(r.querySelector(".u-crow-name")) === "work") as any;
    expect(text((await openTip(row)).querySelector(".u-manage-account"))).toBe("管理這個帳號");
  });
  it("the bubble with the link is a region: moving focus onto the link keeps it open (agy on #5511)", async () => {
    const p = await panel();
    for (const name of ["wii", "work"]) {   // a no-agents mark, and a row whose agents the page can't list
      const c = cardOf(p, name), tip = c.querySelector(".u-agents-tip"), btn = tip.querySelector(".info-tip-btn");
      fire(btn, "focus"); await settle();
      const body = tip.querySelector(".info-tip-body"), link = body.querySelector(".u-manage-account");
      expect(body.getAttribute("role")).toBe("region");
      expect(btn.getAttribute("aria-describedby")).toBeNull();
      fire(btn, "blur"); fire(btn, "focusout", { bubbles: true, relatedTarget: link }); await settle();
      expect(body.hasAttribute("hidden")).toBe(false);
      fire(link, "focus"); await settle();
      expect(body.hasAttribute("hidden")).toBe(false);
      fire(link, "focusout", { bubbles: true, relatedTarget: p.document.body }); await settle();
      expect(body.hasAttribute("hidden")).toBe(true);   // leaving the tip still closes it
    }
  });
  it("a guest's page, or the panel outside the dashboard, has no link to Settings", async () => {
    for (const o of [{ guest: true }, { url: "http://127.0.0.1:19280/view/x" }]) {
      const p = await panel(o);
      expect(p.root.querySelector(".u-manage-account")).toBeNull();
      const c = cardOf(p, "work");
      if (c?.querySelector(".u-agents-tip")) expect((await openTip(c))?.querySelector(".u-manage-account") ?? null).toBeNull();
      await pg!.unmount(); pg!.restore(); pg = null;
    }
  });
});

describe("the usage dialog opened at an account (Settings' View usage)", () => {
  it("full cards even with compact chosen; only that account's card is marked, and it has the focus; no links back to Settings", async () => {
    const p = await panel({ compact: true, focus: "account:codex:wii" });
    expect(p.root.querySelector(".u-crow")).toBeNull();
    const marked = [...p.root.querySelectorAll("[data-usage-focus]")] as any[];
    expect(marked).toHaveLength(1);
    expect(text(marked[0])).toContain("wii");
    expect(p.document.activeElement).toBe(marked[0]);
    expect(p.root.querySelector(".u-not-listed")).toBeNull();
    expect(p.root.querySelector(".u-manage-account")).toBeNull();
    expect(usage.usageViewStore.get().compact).toBe(true);   // the device's choice is untouched
  });
  it("an account it doesn't list: the note, and no card marked", async () => {
    const p = await panel({ lang: "zh-TW", focus: "account:kiro-cli:gone" });
    expect(text(p.root.querySelector(".u-not-listed"))).toBe("AI 訂閱用量沒有列出這個帳號。");
    expect(p.root.querySelector("[data-usage-focus]")).toBeNull();
  });
});

describe("Settings → the panel", () => {
  async function settings(hash = "", lang = "en") {
    pg = page({ url: "http://127.0.0.1:19283/settings/accounts" + hash, storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = fake;
    i18n.setLang(lang, { store: false });
    A.accountsStore.set({ loaded: false, failed: false, view: null });
    S.signInStore.set({ loaded: false, login: null, targets: [], structured: null }); shell.shellStore.set({ dialog: null });
    await pg.mount(h(A.AccountsView, { instances: {}, stageAgent: () => {}, stageDefault: () => {}, openAgent: () => {} }));
    await settle(10);
    return pg;
  }
  const rowOf = (p: AppPage, backend: string, acct: string) => [...p.root.querySelectorAll(`.s-account-card[data-backend="${backend}"] .s-account-row`)]
    .find((r: any) => r.getAttribute("data-account") === acct) as any;
  it("Manage this account lands on that row, focused; the host's rows carry the shared id, a computer's row none", async () => {
    const p = await settings("#" + encodeURIComponent("account:claude-code:work"));
    const work = rowOf(p, "claude-code", "work");
    expect(work.getAttribute("id")).toBe("account:claude-code:work");
    expect(rowOf(p, "claude-code", "default").getAttribute("id")).toBe("account:claude-code:");
    expect(rowOf(p, "claude-code", "win").getAttribute("id")).toBeNull();
    expect(p.document.activeElement).toBe(work);
    expect(p.root.querySelector(".s-account-gone")).toBeNull();
  });
  it("an account no longer here: the list with the note, focus left alone", async () => {
    const p = await settings("#" + encodeURIComponent("account:claude-code:removed"), "zh-TW");
    expect(text(p.root.querySelector(".s-account-gone"))).toBe("這台電腦上已經沒有那個帳號。以下是目前的帳號。");
    expect(p.document.activeElement).toBe(p.document.body);
  });
  async function revisit(hash: string, cached: any, fresh: any) {
    pg = page({ url: "http://127.0.0.1:19283/settings/accounts" + hash, storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = fake;
    i18n.setLang("en", { store: false });
    A.accountsStore.set({ loaded: true, failed: false, view: cached });   // what an earlier visit left
    accountsView = fresh;
    S.signInStore.set({ loaded: false, login: null, targets: [], structured: null }); shell.shellStore.set({ dialog: null });
    await pg.mount(h(A.AccountsView, { instances: {}, stageAgent: () => {}, stageDefault: () => {}, openAgent: () => {} }));
    await settle(10);
    return pg;
  }
  it("a revisit drawn from the cached list settles on this visit's read: a new account is found and focused (agy on #5511)", async () => {
    const before = VIEW(), after = VIEW();
    after.clis[1]!.rows.push({ scope: { kind: "host" }, backend: "codex", profile: "new", state: "usable", signIn: true, usedBy: none } as any);
    const p = await revisit("#" + encodeURIComponent("account:codex:new"), before, after);
    expect(p.root.querySelector(".s-account-gone")).toBeNull();
    expect(p.document.activeElement).toBe(rowOf(p, "codex", "new"));
  });
  it("…and an account removed since the cached list says it's gone", async () => {
    const before = VIEW(), after = VIEW();
    after.clis[1]!.rows = [];
    const p = await revisit("#" + encodeURIComponent("account:codex:wii"), before, after);
    expect(rowOf(p, "codex", "wii")).toBeUndefined();
    expect(text(p.root.querySelector(".s-account-gone"))).toBe("That account isn't on this computer any more. These are the accounts it has now.");
  });
  it("no account hash: no note", async () => {
    const p = await settings("#classicbot");
    expect(p.root.querySelector(".s-account-gone")).toBeNull();
  });
  it("View usage on a signed-in host row opens the usage dialog at that account; none on a signed-out or a computer's row", async () => {
    const p = await settings();
    const view = (backend: string, acct: string) => rowOf(p, backend, acct).querySelector(".s-account-view-usage");
    expect(text(view("claude-code", "work"))).toBe("View usage");
    expect(view("claude-code", "spare")).toBeNull();
    expect(view("claude-code", "win")).toBeNull();
    fire(view("codex", "wii"), "click"); await settle(40);   // the dialog's module is loaded on the click
    const marked = [...p.document.body.querySelectorAll("[data-usage-focus]")] as any[];
    expect(marked).toHaveLength(1);
    expect(text(marked[0])).toContain("wii");
  });
});
