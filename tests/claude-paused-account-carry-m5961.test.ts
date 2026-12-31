/**
 * M-5961: an account changed while a Claude agent was paused or stopped. A switch on a running agent carries its conversation;
 * here nobody did, so the next start found none under the new account and began again. Every start now takes it along first.
 *
 * Real FleetManager, real files, real launch command, in a scratch AGEND_HOME and HOME. The "CLI" is an inert Node child that
 * only records its arguments and account folder. The conversations are invented.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import yaml from "js-yaml";
import * as scratch from "./helpers/fleet-scratch-dir.js";
import { FleetManager } from "../src/fleet-manager.js";
import { Daemon } from "../src/daemon.js";
import { IpcServer } from "../src/channel/ipc-bridge.js";
import { applyInstanceConfigPatch } from "../src/outbound-handlers.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { planClaudeStart, readClaudeLastAccount, writeClaudeLastAccount } from "../src/claude-last-account.js";
import { startsFresh } from "../src/crash-state.js";
import * as carryModule from "../src/backend/claude-carry.js";
import * as availability from "../src/backend-availability.js";
import { clearPausedMarker, writePausedMarker } from "../src/pause-marker.js";

const realStart = Daemon.prototype.start;
const rigs: Array<{ dir: string; fm: any }> = [];
afterEach(async () => {
  try { for (const { dir, fm } of rigs.splice(0)) { fm.memoryPressure?.stop(); fm.spawnGate.shutdown(); fm.stormWindow.shutdown(); await scratch.removeFleetDir(dir, fm); } }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); }
});
const SID = "11111111-2222-4333-8444-555555555555", OTHER = "99999999-2222-4333-8444-555555555555";
const said = (text: string, at: string) => JSON.stringify({ type: "user", uuid: SID, sessionId: SID, timestamp: at, isSidechain: false, message: { role: "user", content: text } }) + "\n";
const FIRST = said("an invented first message", "2026-12-30T10:00:00.000Z"), LATER = said("an invented later message", "2026-12-30T12:00:00.000Z");

async function rig(profile: string | null = "before") {
  const dir = mkdtempSync(join(tmpdir(), "agend-5961-"));
  vi.stubEnv("HOME", dir); vi.stubEnv("AGEND_HOME", dir); vi.stubEnv("CLAUDE_CONFIG_DIR", ""); vi.stubEnv("ANTHROPIC_API_KEY", ""); vi.stubEnv("ANTHROPIC_BASE_URL", "");
  const work = join(dir, "workspace"); mkdirSync(work);
  for (const p of ["before", "after", "third"]) { const home = credentialProfileHome(dir, "claude-code", p); mkdirSync(home, { recursive: true }); writeFileSync(join(home, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "inert" } })); }
  const capture = join(dir, "launches.jsonl"), helper = join(dir, "owned-cli-env-probe");
  writeFileSync(helper, `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.WAKE_CAPTURE, JSON.stringify({home:process.env.CLAUDE_CONFIG_DIR??null,args:process.argv.slice(2)})+'\\n');\n`, { mode: 0o755 });
  vi.spyOn(availability, "resolveBackendBinary").mockResolvedValue(helper);
  const path = join(dir, "fleet.yaml"), config = (p: string | null) => yaml.dump({ defaults: { backend: "claude-code", model: "sonnet" }, instances: { worker: { working_directory: work, ...(p ? { backend_options: { "claude-code": { credential_profile: p } } } : {}) } } });
  const launch = (daemon: any) => {
    daemon.backend.binaryPath = helper;
    const mark = join(daemon.instanceDir, "crash-state.json");   // Daemon.start reads this one-shot mark; it is replaced here
    if (existsSync(mark)) { if (startsFresh(JSON.parse(readFileSync(mark, "utf8")))) daemon.skipResume = true; rmSync(mark); }
    execFileSync("/bin/sh", ["-c", daemon.backend.buildCommand(daemon.buildBackendConfig())], { env: { HOME: dir, AGEND_HOME: dir, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, WAKE_CAPTURE: capture }, timeout: 5000 });
    clearPausedMarker(daemon.instanceDir);
  };
  vi.spyOn(Daemon.prototype, "start").mockImplementation(async function (this: Daemon) { launch(this); });
  vi.spyOn(Daemon.prototype, "stop").mockResolvedValue(undefined);
  // A wake with the daemon still there is real, up to the CLI: it launches inside the same process, not through FleetManager's start.
  vi.spyOn(Daemon.prototype as any, "trySpawn").mockImplementation(async function (this: any) { this.skipResume = false; launch(this); return true; });
  vi.spyOn(Daemon.prototype as any, "resetTranscriptBeforeAdmission").mockResolvedValue(true); vi.spyOn(Daemon.prototype as any, "resumeRuntimeMonitors").mockImplementation(() => {});
  vi.spyOn(Daemon.prototype, "pause").mockImplementation(async function (this: any) { this.pauseWakeState = "paused"; this.autoPauseController.markPaused(1234); writePausedMarker(this.instanceDir, 1234, "operator"); });
  /** A new AgEnD process on what is on the disk. */
  const boot = (p: string | null) => {
    writeFileSync(path, config(p));
    const fm = new FleetManager(dir) as any; rigs.push({ dir, fm }); fm.loadConfig(path); fm.startupComplete = true;
    vi.spyOn(fm, "startHostMonitoringRuntime").mockImplementation(() => {}); fm.startCliEnvProbeWorker = () => ({ promise: Promise.resolve(null), stopped: Promise.resolve(), terminate() {} });
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined); fm.notice = vi.spyOn(fm, "notifyInstanceTopic").mockImplementation(() => {}); return fm;
  };
  const instance = join(dir, "instances", "worker"); mkdirSync(instance, { recursive: true });
  const file = (p: string | null, sid = SID) => join(p ? credentialProfileHome(dir, "claude-code", p) : join(dir, ".claude"), "projects", claudeProjectKey(work), `${sid}.jsonl`);
  const put = (p: string | null, text: string, sid = SID) => { mkdirSync(dirname(file(p, sid)), { recursive: true }); writeFileSync(file(p, sid), text); };
  const read = (p: string | null, sid = SID) => existsSync(file(p, sid)) ? readFileSync(file(p, sid), "utf8") : null;
  const launches = () => existsSync(capture) ? readFileSync(capture, "utf8").trim().split("\n").map((x) => JSON.parse(x)) : [];
  const start = (fm: any) => fm.startInstance("worker", fm.fleetConfig.instances.worker, false);
  /** A Settings save as the page does it: the file, then the apply. */
  const save = async (fm: any, p: string | null) => {
    writeFileSync(path, config(p)); fm.loadConfig(path); const { job } = fm.startSettingsApply(`key-${Math.random().toString(36).slice(2, 10)}`);
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id).status).toBe("done"));
  };
  writeFileSync(join(instance, "session-id"), SID); put(profile, FIRST);
  return { dir, work, instance, boot, put, read, file, launches, start, save };
}
/** The last start resumed the conversation, on this account. */
const resumed = (r: Awaited<ReturnType<typeof rig>>, profile: string | null) => {
  const l = r.launches().at(-1)!; expect(l.home ?? null).toBe(profile ? credentialProfileHome(r.dir, "claude-code", profile) : null);
  // `--continue` takes the newest of the folder: it must be exactly this conversation.
  const folder = dirname(r.file(profile)), newest = () => readdirSync(folder).filter((f) => f.endsWith(".jsonl")).sort((a, b) => statSync(join(folder, b)).mtimeMs - statSync(join(folder, a)).mtimeMs)[0];
  expect(l.args.includes("--continue") ? newest() : `${l.args[l.args.indexOf("--resume") + 1]}.jsonl`, l.args.join(" ")).toBe(`${SID}.jsonl`);
};
const began = (r: Awaited<ReturnType<typeof rig>>) => { const a = r.launches().at(-1)!.args; expect(a.includes("--continue") || a.includes("--resume"), a.join(" ")).toBe(false); };

