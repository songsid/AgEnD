/**
 * #2348 (on #1920 phase 3): Settings → Guests, as rendered (the panel in the mini DOM, a fake fetch for the server).
 * - Every edit is staged at once (no Review button): ONE PUT /api/settings/fleet/web { guests } with only what changed —
 *   switches (off / chat on = the default: null) and grants (a grant whole, a removed one null). Undone, it unstages.
 * - Before grants exist, "Start from today's guests" stages each guest's current reach as a grant.
 * - Add a person from the people seen in chat: their agents pre-ticked by where they wrote. Remove / Keep access.
 * - Send sign-in code (an action, outside Save): only for saved access; its outcome shows on the row (sent, or why a DM
 *   failed). Sign out asks, then signs that account out at once. Over the public link the card is not offered.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { buildSettingsImpactSchema } from "../src/instance-config-impact.js";
import { readFileSync } from "node:fs";

const schema = buildSettingsImpactSchema();
let p: AppPage, fleet: any, overview: any, sendCodeAnswer: any = { ok: true, outcome: "sent", expiresAt: Date.now() + 600_000 };
let lookupAnswer: { status: number; body: unknown } | null = null;
let lookupHold: Promise<void> | null = null;
let tgInviteAnswer: { status: number; body: unknown } | null = null;
let tgInviteHold: Promise<void> | null = null;
let tgCancelAnswer: { status: number; body: unknown } | null = null;
let sent: Array<{ method: string; path: string; body: any }> = [];
/** #2367 review: what PUT /api/settings/fleet/web answers (default: ok). */
let webAnswer: { status: number; body: unknown } | null = null;
/** #2367 review: a PUT /api/settings/fleet/web held until this opens (null: answered at once). */
let webHold: Promise<void> | null = null;
/** #2367 r3: a read of fleet/raw held until this opens (the configuration read back slowly after a Save). */
let rawHold: Promise<void> | null = null;
const realFetch = (globalThis as any).fetch;
const fakeFetch = async (path: string, init: { method?: string; body?: string } = {}) => {
  const method = init.method ?? "GET";
  sent.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined });
  if (method === "GET" && path === "/api/settings/fleet/raw" && rawHold) { const held = rawHold; rawHold = null; await held; }
  if (method === "PUT" && path === "/api/settings/fleet/web" && webHold) { const held = webHold; webHold = null; await held; }
  if (method === "PUT" && path === "/api/settings/fleet/web" && webAnswer) {
    const a = webAnswer;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
  }
  if (method === "POST" && path === "/api/settings/guests/lookup-discord") {
    if (lookupHold) { const held = lookupHold; lookupHold = null; await held; }
    if (lookupAnswer) {
      const a = lookupAnswer;
      return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
    }
  }
  if (method === "POST" && path === "/api/settings/guests/telegram-invite") {
    if (tgInviteHold) { const held = tgInviteHold; tgInviteHold = null; await held; }
    if (tgInviteAnswer) {
      const a = tgInviteAnswer;
      return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
    }
  }
  if (method === "POST" && path === "/api/settings/guests/telegram-invite/cancel" && tgCancelAnswer) {
    const a = tgCancelAnswer;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
  }
  const body = (() => {
    if (method === "POST" && path === "/api/settings/apply") return { id: "job-1", status: "done", targets: [] };
    if (method === "POST" && path === "/api/settings/guests/revoke") return { ok: true, count: 1, durable: true };
    if (method === "POST" && path === "/api/settings/guests/send-code") return sendCodeAnswer;
    if (path === "/api/settings/guests/people") return { people: PEOPLE };
    if (method !== "GET") return { ok: true };
    if (path === "/api/settings/guests") return overview;
    if (path === "/api/settings/schema") return schema;
    if (path === "/api/settings/fleet/raw") return fleet;
    if (path === "/api/settings/classic") return { channels: {}, defaults: {} };
    if (path === "/api/settings/connections") return [];
    if (path === "/api/fleet") return { version: "2.3.0", instances: [] };
    return [];
  })();
  return { ok: true, status: 200, json: async () => body };
};
beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/settings/web" }); (globalThis as any).fetch = fakeFetch; });
afterAll(() => { p.restore(); (globalThis as any).fetch = realFetch; });
beforeEach(() => { sent = []; webAnswer = null; webHold = null; rawHold = null; lookupAnswer = null; lookupHold = null; tgInviteAnswer = null; tgInviteHold = null; tgCancelAnswer = null; p.window.confirm = () => true; (globalThis as any).confirm = () => true; });
afterEach(async () => {
  await p.unmount();
  p.document.body.removeAttribute("data-public-link");
  const { resetOperation } = await import("/ui/js/settings-apply.js");
  const { resetConfirmations } = await import("/ui/js/settings-confirm.js");
  resetOperation(); resetConfirmations();
});

