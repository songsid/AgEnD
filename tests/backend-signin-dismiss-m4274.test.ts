/**
 * M-4274: an installer-selected CLI the person won't use can leave Needs you for good — out of the saved checklist (selected and pending),
 * still gone after a restart — while Settings → Accounts can still sign it in later (that dialog selects it again).
 * Controller, route, FleetManager (unstarted; every native/auth/recovery effect stubbed) and the Needs you button.
 */
import { afterEach, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserBackendSignIns } from "../src/browser-backend-signins.js";
import { readPendingBackendSignIns, writePendingBackendSignIns } from "../src/backend-signin-pending.js";
import { FleetManager } from "../src/fleet-manager.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import type { StructuredBackend } from "../src/structured-signin.js";

const dirs: string[] = [], closers: Array<() => Promise<unknown>> = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "agend-dismiss-m4274-")); dirs.push(dir); return dir; };
afterEach(async () => { for (const c of closers.splice(0)) await c(); vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function deferred<T = void>() { let resolve!: (value: T | PromiseLike<T>) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; }

function rig(dir = temp()) {
  const owner = {}, state = { auth: "invalid" as "valid" | "invalid" | "unknown" };
  const transport = { start: vi.fn(async () => {}), capture: vi.fn(async () => "https://auth.openai.com/codex/device\nTEST-CODE\n"), status: vi.fn(async () => ({ alive: true })), write: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const checkAuth = vi.fn(async (_b: StructuredBackend) => state.auth), changed = vi.fn();
  const c = new BrowserBackendSignIns({ dataDir: dir, current: who => who === owner, installed: async () => ["codex", "kiro-cli", "claude-code"],
    checkAuth, checkConsoleAuth: async () => "invalid", transport: () => transport, accountsPage: true, checklistChanged: changed });
  closers.push(() => c.close());
  return { c, dir, owner, state, transport, checkAuth, changed };
}

it("dismiss takes the CLI out of selected and pending on disk; skip only hides it on the page", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["codex", "kiro-cli"] });
  const h = rig(dir); await h.c.refresh(h.owner);
  const skipped = await h.c.skip(h.owner, "codex");
  expect(skipped.skipped).toEqual(["codex"]); expect(readPendingBackendSignIns(dir).pending).toEqual(["codex", "kiro-cli"]);
  const view = await h.c.dismiss(h.owner, "kiro-cli");
  expect(view.selected).toEqual(["codex"]); expect(view.pending).toEqual(["codex"]); expect(view.states["kiro-cli"]).toBeUndefined();
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: ["codex"], pending: ["codex"] });
  expect(h.changed).toHaveBeenCalledOnce();
  // A restart: a new controller (and Needs you) reads the file; kiro-cli is not asked for again.
  const after = rig(dir); expect((await after.c.refresh(after.owner)).pending).toEqual(["codex"]);
  expect(readPendingBackendSignIns(dir).selected).toEqual(["codex"]);
});

it("a CLI that is not on the checklist, or a stranger's session, cannot dismiss anything", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["kiro-cli"], pending: ["kiro-cli"] });
  const h = rig(dir);
  await expect(h.c.dismiss(h.owner, "codex")).rejects.toThrow("invalid_signin_checklist");
  await expect(h.c.dismiss({}, "kiro-cli")).rejects.toThrow("invalid_signin_checklist");
  expect(readPendingBackendSignIns(dir).pending).toEqual(["kiro-cli"]); expect(h.changed).not.toHaveBeenCalled();
});

it("a scan already in flight does not write the dismissed CLI back", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["codex", "kiro-cli"] });
  const h = rig(dir), gate = deferred<"invalid">();
  h.checkAuth.mockImplementationOnce(() => gate.promise);
  const scan = h.c.refresh(h.owner); await vi.waitFor(() => expect(h.checkAuth).toHaveBeenCalled());
  await h.c.dismiss(h.owner, "kiro-cli");
  gate.resolve("invalid"); const view = await scan;
  expect(view.selected).toEqual(["codex"]); expect(view.pending).toEqual(["codex"]);
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: ["codex"], pending: ["codex"] });
});

it("dismissing the CLI whose sign-in is running ends that sign-in first", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex"], pending: ["codex"] });
  const h = rig(dir); await h.c.begin(h.owner, "codex"); expect(h.transport.start).toHaveBeenCalledOnce();
  await h.c.dismiss(h.owner, "codex");
  expect(h.transport.close).toHaveBeenCalled(); expect(h.c.activeBackend).toBeNull();
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: [], pending: [] });
});