describe("the account is changed while the agent is not running", () => {
  it("paused, after an AgEnD restart: a Settings save starts nothing, and the next wake resumes the conversation", async () => {
    const r = await rig(); await r.start(r.boot("before")); const n = r.launches().length;
    writePausedMarker(r.instance, 1234, "operator"); const fm = r.boot("before"); await r.save(fm, "after"); expect(r.launches()).toHaveLength(n); expect(r.read("after")).toBeNull();
    await fm.explicitWake("worker", 30_000, false, "message"); resumed(r, "after"); expect(r.read("after")).toBe(FIRST); expect(r.read("before")).toBe(FIRST);   // copied, never moved
    expect(fm.notice).not.toHaveBeenCalled(); expect(readClaudeLastAccount(r.instance)).toMatchObject({ profile: "after" });
  });
  it("paused, with its daemon still there: update_instance_config says what becomes of the conversation, and the wake resumes it", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); await fm.lifecycle.pause("worker"); let answer: any;
    applyInstanceConfigPatch(fm, "worker", { backend_options: { "claude-code": { credential_profile: "after" } } } as never, (v: unknown) => { answer = v; });
    expect(answer).toMatchObject({ success: true, restarted: false }); expect(answer.conversation_note).toContain("still under the previous account");
    await fm.explicitWake("worker", 30_000, false, "message"); resumed(r, "after"); expect(r.read("after")).toBe(FIRST);
  });
  it("stopped: a Settings save starts nothing, and the next start resumes the conversation", async () => {
    const r = await rig(); await r.start(r.boot("before")); const n = r.launches().length, fm = r.boot("before"); await r.save(fm, "after"); expect(r.launches()).toHaveLength(n);
    await r.start(fm); resumed(r, "after"); expect(r.read("after")).toBe(FIRST);
  });
  it("the file edited while AgEnD was off, to and from the shared login", async () => {
    const r = await rig(null); await r.start(r.boot(null)); await r.start(r.boot("after")); resumed(r, "after"); expect(r.read("after")).toBe(FIRST);
    r.put("after", FIRST + LATER); await r.start(r.boot(null)); resumed(r, null); expect(r.read(null)).toBe(FIRST + LATER);   // back again: the longer one wins
  });
  it("a ClassicBot room's start asks the same", async () => {
    const r = await rig(); await r.start(r.boot("before")); const fm = r.boot("after"); await fm.startInstance("worker", fm.fleetConfig.instances.worker, false, "classic"); resumed(r, "after");
  });
});

