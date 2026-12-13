/**
 * M-4467: one Claude agent's effort change applies to its session only, through the CLI's picker (`/effort`, slider, `s`),
 * never as the credential profile's default — `/effort <level>` saves `modelSettings.<model>.effortLevel` into the profile's
 * settings.json, which moved every agent on that profile with no effort of its own. Pane fixtures are the offline rig's
 * (scripts/manual/claude-version-audit/m4467-picker.sh; claude 2.1.346 against a mock API, no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";

const session = vi.hoisted(() => ({ real: true, calls: [] as Array<{ level: string; deps: any }>, answer: null as unknown }));
vi.mock("../src/claude-effort-session.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/claude-effort-session.js")>();
  return { ...actual, runClaudeEffortSession: async (level: string, deps: any, waits?: any) => {
    if (session.real) return actual.runClaudeEffortSession(level, deps, waits);
    session.calls.push({ level, deps });
    return typeof session.answer === "function" ? await (session.answer as (l: string) => unknown)(level) : session.answer;
  } };
});
import { claudeEffortPickerKeys, readClaudeEffortPicker, CLAUDE_EFFORT_PICKER_SESSION_ONLY } from "../src/backend/claude-effort-picker.js";
import { revertEffortKeys, runClaudeEffortSession, type ClaudeEffortSessionDeps } from "../src/claude-effort-session.js";
import { MuseBackend } from "../src/backend/muse.js";
import { Daemon } from "../src/daemon.js";
import { FleetManager, CLAUDE_EFFORT_REPLY_MS, CLAUDE_EFFORT_IDLE_POLL_MS } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";

const fixture = (name: string) => readFileSync(join(process.cwd(), "tests", "fixtures", `claude-2.1.346-effort-picker-${name}.txt`), "utf8");
const LEVELS = ["low", "medium", "high", "xhigh", "max"];

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-4467-")); setLocale("en"); session.real = true; session.calls = []; session.answer = null; });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

describe("the picker as claude 2.1.346 draws it", () => {
  it("reads the slider's levels and the one its marker stands over, on every capture of the rig", () => {
    expect(readClaudeEffortPicker(fixture("medium"))).toEqual({ levels: LEVELS, at: "medium" });
    expect(readClaudeEffortPicker(fixture("high"))).toEqual({ levels: LEVELS, at: "high" });               // --effort high
    expect(readClaudeEffortPicker(fixture("moved-medium"))).toEqual({ levels: LEVELS, at: "medium" });     // after Left
    expect(readClaudeEffortPicker(fixture("moved-xhigh"))).toEqual({ levels: LEVELS, at: "xhigh" });       // after Right Right
    expect(readClaudeEffortPicker(fixture("after-s"))).toBeNull();                                          // closed by s
  });
  it("is no picker without its footer's session-only key and slider hint, or without a levels row", () => {
    const pane = fixture("high");
    expect(readClaudeEffortPicker(pane.replace(CLAUDE_EFFORT_PICKER_SESSION_ONLY, "use it"))).toBeNull();
    expect(readClaudeEffortPicker(pane.replace("to adjust", "to move"))).toBeNull();
    expect(readClaudeEffortPicker(pane.replace(/low\s+medium\s+high\s+xhigh\s+max/, "Faster or smarter"))).toBeNull();
    expect(readClaudeEffortPicker("")).toBeNull();
    expect(readClaudeEffortPicker(pane.replace("▲", "─"))).toEqual({ levels: LEVELS, at: null });           // no marker: nothing to move from
  });
  it("the keys from the marked level to the one asked; none when already there; null when either is not on the slider", () => {
    const at = (level: string) => ({ levels: LEVELS, at: level });
    expect(claudeEffortPickerKeys(at("high"), "low")).toEqual(["Left", "Left"]);
    expect(claudeEffortPickerKeys(at("medium"), "max")).toEqual(["Right", "Right", "Right"]);
    expect(claudeEffortPickerKeys(at("xhigh"), "xhigh")).toEqual([]);
    expect(claudeEffortPickerKeys(at("high"), "ultra")).toBeNull();
    expect(claudeEffortPickerKeys({ levels: LEVELS, at: null }, "low")).toBeNull();
  });
});

/** The rig's picker with its marker over `level` (the marker row rebuilt over that word's middle). */
function pickerAt(level: string): string {
  const lines = fixture("high").split("\n");
  const row = lines.findIndex(l => /low\s+medium\s+high/.test(l)), mark = lines.findIndex(l => l.includes("▲"));
  const col = lines[row]!.indexOf(level) + Math.floor((level.length - 1) / 2);
  const chars = [...lines[mark]!.replace("▲", "─")];
  chars[col] = "▲";
  lines[mark] = chars.join("");
  return lines.join("\n");
}

