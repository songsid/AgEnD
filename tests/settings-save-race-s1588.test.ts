/**
 * S-1588 (Prism on #6239): Save asks its questions, then waits for this person's own preferences to be stored, then sends
 * the rest. The page stays usable during that wait, so a change made then is asked about too before it is sent.
 */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const KEY = "-1001:telegram", PATCH = `PATCH /api/settings/classic/channels/${encodeURIComponent(KEY)} `, originalFetch = globalThis.fetch;
let p: AppPage, S: any, req: any, prefs: any, confirm: any, calls: string[] = [], rev = 1, apply: any, answerPrefs: () => void = () => {};

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/settings/classic", storage: { agend_lang: "en", agend_tour_done: "1", agend_prefs_synced: "1" } });
  document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));   // the host keeps this person's preferences
  globalThis.fetch = (async (url: string, init: { method?: string; body?: string } = {}) => {
    const m = init.method || "GET"; calls.push(`${m} ${url}${init.body ? ` ${init.body}` : ""}`);
    let body: unknown = { ok: true };
    if (url === "/ui/prefs" && m === "POST") { await new Promise<void>(done => { answerPrefs = done; }); body = { rev: ++rev, values: JSON.parse(init.body!).set }; }
    else if (url === "/ui/prefs") body = { rev, values: {} };
    else if (url === "/api/settings/schema") body = { impacts: {}, order: ["now", "instance", "fleet"] };
    else if (url === "/api/settings/fleet/raw") body = { defaults: {}, channels: [], instances: {} };
    else if (url === "/api/settings/classic") body = { defaults: {}, channels: { [KEY]: { instanceName: "classic-ops-1", name: "ops", adapterId: "telegram", channelId: "-1001", backend: "codex" } } };
    else if (["/api/settings/connections", "/api/settings/pending", "/api/profiles"].includes(url)) body = [];
    else if (url === "/api/fleet") body = { version: "2.5.1", instances: [] };
    else if (url === "/ui/backends") body = { backends: ["claude-code", "codex", "grok"].map(name => ({ name, state: "ready", adapters: ["tmux"] })) };
    return { ok: true, status: 200, json: async () => structuredClone(body), text: async () => JSON.stringify(body) };
  }) as any;
  S = await import("/ui/js/panel-settings.js"); req = await import("/ui/js/settings-request.js"); apply = await import("/ui/js/settings-apply.js");
  prefs = await import("/assets/app-prefs.js"); confirm = await import("/assets/ui-confirm.js");
  (globalThis as any).confirm = undefined; (p.window as any).confirm = undefined;
});
afterEach(async () => { answerPrefs(); for (const q of [...questions()]) confirm.answerConfirm(q.id, false); prefs.discardHeldPrefs(); await p.unmount(); req.takeAgentRequest(); calls = []; });
afterAll(() => { document.documentElement.removeAttribute("data-prefs"); p.restore(); globalThis.fetch = originalFetch; });

const questions = () => confirm.confirmStore.get().queue as Array<{ id: number; message: string }>;
const until = async (f: () => unknown) => { for (let i = 0; i < 60 && !f(); i++) await new Promise(r => setTimeout(r, 50)); await settle(8); return f(); };
const sent = () => calls.filter(c => c.startsWith(PATCH)).map(c => JSON.parse(c.slice(PATCH.length)).backend);
const button = (root: any, label: string) => root.querySelectorAll("button").find((b: any) => b.textContent.trim() === label);
async function pick(cli: string) {
  const s = p.root.querySelector("dialog #cl-be") as any; expect(s, "the room's dialog is open").not.toBeNull();
  s.value = cli; fire(s, "change"); await settle(6);
  button(p.root.querySelector("dialog"), "Done").click(); await settle(8);
}
/** Codex → Grok is agreed to; while the preferences are being stored, the room goes to Claude Code instead. */
async function changedDuringSave(density: string) {
  apply.resetOperation();
  req.requestAgentSettings("classic-ops-1", "classic");
  await p.mount(h(S.SettingsPanel, { route: { panel: "settings", section: "classic" }, navKey: `settings:classic|${Math.random()}` }));
  await settle(10);
  prefs.savePref("nav.density", density); await settle(6);
  expect(prefs.heldPrefsCount(), "a preference waits for Save").toBe(1);
  await pick("grok");
  button(p.root, "Save").click(); await until(() => questions().length);
  expect(questions().map(q => q.message)).toEqual([expect.stringContaining("from Codex to Grok")]);
  confirm.answerConfirm(questions()[0]!.id, true);
  await until(() => calls.some(c => c.startsWith("POST /ui/prefs")));
  expect(sent(), "nothing is sent before the preferences are stored").toEqual([]);
  button(p.root, "Settings").click(); await settle(8);
  await pick("claude-code");
  answerPrefs(); await until(() => questions().length || sent().length);
}

it("a CLI picked while the preferences are being stored is asked about before it is sent", async () => {
  await changedDuringSave("compact");
  expect(sent()).toEqual([]);
  expect(questions().map(q => q.message)).toEqual([expect.stringContaining("from Codex to Claude Code")]);
  confirm.answerConfirm(questions()[0]!.id, true); await until(() => sent().length);
  expect(sent()).toEqual(["claude-code"]);
});
it("a no sends nothing and keeps the change for a new Save", async () => {
  await changedDuringSave("detailed");
  confirm.answerConfirm(questions()[0]!.id, false); await settle(10);
  expect(sent()).toEqual([]);
  expect(button(p.root, "Save"), "still staged").toBeTruthy();
});
