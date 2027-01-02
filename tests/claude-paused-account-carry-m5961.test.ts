/**
 * M-5961: a Claude agent goes on with its own conversation, whatever becomes of its account and whenever that happens: paused,
 * stopped, running, or while AgEnD is off. The rules themselves are in claude-conversation-m5961.test.ts; here they run through
 * the real FleetManager, the real daemon's launch and real files, in a scratch AGEND_HOME and HOME. The "CLI" is an inert Node
 * child that records its arguments; what Claude writes is written here, as Claude 2.1.358 does it. Invented conversations only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import yaml from "js-yaml";
import * as scratch from "./helpers/fleet-scratch-dir.js";
import { FleetManager } from "../src/fleet-manager.js";
import { Daemon, endsWithClaudeRefusal } from "../src/daemon.js";
import { applyInstanceConfigPatch } from "../src/outbound-handlers.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { freshStartAsked, readConversationRecord, refusedByClaude, writeConversationRecord } from "../src/claude-conversation.js";
import { classify, preserveOnRestore } from "../src/update-snapshot-scope.js";
import { HANDOVER_END } from "../src/session-openings.js";
import { peekInFlightTurnMarker } from "../src/turn-resume.js";
import * as carryModule from "../src/backend/claude-carry.js";
import * as availability from "../src/backend-availability.js";
import { clearPausedMarker, writePausedMarker } from "../src/pause-marker.js";

vi.setConfig({ testTimeout: 40_000 });   // every launch starts a real program, up to twenty in one test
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
  writeFileSync(helper, `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.WAKE_CAPTURE, JSON.stringify({home:process.env.CLAUDE_CONFIG_DIR??null,launch:process.env.AGEND_CLAUDE_LAUNCH_ID,args:process.argv.slice(2)})+'\\n');\n`, { mode: 0o755 });
  vi.spyOn(availability, "resolveBackendBinary").mockResolvedValue(helper);
  const path = join(dir, "fleet.yaml"), config = (p: string | null) => yaml.dump({ defaults: { backend: "claude-code", model: "sonnet" }, instances: { worker: { working_directory: work, ...(p ? { backend_options: { "claude-code": { credential_profile: p } } } : {}) } } });
  /** The real launch command of the real daemon, with what the real start does before it: the one-shot mark used up, the record followed. */
  const launch = async (daemon: any) => {
    daemon.backend.binaryPath = helper; const mark = join(daemon.instanceDir, "crash-state.json");
    if (freshStartAsked(daemon.instanceDir)) daemon.skipResume = true; rmSync(mark, { force: true });
    if (fail.start) { fail.start--; throw Error("the CLI did not start"); }
    daemon.backend.observationLaunchId = randomUUID();   // as writeConfig does before every launch
    const command = daemon.backend.buildCommand(await daemon.withClaudeConversation(daemon.buildBackendConfig()));
    execFileSync("/bin/sh", ["-c", command], { env: { HOME: dir, AGEND_HOME: dir, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, WAKE_CAPTURE: capture }, timeout: 5000 });
    daemon.skipResume = false; clearPausedMarker(daemon.instanceDir);
  };
  const fail = { start: 0 }, refuses: boolean[] = [];   // refuses: for each launch to come, whether Claude ends at once
  vi.spyOn(Daemon.prototype, "start").mockImplementation(async function (this: Daemon) { await launch(this); });
  vi.spyOn(Daemon.prototype, "stop").mockResolvedValue(undefined);
  // A wake with the daemon still there is real, up to the CLI: it launches inside the same process, not through FleetManager's start.
  vi.spyOn(Daemon.prototype as any, "trySpawnInsideGate").mockImplementation(async function (this: any) { await launch(this); return !refuses.shift(); });
  vi.spyOn(Daemon.prototype as any, "resetTranscriptBeforeAdmission").mockResolvedValue(true); vi.spyOn(Daemon.prototype as any, "resumeRuntimeMonitors").mockImplementation(() => {});
  vi.spyOn(Daemon.prototype, "pause").mockImplementation(async function (this: any) { this.pauseWakeState = "paused"; this.autoPauseController.markPaused(1234); writePausedMarker(this.instanceDir, 1234, "operator"); });
  /** A new AgEnD process on what is on the disk. */
  const boot = (p: string | null) => {
    writeFileSync(path, config(p));
    const fm = new FleetManager(dir) as any; rigs.push({ dir, fm }); fm.loadConfig(path); fm.startupComplete = true;
    vi.spyOn(fm, "startHostMonitoringRuntime").mockImplementation(() => {}); fm.startCliEnvProbeWorker = () => ({ promise: Promise.resolve(null), stopped: Promise.resolve(), terminate() {} });
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined); fm.notice = vi.spyOn(fm, "notifyInstanceTopic").mockImplementation(((_n: string, _t: string, _o: unknown, ack?: (ok: boolean) => void) => { ack?.(true); return true; }) as never); return fm;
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
  const accountOf = (home: string | null) => home ? home.split("/").at(-1)! : null;
  const last = () => { const l = launches().at(-1)!, i = l.args.findIndex((x: string) => x === "--resume" || x === "--session-id"); expect(l.args.filter((x: string) => ["--resume", "--session-id", "--continue"].includes(x)), l.args.join(" ")).toHaveLength(1); return { account: accountOf(l.home ?? null), resume: l.args[i] === "--resume", id: l.args[i + 1] as string, launch: l.launch as string }; };
  /** The running CLI: a message into its own file, and its status line, as Claude 2.1.358 writes them. `status`: null for none. */
  const says = (text: string, o: { id?: string; status?: boolean } = {}) => {
    const l = last(), id = o.id ?? l.id; put(l.account, (read(l.account, id) ?? "") + JSON.stringify({ type: "user", sessionId: id, isSidechain: false, timestamp: new Date(clock += 60_000).toISOString(), message: { role: "user", content: text } }) + "\n", id);
    if (o.status !== false) line(id); return read(l.account, id)!;
  };
  let clock = Date.parse("2026-12-31T00:00:00.000Z");
  const line = (id: string) => writeFileSync(join(instance, "statusline.json"), JSON.stringify({ _agendLaunchId: last().launch, session_id: id }));
  const wake = async (fm: any) => { await fm.lifecycle.pause("worker"); await fm.explicitWake("worker", 30_000, false, "message"); };
  return { refuses, dir, work, instance, boot, put, read, file, launches, start, save, last, says, line, wake, fail };
}
const failCopy = () => vi.spyOn(carryModule, "carryClaudeConversation").mockResolvedValueOnce({ carried: false, reason: "not enough free space" });
const heard = (fm: any) => fm.notice.mock.calls.map((c: any[]) => String(c[1]));
const LEFT = "couldn't be taken along", BACK = "The earlier conversation is back";