it("Settings → Accounts can still sign it in later: its dialog selects it again, and a good sign-in clears it", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex"], pending: ["codex"] });
  const h = rig(dir); await h.c.dismiss(h.owner, "codex");
  const again = await h.c.select(h.owner, ["codex"]);   // what BrowserSignInDialog's addBackend posts
  expect(again.pending).toEqual(["codex"]);
  await h.c.begin(h.owner, "codex"); expect(h.transport.start).toHaveBeenCalledOnce();
  await h.c.cancel(h.owner);   // (a run still writing reads "unknown"; the account it signed in is read once it ends)
  h.state.auth = "valid"; expect((await h.c.refresh(h.owner, true)).pending).toEqual([]);
});

it("the Needs you item names the checklist CLI (console-only ones too); a kept sign-in's item does not", () => {
  const needs = deriveNeedsYou({ instances: [], prompts: [], deliveries: [], ownerOf: () => "discord",
    backendSignIns: [{ backend: "kiro-cli", since: 1, browser: false }, { backend: "codex", since: 2, browser: true }],
    signInKeepAlive: [{ backend: "codex", profile: null, kind: "expired", detail: "Codex sign-in ended", since: 3, signIn: true }] });
  expect(needs.find(i => i.detail === "kiro-cli")).toMatchObject({ reason: "backend_signin", signInChecklist: { backend: "kiro-cli" } });
  expect(needs.find(i => i.detail === "kiro-cli")!.signIn).toBeUndefined();
  expect(needs.find(i => i.detail === "codex")).toMatchObject({ signInChecklist: { backend: "codex" }, signIn: { backend: "codex" } });
  expect(needs.find(i => i.keepAlive)!.signInChecklist).toBeUndefined();
});

it("FleetManager: dismiss empties Needs you at once and after a restart", async () => {
  vi.useFakeTimers();
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["kiro-cli"], pending: ["kiro-cli"] });
  const boot = () => {
    const fm = new FleetManager(dir) as any; fm.fleetConfig = { defaults: {}, instances: {} };
    closers.push(async () => { await fm.browserBackendSignInsInstance?.close(); await fm.stopNeedsYou(); });
    const sessions = new WebSessionStore({}); fm.webSessions = sessions; Object.defineProperty(fm, "webToken", { get: () => "scratch-token" });
    const owner = sessions.create({ tier: "admin", surface: "local", label: "Scratch browser", tokenEpoch: tokenEpoch("scratch-token") }).record;
    vi.spyOn(fm, "isCliInstalled").mockReturnValue(true); vi.spyOn(fm, "isCliInstalledOffLoop").mockResolvedValue(true);
    return { fm, owner };
  };
  const first = boot(); first.fm.startNeedsYou();
  expect(first.fm.needsYouItems()).toMatchObject([{ reason: "backend_signin", signInChecklist: { backend: "kiro-cli" } }]);
  const poke = vi.spyOn(first.fm.needsYou, "poke");
  await first.fm.browserBackendSignIns.dismiss(first.owner, "kiro-cli");
  expect(poke).toHaveBeenCalled(); expect(first.fm.needsYouBackendSignIns()).toEqual([]);
  const second = boot(); expect(second.fm.needsYouBackendSignIns()).toEqual([]);
  second.fm.startNeedsYou(); expect(second.fm.needsYouItems().filter((i: any) => i.reason === "backend_signin")).toEqual([]);
});

it("review: a dismiss before the first scan keeps what the file said about the other CLIs (a connected one stays out of Needs you)", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli", "claude-code"], pending: ["kiro-cli", "claude-code"] });
  const h = rig(dir);   // no refresh yet: in memory every selected CLI is provisionally pending
  await h.c.dismiss(h.owner, "kiro-cli");
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: ["codex", "claude-code"], pending: ["claude-code"] });
  expect(h.checkAuth).not.toHaveBeenCalled();
});