const OVERVIEW = {
  enabled: true, chat: true, explicit: true, instances: ["alpha", "beta", "gamma"],
  connections: [{ id: "dc", type: "discord", mode: "pairing", named: [] }],
  guests: [
    { adapterId: "dc", userId: "111", name: "Alice", platform: "discord", scope: ["alpha"], reach: ["alpha"], sessions: 2, lastSeen: 1_790_000_000_000, devices: 1, narrow: null, grant: { name: "Alice", instances: ["alpha"] } },
    { adapterId: "tg", userId: "222", name: "Bob", platform: "telegram", scope: ["beta"], reach: ["beta"], sessions: 0, lastSeen: null, devices: 0, narrow: null, grant: { name: "Bob", instances: ["beta"] } },
  ],
};
const PEOPLE = [
  { adapterId: "dc", userId: "111", platform: "discord", username: "alice", name: "Alice", lastSeen: "2026-10-21T10:00:00Z", instances: ["alpha"] },
  { adapterId: "dc", userId: "333", platform: "discord", username: "sam.o", name: "Sam Ortiz", lastSeen: "2026-10-21T17:00:00Z", instances: ["beta", "gamma"] },
  { adapterId: "tg", userId: "444", platform: "telegram", username: "sarak", name: "Sara K.", lastSeen: "2026-10-18T09:00:00Z", instances: ["alpha"] },
];
const GRANTS = { "dc:111": { name: "Alice", instances: ["alpha"] }, "tg:222": { name: "Bob", instances: ["beta"] } };
async function open(guests: Record<string, unknown> = { enabled: true, grants: structuredClone(GRANTS) }, over: Record<string, unknown> = {}, toasts = false) {
  fleet = { defaults: { locale: "en" }, instances: { alpha: {}, beta: {}, gamma: {} }, channels: [], web: { guests } };
  overview = { ...structuredClone(OVERVIEW), ...over };
  const { SettingsPanel } = await import("/ui/js/panel-settings.js");
  await p.unmount();
  const panel = h(SettingsPanel, { route: { panel: "settings", section: "web" }, navKey: "settings:web" });
  await p.mount(toasts ? h("div", {}, panel, h((await import("/assets/ui-toast.js")).Toasts, {})) : panel);
  await settle(12);
  const $ = (sel: string) => p.root.querySelector(sel) as any;
  const click = async (el: any) => { fire(el, "click"); await settle(); };
  const check = async (el: any, on: boolean) => { el.checked = on; fire(el, "change"); await settle(); };
  const button = (label: string, root: any = p.root) => root.querySelectorAll("button").find((b: any) => b.textContent.trim() === label);
  const apply = async () => { const region = p.root.querySelector("[role=region]"); if (region) await click(button("Save", region)); };
  const writes = () => sent.filter((s) => s.method !== "GET" && s.path === "/api/settings/fleet/web");
  const row = (account: string) => $(`.guest-row[data-account="${account}"]`);
  const name = (container: any, n: string) => [...container.querySelectorAll("label")].find((l: any) => l.textContent.trim().startsWith(n))?.querySelector("input");
  const type = async (el: any, text: string) => { el.value = text; fire(el, "input"); await settle(); };
  return { $, click, check, button, apply, writes, row, name, type };
}