describe("the account is changed", () => {
  /** What a start gives its agent because the conversation didn't come along (S-1599): the text, and `accept` once the CLI took it. */
  const handovers = () => { const given = vi.spyOn(Daemon.prototype as any, "setSwitchHandover").mockImplementation(() => {}); return { count: () => given.mock.calls.length, last: () => given.mock.calls.at(-1)![0] as { text: string; accept(): void } }; };
  it("while running, a Settings save: only an agent that really left its conversation gets the handover, and none is due once it came along after all", async () => {
    const given = handovers(), r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("mine"); await r.save(fm, "after"); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(given.count()).toBe(0); expect(heard(fm)).toEqual([]);
    failCopy(); await r.save(fm, "third"); expect(r.last()).toMatchObject({ account: "third", resume: false }); expect(given.count()).toBe(1); expect(given.last().text).toContain('You now use the account "third" instead of the account "after".');
    // The CLI never took it. The next start brings the conversation along: "this is a new session" would be wrong, then and later.
    for (let i = 0; i < 2; i++) { await r.start(r.boot("third")); expect(r.last()).toMatchObject({ account: "third", resume: true, id: SID }); expect(given.count()).toBe(1); }
  });
  it("left behind, and the agent already works in the new conversation: the handover stays due until it is taken; a /clear before a switch owes none", async () => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); r.says("mine"); failCopy(); await r.start(r.boot("after")); expect(given.count()).toBe(1); r.says("in the new one"); const id = r.last().id;
    await r.start(r.boot("after")); expect(r.last()).toMatchObject({ resume: true, id }); expect(given.count()).toBe(2); given.last().accept(); await r.start(r.boot("after")); expect(given.count()).toBe(2);
    r.put("after", JSON.stringify({ type: "mode", sessionId: OTHER }) + "\n", OTHER); r.line(OTHER); await r.start(r.boot("third")); expect(r.last()).toMatchObject({ account: "third", resume: false }); expect(given.count()).toBe(2);
  });
  /** What Claude writes when AgEnD's handover is pasted into a new conversation, and its answer: nobody has said anything yet. */
  const opened = (r: Awaited<ReturnType<typeof rig>>, text = `\n\n<pasted_content id="45bc">\n[system:handover]\nYou now use the account "x".\n\n${HANDOVER_END}\n</pasted_content id="45bc">`) => {
    const l = r.last(), row = (type: string, content: unknown, s: number) => JSON.stringify({ type, sessionId: l.id, isSidechain: false, timestamp: `2026-12-31T00:30:0${s}.000Z`, message: { role: type, content } }) + "\n";
    r.put(l.account!, row("user", text, 1) + row("assistant", [{ type: "tool_use", id: "t", name: "Read", input: {} }], 2) + row("user", [{ type: "tool_result", tool_use_id: "t", content: "soul" }], 3) + row("assistant", [{ type: "text", text: "Ready." }], 4), l.id); r.line(l.id);
  };
  it("after a failed copy the new conversation holds only the handover: the earlier one is still the agent's, tried again under the new account and there on the way back", async () => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"); failCopy(); await r.start(r.boot("after")); expect(r.last().resume).toBe(false); expect(given.count()).toBe(1); given.last().accept(); opened(r);
    // It fails once more: another new conversation, which knows nothing, so it gets the handover too.
    failCopy(); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ account: "after", resume: false }); expect(given.count()).toBe(2); expect(given.last().text).toContain('You now use the account "after" instead of the account "before".'); given.last().accept(); opened(r);
    const fm = r.boot("after"); await r.start(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(mine); expect(given.count()).toBe(2); expect(heard(fm)).toEqual([expect.stringContaining(BACK)]);
  });
  it("M-5980: two changes in a row that couldn't take it along: the handover names the account it is really under, and its transcript, not the opening in between", async () => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); r.says("mine"); failCopy(); await r.start(r.boot("after")); given.last().accept(); opened(r);
    failCopy(); await r.start(r.boot("third")); expect(r.last()).toMatchObject({ account: "third", resume: false }); const text = given.last().text;
    expect(text).toContain('You now use the account "third" instead of the account "before".'); expect(text).toContain(r.file("before")); expect(text).not.toContain(dirname(r.file("after")));
  });
  it("M-5980: two starts at once decide one after the other: one copy, and one conversation goes on", async () => {
    const r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"), real = carryModule.carryClaudeConversation; let now = 0, most = 0;
    const copies = vi.spyOn(carryModule, "carryClaudeConversation").mockImplementation(async (q) => { most = Math.max(most, ++now); await new Promise((d) => setTimeout(d, 50)); try { return await real(q); } finally { now--; } });
    const fm = r.boot("after"), before = r.launches().length; await Promise.allSettled([r.start(fm), r.start(fm), r.start(fm)]);
    expect(most).toBe(1); expect(copies).toHaveBeenCalledTimes(1); expect(r.launches().length - before).toBe(1); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(mine);
    expect(readConversationRecord(r.instance)).toMatchObject({ own: { account: "after", id: SID }, next: "resume", launch: { launch: r.last().launch } }); expect(heard(fm)).toEqual([]);
  });
  it("the same, straight back to the old account: the earlier conversation, untouched; with a person's message in the new one, that one comes along instead", async () => {
    for (const worked of [false, "text", "image"]) {
      const given = handovers(), r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"); failCopy(); await r.start(r.boot("after")); given.last().accept(); opened(r); const id = r.last().id; if (worked === "text") r.says("real work");
      if (worked === "image") r.put("after", r.read("after", id)! + JSON.stringify({ type: "user", sessionId: id, isSidechain: false, timestamp: "2026-12-31T00:31:00.000Z", message: { role: "user", content: [{ type: "text", text: "look at this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "aW52ZW50ZWQ=" } }] } }) + "\n", id);
      const after = r.read("after", id); if (worked) { const fm = r.boot("after"); await r.start(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id }); await r.wake(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id }); } await r.start(r.boot("before"));
      expect(r.last()).toMatchObject({ account: "before", resume: true, id: worked ? id : SID }); if (worked) expect(r.read("before", id)).toBe(after); expect(r.read("before")).toBe(mine); vi.restoreAllMocks();
    }
  });
  it("woken in the same process after the failed copy: on with the opened conversation, which has the handover, and the earlier one still waits; a /clear ends both", async () => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); r.says("mine"); failCopy(); const fm = r.boot("after"); await r.start(fm); given.last().accept(); opened(r); const id = r.last().id;
    for (let i = 0; i < 2; i++) { await r.wake(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id }); expect(readConversationRecord(r.instance)).toMatchObject({ own: { account: "before", id: SID }, next: "new" }); }
    await r.start(r.boot("after")); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(given.count()).toBe(1);
    const s = await rig(); await s.start(s.boot("before")); s.says("mine"); failCopy(); const gm = s.boot("after"); await s.start(gm); opened(s); s.put("after", JSON.stringify({ type: "mode", sessionId: OTHER }) + "\n", OTHER); s.line(OTHER); await s.wake(gm); expect(s.last().resume).toBe(false); expect(readConversationRecord(s.instance)!.own).toBeNull();
  });
  it("nothing waits to come along: a conversation that holds only the handover is the agent's own, and goes on", async () => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); r.says("mine"); rmSync(r.file("before")); await r.start(r.boot("after")); expect(given.count()).toBe(1); given.last().accept(); opened(r); const id = r.last().id;
    await r.start(r.boot("after")); expect(r.last()).toMatchObject({ resume: true, id }); await r.start(r.boot("third")); expect(r.last()).toMatchObject({ account: "third", resume: true, id }); expect(given.count()).toBe(1);
  });
  it.each([["works", 0], ["fails", 1]] as const)("the account is changed once more while the start prepares: what counts is the last one, and its copy %s", async (_what, handed) => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"), fm = r.boot("after"), config = fm.fleetConfig.instances.worker; let saves = 0;
    const real = fm.prepareSwitchHandover.bind(fm); vi.spyOn(fm, "prepareSwitchHandover").mockImplementation((async (n: string, c: any, b: string) => {
      const answer = await real(n, c, b); if (saves++ === 0) { expect(fm.claudeStarts.get("worker").copied).not.toBeNull(); config.backend_options = { "claude-code": { credential_profile: "third" } }; if (handed) failCopy(); } return answer; }) as never);
    await r.start(fm); expect(saves).toBe(2); expect(r.last()).toMatchObject(handed ? { account: "third", resume: false } : { account: "third", resume: true, id: SID }); if (!handed) expect(r.read("third")).toBe(mine); expect(given.count()).toBe(handed); expect(heard(fm)).toEqual(handed ? [expect.stringContaining(LEFT)] : []);
  });
  it("gone under the old account: the switch gives the handover", async () => {
    const given = handovers(), r = await rig(); await r.start(r.boot("before")); r.says("mine"); rmSync(r.file("before")); const fm = r.boot("after"); await r.start(fm); expect(r.last().resume).toBe(false); expect(given.count()).toBe(1); expect(heard(fm)).toEqual([expect.stringContaining("no longer be found")]);
  });
  it("while paused, after an AgEnD restart: a Settings save starts nothing, and the next wake goes on with it", async () => {
    const r = await rig(); await r.start(r.boot("before")); const n = r.launches().length; writePausedMarker(r.instance, 1234, "operator"); const fm = r.boot("before"); await r.save(fm, "after"); expect(r.launches()).toHaveLength(n); expect(r.read("after")).toBeNull();
    await fm.explicitWake("worker", 30_000, false, "message"); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(FIRST); expect(r.read("before")).toBe(FIRST); expect(heard(fm)).toEqual([]);
  });
  it("while paused, its daemon still there: update_instance_config says what becomes of it, and the wake goes on with it", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); await fm.lifecycle.pause("worker"); let answer: any;
    applyInstanceConfigPatch(fm, "worker", { backend_options: { "claude-code": { credential_profile: "after" } } } as never, (v: unknown) => { answer = v; }); expect(answer).toMatchObject({ success: true, restarted: false }); expect(answer.conversation_note).toContain("still under the previous account");
    await fm.explicitWake("worker", 30_000, false, "message"); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID });
  });
  it("while running, by a Settings save and by update_instance_config: stop, copy, resume, and the answer is what really happened", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); const now = r.says("one more"); await r.save(fm, "after"); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(now);
    const carry: any = { backend: "claude-code", from: "after", to: "third", result: null }; r.says("and more"); writeFileSync(join(r.dir, "fleet.yaml"), readFileSync(join(r.dir, "fleet.yaml"), "utf8").replace("credential_profile: after", "credential_profile: third")); fm.loadConfig(join(r.dir, "fleet.yaml"));
    await fm.restartSingleInstance("worker", { carry }); expect(r.last()).toMatchObject({ account: "third", resume: true, id: SID }); expect(carry.result).toMatchObject({ carried: true, sessionId: SID }); expect(carry.result.inPlace).toBeUndefined();
    const failed: any = { backend: "claude-code", from: "third", to: "before", result: null }; failCopy(); writeFileSync(join(r.dir, "fleet.yaml"), readFileSync(join(r.dir, "fleet.yaml"), "utf8").replace("credential_profile: third", "credential_profile: before")); fm.loadConfig(join(r.dir, "fleet.yaml"));
    await fm.restartSingleInstance("worker", { carry: failed }); expect(r.last()).toMatchObject({ account: "before", resume: false }); expect(failed.result).toEqual({ carried: false, reason: "not enough free space" });
  });
  it("while stopped, while AgEnD is off, there and back, and for a ClassicBot room", async () => {
    const r = await rig(null); await r.start(r.boot(null)); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); const now = r.says("later"); await r.start(r.boot(null)); expect(r.last()).toMatchObject({ account: null, resume: true, id: SID }); expect(r.read(null)).toBe(now);
    const fm = r.boot("third"); await fm.startInstance("worker", fm.fleetConfig.instances.worker, false, "classic"); expect(r.last()).toMatchObject({ account: "third", resume: true, id: SID }); expect(r.read("third")).toBe(now);
  });
});

