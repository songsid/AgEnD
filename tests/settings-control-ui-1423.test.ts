import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { t } from "../src/locale.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmInspectedSettingsChange, SettingsControlServer, requestSettingsConfirmation, settingsSocketPath, type SettingsInspection } from "../src/settings-control.js";
import { SETTINGS_CONFIRMATION_TTL_MS, SettingsConfirmationStore, settingsOutcomeText, settingsSourceLabel } from "../src/settings-confirmation.js";
import { SETUP_FORM_HTML } from "../src/setup-form.js";
import { SETUP_FORM_STRINGS, setupI18nRuntime } from "../src/setup-i18n.js";
const roots: string[] = [], servers: SettingsControlServer[] = [], stores: SettingsConfirmationStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) store.close(); for (const server of servers.splice(0)) await server.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function directory() { const root = mkdtempSync(join(tmpdir(), "agend-test-settings-control-")); roots.push(root); return root; }
async function refusal(work: Promise<unknown>, message?: string): Promise<void> {
  const result = await work.catch(error => error);
  expect(result).toBeInstanceOf(Error);
  if (message) expect((result as Error).message).toContain(message);
}
async function control() {
  const root = directory(), apply = vi.fn(async (_current, execution) => execution.commit(() => ({ ok: true })));
  let now = 0;
  const store = new SettingsConfirmationStore({ now: () => now, audit: vi.fn() }); stores.push(store);
  const view = store.propose({ session: "browser", key: "key", bytes: 1, source: "web_session", section: "access", requestedBy: "operator browser", fingerprint: "effect",
    summary: ["fleet access: add fleet admin (F) ID 42"], current: () => true, unchanged: async () => true, apply }).view;
  const server = new SettingsControlServer(root, store, () => true); servers.push(server); await server.listen();
  const inspect = () => requestSettingsConfirmation(root, { action: "inspect", id: view.id }, {}) as Promise<SettingsInspection>;
  return { root, store, apply, view, server, inspect, expire: () => { now += SETTINGS_CONFIRMATION_TTL_MS; } };
}
describe("#1423 independent host authority", () => {
  it("private real socket requires the inspected exact ticket and applies once", async () => {
    const h = await control(), inspected = await h.inspect();
    expect(lstatSync(join(h.root, "operator")).mode & 0o777).toBe(0o700); expect(lstatSync(settingsSocketPath(h.root)).mode & 0o777).toBe(0o600);
    expect(inspected.pending_change.summary).toContain("fleet access: add fleet admin (F) ID 42");
    await refusal(requestSettingsConfirmation(h.root, { action: "confirm", ticket: { ...inspected.ticket, summary_fingerprint: "different" } }, {})); expect(h.apply).not.toHaveBeenCalled();
    const result = await requestSettingsConfirmation(h.root, { action: "confirm", ticket: inspected.ticket }, {});
    expect(result.pending_change.state).toBe("applied"); expect(h.apply).toHaveBeenCalledOnce();
    await expect(requestSettingsConfirmation(h.root, { action: "confirm", ticket: inspected.ticket }, {})).rejects.toThrow(); expect(h.apply).toHaveBeenCalledOnce();
  });
  it("agent presence, including an empty value, is rejected before any path access", async () => {
    for (const value of ["worker", ""]) await refusal(requestSettingsConfirmation("/does-not-exist", { action: "inspect", id: "a".repeat(32) }, { AGEND_INSTANCE_NAME: value }), "Agent sessions");
  });
  it("group-accessible socket and symlink operator directory are rejected", async () => {
    const h = await control(); chmodSync(settingsSocketPath(h.root), 0o660); await refusal(h.inspect(), "private socket");
    const root = directory(), target = directory(); symlinkSync(target, join(root, "operator")); const store = new SettingsConfirmationStore({ audit: vi.fn() }); stores.push(store);
    const server = new SettingsControlServer(root, store, () => true); servers.push(server); await expect(server.listen()).rejects.toThrow();
    expect(lstatSync(join(root, "operator")).isSymbolicLink()).toBe(true);
  });
  it("shutdown invalidates inspected tickets before another request can commit", async () => {
    const h = await control(), ticket = (await h.inspect()).ticket; const stopped = h.server.close();
    await expect(requestSettingsConfirmation(h.root, { action: "confirm", ticket }, {})).rejects.toThrow(); await stopped; expect(h.apply).not.toHaveBeenCalled();
  });
});
function cli(fixture?: Awaited<ReturnType<typeof control>>, beforeConfirm?: () => Promise<void>) {
  const source = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  const begin = source.indexOf('.action(async (id: string, options: { yes?: boolean }) => {', source.indexOf('const settingsCommand'));
  const end = source.indexOf('\n  });', begin); expect(begin).toBeGreaterThan(0); expect(end).toBeGreaterThan(begin);
  const client = vi.fn(async (path: string, request: Parameters<typeof requestSettingsConfirmation>[1]) => {
    if (fixture) return requestSettingsConfirmation(path, request, {});
    return request.action === "inspect" ? { pending_change: { state: "pending", source: "web_session", requested_by: "browser", summary: ["add F ID 42"] }, ticket: { id: "same", generation: "original", fingerprint: "effect" } }
      : { pending_change: { state: "applied", outcome: { message: "applied" } } };
  });
  const confirm = vi.fn(async (path: string, inspected: SettingsInspection) => {
    await beforeConfirm?.();
    return fixture ? confirmInspectedSettingsChange(path, inspected, {})
      : (await client(path, { action: "confirm", ticket: inspected.ticket })).pending_change;
  });
  const process = { stdin: { isTTY: false }, exitCode: 0 }, console = { log: vi.fn(), error: vi.fn() };
  const context = createContext({ process, console, requestSettingsConfirmation: client, confirmInspectedSettingsChange: confirm,
    DATA_DIR: fixture?.root ?? "/private/test", t, settingsOutcomeText, settingsSourceLabel });
  const callback = source.slice(begin + '.action('.length, end) + '\n}';
  runInContext(ts.transpileModule(`const action = ${callback}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return { action: runInContext("action", context) as (id: string, options: any) => Promise<void>, client, confirm, process, console };
}
it("actual CLI callback prints source/requester/full summary and uses the inspected ticket only with explicit --yes", async () => {
  const h = cli(); await h.action("same", {}); expect(h.client).toHaveBeenCalledOnce(); expect(h.process.exitCode).toBe(1);
  const yes = cli(); await yes.action("same", { yes: true }); expect(yes.console.log.mock.calls[0][0]).toBe("Source: web dashboard\nRequester: browser\nadd F ID 42");   // #2390: the source in words
  expect(yes.client.mock.calls[1][1]).toEqual({ action: "confirm", ticket: { id: "same", generation: "original", fingerprint: "effect" } });
  expect(yes.process.exitCode).toBe(0);
});
const webAdmin = { label: "browser", current: () => true, via: "web" as const };

it.each(["before inspection", "after inspection"])("confirm --yes reports a change applied by the web %s", async when => {
  const h = await control();
  const applyFromWeb = async () => { await h.store.decide(h.view.id, "confirm", webAdmin); };
  if (when === "before inspection") await applyFromWeb();
  const command = cli(h, when === "after inspection" ? applyFromWeb : undefined);
  await command.action(h.view.id, { yes: true });
  expect(command.console.log).toHaveBeenLastCalledWith("Change applied.");
  expect(command.console.error).not.toHaveBeenCalled();
  expect(command.process.exitCode).toBe(0);
  expect(command.confirm).toHaveBeenCalledTimes(when === "before inspection" ? 0 : 1);
  expect(h.apply).toHaveBeenCalledOnce();
});

it.each([
  ["rejected", "Change rejected."],
  ["expired", "Confirmation expired. Review and apply again."],
] as const)("confirm --yes reports a genuinely %s change and exits 1", async (state, message) => {
  const h = await control();
  const command = cli(h, async () => {
    if (state === "rejected") await h.store.decide(h.view.id, "reject", webAdmin);
    else h.expire();
  });
  await command.action(h.view.id, { yes: true });
  expect(command.console.log).toHaveBeenLastCalledWith(message);
  expect(command.console.error).not.toHaveBeenCalled();
  expect(command.process.exitCode).toBe(1);
  expect(h.apply).not.toHaveBeenCalled();
});

it("confirm --yes keeps the original refusal when the read-back ticket changes", async () => {
  const h = await control();
  const original = await h.inspect();
  const command = cli(h, async () => {
    await h.store.decide(h.view.id, "confirm", webAdmin);
    await h.server.close();
    const replacement = new SettingsControlServer(h.root, h.store, () => true);
    servers.push(replacement);
    await replacement.listen();
    const latest = await h.inspect();
    expect(latest.pending_change).toMatchObject({ id: h.view.id, state: "applied" });
    expect(latest.ticket.generation).not.toBe(original.ticket.generation);
  });
  await command.action(h.view.id, { yes: true });
  expect(command.console.error).toHaveBeenCalledExactlyOnceWith("Confirmation rejected or expired.");
  expect(command.console.log).toHaveBeenCalledTimes(1);
  expect(command.process.exitCode).toBe(1);
  expect(h.apply).toHaveBeenCalledOnce();
});

it("confirm --yes keeps the original refusal when the same ticket is still pending", async () => {
  const h = await control();
  const original = await h.inspect();
  const decide = vi.spyOn(h.store, "decide").mockRejectedValueOnce(new Error("fixture decision refusal"));
  const command = cli(h);
  await command.action(h.view.id, { yes: true });
  expect(command.console.error).toHaveBeenCalledExactlyOnceWith("Confirmation rejected or expired.");
  expect(command.console.log).toHaveBeenCalledTimes(1);
  expect(command.process.exitCode).toBe(1);
  expect(await h.inspect()).toMatchObject({ pending_change: { state: "pending" }, ticket: original.ticket });
  expect(decide).toHaveBeenCalledOnce();
  expect(h.apply).not.toHaveBeenCalled();
});

function form() {
  const elements = new Map<string, any>(); const $ = (id: string) => { if (!elements.has(id)) elements.set(id, { dataset: {}, disabled: false, value: "", addEventListener: vi.fn() }); return elements.get(id); };
  $("token").value = "secret-sentinel"; const timers: (() => Promise<void>)[] = []; let outcome = "pending", fail = false;
  const api = vi.fn(async (path: string, _options?: any) => {
    if (path === "api/settings/pending") return { ok: true, body: [] };
    if (path === "api/settings/quickstart/commit") { if (fail) { fail = false; throw Error("lost response"); } return { ok: true, body: { result: "pending_confirmation", pending_change: { id: "123" } } }; }
    if (path === "api/settings/pending/123") return { ok: true, body: { state: outcome } };
    return { ok: true, body: { watch: false } };
  });
  const state = { identity: { valid: true } }; let serial = 0;
  const context = createContext({ $, api, state, input: () => ({ platform: "telegram" }), document: { querySelectorAll: () => [$("token")], getElementById: $ },
    crypto: { randomUUID: () => "key-" + ++serial }, setTimeout: (fn: any) => timers.push(fn), waitForFleet: vi.fn() });
  runInContext(setupI18nRuntime(SETUP_FORM_STRINGS), context);   // #2726: the page's words (tr, show) come first
  const begin = SETUP_FORM_HTML.indexOf("  let approvedSetup = false;"), end = SETUP_FORM_HTML.indexOf("  // The host is gone;", begin);
  expect(begin).toBeGreaterThan(0); runInContext(SETUP_FORM_HTML.slice(begin, end), context);
  return { $, api, timers, failNext: () => { fail = true; }, outcome: (next: string) => { outcome = next; } };
}
describe("#1423 exact Setup form consent callbacks", () => {
  it("202 clears the token and never finishes; only applied plus an explicit second click starts", async () => {
    const h = form(); await h.$("finish").onclick(); expect(h.$("token").value).toBe(""); expect(h.api.mock.calls.some(([path]) => path === "setup/finish")).toBe(false);
    h.outcome("applied"); await h.timers.shift()!(); expect(h.$("finish").textContent).toBe("Start AgEnD"); expect(h.api.mock.calls.some(([path]) => path === "setup/finish")).toBe(false);
    await h.$("finish").onclick(); expect(h.api.mock.calls.filter(([path]) => path === "setup/finish")).toHaveLength(1);
  });
  it("lost responses reuse bytes/key; terminal rejection requires a new key and token entry", async () => {
    const h = form(); h.failNext(); await h.$("finish").onclick(); await h.$("finish").onclick();
    const writes = h.api.mock.calls.filter(([path]) => path === "api/settings/quickstart/commit"); expect(writes[0][1]).toEqual(writes[1][1]);
    h.outcome("rejected"); await h.timers.shift()!(); h.$("token").value = "different-secret"; await h.$("finish").onclick();
    const last = h.api.mock.calls.filter(([path]) => path === "api/settings/quickstart/commit").at(-1)![1];
    expect(last.headers["Idempotency-Key"]).not.toBe(writes[0][1].headers["Idempotency-Key"]); expect(JSON.parse(last.body).token).toBe("different-secret");
  });
});
