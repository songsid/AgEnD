/**
 * A chat `/update` (Discord slash, Telegram) runs a plain `agend update` and
 * leaves the channel to the installed CLI. It used to choose `--beta` from the
 * package.json next to its own code — a source checkout's 1.22.0 is "not a
 * beta" — and sent a beta install to @latest. Nothing here runs a process:
 * spawn is replaced and only its arguments are kept.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => [] as Array<{ cmd: string; args: string[] }>);
/** S-315: each spawn's environment and the child it got (to end it), beside `spawned` (kept to cmd and args). */
const spawnThrows = vi.hoisted(() => ({ on: false }));
const launches = vi.hoisted(() => [] as Array<{ env: Record<string, string | undefined>; child: import("node:events").EventEmitter }>);
const registry = vi.hoisted(() => ({ tags: {} as Record<string, string>, views: [] as string[], prefix: null as string | null }));
// M-3770: the launch's pre-flight (#4480 §4) is proven on a real install; here the machine is one that may update itself.
vi.mock("../src/update-readiness.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-readiness.js")>();
  return { ...real, runUpdatePreflight: vi.fn(async () => real.summarize([{ id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true }], Date.now())) };
});
vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: ((cmd: string, args: string[], opts?: { env?: Record<string, string | undefined> }) => {
      if (spawnThrows.on) throw Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" });
      spawned.push({ cmd, args });
      const child = Object.assign(new EventEmitter(), { unref: () => {}, pid: 424_200 + launches.length });
      launches.push({ env: opts?.env ?? {}, child });
      return child;
    }) as never,
    // `npm view <spec> version`, answered from `registry.tags`.
    execFile: ((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out?: { stdout: string; stderr: string }) => void) => {
      // `npm root -g` / `npm prefix -g`: the scratch global install (#1450 C5), or a failure when there is none.
      if (cmd === "npm" && args[1] === "-g" && (args[0] === "root" || args[0] === "prefix")) {
        if (!registry.prefix) return cb(new Error("npm: not found"));
        return cb(null, { stdout: `${args[0] === "root" ? join(registry.prefix, "lib", "node_modules") : registry.prefix}\n`, stderr: "" });
      }
      const spec = args[1]!.replace(/@latest$/, "");  // the test registry stores latest under the bare name
      registry.views.push(spec);
      const version = registry.tags[spec];
      if (cmd !== "npm" || version === undefined) cb(new Error(`no such tag: ${spec}`));
      else cb(null, { stdout: `${version}\n`, stderr: "" });
    }) as never,
  };
});

// Whatever version the code next to the handlers claims — here a beta — must not change what they run.
const installed = vi.hoisted(() => ({ version: "2.1.11-beta.2" }));
const pkgJson = () => JSON.stringify({ name: "@songsid/agend", version: installed.version });
vi.mock("node:fs", async importOriginal => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    readFileSync: ((path: unknown, ...rest: unknown[]) => String(path).endsWith("/package.json")
      ? pkgJson()
      : (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest)) as typeof real.readFileSync,
  };
});
vi.mock("node:module", async importOriginal => {
  const real = await importOriginal<typeof import("node:module")>();
  return {
    ...real,
    createRequire: ((from: string | URL) => {
      const req = real.createRequire(from);
      return Object.assign((id: string) => id.endsWith("package.json") ? JSON.parse(pkgJson()) : req(id), req);
    }) as typeof real.createRequire,
  };
});

// These existing channel/auth fixtures model a detached fleet outside a service cgroup.
// Native service launch selection is exercised separately in update-launch-1490.test.ts.
vi.mock("../src/update-launch.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-launch.js")>();
  return { ...real, resolveUpdateLaunch: (agend: string) => real.resolveUpdateLaunch(agend,
    { ...real.defaultUpdateLaunchDeps, platform: "linux", cgroup: async () => "0::/\n" }) };
});

import { FleetManager } from "../src/fleet-manager.js";
import { TopicCommands } from "../src/topic-commands.js";
import { DELAYED_UPDATE_SCRIPT } from "../src/update-dispatch.js";
import { beginUpdateProgress as beginUpdateMarker, clearUpdateMarker, isUpdateInProgress, markUpdateInProgress, readUpdateProgress, setUpdateProgressStage } from "../src/update-marker.js";
import { UPDATE_CHAT_LAUNCH_ENV, UPDATE_LAUNCH_KEY_ENV, UPDATE_WAIT_IDLE_ENV } from "../src/update-selection-preflight.js";
import { ReplyTargetGoneError, StrictReplyRefusedError } from "../src/channel/message-edit-errors.js";