describe("the reviewers' sequences: a copy that fails, an older copy in the way", () => {
  /** On `before`, an older copy already under `after`; then switched to `after`, and the copy fails. */
  const failed = async () => { const r = await rig(); await r.start(r.boot("before")); r.put("after", FIRST); const now = r.says("the latest"); failCopy(); const fm = r.boot("after"); await r.start(fm); return { ...r, fm, now }; };
  it("begins a new one, says so once, never the older copy; the next start tries again and says it is back", async () => {
    const r = await failed(); expect(r.last()).toMatchObject({ account: "after", resume: false }); expect(r.last().id).not.toBe(SID); expect(heard(r.fm)).toEqual([expect.stringContaining(LEFT)]); expect(r.read("before")).toBe(r.now); expect(r.read("after")).toBe(FIRST);
    failCopy(); const again = r.boot("after"); await r.start(again); expect(r.last().resume).toBe(false); expect(heard(again)).toEqual([]); const third = r.boot("after"); await r.start(third); expect(r.last()).toMatchObject({ resume: true, id: SID }); expect(r.read("after")).toBe(r.now); expect(heard(third)).toEqual([expect.stringContaining(BACK)]);
  });
  it("woken before anybody wrote: a new one again; once written to, exactly that one, whatever else is in the folder", async () => {
    const r = await failed(), first = r.last().id; await r.wake(r.fm); expect(r.last().resume).toBe(false); expect(r.last().id).not.toBe(first); r.says("hello"); const mine = r.last().id; r.put("after", FIRST, OTHER); utimesSync(r.file("after", OTHER), 4e9, 4e9); utimesSync(r.file("after"), 4e9, 4e9);
    await r.wake(r.fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id: mine }); const fm = r.boot("after"); await r.start(fm); expect(r.last()).toMatchObject({ resume: true, id: mine }); expect(heard(fm)).toEqual([]);
  });
  it("A to B fails, then back to A or on to C: always what A has (S-1582, S-1590); also when that start ended early", async () => {
    for (const to of ["before", "third"]) for (const early of [false, true]) { const r = await failed(); if (early) { r.fail.start = 1; await expect(r.start(r.boot("after"))).rejects.toThrow("did not start"); } const fm = r.boot(to); await r.start(fm); expect(r.last()).toMatchObject({ account: to, resume: true, id: SID }); expect(r.read(to)).toBe(r.now); expect(r.read("after")).toBe(early ? r.now : FIRST); }
  });
  it("the same with the agent running on B, and a new message there first: then C gets the new conversation", async () => {
    for (const wrote of [false, true]) { const r = await failed(), text = wrote ? r.says("new on B") : null, mine = r.last().id; await r.save(r.fm, "third"); expect(r.last()).toMatchObject({ account: "third", resume: true, id: wrote ? mine : SID }); expect(r.read("third", r.last().id)).toBe(wrote ? text : r.now); }
  });
  it("AgEnD ends before any checkpoint, or no status line ever comes; then B again, then C (S-1589)", async () => {
    for (const status of [true, false]) { const r = await failed(), text = r.says("new on B", { status }), mine = r.last().id; expect(readFileSync(join(r.instance, "session-id"), "utf8")).toBe(SID); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ account: "after", resume: true, id: mine }); await r.start(r.boot("third")); expect(r.last()).toMatchObject({ account: "third", resume: true, id: mine }); expect(r.read("third", mine)).toBe(text); }
  });
  it("what the start has to say is not lost when it ends early", async () => {
    const r = await rig(); await r.start(r.boot("before")); failCopy(); r.fail.start = 1; const one = r.boot("after"); await expect(r.start(one)).rejects.toThrow(); expect(heard(one)).toEqual([]); failCopy(); const two = r.boot("after"); await r.start(two); expect(heard(two)).toEqual([expect.stringContaining(LEFT)]);
  });
  it("a version of its own under the new account is moved aside whole, never preferred, and the newest three of those are kept", async () => {
    const r = await rig(), kept = () => readdirSync(dirname(r.file("after"))).filter((n) => n.includes("agend-backup")).sort(), folder = (p: string) => r.file(p).slice(0, -".jsonl".length); await r.start(r.boot("before")); const own = r.says("mine");
    for (let i = 1; i <= 5; i++) {
      r.put("after", LATER + String(i) + "\n"); mkdirSync(folder("after"), { recursive: true }); writeFileSync(join(folder("after"), "x"), String(i)); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(own); expect(existsSync(folder("after"))).toBe(false);
      if (i < 5) { rmSync(r.file("before")); await r.start(r.boot("before")); expect(r.read("before")).toBe(own); await new Promise((d) => setTimeout(d, 5)); }
    }
    const files = kept().filter((n) => n.includes(".jsonl.")), folders = kept().filter((n) => !n.includes(".jsonl.")); expect(files.map((n) => readFileSync(join(dirname(r.file("after")), n), "utf8"))).toEqual([3, 4, 5].map((i) => LATER + i + "\n")); expect(folders.map((n) => readFileSync(join(dirname(r.file("after")), n, "x"), "utf8"))).toEqual(["3", "4", "5"]);
  });
});