/** A Claude pane that answers the picker's keys as the rig's did. */
function fakeCli(o: { start?: string; opens?: boolean; moves?: boolean; confirms?: boolean; profile?: Buffer | null;
  onS?: (profile: Buffer | null) => Buffer | null; closesBeforeS?: boolean } = {}) {
  const st = { open: false, at: LEVELS.indexOf(o.start ?? "high"), statusline: o.start ?? "high", profile: o.profile === undefined ? Buffer.from('{\n  "theme": "dark"\n}\n') : o.profile, typed: [] as string[], keys: [] as string[], warned: [] as string[], restored: [] as Array<Buffer | null>, clock: 0, current: true, box: "", erased: 0 };
  const deps: ClaudeEffortSessionDeps = {
    // Closed, the rig's pane after `s`, its input box holding what was typed into it.
    capture: async () => (st.open ? pickerAt(LEVELS[st.at]!) : fixture("after-s").replace("❯\u00a0", `❯\u00a0${st.box}`)),
    type: async (text) => {
      st.typed.push(text);
      if (text === "s" && st.open && o.closesBeforeS) { st.open = false; st.box += "s"; return true; }   // the picker had just closed
      if (text === "s" && st.open) {
        st.open = false;
        if (o.confirms !== false) st.statusline = LEVELS[st.at]!;
        if (o.onS) st.profile = o.onS(st.profile);
      }
      return true;
    },
    key: async (key) => {
      st.keys.push(key);
      if (key === "Enter" && st.typed.at(-1) === "/effort" && o.opens !== false) st.open = true;
      if (key === "Escape") st.open = false;
      if (st.open && o.moves !== false && key === "Left") st.at = Math.max(0, st.at - 1);
      if (st.open && o.moves !== false && key === "Right") st.at = Math.min(LEVELS.length - 1, st.at + 1);
      return true;
    },
    statuslineLevel: () => st.statusline,
    readProfileSettings: () => st.profile,
    writeProfileSettings: (bytes) => { st.restored.push(bytes); st.profile = bytes; },
    erase: async (n) => { st.erased += n; st.box = st.box.slice(0, -n); return true; },
    current: () => st.current,
    sleep: async () => {},
    now: () => (st.clock += 10),
    warn: (_f, m) => { st.warned.push(m); },
  };
  return { st, deps };
}
const fast = { pickerMs: 100, sliderMs: 100, statuslineMs: 100, pollMs: 1 };