describe("an agent last started before AgEnD kept this record", () => {
  it("its conversation under exactly one other account is taken along", async () => { const r = await rig("third"); await r.start(r.boot("after")); resumed(r, "after"); expect(r.read("after")).toBe(FIRST); });
  it("under two others, as an earlier switch leaves it: the copy with the latest turn, wherever it is", async () => {
    for (const [older, newer] of [["third", "before"], ["before", "third"], [null, "third"]] as const) { const r = await rig(older); r.put(newer, FIRST + LATER); await r.start(r.boot("after")); resumed(r, "after"); expect(r.read("after")).toBe(FIRST + LATER); expect(r.read(older)).toBe(FIRST); }
  });
  it("under two others and which is later can't be told: not guessed, both kept, and the chat says so", async () => { const r = await rig("third"); r.put("before", "{broken\n"); const fm = r.boot("after"); await r.start(fm); began(r); expect(r.read("after")).toBeNull(); expect(r.read("third")).toBe(FIRST); expect(r.read("before")).toBe("{broken\n");
    expect(fm.notice).toHaveBeenCalledTimes(1); expect(readClaudeLastAccount(r.instance)?.leftBehind?.profiles.slice().sort()).toEqual(["before", "third"]); });
  it("its present account has it, with older copies elsewhere: an ordinary start, nothing is touched, even where the turns can't be read", async () => {
    for (const mine of [FIRST + LATER, "{broken\\n"]) { const r = await rig("third"); utimesSync(r.file("third"), 1e9, 1e9); r.put("after", mine); const fm = r.boot("after"), at = statSync(r.file("after")).mtimeMs; await r.start(fm); expect(r.read("after")).toBe(mine); expect(statSync(r.file("after")).mtimeMs).toBe(at); expect(existsSync(join(r.instance, "crash-state.json"))).toBe(false); expect(fm.notice).not.toHaveBeenCalled(); }
  });
  it("back on an account that still has the older copy: the later one is fetched, not the older one resumed", async () => {
    const r = await rig("after"); r.put("before", FIRST + LATER); await r.start(r.boot("after")); resumed(r, "after"); expect(r.read("after")).toBe(FIRST + LATER);
  });
  it("already under the new one: left as it is", async () => { const r = await rig("third"); r.put("after", LATER); await r.start(r.boot("after")); resumed(r, "after"); expect(r.read("after")).toBe(LATER); });
});