describe("Settings → Guests, as rendered (#2348)", () => {
  it("lists the switches and everyone with access: their agents, and whether they are signed in", async () => {
    const w = await open();
    expect([w.$("#guestsEnabled").checked, w.$("#guestsChat").checked, w.$("#guestsReview")]).toEqual([true, true, null]);
    expect(w.row("dc:111").textContent).toContain("Alice");
    expect([...w.row("dc:111").querySelectorAll(".g-chip")].map((c: any) => c.textContent)).toEqual(["alpha"]);
    expect(w.row("dc:111").textContent).toContain("Signed in · 1 device(s)");
    expect(w.row("tg:222").textContent).toContain("Not signed in");
    expect(w.button("Sign out", w.row("tg:222")), "no session or device: nothing to sign out").toBeUndefined();
    expect(w.$(".s-dirty"), "nothing edited yet").toBeNull();
  });
  it("M-3276: the guest sign-in length fields — an admin's own bounds; an out-of-range value is flagged; Apply sends the session", async () => {
    const w = await open({ enabled: true, grants: structuredClone(GRANTS), session: { absolute_hours: 24 } });
    const abs = w.$("#guestSessionAbsolute"), idle = w.$("#guestSessionIdle");
    expect([abs.value, abs.getAttribute("max"), idle.value, idle.getAttribute("max")]).toEqual(["24", "720", "", "43200"]);
    expect(w.$("#guestSession").textContent).toContain("Signed in for at most, hours (1–720)");
    await w.type(abs, "721");
    expect(abs.classList.contains("invalid")).toBe(true);
    expect(w.$("#guestSession").textContent).toContain("Enter 1 to 720 hours");
    await w.type(abs, "720");
    await w.type(idle, "43200");
    expect([abs.classList.contains("invalid"), idle.classList.contains("invalid")]).toEqual([false, false]);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { session: { absolute_hours: 720, idle_minutes: 43200 } } }]);
  });
  it("an edit is staged at once — no Review step — and Apply writes only what changed: a grant whole", async () => {
    const w = await open();
    await w.click(w.button("Edit agents", w.row("dc:111")));
    await w.check(w.name(w.row("dc:111"), "beta"), true);
    expect(w.row("dc:111").classList.contains("s-dirty"), "the straight-bar marker").toBe(true);
    await w.check(w.$("#guestsChat"), false);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { chat: false, grants: { "dc:111": { name: "Alice", instances: ["alpha", "beta"] } } } }]);
  });
  it("#2855: each person's Chat | Trusted — Trusted is staged whole with its level; back to Chat, nothing; a trusted grant's Chat writes no level", async () => {
    const w = await open({ enabled: true, grants: { ...structuredClone(GRANTS), "tg:222": { name: "Bob", instances: ["beta"], level: "trusted" } } });
    const pressed = (row: any) => [...row.querySelectorAll(".g-level button")].map((b: any) => [b.textContent, b.getAttribute("aria-pressed")]);
    expect(pressed(w.row("dc:111"))).toEqual([["Chat", "true"], ["Trusted", "false"]]);
    expect(pressed(w.row("tg:222"))).toEqual([["Chat", "false"], ["Trusted", "true"]]);
    expect(w.row("tg:222").textContent).toContain("Trusted adds watching these agents' screens (read-only) and searching their chats.");
    expect(w.row("dc:111").textContent).not.toContain("Trusted adds");
    await w.click(w.button("Trusted", w.row("dc:111")));
    expect(w.row("dc:111").classList.contains("s-dirty")).toBe(true);
    await w.click(w.button("Chat", w.row("dc:111")));
    expect(w.$(".s-dirty"), "back where it was: nothing edited").toBeNull();
    await w.click(w.button("Trusted", w.row("dc:111")));
    await w.click(w.button("Chat", w.row("tg:222")));
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: { "dc:111": { name: "Alice", instances: ["alpha"], level: "trusted" }, "tg:222": { name: "Bob", instances: ["beta"] } } } }]);
  });
  it("#2855: a level change in Recent changes says what it went to", async () => {
    const w = await open(undefined, { audit: [{ kind: "grant", at: 1_790_000_000_000, account: "dc:111", name: "Alice", via: "confirmed", added: [], removed: [], endedSessions: 0, level: "trusted" }] });
    expect(w.$("#grantsRecentList .g-level-to")?.textContent).toBe("→ Trusted");
  });
  it("undone, it is no longer staged: Apply writes nothing", async () => {
    const w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.check(w.$("#guestsChat"), true);
    await w.apply();
    expect(w.writes()).toEqual([]);
  });
  it("Remove access stages null; Keep access undoes it", async () => {
    const w = await open();
    await w.click(w.button("Remove access", w.row("tg:222")));
    expect(w.row("tg:222").textContent).toContain("Access ends when you save.");
    await w.click(w.button("Keep access", w.row("tg:222")));
    await w.click(w.button("Remove access", w.row("tg:222")));
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: { "tg:222": null } } }]);
  });
  it("Add a person: search the people seen in chat (not those with access); Choose pre-ticks where they wrote", async () => {
    const w = await open();
    const cands = () => [...p.root.querySelectorAll(".g-cand")].map((c: any) => c.getAttribute("data-account"));
    expect(cands(), "Alice already has access").toEqual(["dc:333", "tg:444"]);
    // On a narrow screen an agent's name stays whole (never broken at its hyphens) and so does "last seen <time>".
    const sam = p.root.querySelector('.g-cand[data-account="dc:333"]');
    expect([...sam.querySelectorAll(".g-wrote")].map((x: any) => x.textContent)).toEqual(["beta", "gamma"]);
    expect(sam.querySelector(".g-when").textContent).toMatch(/^Last seen /i);
    await w.type(w.$("#grantsSearch"), "sam");
    expect(cands()).toEqual(["dc:333"]);
    await w.click(w.button("Choose", p.root.querySelector('.g-cand[data-account="dc:333"]')));
    expect(w.row("dc:333").textContent).toContain("New — granted when you save");
    expect([w.name(w.row("dc:333"), "beta").checked, w.name(w.row("dc:333"), "gamma").checked, w.name(w.row("dc:333"), "alpha").checked]).toEqual([true, true, false]);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: { "dc:333": { name: "Sam Ortiz", instances: ["beta", "gamma"] } } } }]);
  });
  it("#2499 review: Recent changes lists who got or lost which agents and the codes sent; empty says so", async () => {
    const audit = [
      { kind: "grant", at: 1_790_000_000_000, account: "dc:111", name: "Alice", via: "direct", added: [], removed: ["beta"], endedSessions: 2 },
      { kind: "code", at: 1_789_999_000_000, account: "tg:222", name: "Bob", outcome: "dm_failed" },
      { kind: "grant", at: 1_789_998_000_000, account: "dc:111", name: "Alice", via: "confirmed", added: ["alpha", "beta"], removed: [], endedSessions: 0 },
      { kind: "code", at: 1_789_997_000_000, account: "tg:222", name: "Bob", outcome: "busy" },
      { kind: "code", at: 1_789_996_000_000, account: "tg:222", name: "Bob", outcome: "some_new_outcome" },
    ];
    await open(undefined, { audit });
    const rows = [...p.root.querySelectorAll("#grantsRecentList .g-audit-row")].map((r: any) => r.textContent.replace(/\s+/g, " ").trim());
    expect(rows.map((r) => r.replace(/^.*?(Alice|Bob)/, "$1"))).toEqual([
      "Alice −beta · applied at once · 2 session(s) ended", "Bob sign-in code not sent (the DM did not go through)", "Alice +alpha +beta · confirmed in General",
      "Bob sign-in code not sent (too many guest codes are waiting to be used — try again in a few minutes)", "Bob sign-in code not sent (some_new_outcome)"]);
    await open(undefined, { audit: [] });
    expect(p.root.querySelector("#grantsRecentNone")?.textContent).toMatch(/No change/);
  });
  it("a grant with no agent says so on the row", async () => {
    const w = await open();
    await w.click(w.button("Edit agents", w.row("dc:111")));
    await w.check(w.name(w.row("dc:111"), "alpha"), false);
    expect(w.row("dc:111").querySelector(".g-error").textContent).toBe("Tick at least one agent, or remove this person.");
  });
  it("before grants exist: the legacy note, and Start from today's guests stages each guest's reach", async () => {
    const w = await open({ enabled: true }, { explicit: false });
    expect(w.$(".g-legacy").textContent).toContain("Saving grants switches to explicit access");
    await w.click(w.$("#grantsConvert"));
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: { "dc:111": { name: "Alice", instances: ["alpha"] }, "tg:222": { name: "Bob", instances: ["beta"] } } } }]);
  });
  it("#2365 review: leaving the section with unsaved changes and coming back keeps them (the real panel's navigation)", async () => {
    const w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.click(w.button("Edit agents", w.row("dc:111")));
    await w.check(w.name(w.row("dc:111"), "beta"), true);
    const { SettingsPanel } = await import("/ui/js/panel-settings.js");
    await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "device" }, navKey: "settings:device" })); await settle(8);
    expect(w.$("#guestsChat"), "another section").toBeNull();
    await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "web" }, navKey: "settings:web" })); await settle(8);
    expect(w.$("#guestsChat").checked, "the draft, not the saved state").toBe(false);
    expect(w.row("dc:111").classList.contains("s-dirty")).toBe(true);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { chat: false, grants: { "dc:111": { name: "Alice", instances: ["alpha", "beta"] } } } }]);
  });
  it("#2367 review: an edit made while a Save runs outlives it (still shown, still unsaved); the next Save sends only it", async () => {
    let release!: () => void;
    webHold = new Promise<void>((r) => { release = r; });
    const w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.apply(); await settle(4);
    await w.click(w.button("Edit agents", w.row("dc:111")));
    await w.check(w.name(w.row("dc:111"), "beta"), true);
    fleet = { ...fleet, web: { guests: { ...fleet.web.guests, chat: false } } };            // what that Save wrote
    release();
    const { appStore } = await import("/assets/app-store.js");
    for (let i = 0; i < 50 && (appStore.get() as any).settingsOp?.phase !== "done"; i++) await settle(4);
    await settle(12);
    const after = [w.row("dc:111").classList.contains("s-dirty"), !!p.root.querySelector(".s-pending")];
    await w.apply(); await settle(12);
    expect([after, w.writes().map((x) => x.body)]).toEqual([[true, true],
      [{ guests: { chat: false } }, { guests: { grants: { "dc:111": { name: "Alice", instances: ["alpha", "beta"] } } } }]]);
  });
  it("#2367 r2: a failed Save never puts its own version back over an edit made while it ran", async () => {
    let release!: () => void;
    webHold = new Promise<void>((r) => { release = r; });
    webAnswer = { status: 400, body: { error: "refused" } };
    const w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.apply(); await settle(4);
    await w.check(w.$("#guestsEnabled"), false);                    // the newer word, while the Save is held
    release();
    const { appStore } = await import("/assets/app-store.js");
    for (let i = 0; i < 50 && (appStore.get() as any).settingsOp?.phase !== "failed"; i++) await settle(4);
    await settle(12);
    const after = [w.$("#guestsEnabled").checked, w.$("#guestsChat").checked, !!p.root.querySelector(".s-pending")];
    const { resetOperation } = await import("/ui/js/settings-apply.js");
    resetOperation(); webAnswer = null; await settle(4);
    await w.apply(); await settle(12);
    expect([after, w.writes().map((x) => x.body).slice(1)]).toEqual([[false, false, true], [{ guests: { enabled: null, chat: false } }]]);          // off is the default: null
  });
  for (const outcome of ["lands", "fails"] as const) {
    it(`#2367 r3: a field put back while its Save runs keeps that latest word when the Save ${outcome}`, async () => {
      let release!: () => void;
      webHold = new Promise<void>((r) => { release = r; });
      if (outcome === "fails") webAnswer = { status: 400, body: { error: "refused" } };
      const w = await open();
      await w.check(w.$("#guestsChat"), false);
      await w.apply(); await settle(4);
      await w.check(w.$("#guestsChat"), true);                       // back to what was saved before
      if (outcome === "lands") fleet = { ...fleet, web: { guests: { ...fleet.web.guests, chat: false } } };
      release();
      const { appStore } = await import("/assets/app-store.js");
      for (let i = 0; i < 50 && !["done", "failed"].includes((appStore.get() as any).settingsOp?.phase); i++) await settle(4);
      await settle(12);
      const after = [w.$("#guestsChat").checked, !!p.root.querySelector(".s-pending")];
      const { resetOperation } = await import("/ui/js/settings-apply.js");
      resetOperation(); webAnswer = null; await settle(4);
      await w.apply(); await settle(12);
      // Landed: chat off is saved now, so on again is one unsaved change (on is the default: null). Failed: on is what
      // is saved, so nothing is left to save.
      expect([after, w.writes().map((x) => x.body).slice(1)])
        .toEqual(outcome === "lands" ? [[true, true], [{ guests: { chat: null } }]] : [[true, false], []]);
    });
  }
  const elsewhere = async () => {
    const { SettingsPanel } = await import("/ui/js/panel-settings.js");
    await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "general" }, navKey: "settings:general" })); await settle(8);
  };
  const settled = async () => {
    const { appStore } = await import("/assets/app-store.js");
    for (let i = 0; i < 50 && !["done", "failed"].includes((appStore.get() as any).settingsOp?.phase); i++) await settle(4);
    await settle(12);
  };
  it("#2367 r3: with the section no longer shown, the shell itself keeps the end that came true (a failed Save: nothing left)", async () => {
    let release!: () => void;
    webHold = new Promise<void>((r) => { release = r; });
    webAnswer = { status: 400, body: { error: "refused" } };
    const w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.apply(); await settle(4);
    await w.check(w.$("#guestsChat"), true);
    await elsewhere();
    release(); await settled();
    expect(!!p.root.querySelector(".s-pending"), "on is what is saved: nothing to save").toBe(false);
  });
  it("#2367 r3: an edit after the Save landed, before its configuration is read back, is weighed against what landed", async () => {
    let read!: () => void;
    const w = await open();
    await w.check(w.$("#guestsChat"), false);
    rawHold = new Promise<void>((r) => { read = r; });
    fleet = { ...fleet, web: { guests: { ...fleet.web.guests, chat: false } } };
    await w.apply(); await settled();
    await w.check(w.$("#guestsChat"), true);
    await w.check(w.$("#guestsChat"), false);                      // back to what that Save wrote
    await elsewhere();
    read(); await settle(12);
    expect(!!p.root.querySelector(".s-pending"), "off is what is saved now: nothing to save").toBe(false);
  });
  it("#2367 review: the real Save tells the section how it went — failed (the section says why) and waiting", async () => {
    const { appStore } = await import("/assets/app-store.js");
    webAnswer = { status: 400, body: { error: "grant names someone not seen in chat" } };
    let w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.apply(); await settle(12);
    // …and the edit it failed to save is still there, unsaved (the section was shown again by the reload).
    const failed = [(appStore.get() as any).settingsOp?.steps?.[0]?.stageKey, p.root.querySelector(".g-error")?.textContent ?? "",
      w.$("#guestsChat").checked, !!p.root.querySelector(".s-pending")];
    const { resetOperation } = await import("/ui/js/settings-apply.js");
    resetOperation();
    webAnswer = { status: 202, body: { ok: true, result: "pending_confirmation", pending_change: { id: "e".repeat(32), state: "pending", section: "access",
      requested_at: 1, requested_by: "Chrome", expires_at: 2, remaining_ms: 290_000, source: "web_session", summary: ["guests"], confirmation: { kind: "chat" }, can_withdraw: true, outcome: null } } };
    w = await open();
    await w.check(w.$("#guestsChat"), false);
    await w.apply(); await settle(12);
    expect([failed, p.root.textContent.includes("Waiting for a fleet admin")])
      .toEqual([["guests", expect.stringContaining("grant names someone not seen in chat"), false, true], true]);
  });
  it("#2365 review: starting grants from an empty guest list stages grants: {} — explicit access with no one in it", async () => {
    const w = await open({ enabled: true }, { explicit: false, guests: [] });
    await w.click(w.$("#grantsConvert"));
    expect(w.$("#grantsNone").textContent).toBe("No one has guest access yet.");
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: {} } }]);
  });
  it("Send sign-in code: only for saved access; it posts at once (outside Save) and the row says it was sent", async () => {
    const w = await open();
    await w.click(w.button("Edit agents", w.row("dc:111")));
    await w.check(w.name(w.row("dc:111"), "beta"), true);
    expect(w.button("Send sign-in code", w.row("dc:111")).disabled, "unsaved change: save first").toBe(true);
    const bob = w.button("Send sign-in code", w.row("tg:222"));
    expect(bob.disabled).toBe(false);
    await w.click(bob); await settle(6);
    expect(sent.filter((s) => s.path === "/api/settings/guests/send-code").map((s) => s.body)).toEqual([{ adapterId: "tg", userId: "222" }]);
    expect(w.row("tg:222").textContent).toMatch(/Code sent .* · expires /);
    expect(w.row("tg:222").textContent).toMatch(/Send again in 0:\d\d/);
    expect(w.writes(), "not part of Save").toEqual([]);
  });
  it("a DM that failed says why: Telegram's start link to pass on", async () => {
    sendCodeAnswer = { ok: false, outcome: "dm_failed", platform: "telegram", reason: "Forbidden: bot can't initiate conversation", startUrl: "https://t.me/demo_bot?start=web" };
    try {
      const w = await open();
      await w.click(w.button("Send sign-in code", w.row("tg:222"))); await settle(6);
      expect(w.row("tg:222").textContent).toContain("Couldn't DM Bob: they haven't started the bot. Send them this link: https://t.me/demo_bot?start=web");
    } finally { sendCodeAnswer = { ok: true, outcome: "sent", expiresAt: Date.now() + 600_000 }; }
  });
  it("Sign out asks (No: nothing), then signs that account out at once and reloads the list", async () => {
    const w = await open();
    const asked: string[] = [];
    (globalThis as any).confirm = (m: string) => { asked.push(m); return false; };
    await w.click(w.button("Sign out", w.row("dc:111")));
    expect(asked.join("\n")).toContain("Alice's guest sessions end now");
    expect(sent.filter((s) => s.path === "/api/settings/guests/revoke"), "No: nothing").toEqual([]);
    const before = sent.filter((s) => s.path === "/api/settings/guests").length;
    (globalThis as any).confirm = (m: string) => { asked.push(m); return true; };
    await w.click(w.button("Sign out", w.row("dc:111"))); await settle(6);
    expect(sent.filter((s) => s.path === "/api/settings/guests/revoke").map((s) => s.body)).toEqual([{ adapterId: "dc", userId: "111" }]);
    expect(sent.filter((s) => s.path === "/api/settings/guests").length, "reloaded").toBe(before + 1);
  });
  it("M-3278: over the public link an admin gets the card as anywhere, and its list is read", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    const w = await open();
    expect(w.$(".s-guest-fields")).not.toBeNull();
    expect(w.$(".s-guest-fields")?.disabled).toBe(false);
    expect(sent.filter((s) => s.path === "/api/settings/guests").length).toBeGreaterThan(0);
  });
  it("a read-only card keeps every guest's details visible while edits and immediate actions remain unavailable", async () => {
    fleet = { defaults: {}, instances: { alpha: {}, beta: {} }, web: { guests: { enabled: true, grants: structuredClone(GRANTS) } } };
    overview = structuredClone(OVERVIEW);
    const { GuestsSection } = await import("/ui/js/settings-guests.js");
    await p.mount(h(GuestsSection, { ctx: { fleet, schema, readOnly: true, stage: () => {}, unstage: () => {} } }));
    await settle(12);
    const details = [...p.root.querySelectorAll(".guest-row")];
    expect(details.map((row: any) => [row.getAttribute("data-account"), row.hasAttribute("hidden")]))
      .toEqual([["dc:111", false], ["tg:222", false]]);
    expect(details.map((row: any) => [...row.querySelectorAll(".g-chip")].map((chip: any) => chip.textContent)))
      .toEqual([["alpha"], ["beta"]]);
    expect(p.root.querySelector(".s-guest-fields")?.disabled).toBe(true);
    expect(p.root.querySelectorAll(".guest-actions")).toHaveLength(0);
    expect(p.root.querySelector("#grantsSearch")).toBeNull();
    expect(sent.filter((s) => s.method !== "GET" || s.path === "/api/settings/guests/people")).toEqual([]);
  });
});