describe("runClaudeEffortSession: this session only, never the profile's default", () => {
  it("opens the picker, moves from the marked level to the one asked, presses s; the statusline confirms; the profile untouched", async () => {
    const c = fakeCli({ start: "high" });
    const before = c.st.profile;
    expect(await runClaudeEffortSession("low", c.deps, fast)).toEqual({ outcome: "switched", restored: false });
    expect([c.st.typed, c.st.keys]).toEqual([["/effort", "s"], ["Enter", "Left", "Left"]]);
    expect([c.st.profile, c.st.restored, c.st.warned]).toEqual([before, [], []]);
    expect(c.st.typed.some(t => /^\/effort \w/.test(t))).toBe(false);                                     // never `/effort <level>`
  });
  it("the profile's effort keys changed during the change: only those put back, and said so; every other change stays (Fable on #5217)", async () => {
    // The CLI saved the level, and someone else (another agent's /model, the user's own session) changed the theme meanwhile.
    const c = fakeCli({ start: "medium", profile: Buffer.from('{\n  "theme": "dark",\n  "modelSettings": {\n    "claude-haiku-5-5": { "effortLevel": "xhigh" }\n  }\n}\n'),
      onS: () => Buffer.from('{"theme":"light","model":"opus","modelSettings":{"claude-haiku-5-5":{"effortLevel":"xhigh"},"claude-opus-5-5":{"effortLevel":"max"}}}') });
    expect(await runClaudeEffortSession("max", c.deps, fast)).toEqual({ outcome: "switched", restored: true });
    expect(JSON.parse(c.st.profile!.toString())).toEqual({ theme: "light", model: "opus", modelSettings: { "claude-haiku-5-5": { effortLevel: "xhigh" } } });
    expect(c.st.warned).toEqual(["Claude effort change: the profile's effort setting changed during the change; put back as it was"]);
    // Someone else's change alone (no effort key moved): nothing written.
    const other = fakeCli({ start: "medium", onS: () => Buffer.from('{"theme":"light"}') });
    expect(await runClaudeEffortSession("max", other.deps, fast)).toEqual({ outcome: "switched", restored: false });
    expect([other.st.restored, other.st.profile!.toString(), other.st.warned]).toEqual([[], '{"theme":"light"}', []]);
    // There was none, and only the CLI's effort is in it now: none again.
    const none = fakeCli({ start: "high", profile: null, onS: () => Buffer.from('{"modelSettings":{"claude-opus-5-5":{"effortLevel":"low"}}}') });
    expect(await runClaudeEffortSession("low", none.deps, fast)).toEqual({ outcome: "switched", restored: true });
    expect([none.st.restored, none.st.profile]).toEqual([[null], null]);
    // A file that does not read as JSON now: left as it is, said so.
    const bad = fakeCli({ start: "high", onS: () => Buffer.from('{"theme": "dark",') });
    expect(await runClaudeEffortSession("low", bad.deps, fast)).toEqual({ outcome: "switched", restored: false });
    expect([bad.st.restored, bad.st.warned]).toEqual([[], ["Claude effort change: the profile's settings.json changed and does not read as JSON; left as it is"]]);
  });
  it("revertEffortKeys: the effort keys as before, top-level and per model; every other key as now", () => {
    const j = (o: unknown) => Buffer.from(JSON.stringify(o));
    const w = (r: ReturnType<typeof revertEffortKeys>) => ("write" in r ? (r.write === null ? null : JSON.parse(r.write.toString())) : r.keep);
    expect(w(revertEffortKeys(j({ effortLevel: "high", a: 1 }), j({ effortLevel: "low", a: 2 })))).toEqual({ effortLevel: "high", a: 2 });
    expect(w(revertEffortKeys(j({ a: 1 }), j({ effortLevel: "low", a: 1 })))).toEqual({ a: 1 });
    expect(w(revertEffortKeys(j({ modelSettings: { m: { effortLevel: "high", x: 1 } } }), j({ modelSettings: { m: { effortLevel: "low", x: 2 } } })))).toEqual({ modelSettings: { m: { effortLevel: "high", x: 2 } } });
    expect(w(revertEffortKeys(j({ modelSettings: { m: { x: 1 } } }), j({ modelSettings: { m: { x: 1, effortLevel: "low" }, n: { effortLevel: "max" } } })))).toEqual({ modelSettings: { m: { x: 1 } } });
    expect(w(revertEffortKeys(j({ a: 1 }), j({ a: 2 })))).toBe("unchanged");
    expect(w(revertEffortKeys(j({ a: 1 }), Buffer.from("[1]")))).toBe("unparsable");
    expect(w(revertEffortKeys(j({ a: 1 }), j({ modelSettings: "x" })))).toBe("unparsable");
    expect(w(revertEffortKeys(null, j({ effortLevel: "low" })))).toBeNull();
    expect(w(revertEffortKeys(null, j({ effortLevel: "low", theme: "x" })))).toEqual({ theme: "x" });
  });
  it("no picker (another CLI build): not confirmed, nothing more pressed, the profile as it was", async () => {
    const c = fakeCli({ opens: false });
    expect(await runClaudeEffortSession("low", c.deps, fast)).toEqual({ outcome: "not_confirmed", reason: "picker", restored: false });
    expect([c.st.typed, c.st.keys]).toEqual([["/effort"], ["Enter"]]);
  });
  it("a slider that does not reach the level, or a level it does not offer: closed with Escape, s never pressed", async () => {
    const stuck = fakeCli({ moves: false });
    expect(await runClaudeEffortSession("low", stuck.deps, fast)).toEqual({ outcome: "not_confirmed", reason: "slider", restored: false });
    expect([stuck.st.typed, stuck.st.keys.at(-1), stuck.st.open]).toEqual([["/effort"], "Escape", false]);
    const ultra = fakeCli();
    expect(await runClaudeEffortSession("ultra", ultra.deps, fast)).toEqual({ outcome: "not_confirmed", reason: "slider", restored: false });
    expect([ultra.st.typed, ultra.st.keys]).toEqual([["/effort"], ["Enter", "Escape"]]);
  });
  it("the statusline never names the level: not confirmed (the fleet restarts the agent when idle)", async () => {
    const c = fakeCli({ confirms: false });
    expect(await runClaudeEffortSession("low", c.deps, fast)).toEqual({ outcome: "not_confirmed", reason: "statusline", restored: false });
    expect([c.st.keys.includes("Escape"), c.st.erased]).toEqual([false, 0]);                              // the picker had closed; the box empty
  });
  it("the picker closed just before the `s` (Fable on #5217): the `s` in the input box is taken back", async () => {
    const c = fakeCli({ closesBeforeS: true });
    expect(await runClaudeEffortSession("low", c.deps, fast)).toEqual({ outcome: "not_confirmed", reason: "statusline", restored: false });
    expect([c.st.erased, c.st.box]).toEqual([1, ""]);
  });
  it("a pane that is no longer this launch's: nothing typed", async () => {
    const c = fakeCli();
    c.st.current = false;
    expect(await runClaudeEffortSession("low", c.deps, fast)).toEqual({ outcome: "not_confirmed", reason: "gone", restored: false });
    expect([c.st.typed, c.st.keys]).toEqual([[], []]);
  });
});