describe("what it leaves alone", () => {
  it("the same account: nothing is copied", async () => { const r = await rig(), fm = r.boot("before"), carry = vi.spyOn(fm, "switchConversation"); await r.start(fm); await r.start(r.boot("before")); expect(carry).not.toHaveBeenCalled(); resumed(r, "before"); });
  it("a switch already carried by a restart is not carried twice", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); const carry = vi.spyOn(fm, "switchConversation"); await r.save(fm, "after"); expect(carry).toHaveBeenCalledTimes(1);
    await fm.startInstance("worker", fm.fleetConfig.instances.worker, false); expect(carry).toHaveBeenCalledTimes(1); expect(r.read("after")).toBe(FIRST);
  });
  it("a person asked for a fresh start: it starts fresh", async () => { const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true })); await r.start(r.boot("after")); expect(r.read("after")).toBeNull(); });
  it("after a crash loop AgEnD still tries to resume, so the conversation goes along; one that died on resume does not", async () => {
    const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "crash_loop", crashesInWindow: 3, lastCrashAt: 1 })); await r.start(r.boot("after")); resumed(r, "after");
    const q = await rig(); await q.start(q.boot("before")); writeFileSync(join(q.instance, "crash-state.json"), JSON.stringify({ resumeFailed: true })); await q.start(q.boot("after")); began(q); expect(q.read("after")).toBeNull();
  });
  it("another folder, no conversation, or a link in its place", async () => {
    const r = await rig(), ask = () => planClaudeStart({ dataDir: r.dir, instanceDir: r.instance, to: "after", workingDirectory: r.work }), carry = { kind: "carry", from: "before", sessionId: SID }, asIs = { kind: "as-is" };
    writeClaudeLastAccount(r.instance, { profile: "before", workingDirectory: r.work }); expect(await ask()).toEqual(carry);
    writeClaudeLastAccount(r.instance, { profile: "before", workingDirectory: join(r.dir, "elsewhere") }); expect(await ask()).toEqual(asIs);
    writeClaudeLastAccount(r.instance, { profile: "before", workingDirectory: r.work }); writeFileSync(join(r.instance, "session-id"), "../../etc/passwd"); expect(await ask()).toEqual(asIs);
    writeFileSync(join(r.instance, "session-id"), OTHER); expect(await ask()).toMatchObject({ kind: "anew", left: { profiles: [], said: true } }); writeFileSync(join(r.instance, "session-id"), SID);   // gone from there
    writeFileSync(join(r.instance, "claude-last-account.json"), "{broken"); expect(await ask()).toEqual(carry);   // as without a record
    rmSync(r.file("before")); mkdirSync(r.file("before")); expect(await ask()).toEqual(asIs);
  });
});