describe("M-4051: the guest chat note says what is in effect, and what a draft changes once saved", () => {
  const state = (w: any) => w.$("#guestsChatState").textContent.trim();
  const ON = "read and reply. Guests can send, attach files, click a reply's buttons and press Cancel in their agents' chats.";
  const OFF = "read only. Guests can read their agents' chats but cannot send, attach files, click a reply's buttons or press Cancel.";
  it("saved: Now; a changed draft: After you save (chat and sign-in); Discard: Now again", async () => {
    const w = await open();
    const saved = state(w);
    await w.check(w.$("#guestsChat"), false);
    const chatDraft = state(w);
    await w.check(w.$("#guestsEnabled"), false);
    const bothDraft = state(w);
    await w.click(w.button("Discard", p.root.querySelector("[role=region]")));
    const discarded = [state(w), w.$("#guestsChat").checked, w.$("#guestsEnabled").checked];
    expect([saved, chatDraft, bothDraft, discarded]).toEqual([
      `Now: ${ON}`,
      `After you save: ${OFF}`,
      `After you save: ${OFF} Guest sign-in will be off once you save, so no guest can use this.`,
      [`Now: ${ON}`, true, true],
    ]);
    expect(w.$("#guestsEnabled").closest("div").querySelector(".note").textContent, "the sign-in warning stays").toContain("every guest session ends");
  });
  it("sign-in saved off: it must be turned on; turned on in the draft: still off until saved", async () => {
    const w = await open({ enabled: false, grants: structuredClone(GRANTS) });
    const off = state(w);
    await w.check(w.$("#guestsEnabled"), true);
    expect([off, state(w)]).toEqual([`Now: ${ON} Guest sign-in is off, so no guest can use this until it is turned on.`, `Now: ${ON} Guest sign-in stays off until this is saved.`]);
  });
  it("zh-TW: 目前 / 儲存後, and 訪客登入 off is named", async () => {
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW", { store: false });
    try {
      const w = await open({ enabled: false, chat: true, grants: structuredClone(GRANTS) });
      const saved = state(w);
      await w.check(w.$("#guestsChat"), false);
      expect([saved, state(w)]).toEqual([
        "目前：可閱讀與回覆。訪客可以在自己的 Agent 聊天中送訊息、附加檔案、按回覆的按鈕和按取消。 訪客登入目前關閉，開啟後訪客才能使用這項設定。",
        "儲存後：唯讀。訪客可以讀自己的 Agent 的聊天，但不能送訊息、附加檔案、按回覆的按鈕或按取消。 訪客登入目前關閉，開啟後訪客才能使用這項設定。",
      ]);
    } finally { i18n.setLang("en", { store: false }); }
  });
});