function claudeDaemon() {
  mkdirSync(join(dir, "inst"), { recursive: true });
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger } as any;
  const d: any = new Daemon("c", {
    working_directory: dir, backend: "muse", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
  } as any, join(dir, "inst"), false, new MuseBackend(join(dir, "inst")), undefined, logger);
  d.tmux = { isWindowAlive: async () => true, capturePane: async () => "", sendSpecialKey: async () => true, sendKeys: async () => true, getWindowId: () => "@1" };
  // The profile's config dir: a scratch one, never this machine's.
  mkdirSync(join(dir, "cfg"), { recursive: true });
  d.claudeConfigDir = () => join(dir, "cfg");
  const broadcast: any[] = [];
  d.ipcServer = { broadcast: (m: unknown) => broadcast.push(m), send: () => {} };
  return { d, broadcast };
}

describe("the daemon: the next idle, under the paste lock; a newer change replaces a waiting one", () => {
  it("idle: runs once and answers with the request's id; the statusline and the profile's settings.json are this instance's", async () => {
    session.real = false; session.answer = { outcome: "switched", restored: false };
    const { d, broadcast } = claudeDaemon();
    d.isPaneAuthoritativelyIdle = async () => true;
    d.handleClaudeEffortSession({ id: "effort-0001aaaa", level: "low" });
    await vi.waitFor(() => expect(broadcast).toHaveLength(1));
    expect(broadcast).toEqual([{ type: "runtime_switch_result", id: "effort-0001aaaa", outcome: "switched", restored: false }]);
    const deps = session.calls[0]!.deps;
    writeFileSync(join(dir, "inst", "statusline.json"), JSON.stringify({ effort: { level: "low" } }));
    writeFileSync(join(dir, "cfg", "settings.json"), "{}\n");
    expect([session.calls[0]!.level, deps.statuslineLevel(), deps.readProfileSettings().toString()]).toEqual(["low", "low", "{}\n"]);
    deps.writeProfileSettings(Buffer.from('{"a":1}'));
    expect(readFileSync(join(dir, "cfg", "settings.json"), "utf8")).toBe('{"a":1}');
    deps.writeProfileSettings(null);
    expect([existsSync(join(dir, "cfg", "settings.json")), deps.readProfileSettings()]).toEqual([false, null]);
    // Never through a symlink (Fable on #5217): refused, its target untouched.
    writeFileSync(join(dir, "target.json"), "{}");
    symlinkSync(join(dir, "target.json"), join(dir, "cfg", "settings.json"));
    expect(() => deps.writeProfileSettings(Buffer.from('{"a":2}'))).toThrow(/symlink/);
    expect(readFileSync(join(dir, "target.json"), "utf8")).toBe("{}");
  });
  it("a request for another launch (Fable's mutant d-launch-off): the pane relaunched while it waited → not typed, answered gone", async () => {
    vi.useFakeTimers();
    session.real = false; session.answer = { outcome: "switched", restored: false };
    const { d, broadcast } = claudeDaemon();
    let owner = { bootId: "b", spawnGeneration: 1, launchAttempt: 1, launchFenceEpoch: 0 };
    d.interactionOwner = () => owner;
    let idle = false;
    d.isPaneAuthoritativelyIdle = async () => idle;
    d.handleClaudeEffortSession({ id: "effort-0004dddd", level: "low" });
    await vi.advanceTimersByTimeAsync(2_000);
    owner = { ...owner, spawnGeneration: 2 };                                                               // relaunched meanwhile
    idle = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(broadcast).toHaveLength(1));
    expect([session.calls, broadcast]).toEqual([[], [{ type: "runtime_switch_result", id: "effort-0004dddd", outcome: "not_sent", reason: "gone" }]]);
  });
  it("busy: nothing typed until the pane is idle; a newer change while waiting replaces it (answered as superseded)", async () => {
    vi.useFakeTimers();
    session.real = false; session.answer = { outcome: "switched", restored: false };
    const { d, broadcast } = claudeDaemon();
    let idle = false;
    d.isPaneAuthoritativelyIdle = async () => idle;
    d.handleClaudeEffortSession({ id: "effort-0001aaaa", level: "low" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect([session.calls.length, broadcast]).toEqual([0, []]);
    d.handleClaudeEffortSession({ id: "effort-0002bbbb", level: "max" });
    expect(broadcast).toEqual([{ type: "runtime_switch_result", id: "effort-0001aaaa", outcome: "not_sent", reason: "superseded" }]);
    idle = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(broadcast).toHaveLength(2));
    expect(session.calls.map(c => c.level)).toEqual(["max"]);
    expect(broadcast[1]).toEqual({ type: "runtime_switch_result", id: "effort-0002bbbb", outcome: "switched", restored: false });
  });
  it("a pane replaced while it waited (Fable's d-tmux-same-off): not typed, answered gone", async () => {
    vi.useFakeTimers();
    session.real = false; session.answer = { outcome: "switched", restored: false };
    const { d, broadcast } = claudeDaemon();
    let idle = false;
    d.isPaneAuthoritativelyIdle = async () => idle;
    d.handleClaudeEffortSession({ id: "effort-0005eeee", level: "low" });
    await vi.advanceTimersByTimeAsync(2_000);
    d.tmux = { ...d.tmux };                                                                                  // another pane now
    idle = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(broadcast).toHaveLength(1));
    expect([session.calls, broadcast]).toEqual([[], [{ type: "runtime_switch_result", id: "effort-0005eeee", outcome: "not_sent", reason: "gone" }]]);
  });
  it("a turn that starts between the idle check and the paste lock (Fable's d-relock-idle-off): the picker waits for the next idle", async () => {
    vi.useFakeTimers();
    session.real = false; session.answer = { outcome: "switched", restored: false };
    const { d, broadcast } = claudeDaemon();
    const answers = [true, false];                                                                           // idle off the lock, busy under it
    let later = false;
    d.isPaneAuthoritativelyIdle = async () => (answers.length ? answers.shift()! : later);
    d.handleClaudeEffortSession({ id: "effort-0006ffff", level: "low" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect([session.calls.length, broadcast]).toEqual([0, []]);
    later = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(broadcast).toHaveLength(1));
    expect([session.calls.length, broadcast[0]]).toEqual([1, { type: "runtime_switch_result", id: "effort-0006ffff", outcome: "switched", restored: false }]);
  });
  it("replaced while its picker runs (Fable's d-mine-after-off): the old run neither answers nor clears the newer request, which then runs", async () => {
    session.real = false;
    const { d, broadcast } = claudeDaemon();
    d.isPaneAuthoritativelyIdle = async () => true;
    let finishOld!: () => void;
    session.answer = (level: string) => (level === "low"
      ? new Promise(resolve => { finishOld = () => resolve({ outcome: "switched", restored: false }); })
      : { outcome: "switched", restored: false });
    d.handleClaudeEffortSession({ id: "effort-0007aaaa", level: "low" });
    await vi.waitFor(() => expect(session.calls).toHaveLength(1));                                         // the old one's picker is up
    d.handleClaudeEffortSession({ id: "effort-0008bbbb", level: "max" });
    finishOld();
    await vi.waitFor(() => expect(session.calls).toHaveLength(2));
    await vi.waitFor(() => expect(broadcast).toHaveLength(2));
    expect(broadcast).toEqual([
      { type: "runtime_switch_result", id: "effort-0007aaaa", outcome: "not_sent", reason: "superseded" },
      { type: "runtime_switch_result", id: "effort-0008bbbb", outcome: "switched", restored: false },
    ]);
    expect([session.calls.map(c => c.level), d.claudeEffortSessionPending]).toEqual([["low", "max"], null]);
  });
  it("a request that is not one: no id, nothing; a level that is not a word, refused without typing", async () => {
    session.real = false;
    const { d, broadcast } = claudeDaemon();
    d.isPaneAuthoritativelyIdle = async () => true;
    d.handleClaudeEffortSession({ id: "x", level: "low" });
    d.handleClaudeEffortSession({ id: "effort-0003cccc", level: "low; rm" });
    expect([broadcast, session.calls]).toEqual([[{ type: "runtime_switch_result", id: "effort-0003cccc", outcome: "not_sent", reason: "command" }], []]);
  });
});