describe("other ways a conversation changes", () => {
  it("/clear: with a message the new one; without, the one before stays retired", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.put("before", JSON.stringify({ type: "mode", sessionId: OTHER }) + "\n", OTHER); r.line(OTHER); await r.wake(fm); expect(r.last().resume).toBe(false); expect(r.last().id).not.toBe(SID); await r.start(r.boot("after")); expect(r.last().resume).toBe(false);
    const q = await rig(), qm = q.boot("before"); await q.start(qm); const text = q.says("after /clear", { id: OTHER }); await q.start(q.boot("after")); expect(q.last()).toMatchObject({ account: "after", resume: true, id: OTHER }); expect(q.read("after", OTHER)).toBe(text);
  });
  it("under another real account Claude goes on by a fork: before its file is there the conversation isn't lost, after that the fork is it", async () => {
    const r = await rig(); await r.start(r.boot("before")); const now = r.says("mine"); const fm = r.boot("after"); await r.start(fm); r.line(OTHER); await r.wake(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(now); expect(heard(fm)).toEqual([]);
    r.line(OTHER); await r.start(r.boot("third")); expect(r.last()).toMatchObject({ account: "third", resume: true, id: SID }); r.put("third", now, OTHER); const fork = r.says("on the fork", { id: OTHER }); await r.start(r.boot("before")); expect(r.last()).toMatchObject({ account: "before", resume: true, id: OTHER }); expect(r.read("before", OTHER)).toBe(fork);
  });
  it("AgEnD's own /clear with no status line to show it: the conversation before it doesn't come back, and the chat hears why", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("before the /clear", { status: false }); fm.daemons.get("worker").noteClaudeCleared(); const next = r.boot("before"); await r.start(next); expect(r.last().resume).toBe(false); expect(heard(next)).toEqual([expect.stringContaining("the last /clear")]);
  });
  it("a fresh start a person asked for: nothing old comes back, on a wake, a start or another account", async () => {
    const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "pty_error_restart" })); const fm = r.boot("after"); await r.start(fm); expect(r.last().resume).toBe(false); expect(heard(fm)).toEqual([]);
    await r.wake(fm); expect(r.last().resume).toBe(false); await r.start(r.boot("before")); expect(r.last().resume).toBe(false);
  });
  it("after a crash loop AgEnD still resumes, so it goes along; the mark of a resume that failed gives up nothing by itself: what Claude refused stands in the record", async () => {
    const r = await rig(); await r.start(r.boot("before")); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "crash_loop", crashesInWindow: 3, lastCrashAt: 1 })); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ resume: true, id: SID });
    writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeFailed: true })); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ resume: true, id: SID });
    writeConversationRecord(r.instance, refusedByClaude(readConversationRecord(r.instance)!, r.last().launch)); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeFailed: true })); const fm = r.boot("after"); await r.start(fm); expect(r.last().resume).toBe(false); expect(heard(fm)).toEqual([expect.stringContaining("could no longer be found")]);
  });
  /** A message on its way as the CLI died, as AgEnD's own marker has it (turn-resume.ts). */
  const inFlight = (r: Awaited<ReturnType<typeof rig>>) => writeFileSync(join(r.instance, "in-flight-turn.json"), JSON.stringify({ version: 1, chatId: "c", backend: "claude-code", cwd: r.work, armedAt: Date.parse("2027-01-01T00:00:00.000Z"), before: null }));
  /** A chat whose answers are given by hand, in the order the notices were sent. */
  const byHand = (fm: any) => { const acks: Array<(ok: boolean) => void> = []; fm.notice.mockImplementation((_n: string, _t: string, _o: unknown, ack: (ok: boolean) => void) => { acks.push(ack); return true; }); return acks; };
  const dueNow = (r: Awaited<ReturnType<typeof rig>>) => readConversationRecord(r.instance)!.due.map((d) => d.what);
  /** The real spawn of a running daemon, as a respawn after a crash uses it; only the pane is not there. */
  const respawn = async (fm: any): Promise<boolean> => { const d = fm.daemons.get("worker"); for (const n of ["beginSpawn", "endSpawn", "setAsideForeignSession"]) vi.spyOn(d, n).mockImplementation(() => {}); return d.spawnClaudeWindow(); };
  it("a message that never reached the conversation: the chat hears it, once, when the CLI comes back inside the same process and on a start", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("written"); inFlight(r); expect(peekInFlightTurnMarker(r.instance)).not.toBeNull(); expect(await respawn(fm)).toBe(true); expect(r.last()).toMatchObject({ resume: true, id: SID }); expect(heard(fm)).toEqual([expect.stringContaining("may be missing")]);
    rmSync(join(r.instance, "in-flight-turn.json"), { force: true }); await respawn(fm); expect(heard(fm)).toHaveLength(1); inFlight(r); const next = r.boot("before"); await r.start(next); expect(heard(next)).toEqual([expect.stringContaining("may be missing")]); expect(r.last()).toMatchObject({ resume: true, id: SID });
  });
  it("the real spawn judges a launch by what was launched: a new conversation is no resume, its snapshot stays, and the chat is told from there", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.says("x"); failCopy(); const fm = r.boot("after"); await r.start(fm); const daemon = fm.daemons.get("worker");
    const cleared = vi.spyOn(daemon, "clearUnprovenResumeFailures"), started = vi.fn(); daemon.on("claude_conversation_started", started); expect(await respawn(fm)).toBe(false); expect(r.last().resume).toBe(false); expect(cleared).not.toHaveBeenCalled(); expect(started).toHaveBeenCalledTimes(1);
    r.says("now it has begun"); expect(await respawn(fm)).toBe(true); expect(r.last().resume).toBe(true); expect(cleared).toHaveBeenCalledTimes(1);
  });
  it("a switch that joined a restart onto a third account: told that it isn't there, and that agent gets no word of a lost conversation", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("x"); await fm.lifecycle.stop("worker"); writeFileSync(join(r.dir, "fleet.yaml"), readFileSync(join(r.dir, "fleet.yaml"), "utf8").replace("credential_profile: before", "credential_profile: third")); fm.loadConfig(join(r.dir, "fleet.yaml")); await r.start(fm);
    const ipc = { send: vi.fn(), connected: true }; fm.instanceIpcClients.set("worker", ipc); vi.spyOn(fm, "restartSingleInstance").mockImplementation(async (_n: any, o: any) => { o.carry.result = fm.claudeCarryResult("worker", o.carry.to); }); vi.spyOn(fm, "getInstanceStatus").mockReturnValue("running"); let answer: any;
    applyInstanceConfigPatch(fm, "worker", { backend_options: { "claude-code": { credential_profile: "after" } } } as never, (v: unknown) => { answer = v; }); await vi.waitFor(() => expect(answer).toBeDefined()); expect(answer).toMatchObject({ restarted: true, conversation_carried_over: false }); expect(JSON.stringify(answer)).toContain("the restart launched"); expect(ipc.send).not.toHaveBeenCalled();
  });
  it("a /clear that could not be noted was not typed, and the chat hears it", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); fm.daemons.get("worker").emit("clear_not_noted"); expect(heard(fm)).toEqual([expect.stringMatching(/Failed to clear worker: .*nothing was sent and the conversation goes on/)]);
  });
  it("a wake says what is due, and what it finds itself, as every launch does; so does a repair of the CLI in place", async () => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("x"); inFlight(r); fm.notice.mockImplementationOnce(() => false); await respawn(fm); rmSync(join(r.instance, "in-flight-turn.json"), { force: true }); expect(heard(fm)).toHaveLength(1); expect(dueNow(r)).toEqual(["may-be-missing"]);
    await r.wake(fm); expect(heard(fm)).toHaveLength(2); expect(dueNow(r)).toEqual([]); await fm.lifecycle.pause("worker"); inFlight(r); await fm.explicitWake("worker", 30_000, false, "message"); rmSync(join(r.instance, "in-flight-turn.json"), { force: true }); expect(heard(fm)).toHaveLength(3); expect(dueNow(r)).toEqual([]);
    // The repair, the direct resume and every other launch go through trySpawn; one that doesn't get ready says nothing.
    inFlight(r); r.refuses.push(true); const d = fm.daemons.get("worker"); expect(await d.trySpawn(true)).toBe(false); expect(heard(fm)).toHaveLength(3); rmSync(join(r.instance, "in-flight-turn.json"), { force: true }); expect(await d.trySpawn(true)).toBe(true); expect(heard(fm)).toEqual(Array(4).fill(expect.stringContaining("may be missing")));
  });
  it("the copy is there, and Claude says it doesn't know the conversation: a new one begins, and the chat hears that the earlier one couldn't be found; a fresh start a person asked for says nothing", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.says("mine"); const fm = r.boot("after"); await r.start(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); const d = fm.daemons.get("worker");
    for (const n of ["noteStartupPaneForBackendOutage", "failStartupIfBackendUnreachable", "killProcessTree"]) vi.spyOn(d, n).mockResolvedValue(undefined); d.tmux = { killWindow: async () => {}, capturePaneWithHistory: async () => `No conversation found with session ID: ${SID}` }; d.backend.retriesResumeOnStartupFailure = () => false;
    r.refuses.push(true); expect(await respawn(fm)).toBe(false); expect(r.last().resume).toBe(false); expect(r.last().id).not.toBe(SID); expect(heard(fm)).toEqual([expect.stringContaining("could no longer be found")]); expect(dueNow(r)).toEqual([]);
    r.says("in the new one"); d.skipResume = true; await respawn(fm); expect(r.last().resume).toBe(false); expect(heard(fm)).toHaveLength(1);
  });
  describe("M-5980: a wake goes on with a conversation that Claude refuses", () => {
    const paused = async (pane: string, status: { alive: boolean; exitCode?: number } | null = { alive: false, exitCode: 1 }) => {
      const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("mine"); const d = fm.daemons.get("worker");
      for (const n of ["beginSpawn", "endSpawn", "killProcessTree", "logFailedStart"]) vi.spyOn(d, n).mockResolvedValue(undefined); d.tmux = { killWindow: vi.fn(async () => {}), capturePaneWithHistory: async () => pane, capturePaneJoined: async () => pane, getPaneStatus: vi.fn(async () => status) }; return { r, fm, d };
    };
    it("it doesn't know it: a new one begins in the same wake, the agent is there, and the chat hears it once", async () => {
      const { r, fm, d } = await paused(`No conversation found with session ID: ${SID}`); r.refuses.push(true); await r.wake(fm);
      expect(r.launches().slice(-2).map((l) => l.args.includes("--resume"))).toEqual([true, false]); expect(r.last().id).not.toBe(SID); expect(d.getPauseWakeState()).toBe("active"); expect(d.tmux.killWindow).toHaveBeenCalledTimes(1);
      expect(heard(fm)).toEqual([expect.stringContaining("could no longer be found")]); expect(dueNow(r)).toEqual([]); r.says("in the new one"); const id = r.last().id; await r.wake(fm); expect(r.last()).toMatchObject({ resume: true, id }); expect(heard(fm)).toHaveLength(1);
    });
    it("its file can't be read either: a new one begins, the chat hears that it couldn't be opened, and the next start goes on with it", async () => {
      const { r, fm } = await paused(`No conversation found with session ID: ${SID}`), mine = r.read("before"); chmodSync(r.file("before"), 0); r.refuses.push(true); await r.wake(fm); chmodSync(r.file("before"), 0o600);
      expect(r.launches().slice(-2).map((l) => l.args.includes("--resume"))).toEqual([true, false]); expect(heard(fm)).toEqual([expect.stringContaining("couldn't be opened")]); expect(readConversationRecord(r.instance)).toMatchObject({ own: { account: "before", id: SID }, next: "new" });
      const next = r.boot("before"); await r.start(next); expect(r.last()).toMatchObject({ account: "before", resume: true, id: SID }); expect(heard(next)).toEqual([expect.stringContaining(BACK)]); expect(r.read("before")).toBe(mine);
    });
    it("any other end proves nothing: the wake fails as before, and the conversation is the next one's", async () => {
      // Fable on #6289: words on the screen can come from a chat or a file, and Claude can still be at work.
      const refusal = `No conversation found with session ID: ${SID}`, over = { alive: false, exitCode: 1 }, dead = "Pane is dead (status 1, Sat Jan  2 18:00:00 2027)";
      for (const [pane, status] of [["Error: something else", over], [refusal, { alive: true }], [refusal, { alive: false, exitCode: 0 }], [refusal, { alive: false, exitCode: 7 }], [refusal, { alive: false }], [refusal, null], [`${refusal}\n${dead}`, { alive: false, exitCode: 0 }], ["> There was no previous session for that customer.", over], ["> It says: no conversation to resume", over], [`No conversation found with session ID: ${OTHER}`, over], [`The agent ${SID}: no conversation found`, over],
        [`> Previous error: ${refusal}\nError: something else`, over], [`${refusal}\nError: something else\n${dead}`, over], [`> Previous error: ${refusal}\n${dead}`, over]] as const) {
        const { r, fm, d } = await paused(pane, status), n = r.launches().length; r.refuses.push(true); await expect(r.wake(fm), pane).rejects.toThrow("did not become ready"); expect(r.launches(), pane).toHaveLength(n + 1); expect(d.getPauseWakeState()).toBe("paused"); expect(heard(fm), pane).toEqual([]);
        await fm.explicitWake("worker", 30_000, false, "message"); expect(r.last(), pane).toMatchObject({ resume: true, id: SID });
      }
    });
    it("a refusal is Claude's sentence, word for word, as the last line but for tmux's note; anything else is none", () => {
      const refusal = `No conversation found with session ID: ${SID}`, dead = "Pane is dead (status 1, Sat Jan  2 18:00:00 2027)";
      for (const before of ["", "> an earlier message\n● and its answer\n"]) for (const after of ["", "\n\n\n", `\n${dead}`, `\n\n\n${dead}\n\n`, "\nPane is dead (status 1, Fri Jan  1 09:05:59 2027)"]) { expect(endsWithClaudeRefusal(before + refusal + after, SID), after).toBe(true); expect(endsWithClaudeRefusal(before + refusal + after, OTHER)).toBe(false); }
      // tmux cuts its note at the width of the screen (Fable, measured on 3.7b), and the date has one digit or two.
      for (const note of [dead, "Pane is dead (status 1, Thu Dec 31 09:05:59 2026)"]) for (let width = "Pane is".length; width <= note.length; width++) expect(endsWithClaudeRefusal(`${refusal}\n\n${note.slice(0, width)}`, SID), note.slice(0, width)).toBe(true);
      const none = [`> ${refusal}`, `● ${refusal}`, `It said: ${refusal}`, `${refusal}.`, `${refusal} and more`, `${refusal}\nsomething else`, `No conversation found for customer: ${SID}`, `no conversation found with session id: ${SID}`, "No conversation found with session ID:", `No conversation found with session\nID: ${SID}`, "", "There was no previous session for that customer.",
        `${refusal}\nEXITED rc=1\nError: something else`, `${refusal}\nEXITED rc=1`, `${refusal}\n${dead}\nError: something else`, `${refusal}\n${dead}\n${dead}`, `${refusal}\nPane is dead, they said`, `${refusal}\nPane is dead (status 1)`, `${refusal}\nPane is dead (status 1, they said`, `${refusal}\nPane`, `${refusal}\nPane is not dead`, `${refusal}\n${dead} or not`, `${refusal}\nPane is dead (status 0, Fri Jan  1 09:05:59 2027)`, `${refusal}\nPane is dead (signal 9, Fri Jan  1 09:05:59 2027)`];
      for (const text of none) for (const after of ["", `\n${dead}`]) expect(endsWithClaudeRefusal(text + after, SID), JSON.stringify(text + after)).toBe(false);
    });
    it("Fable on #6289: the screen is read once Claude is over, not before", async () => {
      const { r, fm, d } = await paused(`No conversation found with session ID: ${SID}`); const order: string[] = []; d.tmux.getPaneStatus.mockImplementation(async () => { order.push("over?"); return { alive: false, exitCode: 1 }; }); const read = d.tmux.capturePaneJoined; d.tmux.capturePaneJoined = async () => { order.push("read"); return read(); };
      r.refuses.push(true); await r.wake(fm); expect(order.slice(0, 2)).toEqual(["over?", "read"]); expect(r.last().resume).toBe(false);
      const gone = await paused(""); gone.d.tmux.capturePaneJoined = async () => { throw Error("can't find pane"); }; gone.r.refuses.push(true); await expect(gone.r.wake(gone.fm)).rejects.toThrow("did not become ready"); expect(readConversationRecord(gone.r.instance)).toMatchObject({ own: { id: SID } });
    });
    it("the new one doesn't come up either: the wake fails, and the next one begins it and says so", async () => {
      const { r, fm } = await paused(`No conversation found with session ID: ${SID}`); r.refuses.push(true, true); await expect(r.wake(fm)).rejects.toThrow("did not become ready"); expect(heard(fm)).toEqual([]); expect(dueNow(r)).toEqual(["gone"]);
      await fm.explicitWake("worker", 30_000, false, "message"); expect(r.last().resume).toBe(false); expect(heard(fm)).toEqual([expect.stringContaining("could no longer be found")]);
    });
  });
  describe("Prism on #6289: what Claude refuses is the conversation of that launch", () => {
    const refusing = (r: Awaited<ReturnType<typeof rig>>, fm: any) => { const d = fm.daemons.get("worker"); for (const n of ["beginSpawn", "endSpawn", "killProcessTree", "logFailedStart", "noteStartupPaneForBackendOutage", "failStartupIfBackendUnreachable"]) vi.spyOn(d, n).mockResolvedValue(undefined); d.tmux = { killWindow: vi.fn(async () => {}), capturePaneWithHistory: async () => `No conversation found with session ID: ${r.last().id}`, capturePaneJoined: async () => `No conversation found with session ID: ${r.last().id}` }; d.backend.retriesResumeOnStartupFailure = () => false; d.tmux.getPaneStatus = async () => ({ alive: false, exitCode: 1 }); return d; };
    it("only AgEnD's opening was in it, and the agent's own waits under another account: that one still waits, another new one begins, and the next start brings it along", async () => {
      for (const readable of [true, false]) {
        const r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"); failCopy(); const fm = r.boot("after"); await r.start(fm); const opening = r.last().id; r.put("after", said(`\n\n[system:handover]\nx\n\n${HANDOVER_END}`, "2026-12-31T00:30:01.000Z"), opening); r.line(opening); expect(heard(fm)).toHaveLength(1); refusing(r, fm);
        if (!readable) chmodSync(r.file("before"), 0); r.refuses.push(true); await r.wake(fm); if (!readable) chmodSync(r.file("before"), 0o600); const two = r.launches().slice(-2); expect(two[0].args).toContain(opening); expect(two[0].args).toContain("--resume"); expect(r.last().resume).toBe(false); expect([opening, SID]).not.toContain(r.last().id);
        expect(readConversationRecord(r.instance)).toMatchObject({ own: { account: "before", id: SID }, next: "new" }); expect(heard(fm), "the chat knows that it was left").toHaveLength(1);
        const next = r.boot("after"); await r.start(next); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(mine); expect(heard(next)).toEqual([expect.stringContaining(BACK)]);
      }
    });
    it("AgEnD ends right after the refusal, in a start after a crash loop: the next start knows it, and one whose file can't be read stays on record", async () => {
      for (const readable of [true, false]) {
        const r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"), fm = r.boot("before"); await r.start(fm); const d = refusing(r, fm); d.bootCrashLoopResume = true; for (const n of ["setAsideForeignSession"]) vi.spyOn(d, n).mockImplementation(() => {});
        if (!readable) chmodSync(r.file("before"), 0);
        // The refused launch, and the end of AgEnD in place of the one after it.
        r.refuses.push(true); let n = 0; const launchOne = vi.mocked((Daemon.prototype as any).trySpawnInsideGate).getMockImplementation()!; vi.spyOn(d, "trySpawnInsideGate").mockImplementation(async function (this: any, ...x: unknown[]) { if (n++) throw Error("AgEnD ended here"); return (launchOne as any).apply(d, x); });
        await expect(d.spawnClaudeWindow()).rejects.toThrow("AgEnD ended here"); expect(r.last()).toMatchObject({ resume: true, id: SID }); expect(JSON.parse(readFileSync(join(r.instance, "crash-state.json"), "utf8"))).toMatchObject({ resumeFailed: true }); expect(heard(fm)).toEqual([]);
        const next = r.boot("before"); await r.start(next); expect(r.last().resume).toBe(false); expect(r.last().id).not.toBe(SID); expect(heard(next)).toEqual([expect.stringContaining(readable ? "could no longer be found" : "couldn't be opened")]);
        if (readable) continue;
        expect(readConversationRecord(r.instance)).toMatchObject({ own: { account: "before", id: SID }, next: "new" }); chmodSync(r.file("before"), 0o600);
        const last = r.boot("before"); await r.start(last); expect(r.last()).toMatchObject({ resume: true, id: SID }); expect(heard(last)).toEqual([expect.stringContaining(BACK)]); expect(r.read("before")).toBe(mine);
      }
    });
    it("a fresh start that a person asked for still says nothing, and gives the conversation up", async () => {
      const r = await rig(); await r.start(r.boot("before")); r.says("mine"); writeFileSync(join(r.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true, reason: "pty_error_restart" })); const fm = r.boot("before"); await r.start(fm); expect(r.last().resume).toBe(false); expect(heard(fm)).toEqual([]); expect(readConversationRecord(r.instance)!.own).toBeNull();
    });
  });
  it("the chat didn't take the notice: refused, failing or not taken by the platform, it stays due and is said after the next launch, once", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.says("x"); failCopy(); const fm = r.boot("after"), acks: Array<(ok: boolean) => void> = [], due = () => readConversationRecord(r.instance)!.due;
    fm.notice.mockImplementationOnce(() => false); await r.start(fm); expect(heard(fm)).toEqual([expect.stringContaining(LEFT)]); expect(due()).toMatchObject([{ what: "copy-failed" }]); expect(readConversationRecord(r.instance)!.told).toBeUndefined();
    fm.notice.mockImplementationOnce(() => { throw Error("no channel"); }); fm.daemons.get("worker").emit("claude_conversation_started"); expect(due()).toMatchObject([{ what: "copy-failed" }]);
    fm.notice.mockImplementation((_n: string, _t: string, _o: unknown, ack: (ok: boolean) => void) => { acks.push(ack); return true; }); await respawn(fm); expect(acks).toHaveLength(1); expect(due()).toMatchObject([{ what: "copy-failed" }]);
    await respawn(fm); expect(acks).toHaveLength(1);   // still on its way: not sent twice
    acks[0]!(false); expect(due()).toMatchObject([{ what: "copy-failed" }]); await respawn(fm); expect(acks).toHaveLength(2); acks[1]!(true); acks[1]!(true); expect(due()).toEqual([]); expect(readConversationRecord(r.instance)!.told).toMatchObject([{ id: SID, account: "after", what: "copy-failed" }]); await respawn(fm); expect(acks).toHaveLength(2);
  });
  it("Prism's sequence (S-1630): a copy that fails, a message lost in the empty launch after it, then another copy that fails: the chat hears of both, each until it has taken it, and at the end that the conversation is back", async () => {
    const r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"); failCopy(); const first = r.boot("after"); await r.start(first); expect(heard(first)).toEqual([expect.stringContaining(LEFT)]); expect(readConversationRecord(r.instance)!.due).toEqual([]);
    inFlight(r); failCopy(); const fm = r.boot("third"), answers: Record<string, (ok: boolean) => void> = {}; fm.notice.mockImplementation((_n: string, text: string, _o: unknown, ack: (ok: boolean) => void) => { answers[text.includes(LEFT) ? "left" : "missing"] = ack; return true; });
    await r.start(fm); expect(r.last()).toMatchObject({ account: "third", resume: false }); expect(heard(fm)).toEqual([expect.stringContaining("may be missing"), expect.stringContaining(LEFT)]); rmSync(join(r.instance, "in-flight-turn.json"), { force: true });
    answers.missing!(false); answers.left!(true); expect(readConversationRecord(r.instance)!.due).toMatchObject([{ what: "may-be-missing" }]); expect(readConversationRecord(r.instance)!.own).toMatchObject({ account: "before", id: SID });
    const last = r.boot("third"); await r.start(last); expect(r.last()).toMatchObject({ account: "third", resume: true, id: SID }); expect(r.read("third")).toBe(mine); expect(heard(last)).toEqual([expect.stringContaining("may be missing"), expect.stringContaining(BACK)]); expect(readConversationRecord(r.instance)!.due).toEqual([]);
  });
  it.each([["a message lost", "may be missing", "may-be-missing"], ["a /clear nothing showed", "the last /clear", "clear-unseen"]] as const)("%s twice, and the chat's answer to the first warning comes late: it doesn't use up the second (S-1652)", async (_what, words, notice) => {
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("x"); const acks = byHand(fm), again = async () => { if (notice === "may-be-missing") inFlight(r); else { rmSync(join(r.instance, "statusline.json"), { force: true }); fm.daemons.get("worker").noteClaudeCleared(); } await respawn(fm); rmSync(join(r.instance, "in-flight-turn.json"), { force: true }); };
    await again(); expect(heard(fm)).toEqual([expect.stringContaining(words)]); await again(); expect(heard(fm)).toEqual([expect.stringContaining(words), expect.stringContaining(words)]);
    acks[0]!(true); expect(dueNow(r)).toEqual([notice]); await respawn(fm); expect(acks).toHaveLength(2); acks[1]!(true); expect(dueNow(r)).toEqual([]); await respawn(fm); expect(acks).toHaveLength(2);
  });
  it("the chat answers while a start is copying: the answer counts on what that start decides, so it hears that the conversation is back, and nothing twice (S-1652)", async () => {
    const r = await rig(); await r.start(r.boot("before")); const mine = r.says("mine"); inFlight(r); failCopy(); const fm = r.boot("after"), acks = byHand(fm); await r.start(fm); rmSync(join(r.instance, "in-flight-turn.json"), { force: true }); expect(dueNow(r)).toEqual(["may-be-missing", "copy-failed"]); expect(acks).toHaveLength(2);
    await fm.lifecycle.stop("worker"); let go!: () => void; const gate = new Promise<void>((resolve) => { go = resolve; }), real = carryModule.carryClaudeConversation, copying = vi.fn(); vi.spyOn(carryModule, "carryClaudeConversation").mockImplementationOnce(async (q) => { copying(); await gate; vi.mocked(carryModule.carryClaudeConversation).mockRestore(); return carryModule.carryClaudeConversation(q); });
    const started = r.start(fm); await vi.waitFor(() => expect(copying).toHaveBeenCalled()); acks[0]!(true); acks[1]!(true); expect(dueNow(r)).toEqual(["may-be-missing", "copy-failed"]); go(); await started; void real;
    expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(mine); expect(heard(fm)).toEqual([expect.stringContaining("may be missing"), expect.stringContaining(LEFT), expect.stringContaining(BACK)]); acks[2]!(true); expect(dueNow(r)).toEqual([]); await respawn(fm); expect(acks).toHaveLength(3);
  });
  it("what has become due while a notice was on its way is not used up by it", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.says("x"); failCopy(); const fm = r.boot("after"); let ack!: (ok: boolean) => void; fm.notice.mockImplementationOnce((_n: string, _t: string, _o: unknown, a: typeof ack) => { ack = a; return true; }); await r.start(fm); expect(heard(fm)).toHaveLength(1);
    const now = readConversationRecord(r.instance)!; writeConversationRecord(r.instance, { ...now, due: [...now.due, { id: OTHER, what: "may-be-missing" }] }); fm.daemons.get("worker").emit("claude_conversation_started"); expect(readConversationRecord(r.instance)!.due).toMatchObject([{ what: "copy-failed" }]); ack(true); expect(heard(fm)).toEqual([expect.stringContaining(LEFT), expect.stringContaining("may be missing")]); expect(readConversationRecord(r.instance)!.due).toEqual([]);
  });
  it("a launch that is given an id (a CLI repair, a safeguard recovery) follows the record all the same", async () => { const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("x"); r.put("before", FIRST, OTHER); fm.daemons.get("worker").cliRepairSessionId = OTHER; await r.wake(fm); expect(r.last()).toMatchObject({ resume: true, id: SID }); });
  /** A start on Codex, up to its CLI. A CLI that fails leaves the folder as the real daemon does: the mark read, Claude's session set aside. */
  const onCodex = async (r: Awaited<ReturnType<typeof rig>>, fails: boolean) => {
    const fm = r.boot("before");
    vi.mocked(Daemon.prototype.start).mockImplementationOnce(async function (this: any) { for (const f of ["crash-state.json", "session-id"]) rmSync(join(this.instanceDir, f), { force: true }); if (fails) throw Error("Codex did not start"); });
    const started = fm.startInstance("worker", { ...fm.fleetConfig.instances.worker, backend: "codex" }, false);
    if (fails) await expect(started).rejects.toThrow("Codex did not start"); else await started;
  };
  it("moved to another CLI and back: a new conversation, never the one from before", async () => {
    const r = await rig(); await r.start(r.boot("before")); r.says("on Claude"); writeConversationRecord(r.instance, { ...readConversationRecord(r.instance)!, due: [{ id: OTHER, what: "may-be-missing" }] }); await onCodex(r, false);
    expect(readConversationRecord(r.instance)).toMatchObject({ own: null, next: "new", launch: null, due: [] }); const home = r.boot("before"); await r.start(home); expect(heard(home)).toEqual([]); expect(r.last().resume).toBe(false); expect(r.last().id).not.toBe(SID);
  });
  it("S-1613: the other CLI never started: back on Claude it goes on, in place or under another account, and is told in one line", async () => {
    for (const to of ["before", "after"]) {
      const given = vi.spyOn(Daemon.prototype as any, "setSwitchHandover").mockClear().mockImplementation(() => {});
      const r = await rig(); await r.start(r.boot("before")); const now = r.says("on Claude"); await onCodex(r, true);
      expect(readConversationRecord(r.instance)).toMatchObject({ own: { id: SID }, launch: null });
      const fm = r.boot(to); fm.writeFreshStartMarker("worker"); await r.start(fm);          // the mark every change of CLI sets
      expect(r.last()).toMatchObject({ account: to, resume: true, id: SID }); expect(r.read(to)).toBe(now);
      expect((given.mock.calls.at(-1)![0] as { text: string }).text).toContain("You still run on Claude Code: the change to Codex was not completed. Your conversation goes on.");
      expect(heard(fm)).toEqual([]);
    }
  });
  it("S-1613: the change was stopped before its start got to the handover (a sign-in being renewed): back on Claude it goes on all the same", async () => {
    const given = vi.spyOn(Daemon.prototype as any, "setSwitchHandover").mockImplementation(() => {});
    const r = await rig(), fm = r.boot("before"); await r.start(fm); const now = r.says("on Claude"), claude = fm.fleetConfig.instances.worker;
    // As /backend does it while the agent runs: the new CLI is saved, the old one stopped, a fresh start asked for, then the start.
    await fm.stopInstance("worker"); fm.fleetConfig.instances.worker = { ...claude, backend: "codex" }; fm.writeFreshStartMarker("worker");
    vi.spyOn(fm, "admitCredentialUse").mockRejectedValueOnce(Error("Codex sign-in renewal has not exited"));
    await expect(r.start(fm)).rejects.toThrow("Codex sign-in renewal has not exited"); expect(freshStartAsked(r.instance)).toBe(true);
    fm.fleetConfig.instances.worker = claude; fm.writeFreshStartMarker("worker"); await r.start(fm);
    expect(r.last()).toMatchObject({ resume: true, id: SID }); expect(r.read("before")).toBe(now);
    expect((given.mock.calls.at(-1)![0] as { text: string }).text).toContain("the change to Codex was not completed. Your conversation goes on.");
    expect(readConversationRecord(r.instance)).toMatchObject({ own: { id: SID }, next: "resume" });
  });
  it("S-1613: a fresh start on the same CLI is still one: nothing was changed, so nothing goes on and no handover is due", async () => {
    const given = vi.spyOn(Daemon.prototype as any, "setSwitchHandover").mockImplementation(() => {});
    const r = await rig(), fm = r.boot("before"); await r.start(fm); r.says("on Claude"); await fm.stopInstance("worker"); given.mockClear();
    fm.writeFreshStartMarker("worker"); await r.start(fm); expect(r.last().resume).toBe(false); expect(r.last().id).not.toBe(SID); expect(given).not.toHaveBeenCalled();
  });
  it("S-1613: cleared before the change that failed, there is nothing to go on with: a new one, with the whole handover", async () => {
    const given = vi.spyOn(Daemon.prototype as any, "setSwitchHandover").mockImplementation(() => {});
    const r = await rig(); await r.start(r.boot("before")); r.says("on Claude"); r.put("before", JSON.stringify({ type: "mode", sessionId: OTHER }) + "\n", OTHER); r.line(OTHER); await onCodex(r, true);
    await r.start(r.boot("before")); expect(r.last().resume).toBe(false); expect([SID, OTHER]).not.toContain(r.last().id);
    expect((given.mock.calls.at(-1)![0] as { text: string }).text).toContain("The earlier conversation did not carry over, so this is a new session.");
  });
  it("gone, or not readable now: a new one, and the chat hears which", async () => {
    const r = await rig(); await r.start(r.boot("before")); rmSync(r.file("before")); const fm = r.boot("after"); await r.start(fm); expect(r.last().resume).toBe(false); expect(heard(fm)).toEqual([expect.stringContaining("could no longer be found")]); await r.start(r.boot("before")); expect(r.last().resume).toBe(false);
    const q = await rig(); await q.start(q.boot("before")); chmodSync(q.file("before"), 0); const qm = q.boot("before"); await q.start(qm); expect(q.last().resume).toBe(false); expect(heard(qm)).toEqual([expect.stringContaining("couldn't be opened")]); chmodSync(q.file("before"), 0o600); const back = q.boot("before"); await q.start(back); expect(q.last()).toMatchObject({ resume: true, id: SID }); expect(heard(back)).toEqual([expect.stringContaining(BACK)]);
  });
  it("a new agent's first start, before its folder exists: a new conversation, and its record begins", async () => {
    const r = await rig(); rmSync(r.instance, { recursive: true }); const fm = r.boot("before"); await fm.prepareClaudeConversation("worker", fm.fleetConfig.instances.worker); expect(existsSync(r.instance)).toBe(false);
    await r.start(fm); const id = r.last().id; expect(r.last().resume).toBe(false); expect(heard(fm)).toEqual([]); r.says("first words"); await r.start(r.boot("after")); expect(r.last()).toMatchObject({ account: "after", resume: true, id });
  });
  it("a record that can't be written: nothing is launched", async () => { const r = await rig(); await r.start(r.boot("before")); const n = r.launches().length; rmSync(join(r.instance, "claude-conversation.json")); mkdirSync(join(r.instance, "claude-conversation.json", "x"), { recursive: true }); await expect(r.start(r.boot("after"))).rejects.toThrow(); expect(r.launches()).toHaveLength(n); });
});