describe("#2667: the ClassicBot rooms in the picker", () => {
  const ROOMS = [{ name: "classic-lobby-1234", display_name: "Lobby" }, { name: "classic-ops-5678" }];
  it("listed after the fleet's instances under their own heading, by display name; a room's grant shows and is kept on an edit", async () => {
    const w = await open({ enabled: true, grants: { ...structuredClone(GRANTS), "dc:111": { name: "Alice", instances: ["alpha", "classic-ops-5678"] } } }, { rooms: ROOMS });
    const chips = () => [...w.row("dc:111").querySelectorAll(".g-chip")].map((c: any) => c.textContent);
    expect(chips()).toEqual(["alpha", "classic-ops-5678"]);
    await w.click(w.button("Edit agents", w.row("dc:111")));
    const picker = w.row("dc:111").querySelector(".guest-names");
    expect([...picker.children].map((c: any) => c.textContent.trim().replace(/\s+/g, " "))).toEqual(["alpha wrote here", "beta", "gamma", "ClassicBot rooms", "Lobby classic-lobby-1234", "classic-ops-5678"]);
    expect([w.name(picker, "classic-ops-5678").checked, w.name(picker, "Lobby").checked]).toEqual([true, false]);
    await w.check(w.name(picker, "Lobby"), true);
    expect(chips(), "a room shows by its display name").toEqual(["alpha", "Lobby", "classic-ops-5678"]);
    await w.check(w.name(picker, "alpha"), false);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: { "dc:111": { name: "Alice", instances: ["classic-lobby-1234", "classic-ops-5678"] } } } }]);
  });
  it("Choose pre-ticks a room the person wrote in; no rooms, no heading", async () => {
    const sara = PEOPLE.find((x) => x.userId === "444")!, was = sara.instances;
    sara.instances = ["classic-lobby-1234", "alpha"];
    try {
      const w = await open(undefined, { rooms: ROOMS });
      await w.click(w.button("Choose", p.root.querySelector('.g-cand[data-account="tg:444"]')));
      await w.apply();
      expect(w.writes().map((s) => s.body)).toEqual([{ guests: { grants: { "tg:444": { name: "Sara K.", instances: ["alpha", "classic-lobby-1234"] } } } }]);
    } finally { sara.instances = was; }
    const w = await open();
    await w.click(w.button("Edit agents", w.row("dc:111")));
    expect(w.row("dc:111").textContent).not.toContain("ClassicBot rooms");
  });
});