const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-update-channel-")); dirs.push(d); return d; };
afterEach(() => { spawned.length = 0; launches.length = 0; registry.tags = {}; registry.views = []; registry.prefix = null; installed.version = "2.1.11-beta.2"; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A global install the way npm lays it out: the package, and `<prefix>/bin/agend` linking to its bin. */
function globalInstall(opts: { linkElsewhere?: boolean; name?: string; manifest?: string } = {}): string {
  const prefix = scratch();
  const pkg = join(prefix, "lib", "node_modules", "@songsid", "agend");
  mkdirSync(join(pkg, "launcher"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), opts.manifest ?? JSON.stringify({ name: opts.name ?? "@songsid/agend", version: "2.2.0-beta.1", bin: { agend: "./launcher/agend" } }));
  writeFileSync(join(pkg, "launcher", "agend"), "#!/bin/sh\n");
  mkdirSync(join(prefix, "bin"));
  const checkout = join(prefix, "checkout-agend");
  writeFileSync(checkout, "#!/bin/sh\n");
  symlinkSync(opts.linkElsewhere ? checkout : join("..", "lib", "node_modules", "@songsid", "agend", "launcher", "agend"), join(prefix, "bin", "agend"));
  registry.prefix = prefix;
  return prefix;
}
/** No channel flag: the installed CLI picks its channel; the path is data (positional), never spliced. */
const PLAIN = (prefix: string) => ["-c", DELAYED_UPDATE_SCRIPT, "sh", join(prefix, "bin", "agend")];

/** S-315: typed /update launches through the fleet (FleetManager.launchChatUpdate); `over` stubs the fleet's own hooks. */
function fleetLaunch(over: Record<string, unknown> = {}) {
  const fm = new FleetManager(scratch());
  Object.assign(fm, over);
  return {
    fm,
    launchChatUpdate: (...a: unknown[]) => (fm as any).launchChatUpdate(...a),
    stop: () => { const t = (fm as any).updateProgressTimer; if (t) clearInterval(t); fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); },
  };
}

describe("a chat /update runs the installed `agend update`, by absolute path", () => {
  it("the command carries no channel flag", () => {
    expect(DELAYED_UPDATE_SCRIPT).toBe('sleep 2 && PATH="${1%/*}:$PATH" && export PATH && exec "$1" update');
  });

  it("Discord slash", async () => {
    const prefix = globalInstall();
    const fm = new FleetManager(scratch());
    try {
      Object.assign(fm, { fleetAdminGate: () => "ok" });
      const respond = vi.fn().mockResolvedValue(undefined);
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", options: { now: true }, respond }, "discord-main");
      expect(spawned).toEqual([{ cmd: "sh", args: PLAIN(prefix) }]);
    } finally { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); }
  });

  it("Telegram", async () => {
    const prefix = globalInstall();
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const adapter = { id: "telegram-main", type: "telegram", sendText };
    const fleet = fleetLaunch();
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]),
      fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false,
      dataDir: scratch(),
      // M-3964: the run looks again before it is labelled.
      // M-4041: as a run's re-check (forRun), which holds the update card until the run has begun.
      refreshUpdateOffer: async (o?: { forRun?: boolean }) => { order.push(o?.forRun ? "refresh:forRun" : "refresh"); }, beginUpdateRun: () => { order.push("begin"); },
      launchChatUpdate: fleet.launchChatUpdate,
    } as any);
    const order: string[] = [];
    const msg = { text: "/update now", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any;
    try {
      expect(await commands.handleGeneralCommand(msg)).toBe(true);
      expect(spawned).toEqual([{ cmd: "sh", args: PLAIN(prefix) }]);
      expect(order).toEqual(["refresh:forRun", "begin"]);
    } finally { fleet.stop(); }
  });

  it("bare /update and a bare slash do not launch", async () => {
    globalInstall();
    const fm = new FleetManager(scratch());
    const respond = vi.fn().mockResolvedValue(undefined);
    try {
      Object.assign(fm, { fleetAdminGate: () => "ok", runningAgendVersion: () => "2.2.0" });
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", respond }, "discord-main");
      expect(spawned).toEqual([]);
      expect(String(respond.mock.calls[0]?.[0])).toContain("already current");
    } finally {
      try { (fm as any).updateCard?.close(); } catch { /* already closed */ }
      fm.stormWindow.shutdown(); fm.spawnGate.shutdown();
    }
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const adapter = { id: "telegram-main", type: "telegram", sendText };
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]),
      fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false,
      dataDir: scratch(), describeUpdateOffer: () => "card words",
    } as any);
    const msg = { text: "/update", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any;
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    expect(sendText).toHaveBeenCalledWith("chat", "card words", { threadId: "1" });
    expect(spawned).toEqual([]);
    const stray = { ...msg, text: "/update nowhere" };
    expect(await commands.handleGeneralCommand(stray)).toBe(false);
  });

  // No unverified fallback (Prism v2-3): whatever `agend` is on PATH is never run instead.
  it.each([
    ["npm cannot say where AgEnD is installed", () => {}, "npm could not say"],
    ["its bin link leads elsewhere (a checkout)", () => { globalInstall({ linkElsewhere: true }); }, "not the installed package's"],
    ["what npm's root holds there is not @songsid/agend", () => { globalInstall({ name: "@suzuke/agend" }); }, "is not an installed AgEnD package"],
    // #1472 review: JSON that parses but is no manifest — judged by shape, never dereferenced (no TypeError escapes).
    ["its package.json is JSON null", () => { globalInstall({ manifest: "null" }); }, "is not an installed AgEnD package"],
    ["its package.json is an array", () => { globalInstall({ manifest: "[1]" }); }, "is not an installed AgEnD package"],
    ["its bin is null", () => { globalInstall({ manifest: JSON.stringify({ name: "@songsid/agend", version: "2.2.0", bin: null }) }); }, "is not an installed AgEnD package"],
  ] as const)("refused, nothing dispatched: %s", async (_n, arrange, reason) => {
    arrange();
    const fm = new FleetManager(scratch());
    const failed: string[] = [];
    try {
      Object.assign(fm, { fleetAdminGate: () => "ok", failUpdateProgress: (m: string) => { failed.push(m); } });
      (fm as any).adapters.set("discord-main", { id: "discord-main", type: "discord", editMessage: vi.fn(async () => {}) });
      // Its reply posted (a receipt): the refusal is on that receipt (S-315, Prism #5000 P2-2), read from the real marker.
      const respond = vi.fn().mockResolvedValue("prog1");
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", options: { now: true }, respond }, "discord-main");
      const t = (fm as any).updateProgressTimer; if (t) clearInterval(t);
      expect(spawned).toEqual([]);
      const p = readUpdateProgress(fm.dataDir)?.progress;
      if (p?.stage === "failed" && p.error) failed.push(p.error);
      expect(failed).toEqual([expect.stringContaining(reason)]);
      expect(failed[0]).toContain("AgEnD could not finish the update automatically. Once the cause is fixed, try the update again.");
    } finally { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); }
  });

  it("Telegram refuses the same way: nothing dispatched", async () => {
    globalInstall({ linkElsewhere: true });
    const failed: string[] = [];
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const adapter = { id: "telegram-main", type: "telegram", sendText };
    const fleet = fleetLaunch({ failUpdateProgress: (m: string) => { failed.push(m); } });
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]),
      fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false,
      dataDir: scratch(), failUpdateProgress: (m: string) => { failed.push(m); }, launchChatUpdate: fleet.launchChatUpdate,
    } as any);
    const msg = { text: "/update now", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any;
    try {
      expect(await commands.handleGeneralCommand(msg)).toBe(true);
      expect(spawned).toEqual([]);
      // S-315 (Prism #5000 P2-2): a claimed chat launch's refusal is on its own receipt (the real marker).
      expect(failed).toEqual([]);
      expect(readUpdateProgress(fleet.fm.dataDir)?.progress).toMatchObject({ stage: "failed", error: expect.stringContaining("not the installed package's"), target: { messageId: "p1" } });
    } finally { fleet.stop(); }
  });
});