describe("an agent without a record", () => {
  it("one switched while paused before this existed is recovered; of several copies the latest, wherever it is", async () => {
    for (const [older, newer] of [["third", "before"], ["before", "third"], [null, "third"], ["after", "before"]] as const) { const r = await rig(older); r.put(newer, FIRST + LATER); const fm = r.boot("after"); await r.start(fm); expect(r.last()).toMatchObject({ account: "after", resume: true, id: SID }); expect(r.read("after")).toBe(FIRST + LATER); expect(heard(fm)).toEqual([]); }
  });
  it("Go back keeps the record: it is in no snapshot, and a restore leaves it alone, unlike session-id", () => {
    const file = "instances/worker/claude-conversation.json"; expect(classify(file)).toMatchObject({ included: false, kind: "user-state" }); expect(preserveOnRestore(file)).toBe(true); for (const other of ["instances/worker/session-id", "instances/worker/x/claude-conversation.json", "claude-conversation.json"]) expect(preserveOnRestore(other)).toBe(false);
  });
  it("a title is no conversation, and what can't be told is not guessed", async () => {
    const r = await rig("third"); r.put("third", JSON.stringify({ type: "custom-title", sessionId: SID }) + "\n"); await r.start(r.boot("after")); expect(r.last().resume).toBe(false);
    const q = await rig("third"); q.put("before", JSON.stringify({ type: "user", message: { role: "user", content: "no time" } }) + "\n"); const fm = q.boot("after"); await q.start(fm); expect(q.last().resume).toBe(false); expect(heard(fm)).toHaveLength(1); expect(q.read("third")).toBe(FIRST);
  });
  it("an older AgEnD worked in between (Go back): its own launch shows it, and the conversation is looked up again; a late line of a known launch is no such sign", async () => {
    const r = await rig(); await r.start(r.boot("before")); const l = r.last(); r.put("third", FIRST + LATER); writeFileSync(join(r.instance, "statusline.json"), JSON.stringify({ _agendLaunchId: "7aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", session_id: SID })); await r.start(r.boot("before")); expect(r.read("before")).toBe(FIRST + LATER);
    const q = await rig(); await q.start(q.boot("before")); const old = q.last().launch; writeFileSync(join(q.instance, "crash-state.json"), JSON.stringify({ resumeDisabled: true })); await q.start(q.boot("before")); writeFileSync(join(q.instance, "statusline.json"), JSON.stringify({ _agendLaunchId: old, session_id: SID })); await q.start(q.boot("before")); expect(q.last().resume).toBe(false); expect(readConversationRecord(q.instance)?.own).toBeNull(); void l;
  });
});