describe("#2390: why a code was not sent, in the page's language (the server's error text is English)", () => {
  it("each outcome sendGuestCodeByAdmin can answer with has its words; anything else is shown as sent", async () => {
    const src = readFileSync("src/fleet-manager.ts", "utf8");
    const body = src.slice(src.indexOf("sendGuestCodeByAdmin("), src.indexOf("sendGuestCodeByAdmin(") + 6000);
    const kinds = new Set([...body.matchAll(/outcome: "([a-z_]+)"/g)].map((m) => m[1]!));
    for (const m of src.matchAll(/\{ kind: "([a-z_]+)"/g)) if (/GuestCodeOutcome/.test(src.slice(Math.max(0, m.index! - 200), m.index!))) kinds.add(m[1]!);
    const { CODE_REASONS } = await import("/ui/js/settings-guests.js");
    const handled = new Set(["sent", "wait", "admin_limit", "dm_failed", ...Object.keys(CODE_REASONS)]);   // the first four have their own words
    expect([...kinds].filter((k) => !handled.has(k))).toEqual([]);
    expect(["guests_off", "nothing", "admin", "starting", "revoked", "paused", "busy"].every((k) => kinds.has(k)), [...kinds].join()).toBe(true);
  });
  it("Send sign-in code refused: the toast says why in the page's words, not the server's", async () => {
    sendCodeAnswer = { ok: false, outcome: "nothing", error: "Nothing is granted to this person yet: save their access first" };
    try {
      const w = await open(undefined, {}, true);
      await w.click(w.button("Send sign-in code", w.row("tg:222"))); await settle(6);
      expect(p.root.querySelectorAll(".toast").map((x: any) => x.textContent.trim()).at(-1))
        .toBe("The code was not sent: nothing is granted to this person yet — save their access first");
    } finally { sendCodeAnswer = { ok: true, outcome: "sent", expiresAt: Date.now() + 600_000 }; }
  });
  it("English and zh-TW words for an outcome, never the server's English; an unknown one falls back to what was sent", async () => {
    const { guestCodeReason } = await import("/ui/js/settings-guests.js");
    const i18n = await import("/assets/app-i18n.js");
    const answer = { ok: false, outcome: "guests_off", error: "Guest sign-in is off" };
    const en = [guestCodeReason(answer), guestCodeReason({ outcome: "busy" }), guestCodeReason({ outcome: "new_kind", error: "Some new reason" })];
    i18n.setLang("zh-TW", { store: false });
    try {
      expect([en, guestCodeReason(answer), guestCodeReason({ outcome: "nothing", error: "Nothing is granted to this person yet: save their access first" })])
        .toEqual([["guest sign-in is off", "too many guest codes are waiting to be used — try again in a few minutes", "Some new reason"],
          "訪客登入未開啟", "這個人還沒有任何授權——請先儲存對方的存取權限"]);
    } finally { i18n.setLang("en", { store: false }); }
  });
});

describe("#5582: Add by Discord ID / @username", () => {
  const DATA_AVATAR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  it("looks up a Discord member, renders only safe data: avatars, stages a grant via Choose agents, and saves", async () => {
    lookupAnswer = {
      status: 200,
      body: {
        ok: true,
        matches: [
          { adapterId: "dc", userId: "555000111222333444", username: "mira.chen", displayName: "Mira Chen", avatarUrl: DATA_AVATAR },
          { adapterId: "dc", userId: "666000111222333444", username: "ext.url", displayName: "External Blocked", avatarUrl: "https://cdn.discordapp.com/avatars/666/abc.png" },
        ],
      },
    };
    const w = await open();
    expect(w.$("#grantsDiscordAdd")).not.toBeNull();
    expect(w.$("#grantsDiscordConn"), "single Discord connection hides selector").toBeNull();
    await w.type(w.$("#grantsDiscordQuery"), "555000111222333444");
    await w.click(w.$("#grantsDiscordLookup"));
    await settle(6);
    const req = sent.find((s) => s.path === "/api/settings/guests/lookup-discord");
    expect(req?.body).toEqual({ adapterId: "dc", query: "555000111222333444" });

    const mira = p.root.querySelector('#grantsDiscordMatches [data-account="dc:555000111222333444"]') as any;
    const ext = p.root.querySelector('#grantsDiscordMatches [data-account="dc:666000111222333444"]') as any;
    expect(mira.querySelector("img.g-av-img")?.getAttribute("src")).toBe(DATA_AVATAR);
    expect(ext.querySelector("img"), "external CDN URLs are refused in the browser to uphold CSP").toBeNull();
    expect(ext.querySelector(".g-av")?.textContent).toBe("E");

    await w.click(w.button("Choose agents", mira));
    await settle(4);
    expect(w.row("dc:555000111222333444").textContent).toContain("Mira Chen");
    expect(w.row("dc:555000111222333444").textContent).toContain("@mira.chen");
    await w.check(w.name(w.row("dc:555000111222333444"), "alpha"), true);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{
      guests: { grants: { "dc:555000111222333444": { name: "Mira Chen", instances: ["alpha"] } } },
    }]);
  });

  it("shows connection picker when >1 Discord connection exists, hides block without Discord or in readOnly mode", async () => {
    const wMulti = await open(undefined, {
      connections: [{ id: "dc1", type: "discord", mode: "pairing", named: [] }, { id: "dc2", type: "discord", mode: "pairing", named: [] }],
    });
    expect([...wMulti.$("#grantsDiscordConn").querySelectorAll("option")].map((o: any) => o.value)).toEqual(["dc1", "dc2"]);

    const wTgOnly = await open(undefined, { connections: [{ id: "tg", type: "telegram", mode: "pairing", named: [] }] });
    expect(wTgOnly.$("#grantsDiscordAdd")).toBeNull();

    const { GuestsSection } = await import("/ui/js/settings-guests.js");
    fleet = { defaults: { locale: "en" }, instances: { alpha: {}, beta: {} }, channels: [], web: { guests: { enabled: true, grants: structuredClone(GRANTS) } } };
    overview = structuredClone(OVERVIEW);
    await p.unmount();
    await p.mount(h(GuestsSection, { ctx: { fleet, schema, readOnly: true, stage: () => {}, unstage: () => {} } }));
    await settle(12);
    expect(p.root.querySelector("#grantsDiscordAdd")).toBeNull();
  });

  it("shows clear EN and zh-TW messages for not_member, fleet_admin, rate_limited, and Discord DM privacy failure", async () => {
    const i18n = await import("/assets/app-i18n.js");
    lookupAnswer = { status: 404, body: { ok: false, code: "not_member" } };
    const w = await open();
    await w.type(w.$("#grantsDiscordQuery"), "999999999999999999");
    await w.click(w.$("#grantsDiscordLookup"));
    await settle(6);
    expect(w.$("#grantsDiscordError").textContent).toContain("Not a member of this server");

    lookupAnswer = { status: 409, body: { ok: false, code: "fleet_admin" } };
    await w.click(w.$("#grantsDiscordLookup"));
    await settle(6);
    expect(w.$("#grantsDiscordError").textContent).toContain("Fleet admin");

    sendCodeAnswer = { ok: false, outcome: "dm_failed", platform: "discord", reason: "Cannot send messages to this user (50007)" };
    try {
      await w.click(w.button("Send sign-in code", w.row("dc:111")));
      await settle(6);
      expect(w.row("dc:111").textContent).toContain("allow direct messages from server members");

      i18n.setLang("zh-TW", { store: false });
      const wZh = await open();
      lookupAnswer = { status: 404, body: { ok: false, code: "not_member" } };
      await wZh.type(wZh.$("#grantsDiscordQuery"), "999999999999999999");
      await wZh.click(wZh.$("#grantsDiscordLookup"));
      await settle(6);
      expect(wZh.$("#grantsDiscordError").textContent).toContain("不在這個伺服器裡");
      await wZh.click(wZh.button("傳送裝置登入碼", wZh.row("dc:111")));
      await settle(6);
      expect(wZh.row("dc:111").textContent).toContain("允許來自伺服器成員的私訊");
    } finally {
      i18n.setLang("en", { store: false });
      sendCodeAnswer = { ok: true, outcome: "sent", expiresAt: Date.now() + 600_000 };
    }
  });

  it("ignores Enter during IME composition and does not fire duplicate lookups while one is in flight", async () => {
    let release!: () => void;
    lookupHold = new Promise<void>((r) => { release = r; });
    lookupAnswer = { status: 200, body: { ok: true, matches: [] } };
    const w = await open();
    const input = w.$("#grantsDiscordQuery");
    await w.type(input, "555000111222333444");
    fire(input, "keydown", { key: "Enter", isComposing: true });
    await settle(4);
    expect(sent.filter((s) => s.path === "/api/settings/guests/lookup-discord")).toHaveLength(0);

    fire(input, "keydown", { key: "Enter", isComposing: false });
    await settle(4);
    fire(input, "keydown", { key: "Enter", isComposing: false });
    await settle(4);
    expect(sent.filter((s) => s.path === "/api/settings/guests/lookup-discord")).toHaveLength(1);
    release();
    await settle(4);
  });
});