// S-315: a chat /update claims the machine when it is free, so its updater gets the launch key (Phase 2 may be selected);
// a busy machine keeps today's launch (no key, a chat launch). Through the real FleetManager and the real marker.
describe("S-315: a chat /update's updater is bound to a claim when the machine is free", () => {
  function typed(fleet: ReturnType<typeof fleetLaunch>, dataDir: string, over: Record<string, unknown> = {}) {
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const editMessage = vi.fn(async () => {});
    const adapter = { id: "telegram-main", type: "telegram", sendText, editMessage };
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]), fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false, dataDir,
      launchChatUpdate: fleet.launchChatUpdate, chatUpdateBusy: () => (fleet.fm as any).chatUpdateBusy(),
      // The fleet's own shared-receipt writers, so a refusal that wrote the global receipt would show (Prism #5000 P2-1).
      beginUpdateProgress: (...a: unknown[]) => (fleet.fm as any).beginUpdateProgress(...a), failUpdateProgress: (m: string) => (fleet.fm as any).failUpdateProgress(m), ...over,
    } as any);
    const run = commands.handleGeneralCommand({ text: "/update now", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any);
    return Object.assign(run, { sendText, editMessage });
  }
  const markerBytes = (dir: string) => readFileSync(join(dir, "update-in-progress.json"), "utf8");

  it("typed /update on a free machine: its own receipt in one write (preparing, the version), a key and no chat mark; the claim ends with the launch", async () => {
    globalInstall();
    const fleet = fleetLaunch({ updateCheckState: { offer: { version: "2.9.0" } } }); const fm = fleet.fm;
    try {
      expect(await typed(fleet, scratch())).toBe(true);
      expect(launches).toHaveLength(1);
      const env = launches[0]!.env;
      expect(env[UPDATE_LAUNCH_KEY_ENV]).toMatch(/^[0-9a-f]{32}$/);
      expect(env[UPDATE_CHAT_LAUNCH_ENV]).toBeUndefined();
      expect(env[UPDATE_WAIT_IDLE_ENV]).toBeUndefined();                                // M-5314: a person's own start
      const claim = (fm as any).webUpdateOwned;
      expect(claim).toMatchObject({ chat: true });
      expect((fm as any).updateLaunch).toMatchObject({ key: env[UPDATE_LAUNCH_KEY_ENV], claim, markerStartedAt: claim.startedAt });
      expect(readUpdateProgress(fm.dataDir)).toMatchObject({ startedAt: claim.startedAt, pid: process.pid, progress: { stage: "preparing", version: "2.9.0",
        target: { adapterId: "telegram-main", chatId: "chat", threadId: "1", messageId: "p1", launch: "claimed" } } });
      launches[0]!.child.emit("exit", 0);
      expect((fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });

  it.each([["press", undefined], ["press-when-idle", "1"], ["unattended", "1"]] as const)("M-5314: only a launch nobody is waiting on is marked to wait for idle (%s)", async (kind, mark) => {
    globalInstall();
    const asked: string[] = [];
    const fleet = fleetLaunch({ updatePreflightGate: async (k: string) => { asked.push(k); return null; } });
    try {
      await (fleet.fm as any).launchInstalledUpdate("test", null, () => true, "2.9.0", kind);
      expect(launches).toHaveLength(1);
      expect(launches[0]!.env[UPDATE_WAIT_IDLE_ENV]).toBe(mark);
      expect(asked).toEqual([kind === "unattended" ? "unattended" : "press"]);
    } finally { fleet.stop(); }
  });

  it("slash /update now with its progress message: bound the same way", async () => {
    globalInstall();
    const fleet = fleetLaunch({ fleetAdminGate: () => "ok", refreshUpdateOffer: async () => {} }); const fm = fleet.fm;
    (fm as any).adapters.set("discord-main", { id: "discord-main", type: "discord", editMessage: vi.fn(async () => {}) });
    try {
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", options: { now: true }, respond: vi.fn().mockResolvedValue("prog1") }, "discord-main");
      expect(launches).toHaveLength(1);
      expect(launches[0]!.env[UPDATE_LAUNCH_KEY_ENV]).toMatch(/^[0-9a-f]{32}$/);
      expect(launches[0]!.env[UPDATE_CHAT_LAUNCH_ENV]).toBeUndefined();
      expect(launches[0]!.env[UPDATE_WAIT_IDLE_ENV]).toBeUndefined();
      expect(readUpdateProgress(fm.dataDir)?.progress.target).toMatchObject({ messageId: "prog1", launch: "claimed" });
    } finally { fleet.stop(); }
  });

  it("Prism #5000 P2-1: a second chat /update while a real first launch waits in its pre-flight says busy; the first receipt stays byte for byte and the first launch still binds", async () => {
    globalInstall();
    let open!: () => void;
    const held = new Promise<void>(r => { open = r; });
    const fleet = fleetLaunch({ updatePreflightGate: async () => { await held; return null; } }); const fm = fleet.fm;
    try {
      const first = typed(fleet, scratch());
      await vi.waitFor(() => expect(readUpdateProgress(fm.dataDir)?.progress.target.launch).toBe("claimed"));
      const before = markerBytes(fm.dataDir);
      // Typed, slash (with and without its reply posted): each says busy or starts nothing; none writes a receipt.
      const second = typed(fleet, scratch());
      expect(await second).toBe(true);
      expect(second.sendText.mock.calls.map(c => c[1])).toEqual(["⚠️ An update is already running, so this one didn't start."]);
      (fm as any).adapters.set("discord-main", { id: "discord-main", type: "discord", editMessage: vi.fn(async () => {}) });
      Object.assign(fm, { fleetAdminGate: () => "ok", refreshUpdateOffer: async () => {} });
      const respond = vi.fn().mockResolvedValue("prog2");
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", options: { now: true }, respond }, "discord-main");
      expect(respond.mock.calls.map(c => c[0])).toEqual(["⚠️ An update is already running, so this one didn't start."]);
      await (fm as any).launchChatUpdate("no message", null, () => true);
      expect(markerBytes(fm.dataDir)).toBe(before);
      open();
      expect(await first).toBe(true);
      expect(launches).toHaveLength(1);
      expect(launches[0]!.env[UPDATE_LAUNCH_KEY_ENV]).toMatch(/^[0-9a-f]{32}$/);
    } finally { open(); fleet.stop(); }
  });

  it("Prism #5000 P2-1: busy only at the claim (another start landed during the awaits): only its own message says so, the other receipt untouched", async () => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    const editMessage = vi.fn(async () => {});
    try {
      beginUpdateMarker(fm.dataDir, { adapterId: "x", chatId: "y", messageId: "z" }, Date.now());
      const before = markerBytes(fm.dataDir);
      await (fm as any).launchChatUpdate("late", { adapter: { id: "telegram-main", editMessage }, chatId: "chat", threadId: "1", messageId: "p9" }, () => true);
      expect(launches).toHaveLength(0);
      expect(editMessage).toHaveBeenCalledWith("chat", "p9", "⚠️ An update is already running, so this one didn't start.", "1");
      expect(markerBytes(fm.dataDir)).toBe(before);
    } finally { fleet.stop(); }
  });

  it("Prism #5000 P2-1: typed authorization lost during the re-check: its own message says so; another start's receipt published meanwhile is untouched", async () => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    let admin = true;
    try {
      const run = typed(fleet, scratch(), {
        isFleetAdmin: () => admin,
        refreshUpdateOffer: async () => { beginUpdateMarker(fm.dataDir, { adapterId: "x", chatId: "y", messageId: "z" }, Date.now()); admin = false; },
      });
      expect(await run).toBe(true);
      expect(launches).toHaveLength(0);
      expect(run.editMessage).toHaveBeenCalledWith("chat", "p1", expect.any(String), "1");
      expect((run.editMessage.mock.calls[0] as unknown as string[])[2]).not.toMatch(/already running/);
      expect(readUpdateProgress(fm.dataDir)?.progress).toMatchObject({ stage: "preparing", target: { messageId: "z" } });
    } finally { fleet.stop(); }
  });

  it("no progress message (the slash's reply wasn't posted) on a free machine: no key and no receipt, the machine held until it ends", async () => {
    globalInstall();
    const fleet = fleetLaunch({ fleetAdminGate: () => "ok", refreshUpdateOffer: async () => {} }); const fm = fleet.fm;
    try {
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", options: { now: true }, respond: vi.fn().mockResolvedValue(undefined) }, "discord-main");
      expect(launches[0]!.env[UPDATE_LAUNCH_KEY_ENV]).toBeUndefined();
      expect(launches[0]!.env[UPDATE_CHAT_LAUNCH_ENV]).toBe("1");
      expect(readUpdateProgress(fm.dataDir)).toBeNull();
      expect((fm as any).webUpdateOwned).toMatchObject({ receiptless: true });   // Prism #5000 r2 P2-1: held while it runs
      launches[0]!.child.emit("exit", 0);
      expect((fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });

  it("Prism #5000 P2-2: a claim whose receipt another update replaced before the spawn starts nothing, and the successor's receipt is untouched", async () => {
    globalInstall();
    let dataDir = "", successor = "";
    const fleet = fleetLaunch({ updatePreflightGate: async () => {
      beginUpdateMarker(dataDir, { adapterId: "x", chatId: "y", messageId: "z" }, Date.now() + 5000); successor = markerBytes(dataDir); return null;
    } });
    dataDir = fleet.fm.dataDir;
    try {
      const run = typed(fleet, scratch());
      expect(await run).toBe(true);
      expect(launches).toHaveLength(0);
      expect(markerBytes(dataDir)).toBe(successor);
      // Prism #5000 r2 P3: its own message is settled directly (its monitor sees only the successor's).
      expect(run.editMessage).toHaveBeenCalledWith("chat", "p1", "⚠️ An update is already running, so this one didn't start.", "1");
      expect(readUpdateProgress(dataDir)?.progress.stage).toBe("preparing");
      expect((fleet.fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });

  it("Prism #5000 P2-2: a spawn that throws fails its own receipt (real marker) and releases the claim", async () => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    spawnThrows.on = true;
    try {
      expect(await typed(fleet, scratch())).toBe(true);
      expect(readUpdateProgress(fm.dataDir)?.progress).toMatchObject({ stage: "failed", error: "updater launch failed", target: { messageId: "p1", launch: "claimed" } });
      expect((fm as any).webUpdateOwned).toBeNull();
    } finally { spawnThrows.on = false; fleet.stop(); }
  });

  it("Prism #5000 P2-2: a late failure lands on its own receipt; after another update replaced it, the successor's stays byte for byte", async () => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    try {
      expect(await typed(fleet, scratch())).toBe(true);
      launches[0]!.child.emit("exit", 1);
      expect(readUpdateProgress(fm.dataDir)?.progress).toMatchObject({ stage: "failed", target: { messageId: "p1", launch: "claimed" } });
      launches.length = 0;
      expect(await typed(fleet, scratch())).toBe(true);
      const own = readUpdateProgress(fm.dataDir)!;
      beginUpdateMarker(fm.dataDir, { adapterId: "x", chatId: "y", messageId: "z" }, own.startedAt + 5000);
      const successor = markerBytes(fm.dataDir);
      launches[0]!.child.emit("exit", 1);
      expect(markerBytes(fm.dataDir)).toBe(successor);
      expect(readUpdateProgress(fm.dataDir)?.progress).toMatchObject({ stage: "preparing", target: { messageId: "z" } });
      expect(existsSync(join(fm.dataDir, `update-in-progress.${own.startedAt}-${own.pid}.outcome.json`))).toBe(false);
    } finally { fleet.stop(); }
  });

  it("Prism #5000 r2 P2-2: a crash after its updater took the receipt over (its pid, the same startedAt) fails that receipt; a completed one stays complete", async () => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    try {
      expect(await typed(fleet, scratch())).toBe(true);
      const own = readUpdateProgress(fm.dataDir)!;
      const child = launches[0]!.child as unknown as { pid: number; emit: (e: string, ...a: unknown[]) => void };
      markUpdateInProgress(fm.dataDir, Date.now(), child.pid);   // what `agend update` does as it starts
      expect(readUpdateProgress(fm.dataDir)).toMatchObject({ startedAt: own.startedAt, pid: child.pid, progress: { stage: "preparing" } });
      expect(isUpdateInProgress(fm.dataDir)).toBe(true);
      child.emit("exit", 1);
      expect(readUpdateProgress(fm.dataDir)?.progress).toMatchObject({ stage: "failed", target: { messageId: "p1" } });
      expect(isUpdateInProgress(fm.dataDir)).toBe(false);   // a retry is free at once

      launches.length = 0;
      expect(await typed(fleet, scratch())).toBe(true);
      const second = launches[0]!.child as unknown as { pid: number; emit: (e: string, ...a: unknown[]) => void };
      markUpdateInProgress(fm.dataDir, Date.now(), second.pid);
      setUpdateProgressStage(fm.dataDir, "complete", { version: "2.9.0" });
      const done = markerBytes(fm.dataDir);
      second.emit("exit", 1);
      expect(markerBytes(fm.dataDir)).toBe(done);
      expect(readUpdateProgress(fm.dataDir)?.progress.stage).toBe("complete");
    } finally { fleet.stop(); }
  });

  it("Prism #5000 r2 P2-1: a request with no message, paused in its pre-flight, holds the machine: a start with a receipt meanwhile is busy, and only one launch proceeds (no key, a chat launch)", async () => {
    globalInstall();
    let open!: () => void;
    const held = new Promise<void>(r => { open = r; });
    let gates = 0;
    const fleet = fleetLaunch({ updatePreflightGate: async () => { if (gates++ === 0) await held; return null; } }); const fm = fleet.fm;
    try {
      const first = (fm as any).launchChatUpdate("no message", null, () => true) as Promise<void>;
      await vi.waitFor(() => expect(gates).toBe(1));
      expect((fm as any).webUpdateOwned).toMatchObject({ receiptless: true });
      const second = typed(fleet, scratch());
      expect(await second).toBe(true);
      expect(second.sendText.mock.calls.map(c => c[1])).toEqual(["⚠️ An update is already running, so this one didn't start."]);
      expect(readUpdateProgress(fm.dataDir)).toBeNull();
      open(); await first;
      expect(launches).toHaveLength(1);
      expect(launches[0]!.env[UPDATE_LAUNCH_KEY_ENV]).toBeUndefined();
      expect(launches[0]!.env[UPDATE_CHAT_LAUNCH_ENV]).toBe("1");
      expect((fm as any).updateLaunch).toBeNull();
      launches[0]!.child.emit("exit", 0);
      expect((fm as any).webUpdateOwned).toBeNull();
    } finally { open(); fleet.stop(); }
  });

  it("Prism #5000 r2 P2-1: a request with no message that fails never changes another request's receipt", async () => {
    globalInstall();
    let dataDir = "";
    const fleet = fleetLaunch({ updatePreflightGate: async () => {
      beginUpdateMarker(dataDir, { adapterId: "x", chatId: "y", messageId: "z" }, Date.now());   // e.g. a terminal `agend update`'s
      return "refused here";
    } });
    dataDir = fleet.fm.dataDir;
    try {
      await (fleet.fm as any).launchChatUpdate("no message", null, () => true);
      const other = markerBytes(dataDir);
      expect(launches).toHaveLength(0);
      expect(readUpdateProgress(dataDir)?.progress).toMatchObject({ stage: "preparing", target: { messageId: "z" } });
      expect(markerBytes(dataDir)).toBe(other);
      expect((fleet.fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });

  it("Prism #5000 r3: an independent updater's marker published during a no-message request's pre-flight: nothing spawns, and that marker stays byte for byte", async () => {
    globalInstall();
    let dataDir = "", other = "";
    const fleet = fleetLaunch({ updatePreflightGate: async () => {
      beginUpdateMarker(dataDir, { adapterId: "x", chatId: "y", messageId: "z" }, Date.now()); other = markerBytes(dataDir); return null;
    } });
    dataDir = fleet.fm.dataDir;
    try {
      await (fleet.fm as any).launchChatUpdate("no message", null, () => true);
      expect(launches).toHaveLength(0);
      expect(markerBytes(dataDir)).toBe(other);
      expect((fleet.fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });

  it.each([
    ["a failed one", (d: string) => { beginUpdateMarker(d, { adapterId: "x", chatId: "y", messageId: "old" }, Date.now() - 60_000); setUpdateProgressStage(d, "failed", { error: "earlier" }); }],
    ["a complete one", (d: string) => { beginUpdateMarker(d, { adapterId: "x", chatId: "y", messageId: "old" }, Date.now() - 60_000); setUpdateProgressStage(d, "complete", { version: "2.9.0" }); }],
    ["one still owing its cleanup", (d: string) => { beginUpdateMarker(d, { adapterId: "x", chatId: "y", messageId: "old" }, Date.now() - 60_000); setUpdateProgressStage(d, "complete", { version: "2.9.0", cleanup: "pending" }); }],
    ["an unreadable one", (d: string) => { writeFileSync(join(d, "update-in-progress.json"), "{not json"); }],
  ] as const)("Prism #5000 r4: a no-message request with a marker on disk (%s) starts nothing and leaves it byte for byte", async (_n, arrange) => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    try {
      arrange(fm.dataDir);
      const before = markerBytes(fm.dataDir);
      await (fm as any).launchChatUpdate("no message", null, () => true);
      expect(launches).toHaveLength(0);
      expect(markerBytes(fm.dataDir)).toBe(before);
      expect((fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });

  it("Prism #5000 r4: a no-message request with no marker on disk launches (no key, a chat launch)", async () => {
    globalInstall();
    const fleet = fleetLaunch(); const fm = fleet.fm;
    try {
      await (fm as any).launchChatUpdate("no message", null, () => true);
      expect(launches).toHaveLength(1);
      expect(launches[0]!.env[UPDATE_LAUNCH_KEY_ENV]).toBeUndefined();
      expect(launches[0]!.env[UPDATE_CHAT_LAUNCH_ENV]).toBe("1");
      launches[0]!.child.emit("exit", 0);
    } finally { fleet.stop(); }
  });

  it("a launch that doesn't start (the pre-flight refuses) fails its own receipt and releases the claim", async () => {
    globalInstall();
    const fleet = fleetLaunch({ updatePreflightGate: async () => "refused here" }); const fm = fleet.fm;
    try {
      expect(await typed(fleet, scratch())).toBe(true);
      expect(launches).toHaveLength(0);
      expect(readUpdateProgress(fm.dataDir)?.progress).toMatchObject({ stage: "failed", error: "refused here", target: { launch: "claimed" } });
      expect((fm as any).webUpdateOwned).toBeNull();
    } finally { fleet.stop(); }
  });
});

describe("M-3770 (#4480 §4.2): chat /update proves the machine's pre-flight at launch", () => {
  it("Telegram /update now asks the fleet's gate as a press; a refusal is the progress's words, and nothing is resolved or run", async () => {
    globalInstall();
    const failed: string[] = [], asked: string[] = [];
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const adapter = { id: "telegram-main", type: "telegram", sendText };
    // S-315: the gate is the fleet's own (launchInstalledUpdate asks it), as for slash /update.
    const fleet = fleetLaunch({ failUpdateProgress: (m: string) => { failed.push(m); },
      updatePreflightGate: async (origin: string) => { asked.push(origin); return "The AgEnD computer can't be updated from here: AgEnD runs in a container; update the image. Nothing was changed."; } });
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]),
      fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false,
      dataDir: scratch(), failUpdateProgress: (m: string) => { failed.push(m); }, launchChatUpdate: fleet.launchChatUpdate,
    } as any);
    const msg = { text: "/update now", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any;
    try {
      expect(await commands.handleGeneralCommand(msg)).toBe(true);
      expect(asked).toEqual(["press"]);
      expect(spawned).toEqual([]);
      expect(failed).toEqual([]);
      expect(readUpdateProgress(fleet.fm.dataDir)?.progress).toMatchObject({ stage: "failed", error: "The AgEnD computer can't be updated from here: AgEnD runs in a container; update the image. Nothing was changed." });
    } finally { fleet.stop(); }
  });
});

describe("the update notice follows the same channel rule (#1182 review)", () => {
  async function notice(version: string, tags: Record<string, string>) {
    installed.version = version;
    registry.tags = tags;
    const fm = new FleetManager(scratch());
    const posted: string[] = [];
    let card: { version: string; channel: string; installable: boolean } | null = null;
    try {
      // M-2738: the version this fleet runs is read once as it loads (RUNNING_AGEND_VERSION), not the file on disk at each check.
      Object.assign(fm, { runningAgendVersion: () => version, findGeneralInstance: () => "general", notifyInstanceTopic: (_n: string, text: string) => { posted.push(text); } });
      await (fm as any).checkForUpdates();
      card = (fm as any).updateOfferView();
    } finally {
      try { (fm as any).updateCard?.close(); } catch { /* already closed */ }
      fm.stormWindow.shutdown(); fm.spawnGate.shutdown();
    }
    return { posted, views: [...registry.views], card };
  }

  it("an rc install is on @beta: the card records the newer rc (no daily post)", async () => {
    const { posted, views, card } = await notice("2.1.11-rc.1", { "@songsid/agend": "2.1.10", "@songsid/agend@beta": "2.1.11-rc.2" });
    expect(views).toContain("@songsid/agend@beta");
    expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
    expect(card).toMatchObject({ version: "2.1.11-rc.2", channel: "beta", installable: true });
  });

  it("an alpha install (#1259) looks at @alpha and @latest, never @beta, and hears about the next alpha", async () => {
    const tags = { "@songsid/agend": "2.1.11", "@songsid/agend@beta": "2.1.12-beta.9", "@songsid/agend@alpha": "2.2.0-alpha.2" };
    const { posted, views, card } = await notice("2.2.0-alpha.1", tags);
    expect(views.sort()).toEqual(["@songsid/agend", "@songsid/agend@alpha"]);
    expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
    expect(card).toMatchObject({ version: "2.2.0-alpha.2", channel: "alpha", installable: true });
  });

  it("an alpha install hears about a newer stable without offering an unsupported chat switch", async () => {
    const newer = await notice("2.2.0-alpha.3", { "@songsid/agend": "2.2.1", "@songsid/agend@alpha": "2.2.0-alpha.3" });
    expect(newer.posted).toHaveLength(1);
    expect(newer.posted[0]).toContain("v2.2.1");
    expect(newer.posted[0]).toContain("Switching to stable is not available in this chat.");
    expect(newer.posted[0]).not.toContain("agend update --stable");
    expect(newer.card).toMatchObject({ version: "2.2.1", channel: "stable", installable: false });
    // The rule beta installs already have: a stable of the SAME core is not offered (a prerelease may continue
    // after it). So when 2.2.0 ships, the release moves @alpha to it (see docs/cli.md).
    const sameCore = await notice("2.2.0-alpha.3", { "@songsid/agend": "2.2.0", "@songsid/agend@alpha": "2.2.0-alpha.3" });
    expect(sameCore.posted).toEqual([]);
    expect(sameCore.card).toBeNull();
    const quiet = await notice("2.2.0-alpha.3", { "@songsid/agend": "2.1.11", "@songsid/agend@beta": "2.1.12-beta.9", "@songsid/agend@alpha": "2.2.0-alpha.3" });
    expect(quiet.posted).toEqual([]);
    expect(quiet.card).toBeNull();
  });

  // #1926: beta users stay on the beta line after a stable ships — their notice comes from @beta only. With 2.2.0
  // as @latest and beta.17 as @beta, a beta.16 install used to be told nothing (2.2.0 became the target, and the
  // same-core guard dropped it).
  describe("a beta install hears about @beta only (#1926)", () => {
    it("beta.16 with 2.2.0 out gets beta.17 on the card (no daily post)", async () => {
      const { posted, card } = await notice("2.2.0-beta.16", { "@songsid/agend": "2.2.0", "@songsid/agend@beta": "2.2.0-beta.17" });
      expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
      expect(card).toMatchObject({ version: "2.2.0-beta.17", channel: "beta", installable: true });
    });
    it("beta.17 (the newest beta) with 2.2.0 out is silent", async () => {
      const { posted, card } = await notice("2.2.0-beta.17", { "@songsid/agend": "2.2.0", "@songsid/agend@beta": "2.2.0-beta.17" });
      expect(posted).toEqual([]);
      expect(card).toBeNull();
    });
    // #2775: no switch-to-stable offer for a beta install, whatever @latest holds.
    it("2.3.2-beta.16 with 2.3.3 on @latest: no offer while @beta has nothing newer, then only the next beta", async () => {
      const quiet = await notice("2.3.2-beta.16", { "@songsid/agend": "2.3.3", "@songsid/agend@beta": "2.3.2-beta.16" });
      expect(quiet.posted).toEqual([]);
      expect(quiet.card).toBeNull();
      const next = await notice("2.3.2-beta.16", { "@songsid/agend": "2.3.3", "@songsid/agend@beta": "2.3.3-beta.1" });
      expect(next.posted).toEqual([]);   // M-3770 1.5: the card
      expect(next.card).toMatchObject({ version: "2.3.3-beta.1", channel: "beta", installable: true });
    });
    it("a stable of a higher core (2.2.1) does not reach a beta install either", async () => {
      const { posted, card } = await notice("2.2.0-beta.17", { "@songsid/agend": "2.2.1", "@songsid/agend@beta": "2.2.0-beta.17" });
      expect(posted).toEqual([]);
      expect(card).toBeNull();
    });
  });

  // #1928 review: once the release points the install's own channel tag at the new stable, /update installs it.
  it.each([
    ["an alpha, after the release points @alpha at 2.2.0", "2.2.0-alpha.4", { "@songsid/agend": "2.2.0", "@songsid/agend@alpha": "2.2.0" }, "alpha"],
    ["a beta, if @beta is pointed at 2.2.0", "2.2.0-beta.17", { "@songsid/agend": "2.2.0", "@songsid/agend@beta": "2.2.0" }, "beta"],
  ] as const)("%s: the card is installable (M-3770 1.5: never the daily /update post)", async (_n, version, tags, channel) => {
    const { posted, card } = await notice(version, tags);
    expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
    expect(card).toMatchObject({ version: "2.2.0", channel, installable: true });
  });

  it("an alpha install is not left silent by a same-core stable: it still hears about the newer alpha (#1926)", async () => {
    const { posted, card } = await notice("2.2.0-alpha.3", { "@songsid/agend": "2.2.0", "@songsid/agend@alpha": "2.2.0-alpha.4" });
    expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
    expect(card).toMatchObject({ version: "2.2.0-alpha.4", channel: "alpha", installable: true });
  });

  it("a beta install still looks at @beta and @latest, never @alpha", async () => {
    const tags = { "@songsid/agend": "2.1.11", "@songsid/agend@beta": "2.1.12-beta.5", "@songsid/agend@alpha": "2.2.0-alpha.1" };
    const { posted, views, card } = await notice("2.1.12-beta.4", tags);
    expect(views.sort()).toEqual(["@songsid/agend", "@songsid/agend@beta"]);
    expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
    expect(card).toMatchObject({ version: "2.1.12-beta.5", channel: "beta", installable: true });
  });

  it("a stable install looks at @latest only", async () => {
    const { posted, views, card } = await notice("2.1.10", { "@songsid/agend": "2.1.11", "@songsid/agend@beta": "2.1.12-beta.1" });
    expect(views).toEqual(["@songsid/agend"]);
    expect(posted).toEqual([]);   // M-3770 1.5: an installable offer is General's card (once), never the daily post
    expect(card).toMatchObject({ version: "2.1.11", channel: "stable", installable: true });
  });
});

// M-3964: a fleet whose daily check ran before a newer beta came out answered bare /update with the older one. Bare
// /update checks again first (bounded), and a wait says who it waits for and that /update now goes ahead at once.
describe("M-3964: bare /update answers from a fresh check", () => {
  function fleet(version: string) {
    installed.version = version;
    const fm = new FleetManager(scratch());
    Object.assign(fm, { fleetAdminGate: () => "ok", runningAgendVersion: () => version, findGeneralInstance: () => null });
    const close = () => { try { (fm as any).updateCard?.close(); } catch { /* already closed */ } fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); };
    return { fm, close };
  }

  it("a slash /update after a newer beta came out offers the newer one, and launches nothing", async () => {
    const { fm, close } = fleet("2.4.0-beta.25");
    try {
      registry.tags = { "@songsid/agend": "2.3.4", "@songsid/agend@beta": "2.4.0-beta.31" };
      await (fm as any).checkForUpdates();                         // the daily check, the evening before
      expect((fm as any).updateOfferView()).toMatchObject({ version: "2.4.0-beta.31" });
      registry.tags = { "@songsid/agend": "2.3.4", "@songsid/agend@beta": "2.4.0-beta.34" };
      const respond = vi.fn().mockResolvedValue(undefined);
      await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", respond }, "discord-main");
      expect(String(respond.mock.calls[0]?.[0])).toContain("v2.4.0-beta.34");
      expect(String(respond.mock.calls[0]?.[0])).toContain("/update now updates immediately");
      expect(spawned).toEqual([]);
    } finally { close(); }
  });

  // The user's fleet: Update now on a card from yesterday's check named beta.31 while `agend update` installed beta.34,
  // and the card never settled. An unpinned run looks again first, so the card and the marker name what installs.
  it("Update now (web and slash /update now) looks again first: the run is labelled with the newest on the line", async () => {
    globalInstall();
    for (const press of ["web", "slash"] as const) {
      const { fm, close } = fleet("2.4.0-beta.25");
      try {
        registry.tags = { "@songsid/agend": "2.3.4", "@songsid/agend@beta": "2.4.0-beta.31" };
        await (fm as any).checkForUpdates();
        registry.tags = { "@songsid/agend": "2.3.4", "@songsid/agend@beta": "2.4.0-beta.34" };
        if (press === "web") expect(await (fm as any).startWebUpdate("Ada", () => true)).toEqual({ ok: true });
        else await (fm as any).handleUpdateSlash({ command: "update", channelId: "c1", userId: "admin", options: { now: true }, respond: vi.fn().mockResolvedValue(undefined) }, "discord-main");
        expect((fm as any).updateOfferView(), press).toMatchObject({ state: "updating", version: "2.4.0-beta.34" });
        if (press === "web") expect(readUpdateProgress((fm as any).dataDir)?.progress.version).toBe("2.4.0-beta.34");
      } finally { clearUpdateMarker((fm as any).dataDir); close(); }
    }
  });

  it("a check that does not finish in 10 s answers from the stored one", async () => {
    const { fm, close } = fleet("2.4.0-beta.25");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      Object.assign(fm, { checkUpdateNow: () => new Promise(() => {}), describeUpdateOffer: () => "stored words" });
      let words: string | undefined;
      void (fm as any).describeFreshUpdateOffer().then((w: string) => { words = w; });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(words).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(words).toBe("stored words");
    } finally { vi.useRealTimers(); close(); }
  });

  // M-3967: where the fleet can show the card itself, the typed /update posts it there (and says nothing more); a state
  // with no buttons answers in words.
  it("a typed /update shows the card where it was typed, or answers in words", async () => {
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const adapter = { id: "telegram-main", type: "telegram", sendText };
    const shown: unknown[] = [];
    let answer: string | null = null;
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]),
      fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false,
      dataDir: scratch(), describeFreshUpdateOffer: async () => "fresh words",
      // Prism #4769 (1): a replacement (the card here was deleted) posts the card.
      showUpdateCard: async (here: { replaceGone?: string }) => { shown.push(here); return here.replaceGone ? null : answer; },
    } as any);
    const msg = { text: "/update", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any;
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    expect(shown).toEqual([{ adapter, adapterId: "telegram-main", chatId: "chat", threadId: "1" }]);
    expect(sendText).not.toHaveBeenCalled();
    answer = "AgEnD v2.4.0 is already current.";
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    expect(sendText).toHaveBeenCalledWith("chat", "AgEnD v2.4.0 is already current.", { threadId: "1" });
    // M-4120: the current card is already here: no card; a reply to it says so.
    (answer as unknown) = { kept: "card7" };
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    // Prism #4769 (1): a strict reply, so a card deleted on the platform is learned.
    expect(sendText).toHaveBeenLastCalledWith("chat", expect.stringContaining("The update card is above"), { threadId: "1", replyTo: "card7", replyStrict: true });
    // The card was deleted: the reply is refused (nothing sent) and the card is posted again here, with no pointer.
    sendText.mockRejectedValueOnce(new ReplyTargetGoneError("card7", "message to be replied not found"));
    const sends = sendText.mock.calls.length;
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    expect(shown.slice(3)).toEqual([{ adapter, adapterId: "telegram-main", chatId: "chat", threadId: "1" }, { adapter, adapterId: "telegram-main", chatId: "chat", threadId: "1", replaceGone: "card7" }]);
    expect(sendText.mock.calls.length).toBe(sends + 1);
    // Prism #4769 r2: refused over the reply for another reason: words that claim no reply, no second card.
    sendText.mockRejectedValueOnce(new StrictReplyRefusedError("card7", "Cannot reply without permission to read message history"));
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    expect(sendText).toHaveBeenLastCalledWith("chat", "The current update card is already in this chat: use its buttons.", { threadId: "1" });
    expect(shown).toHaveLength(6);
    // Any other failure of the pointer is not a deleted card: no second card.
    sendText.mockRejectedValueOnce(new Error("network down"));
    await expect(commands.handleGeneralCommand(msg)).rejects.toThrow("network down");
    expect(shown).toHaveLength(7);
    // A member: the same refusal as before, no card.
    const member = { ...msg, userId: "someone" };
    expect(await commands.handleGeneralCommand(member)).toBe(true);
    expect(shown).toHaveLength(7);
    expect(spawned).toEqual([]);
  });

  it("a Telegram /update answers with the fresh words", async () => {
    const sendText = vi.fn().mockResolvedValue({ messageId: "p1", chatId: "chat", threadId: "1" });
    const adapter = { id: "telegram-main", type: "telegram", sendText };
    const commands = new TopicCommands({
      adapter, adapters: new Map([["telegram-main", adapter]]),
      fleetConfig: { channel: { access: { allowed_users: ["admin"] } } },
      hasFleetAdmins: () => true, isFleetAdmin: (u: string) => u === "admin", isFleetStopping: () => false,
      dataDir: scratch(), describeUpdateOffer: () => "stale words", describeFreshUpdateOffer: async () => "fresh words",
    } as any);
    const msg = { text: "/update", chatId: "chat", threadId: "1", messageId: "m", userId: "admin", adapterId: "telegram-main", username: "op", timestamp: new Date() } as any;
    expect(await commands.handleGeneralCommand(msg)).toBe(true);
    expect(sendText).toHaveBeenCalledWith("chat", "fresh words", { threadId: "1" });
    expect(spawned).toEqual([]);
  });
});
