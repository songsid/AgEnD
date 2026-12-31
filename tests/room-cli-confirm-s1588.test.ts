/**
 * S-1588 (#6237): changing a room's CLI starts its agent in a new conversation, so Save asks first, on both pages that can
 * send it: the Settings page's room dialog and the room's Details & settings page. No sends nothing and keeps the change.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const NAME = "classic-ops-1", KEY = "-1001:telegram", PATCH = `PATCH /api/settings/classic/channels/${encodeURIComponent(KEY)} `;
const mounted: AppPage[] = [];
let calls: string[] = [], defaults: Record<string, unknown> = {}, room: Record<string, unknown> = {};

async function fakeFetch(url: string, init: { method?: string; body?: string } = {}) {
  const m = init.method || "GET";
  calls.push(`${m} ${url}${init.body ? ` ${init.body}` : ""}`);
  const READS: Record<string, unknown> = {
    "/api/settings/schema": { impacts: {}, order: ["now", "instance", "fleet"] },
    "/api/settings/fleet/raw": { defaults, channels: [], instances: {} },
    "/api/settings/classic": { defaults: {}, channels: { [KEY]: { instanceName: NAME, name: "ops", adapterId: "telegram", channelId: "-1001", ...room } } },
    "/api/settings/connections": [], "/api/settings/pending": [],
    "/api/settings/status-emojis": { keys: [], builtins: { discord: {}, telegram: {} }, telegram_allowed: [], suggestions: [] },
    "/api/fleet": { version: "2.5.1", instances: [] }, "/api/profiles": [],
    "/ui/backends": { backends: ["claude-code", "codex", "grok"].map(name => ({ name, state: "ready", adapters: ["tmux"] })) },
    [`/ui/instance/${NAME}`]: { name: NAME, kind: "classic", status: "running", display_name: "ops", backend: room.backend ?? "claude-code", tags: [], binding: {}, statusline: {}, recent_activity: [] },
  };
  const body: unknown = m === "GET" && Object.hasOwn(READS, url) ? structuredClone(READS[url]) : { ok: true };
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

let S: any, req: any, details: any, chat: any, confirm: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  // @ts-expect-error — a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  // @ts-expect-error — a JS module of the app, with no types
  details = await import("../src/ui/panel-details.js");
  // @ts-expect-error — a JS module of the app, with no types
  S = await import("../src/ui/panel-settings.js");
  // @ts-expect-error — a JS module of the app, with no types
  req = await import("../src/ui/settings-request.js");
  confirm = await import("/assets/ui-confirm.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: () => new Promise(() => {}) } });
  base.restore();
});
afterEach(async () => {
  for (const q of [...questions()]) confirm.answerConfirm(q.id, false);
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  req.takeAgentRequest(); calls = []; defaults = {}; room = {};
});
const questions = () => confirm.confirmStore.get().queue as Array<{ id: number; title: string; message: string; confirmLabel: string }>;
const until = async (f: () => unknown) => { for (let i = 0; i < 80 && !f(); i++) await new Promise(r => setTimeout(r, 50)); await settle(8); return f(); };
const sent = () => calls.filter(c => c.startsWith(PATCH)).map(c => JSON.parse(c.slice(PATCH.length)));
const button = (root: any, label: string) => root.querySelectorAll("button").find((b: any) => b.textContent.trim() === label);
const choose = async (pg: AppPage, id: string, value: string) => { const s = pg.root.querySelector(id) as any; expect(s, id).not.toBeNull(); s.value = value; fire(s, "change"); await settle(6); };
const type = async (pg: AppPage, id: string, value: string) => { const i = pg.root.querySelector(id) as any; expect(i, id).not.toBeNull(); i.value = value; fire(i, "input"); await settle(6); };
function open(url: string) {
  const pg = page({ url: `http://127.0.0.1:19280${url}`, storage: { agend_tour_done: "1" } });
  mounted.push(pg); (globalThis as any).fetch = fakeFetch;
  (globalThis as any).confirm = undefined; (pg.window as any).confirm = undefined;   // the app's own dialog is driven
  return pg;
}

/** The Settings page: each `edit` opens the room's dialog, changes something and presses Done. */
async function inSettings(...edits: Array<(pg: AppPage) => Promise<unknown>>) {
  const pg = open("/settings/classic");
  req.requestAgentSettings(NAME, "classic");
  await pg.mount(h(S.SettingsPanel, { route: { panel: "settings", section: "classic" }, navKey: `settings:classic|${NAME}|${Math.random()}` }));
  await settle(10);
  for (const [i, edit] of edits.entries()) {
    if (i) { button(pg.root, "Settings").click(); await settle(8); }
    await edit(pg); button(pg.root.querySelector("dialog"), "Done").click(); await settle(8);
  }
  expect(questions(), "Done asks nothing").toHaveLength(0);
  return async () => { button(pg.root, "Save").click(); await settle(10); };
}
/** The room's own page: its form stages at once. */
async function onItsPage(...edits: Array<(pg: AppPage) => Promise<unknown>>) {
  const pg = open(`/ui/fleet/agent/${NAME}?cat=runtime`);
  const { startRouter } = await import("/assets/app-nav.js"), { applyStatus } = await import("/assets/app-store.js"), { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window as any);
  applyStatus({ instances: [{ name: NAME, kind: "classic", status: "running", backend: "claude-code", tags: [], execution_state: "idle" }] });
  const other = (name: string) => [name, { Component: () => h("div", {}, name) }] as const;
  await pg.mount(h(Shell, { panels: new Map<string, unknown>([["chat", { load: async () => chat.ChatPanel }], ["details", { load: async () => details.DetailsPanel }], ...["view", "fleet", "settings", "needs"].map(other)]), onNewInstance() {} }));
  await until(() => pg.root.querySelector("#cl-be"));
  for (const edit of edits) await edit(pg);
  return async () => { pg.root.querySelector(".p-details > .s-pending .btn-primary").click(); await settle(10); };
}