describe("#5582: Add by Telegram invite link", () => {
  const TG_CONNS = [
    { id: "dc", type: "discord", mode: "pairing", named: [] },
    { id: "tg", type: "telegram", mode: "pairing", named: [], botUsername: "agend_fleet_bot" },
  ];

  it("creates a one-time Telegram link, lists pending/linked invites, cancels pending, and stages a grant via Choose agents", async () => {
    const inviteUrl = `https://t.me/agend_fleet_bot?start=gi_${"a".repeat(32)}`;
    tgInviteAnswer = {
      status: 200,
      body: {
        ok: true,
        invite: {
          id: "inv-new", adapterId: "tg", label: "Dana Lin",
          createdAt: 1_800_000_000_000, expiresAt: 1_800_086_400_000,
          redeemedAt: null, redeemedUserId: null, redeemedUsername: null, redeemedDisplayName: null,
          url: inviteUrl,
        },
      },
    };
    const w = await open(undefined, {
      connections: TG_CONNS,
      telegramInvites: [
        {
          id: "inv-pending", adapterId: "tg", label: "Pending Sam",
          createdAt: 1_800_000_000_000, expiresAt: 1_800_086_400_000,
          redeemedAt: null, redeemedUserId: null, redeemedUsername: null, redeemedDisplayName: null,
        },
        {
          id: "inv-linked", adapterId: "tg", label: "Dana Note",
          createdAt: 1_800_000_000_000, expiresAt: 1_800_086_400_000,
          redeemedAt: 1_800_000_010_000, redeemedUserId: "777001", redeemedUsername: "dana_lin", redeemedDisplayName: "Dana Lin",
        },
      ],
    }, true);
    expect(w.$("#grantsTgAdd")).not.toBeNull();
    expect(w.$("#grantsTgConn"), "single Telegram connection hides selector").toBeNull();

    // Create invite with note
    await w.type(w.$("#grantsTgLabel"), "Dana Lin");
    await w.click(w.$("#grantsTgCreate"));
    await settle(6);
    const req = sent.find((s) => s.path === "/api/settings/guests/telegram-invite");
    expect(req?.body).toEqual({ adapterId: "tg", label: "Dana Lin" });
    expect(w.$("#grantsTgLinkUrl")?.value).toBe(inviteUrl);
    expect(w.$("#grantsTgCreated").textContent).toContain("Shown once");

    // Cancel pending invite
    const pendingRow = p.root.querySelector('#grantsTgInvites [data-invite="inv-pending"]') as any;
    expect(pendingRow.textContent).toContain("Pending Sam");
    await w.click(w.button("Cancel", pendingRow));
    await settle(6);
    expect(sent.find((s) => s.path === "/api/settings/guests/telegram-invite/cancel")?.body).toEqual({ id: "inv-pending" });

    // Choose agents on linked invite -> stages grant draft, ticks alpha, saves via PUT
    const linkedRow = p.root.querySelector('#grantsTgInvites [data-account="tg:777001"]') as any;
    expect(linkedRow.textContent).toContain("Dana Lin");
    expect(linkedRow.textContent).toContain("@dana_lin");
    expect(linkedRow.textContent).toContain("Linked");
    await w.click(w.button("Choose agents", linkedRow));
    await settle(4);
    expect(w.row("tg:777001").textContent).toContain("Dana Lin");
    await w.check(w.name(w.row("tg:777001"), "alpha"), true);
    await w.apply();
    expect(w.writes().map((s) => s.body)).toEqual([{
      guests: { grants: { "tg:777001": { name: "Dana Lin", instances: ["alpha"] } } },
    }]);
  });

  it("shows connection picker for >1 Telegram connections, hides block without Telegram or in readOnly mode", async () => {
    const wMulti = await open(undefined, {
      connections: [{ id: "tg1", type: "telegram", mode: "pairing", named: [] }, { id: "tg2", type: "telegram", mode: "pairing", named: [] }],
    });
    expect([...wMulti.$("#grantsTgConn").querySelectorAll("option")].map((o: any) => o.value)).toEqual(["tg1", "tg2"]);

    const wDcOnly = await open(undefined, { connections: [{ id: "dc", type: "discord", mode: "pairing", named: [] }] });
    expect(wDcOnly.$("#grantsTgAdd")).toBeNull();

    const { GuestsSection } = await import("/ui/js/settings-guests.js");
    fleet = { defaults: { locale: "en" }, instances: { alpha: {}, beta: {} }, channels: [], web: { guests: { enabled: true, grants: structuredClone(GRANTS) } } };
    overview = { ...structuredClone(OVERVIEW), connections: TG_CONNS };
    await p.unmount();
    await p.mount(h(GuestsSection, { ctx: { fleet, schema, readOnly: true, stage: () => {}, unstage: () => {} } }));
    await settle(12);
    expect(p.root.querySelector("#grantsTgAdd")).toBeNull();
  });

  it("shows clear EN and zh-TW messages for bot_username_unavailable, limit_reached, and rate_limited, and guards Enter during IME/busy", async () => {
    const i18n = await import("/assets/app-i18n.js");
    const w = await open(undefined, { connections: TG_CONNS });

    tgInviteAnswer = { status: 409, body: { ok: false, code: "bot_username_unavailable" } };
    await w.click(w.$("#grantsTgCreate"));
    await settle(6);
    expect(w.$("#grantsTgError").textContent).toContain("username isn't known");

    tgInviteAnswer = { status: 429, body: { ok: false, code: "limit_reached" } };
    await w.click(w.$("#grantsTgCreate"));
    await settle(6);
    expect(w.$("#grantsTgError").textContent).toContain("Too many active invite links");

    // IME composition and concurrent Enter guard
    let release!: () => void;
    tgInviteHold = new Promise<void>((r) => { release = r; });
    tgInviteAnswer = { status: 429, body: { ok: false, code: "rate_limited" } };
    const before = sent.filter((s) => s.path === "/api/settings/guests/telegram-invite").length;
    const input = w.$("#grantsTgLabel");
    fire(input, "keydown", { key: "Enter", isComposing: true });
    await settle(4);
    expect(sent.filter((s) => s.path === "/api/settings/guests/telegram-invite")).toHaveLength(before);
    fire(input, "keydown", { key: "Enter", isComposing: false });
    await settle(4);
    fire(input, "keydown", { key: "Enter", isComposing: false });
    await settle(4);
    expect(sent.filter((s) => s.path === "/api/settings/guests/telegram-invite")).toHaveLength(before + 1);
    release();
    await settle(6);
    expect(w.$("#grantsTgError").textContent).toContain("Too many invite links created recently");

    i18n.setLang("zh-TW", { store: false });
    try {
      const wZh = await open(undefined, { connections: TG_CONNS });
      tgInviteAnswer = { status: 409, body: { ok: false, code: "bot_username_unavailable" } };
      await wZh.click(wZh.$("#grantsTgCreate"));
      await settle(6);
      expect(wZh.$("#grantsTgError").textContent).toContain("還沒取得這個 Telegram bot 的使用者名稱");
    } finally {
      i18n.setLang("en", { store: false });
    }
  });
});