describe("when it can't be taken along", () => {
  it("a new conversation begins, the chat says so without naming an account, and the earlier one stays where it is and on record", async () => {
    const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(credentialProfileHome(r.dir, "claude-code", "after"), "projects"), "not a folder");
    const fm = r.boot("after"); await r.start(fm); began(r); expect(r.read("before")).toBe(FIRST);
    expect(fm.notice).toHaveBeenCalledTimes(1); const text = String(fm.notice.mock.calls[0][1]); expect(text).toContain("still saved"); expect(text).not.toMatch(/before|after/);
    expect(readClaudeLastAccount(r.instance)).toMatchObject({ profile: "after", leftBehind: { sessionId: SID, profiles: ["before"], said: true } });
    const later = r.boot("after"); await r.start(later); expect(later.notice).not.toHaveBeenCalled(); expect(readClaudeLastAccount(r.instance)?.leftBehind?.sessionId).toBe(SID);   // said once, still on record
  });
  it("there and back while paused, and the copy fails: the older version is not passed off as the conversation", async () => {
    const r = await rig(); await r.start(r.boot("before")); await r.start(r.boot("after")); r.put("after", FIRST + LATER);   // it went on under "after"; "before" has the older copy
    const fm = r.boot("before"); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValue({ carried: false, reason: "not enough free space" }); await r.start(fm);
    began(r); expect(fm.notice).toHaveBeenCalledTimes(1); expect(r.read("after")).toBe(FIRST + LATER); expect(r.read("before")).toBe(FIRST);
    expect(readClaudeLastAccount(r.instance)).toMatchObject({ profile: "before", leftBehind: { sessionId: SID, profiles: ["after"], said: true } });
  });
  it("the start after a failed copy ends early: the next one still says it, once", async () => {
    const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(credentialProfileHome(r.dir, "claude-code", "after"), "projects"), "not a folder");
    const first = r.boot("after"); vi.mocked(Daemon.prototype.start).mockImplementationOnce(async () => { throw Error("signed out"); }); await expect(r.start(first)).rejects.toThrow("signed out"); expect(first.notice).not.toHaveBeenCalled();
    const second = r.boot("after"); await r.start(second); began(r); expect(second.notice).toHaveBeenCalledTimes(1); const third = r.boot("after"); await r.start(third); expect(third.notice).not.toHaveBeenCalled();
  });
  /** The real Daemon.start: it reads the mark and uses it up, then fails at its next step, before any CLI. */
  const failsAfterMark = () => {
    vi.spyOn(IpcServer.prototype, "listen").mockRejectedValueOnce(Error("CLI did not start")); vi.spyOn(Daemon.prototype, "abortStartup").mockResolvedValue(undefined);
    vi.mocked(Daemon.prototype.start).mockImplementationOnce(async function (this: Daemon) {
      const mark = join((this as any).instanceDir, "crash-state.json"); expect(existsSync(mark)).toBe(true);
      try { await realStart.call(this); } finally { expect(existsSync(mark)).toBe(false); expect((this as any).skipResume).toBe(true); }
    });
  };
  it("the start fails after it used up the mark, with an older copy in place: the next one still begins anew, and says it once", async () => {
    const r = await rig(); await r.start(r.boot("before")); await r.start(r.boot("after")); r.put("after", FIRST + LATER);
    const copy = vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValue({ carried: false, reason: "not enough free space" });
    for (let i = 0; i < 2; i++) { const fm = r.boot("before"); failsAfterMark(); await expect(r.start(fm)).rejects.toThrow("CLI did not start"); expect(fm.notice).not.toHaveBeenCalled(); }
    const fm = r.boot("before"); await r.start(fm); began(r); expect(fm.notice).toHaveBeenCalledTimes(1); expect(copy).toHaveBeenCalledTimes(1); expect(r.read("before")).toBe(FIRST);
    const again = r.boot("before"); await r.start(again); began(r); expect(again.notice).not.toHaveBeenCalled();   // no new conversation has an id yet: still not the older one
    writeFileSync(join(r.instance, "session-id"), OTHER); r.put("before", said("the new one", "2026-12-31T09:00:00.000Z"), OTHER); await r.start(r.boot("before")); expect(readClaudeLastAccount(r.instance)?.leftBehind?.over).toBe(true);
    writeFileSync(join(r.instance, "session-id"), SID);   // opened again by a person later: theirs to choose
    expect(await planClaudeStart({ dataDir: r.dir, instanceDir: r.instance, to: "before", workingDirectory: r.work })).toEqual({ kind: "as-is" });
  });
  it("paused and woken inside the same process before anybody wrote to the new conversation: still not the older copy", async () => {
    for (const id of [SID, OTHER, null]) {   // the id on disk: still the old one, one the new CLI announced without a conversation, or none
      const r = await rig(); await r.start(r.boot("before")); r.put("after", FIRST); r.put("before", FIRST + LATER);
      vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" }); const fm = r.boot("after"); await r.start(fm); began(r); expect(fm.notice).toHaveBeenCalledTimes(1);
      if (id) writeFileSync(join(r.instance, "session-id"), id); else rmSync(join(r.instance, "session-id"));
      const daemon = fm.daemons.get("worker"), n = r.launches().length; await fm.lifecycle.pause("worker"); await fm.explicitWake("worker", 30_000, false, "message");
      expect(fm.daemons.get("worker")).toBe(daemon); expect(r.launches()).toHaveLength(n + 1); began(r); expect(fm.notice).toHaveBeenCalledTimes(1);
      // Written to now: from here on it is the agent's conversation, on a wake and on a start.
      writeFileSync(join(r.instance, "session-id"), OTHER); r.put("after", said("the new one", "2026-12-31T09:00:00.000Z"), OTHER); await fm.lifecycle.pause("worker"); await fm.explicitWake("worker", 30_000, false, "message");
      const a = r.launches().at(-1)!.args; expect(a.includes("--continue") || a[a.indexOf("--resume") + 1] === OTHER, a.join(" ")).toBe(true);
    }
  });
  it("AgEnD ended in the middle of the new conversation's first turn, before it kept the id: the new conversation goes on, here and on a third account", async () => {
    for (const to of ["after", "third"]) {
      const r = await rig(); await r.start(r.boot("before")); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" }); await r.start(r.boot("after")); began(r);
      const NEW = said("the new one", "2026-12-31T09:00:00.000Z"); r.put("after", NEW, OTHER); utimesSync(r.file("after", OTHER), Date.now() / 1000 + 5, Date.now() / 1000 + 5); writeFileSync(join(r.instance, "statusline.json"), JSON.stringify({ session_id: OTHER }));
      const fm = r.boot(to); await r.start(fm); const a = r.launches().at(-1)!.args; expect(a.includes("--continue") || a[a.indexOf("--resume") + 1] === OTHER, a.join(" ")).toBe(true); expect(r.read(to, OTHER)).toBe(NEW); expect(fm.notice).not.toHaveBeenCalled();
    }
  });
  it("an agent without a record, switched and asked to start fresh: a wake before the first message takes up no old conversation", async () => {
    const r = await rig("third"); r.put("after", said("an old one", "2026-12-01T00:00:00.000Z"), OTHER); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "pty_error_restart" }));
    const fm = r.boot("after"); await r.start(fm); began(r); await fm.lifecycle.pause("worker"); await fm.explicitWake("worker", 30_000, false, "message"); began(r); expect(fm.notice).not.toHaveBeenCalled();
  });
  it("a person opens the old conversation again in the CLI after that: it is theirs, and later starts go on with it", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.put("after", FIRST); r.put("before", FIRST + LATER); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" }); await r.start(r.boot("after")); began(r);
    r.put("after", FIRST + said("written after it was opened again", "2026-12-31T10:00:00.000Z")); utimesSync(r.file("after"), Date.now() / 1000 + 60, Date.now() / 1000 + 60); await r.start(r.boot("after")); resumed(r, "after");
  });
  it("a new CLI left an id but nobody wrote to it, then back home: the conversation that stayed there goes on", async () => {
    const r = await rig(); await r.start(r.boot("before")); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" }); await r.start(r.boot("after")); began(r);
    writeFileSync(join(r.instance, "session-id"), OTHER); await r.start(r.boot("before")); resumed(r, "before"); expect(readFileSync(join(r.instance, "session-id"), "utf8")).toBe(SID);
  });
  it("switched back to the account it stayed under: it goes on there, whether or not that start had begun", async () => {
    for (const early of [true, false]) {
      const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(credentialProfileHome(r.dir, "claude-code", "after"), "projects"), "not a folder"); const fm = r.boot("after");
      if (early) { vi.mocked(Daemon.prototype.start).mockImplementationOnce(async () => { throw Error("signed out"); }); await expect(r.start(fm)).rejects.toThrow(); } else await r.start(fm);
      const back = r.boot("before"); await r.start(back); resumed(r, "before"); expect(back.notice).not.toHaveBeenCalled(); expect(readClaudeLastAccount(r.instance)?.leftBehind).toBeUndefined();
    }
  });
  it("on to a third account after a failed copy: taken from where it stayed, not the older copy in between", async () => {
   for (const usedUp of [true, false]) {   // the start in between failed after the mark was used up, or before
    const r = await rig(); await r.start(r.boot("before")); await r.start(r.boot("after")); r.put("after", FIRST + LATER);
    vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" });
    if (usedUp) failsAfterMark(); else vi.mocked(Daemon.prototype.start).mockImplementationOnce(async () => { throw Error("CLI did not start"); });
    await expect(r.start(r.boot("before"))).rejects.toThrow("CLI did not start"); expect(existsSync(join(r.instance, "crash-state.json"))).toBe(!usedUp);
    const fm = r.boot("third"); await r.start(fm); resumed(r, "third"); expect(r.read("third")).toBe(FIRST + LATER); expect(fm.notice).not.toHaveBeenCalled(); expect(readClaudeLastAccount(r.instance)?.leftBehind).toBeUndefined();   // it is here now: nothing to say
   }
  });
  it("a fresh start a person asks for after that is kept, on any account", async () => {
    for (const to of ["after", "before", "third"]) {
      const r = await rig(); await r.start(r.boot("before")); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" });
      vi.mocked(Daemon.prototype.start).mockImplementationOnce(async () => { throw Error("signed out"); }); await expect(r.start(r.boot("after"))).rejects.toThrow();
      writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "pty_error_restart" })); await r.start(r.boot(to)); began(r);
    }
  });
  it("another conversation of the same folder is newer: the start still goes on with exactly its own", async () => {
    const newer = async (r: Awaited<ReturnType<typeof rig>>, p: string) => { r.put(p, said("somebody else's", "2026-12-30T23:00:00.000Z"), OTHER); utimesSync(r.file(p, OTHER), 4e9, 4e9); };
    const a = await rig(); await a.start(a.boot("before")); a.put("after", LATER); await newer(a, "after"); await a.start(a.boot("after")); resumed(a, "after"); expect(a.read("after")).toBe(LATER);   // its own version there is the newer one
    const b = await rig(); await b.start(b.boot("before")); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" }); await b.start(b.boot("after")); began(b);
    await newer(b, "before"); await b.start(b.boot("before")); resumed(b, "before");   // home again before a new one began
  });
  it("a fresh start asked for together with a switch: no other old conversation is taken up on the start after it", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.put("after", said("an old one", "2026-12-01T00:00:00.000Z"), OTHER); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "pty_error_restart" }));
    await r.start(r.boot("after")); began(r); const fm = r.boot("after"); await r.start(fm); began(r); expect(fm.notice).not.toHaveBeenCalled(); await r.start(r.boot("before")); resumed(r, "before");
  });
  it("gone from where it was, with an old copy here: not taken for the latest, and said", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.put("after", LATER); rmSync(r.file("before")); const fm = r.boot("after"); await r.start(fm); began(r); expect(fm.notice).toHaveBeenCalledTimes(1); expect(r.read("after")).toBe(LATER);
    // On to a third account before anybody wrote: what was not good enough there is not taken along from there either. Nor back.
    const third = r.boot("third"); await r.start(third); began(r); expect(r.read("third")).toBeNull(); expect(third.notice).not.toHaveBeenCalled(); await r.start(r.boot("after")); began(r);
  });
  it("several copies and which is latest can't be told, then one of them goes: the other is still not taken for it", async () => {
    const r = await rig("third"); r.put("before", "{broken\n"); await r.start(r.boot("after")); began(r); rmSync(r.file("before")); const fm = r.boot(null); await r.start(fm); began(r); expect(r.read(null)).toBeNull(); expect(fm.notice).not.toHaveBeenCalled();
  });
  it("an older copy dated ahead of the clock: file dates don't make it the new conversation, on a wake or a start", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.put("before", FIRST + LATER); r.put("after", FIRST); utimesSync(r.file("after"), 4e9, 4e9);
    vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" }); const fm = r.boot("after"); await r.start(fm); began(r);
    await fm.lifecycle.pause("worker"); await fm.explicitWake("worker", 30_000, false, "message"); began(r); utimesSync(r.file("after"), 5e9, 5e9); await r.start(r.boot("after")); began(r); expect(r.read("after")).toBe(FIRST);
    // Nor once a new one has begun: Claude's own "newest of the folder" would still be the older copy.
    writeFileSync(join(r.instance, "session-id"), OTHER); r.put("after", JSON.stringify({ type: "cost-state", sessionId: OTHER, totalDuration: 1 }) + "\n", OTHER); await r.start(r.boot("after")); began(r);   // only bookkeeping: none has begun
    r.put("after", said("the new one", "2026-12-31T09:00:00.000Z"), OTHER);
    for (let i = 0; i < 2; i++) { const next = r.boot("after"); await r.start(next); await next.lifecycle.pause("worker"); await next.explicitWake("worker", 30_000, false, "message"); for (const l of r.launches().slice(-2)) expect(l.args[l.args.indexOf("--resume") + 1], l.args.join(" ")).toBe(OTHER); }
  });
  it("a launch that names the conversation itself (a CLI repair) asks the same: not the older copy before a new one has begun, the new one after", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.put("before", FIRST + LATER); r.put("after", FIRST); vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" });
    const fm = r.boot("after"); await r.start(fm); began(r); const daemon = fm.daemons.get("worker"), repair = async (id: string) => { daemon.cliRepairSessionId = id; await fm.lifecycle.pause("worker"); await fm.explicitWake("worker", 30_000, false, "message"); daemon.cliRepairSessionId = null; };
    await repair(SID); began(r); writeFileSync(join(r.instance, "session-id"), OTHER); r.put("after", said("the new one", "2026-12-31T09:00:00.000Z"), OTHER);
    for (const id of [OTHER, SID]) { await repair(id); const a = r.launches().at(-1)!.args; expect(a[a.indexOf("--resume") + 1], a.join(" ")).toBe(OTHER); }
  });
  it("a damaged entry about an earlier conversation is ignored, and the start goes on", async () => {
    const r = await rig(); await r.start(r.boot("before"));
    for (const leftBehind of [{ sessionId: SID }, { sessionId: SID, profiles: "x", at: "" }, { sessionId: SID, profiles: ["../x"], at: "" }, { sessionId: "../x", profiles: [null], at: "" }, null, 7]) {
      writeFileSync(join(r.instance, "claude-last-account.json"), JSON.stringify({ profile: "before", workingDirectory: r.work, leftBehind })); const fm = r.boot("before"); await r.start(fm); resumed(r, "before"); expect(fm.notice).not.toHaveBeenCalled();
    }
  });
  it("a switch on a running agent whose copy fails says it too", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); writeFileSync(join(credentialProfileHome(r.dir, "claude-code", "after"), "projects"), "not a folder"); await r.save(fm, "after"); began(r); expect(fm.notice).toHaveBeenCalledTimes(1);
  });
  it("an account name in the record that no account can have is not used as a path", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-5961r-")); try { for (const profile of ["../../x", "default", "", 7]) { writeFileSync(join(dir, "claude-last-account.json"), JSON.stringify({ profile, workingDirectory: "/w" })); expect(readClaudeLastAccount(dir)).toBeNull(); } } finally { rmSync(dir, { recursive: true }); }
  });
  it("the new account has a newer version of the same conversation: that one goes on, nothing is overwritten", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.put("after", LATER); const fm = r.boot("after"); await r.start(fm); resumed(r, "after"); expect(r.read("after")).toBe(LATER); expect(fm.notice).not.toHaveBeenCalled();
  });
  it("a stop during the copy: that start ends, and the next one resumes", async () => {
    const r = await rig(); await r.start(r.boot("before")); const n = r.launches().length, fm = r.boot("after"), real = fm.switchConversation.bind(fm);
    vi.spyOn(fm, "switchConversation").mockImplementation(async (...a: any[]) => { const out = await real(...a); fm.lifecycle.invalidate("worker"); return out; });
    await expect(r.start(fm)).rejects.toThrow(); expect(r.launches()).toHaveLength(n); await r.start(r.boot("after")); resumed(r, "after"); expect(r.read("after")).toBe(FIRST);
  });
  it("no half-copied file is left in the new account", async () => { const r = await rig(); await r.start(r.boot("before")); await r.start(r.boot("after")); expect(readdirSync(dirname(r.file("after"))).filter((x) => x.includes(SID))).toEqual([`${SID}.jsonl`]); });
});