describe.each([["the Settings page's room dialog", inSettings], ["the room's own page", onItsPage]] as const)("%s", (_name, edit) => {
  it("another CLI asks first; no sends nothing and keeps the change; yes sends it", async () => {
    room = { backend: "codex" };
    const save = await edit(pg => choose(pg, "#cl-be", "claude-code"));
    await save(); await until(() => questions().length);
    expect(questions()).toHaveLength(1);
    expect(questions()[0]).toMatchObject({ title: "Switch the CLI?", confirmLabel: "Switch",
      message: "The agent in \"ops\" changes from Codex to Claude Code, and its current conversation isn't carried over." });
    confirm.answerConfirm(questions()[0].id, false); await settle(10);
    expect(sent()).toEqual([]);
    await save(); await until(() => questions().length);
    confirm.answerConfirm(questions()[0].id, true); await until(() => sent().length);
    expect(sent()).toEqual([expect.objectContaining({ backend: "claude-code" })]);
  });
  it("a room without its own CLI is asked about the one it inherits", async () => {
    defaults = { backend: "grok" };
    const save = await edit(pg => choose(pg, "#cl-be", "codex"));
    await save(); await until(() => questions().length);
    expect(questions()[0]?.message).toContain("changes from Grok to Codex");
  });
  it("a change that leaves the CLI alone asks nothing", async () => {
    room = { backend: "codex" };
    const save = await edit(async pg => { await choose(pg, "#cl-be", "grok"); await choose(pg, "#cl-be", "codex"); await type(pg, "#cl-ctx", "9"); });
    await save(); await until(() => sent().length);
    expect(questions()).toHaveLength(0);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).not.toHaveProperty("backend");
  });
});

it("the Settings page: a second edit of the same room before Save keeps the question, and going back drops it", async () => {
  room = { backend: "codex" };
  const save = await inSettings(pg => choose(pg, "#cl-be", "grok"), pg => type(pg, "#cl-ctx", "9"));
  await save(); await until(() => questions().length);
  expect(questions()[0]?.message).toContain("changes from Codex to Grok");
  confirm.answerConfirm(questions()[0].id, false); await settle(10);
  await mounted[0]!.unmount(); mounted.splice(0)[0]!.restore(); calls = [];
  const back = await inSettings(pg => choose(pg, "#cl-be", "grok"), pg => choose(pg, "#cl-be", "codex"));
  await back(); await until(() => sent().length);
  expect(questions()).toHaveLength(0);
});