describe("applyEffort on a Claude agent: its own effort, never the profile's", () => {
  function fleet(answer: unknown | "silent", instances: Record<string, unknown> = { cc: { backend: "claude-code", working_directory: dir } }) {
    const configPath = join(dir, "fleet.yaml");
    writeFileSync(configPath, yaml.dump({ defaults: {}, instances }));
    const fm: any = new FleetManager(dir);
    fm.loadConfig(configPath);
    const sent: any[] = [];
    const send = vi.fn((m: any) => { sent.push(m); if (m.type === "claude_effort_session" && answer !== "silent") queueMicrotask(() => fm.runtimeSwitchWaiters.get(m.id)?.(answer)); return true; });
    for (const name of ["cc", "room"]) fm.instanceIpcClients.set(name, { connected: true, send } as never);
    fm.restartSingleInstance = vi.fn(async () => {});
    let state = "idle";
    fm.getInstanceExecutionState = () => state;
    const saved = () => (yaml.load(readFileSync(configPath, "utf-8")) as any).instances.cc;
    return { fm, sent, saved, setState: (s: string) => { state = s; } };
  }
  it("confirmed in its session: no restart, saved, and `/effort <level>` is never typed", async () => {
    const f = fleet({ outcome: "switched", restored: false });
    expect(await f.fm.applyEffort("cc", "low")).toMatch(/Set cc effort to `low` in its running session \(no restart\)/);
    expect(f.sent).toEqual([expect.objectContaining({ type: "claude_effort_session", level: "low" })]);
    expect(f.sent.some((m: any) => m.type === "raw_paste")).toBe(false);
    expect([f.fm.restartSingleInstance.mock.calls.length, f.saved().effort]).toEqual([0, "low"]);
  });
  it("not confirmed and idle: restarted now (the launch carries the saved effort), said why", async () => {
    const f = fleet({ outcome: "not_confirmed", reason: "picker", restored: false });
    expect(await f.fm.applyEffort("cc", "medium")).toMatch(/Set cc effort to `medium` and restarted: Claude Code did not confirm the switch in place/);
    expect([f.fm.restartSingleInstance.mock.calls.length, f.saved().effort]).toEqual([1, "medium"]);
  });
  it("not confirmed while a turn runs: never restarted mid-turn — at its next idle", async () => {
    vi.useFakeTimers();
    const f = fleet({ outcome: "not_confirmed", reason: "statusline", restored: false });
    f.setState("working");
    expect(await f.fm.applyEffort("cc", "high")).toMatch(/Saved effort `high` for cc\. It takes effect when cc is next idle\./);
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_IDLE_POLL_MS * 3);
    expect(f.fm.restartSingleInstance).not.toHaveBeenCalled();
    f.setState("idle");
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_IDLE_POLL_MS + 10);
    expect(f.fm.restartSingleInstance).toHaveBeenCalledTimes(1);
  });
  it("a session busy past the reply's wait: told it takes effect at the next idle; a later confirmation restarts nothing", async () => {
    vi.useFakeTimers();
    const f = fleet("silent");
    const reply = f.fm.applyEffort("cc", "xhigh");
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_REPLY_MS + 10);
    expect(await reply).toMatch(/Saved effort `xhigh` for cc\. It takes effect when cc is next idle\./);
    f.fm.runtimeSwitchWaiters.get(f.sent[0].id)?.({ outcome: "switched", restored: false });
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_IDLE_POLL_MS * 2);
    expect(f.fm.restartSingleInstance).not.toHaveBeenCalled();
  });
  it("a restart waiting for the next idle: not for an agent replaced meanwhile (Fable's f-pin-off), nor when a newer one took its place (f-latest-off)", async () => {
    vi.useFakeTimers();
    const f = fleet({ outcome: "switched", restored: false });
    f.setState("working");
    let pinned = true;
    expect(await f.fm.restartClaudeWhenIdle("cc", () => pinned)).toBe(false);
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_IDLE_POLL_MS * 2);
    pinned = false;                                                                                          // the agent was replaced
    f.setState("idle");
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_IDLE_POLL_MS * 3);
    expect(f.fm.restartSingleInstance).not.toHaveBeenCalled();
    f.setState("working");
    expect(await f.fm.restartClaudeWhenIdle("cc", () => true)).toBe(false);
    expect(await f.fm.restartClaudeWhenIdle("cc", () => true)).toBe(false);                                // the newer one takes its place
    f.setState("idle");
    await vi.advanceTimersByTimeAsync(CLAUDE_EFFORT_IDLE_POLL_MS * 3);
    expect(f.fm.restartSingleInstance).toHaveBeenCalledTimes(1);
  });
  it("a ClassicBot room (its launch does not carry the effort): not confirmed is said, never restarted into the old one", async () => {
    const f = fleet({ outcome: "not_confirmed", reason: "picker", restored: false });
    expect(await f.fm.applyClaudeEffortInSession("room", "low")).toMatch(/room didn't apply effort `low` in its running session, so nothing changed/);
    expect(f.fm.restartSingleInstance).not.toHaveBeenCalled();
  });
});