it("review: a failed write changes nothing, and the person can try again", async () => {
  if (process.getuid?.() === 0) return;   // root writes through a read-only folder
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["codex", "kiro-cli"] });
  const h = rig(dir); await h.c.refresh(h.owner);
  chmodSync(dir, 0o500);
  try { await expect(h.c.dismiss(h.owner, "kiro-cli")).rejects.toThrow(); }
  finally { chmodSync(dir, 0o700); }
  expect(readPendingBackendSignIns(dir).selected).toEqual(["codex", "kiro-cli"]);
  expect(h.c.snapshot(h.owner).selected).toEqual(["codex", "kiro-cli"]); expect(h.changed).not.toHaveBeenCalled();
  expect((await h.c.dismiss(h.owner, "kiro-cli")).selected).toEqual(["codex"]);
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: ["codex"], pending: ["codex"] });
});

it("review: a stale tab's add cannot bring back a CLI another tab dismissed", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["codex", "kiro-cli"] });
  const h = rig(dir); await h.c.refresh(h.owner);
  await h.c.dismiss(h.owner, "kiro-cli");   // tab A
  const view = await h.c.add(h.owner, ["claude-code"]);   // tab B, which still lists kiro-cli, signs in Claude Code
  expect(view.selected).toEqual(["codex", "claude-code"]);
  expect(readPendingBackendSignIns(dir).selected).toEqual(["codex", "claude-code"]);
  await expect(h.c.add(h.owner, ["grok"])).rejects.toThrow("invalid_signin_checklist");
});

it("review: before the first scan, a CLI selected here but not yet in the file stays pending", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["kiro-cli"] });
  const owner = {}, c = new BrowserBackendSignIns({ dataDir: dir, selected: ["codex", "kiro-cli", "claude-code"], current: who => who === owner,
    installed: async () => [], checkAuth: async () => "invalid", transport: () => ({}) as any });
  closers.push(() => c.close());
  await c.dismiss(owner, "kiro-cli");
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: ["codex", "claude-code"], pending: ["claude-code"] });
});

it("review 2: a cold dismiss then an add, with the next scan held, never writes the provisional pending list", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli", "claude-code"], pending: ["kiro-cli"] });
  const h = rig(dir), gate = deferred<"invalid">();
  await h.c.dismiss(h.owner, "kiro-cli");
  expect(h.c.snapshot(h.owner).pending).toEqual([]);
  h.checkAuth.mockImplementation(() => gate.promise);
  const adding = h.c.add(h.owner, ["claude-code"]); await vi.waitFor(() => expect(h.checkAuth).toHaveBeenCalled());
  expect(readPendingBackendSignIns(dir)).toEqual({ version: 1, selected: ["codex", "claude-code"], pending: [] });
  gate.resolve("invalid"); await adding;
});

it("review 2: a sign-in of the CLI that starts again while the last one ends stops the dismiss", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["codex", "kiro-cli"] });
  const h = rig(dir); await h.c.begin(h.owner, "codex");
  const cancel = h.c.cancel.bind(h.c);
  vi.spyOn(h.c, "cancel").mockImplementation(async (...args: Parameters<typeof h.c.cancel>) => {
    await cancel(...args);
    return h.c.begin(h.owner, "codex");   // another tab starts it again before dismiss resumes
  });
  await expect(h.c.dismiss(h.owner, "codex")).rejects.toThrow("signin_busy");
  expect(h.transport.start).toHaveBeenCalledTimes(2); expect(h.c.activeBackend).toBe("codex");
  expect(readPendingBackendSignIns(dir).selected).toEqual(["codex", "kiro-cli"]); expect(h.changed).not.toHaveBeenCalled();
});

it("review 2: an old page's whole-list select adds what it names but never a CLI dismissed here; opening Sign in (add) does bring it back", async () => {
  const dir = temp(); writePendingBackendSignIns(dir, { version: 1, selected: ["codex", "kiro-cli"], pending: ["codex", "kiro-cli"] });
  const h = rig(dir); await h.c.refresh(h.owner);
  await h.c.dismiss(h.owner, "kiro-cli");
  expect((await h.c.add(h.owner, ["codex", "kiro-cli"], true)).selected).toEqual(["codex"]);   // its poll, dialog open on kiro-cli
  expect((await h.c.add(h.owner, ["codex", "kiro-cli", "claude-code"], true)).selected).toEqual(["codex", "claude-code"]);
  expect(readPendingBackendSignIns(dir).selected).toEqual(["codex", "claude-code"]);
  expect((await h.c.add(h.owner, ["kiro-cli"])).selected).toEqual(["codex", "claude-code", "kiro-cli"]);
  expect((await h.c.add(h.owner, ["kiro-cli"], true)).selected).toContain("kiro-cli");
});
