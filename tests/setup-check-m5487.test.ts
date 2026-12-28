/** M-5487: setup is complete once the first agent has really answered. The progress file, the shared check, and the command line's ending. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETUP_ANSWER_MS, SETUP_PROBLEM_HOLD_MS, SETUP_READY_MS, SetupCheck, setupLine, setupProblem, type SetupCheckHost, type SetupCheckReason, type SetupCheckView } from "../src/setup-check.js";
import { SETUP_PROGRESS_FILE, beginSetup, dropAnswers, noteAnswered, readSetupProgress, saveAnswers, setupUnfinished, type SavedPlatform } from "../src/setup-progress.js";
import { finishSetup, reasonLine } from "../src/setup-finish.js";
import { getLocale, setLocale, t } from "../src/locale.js";
import { FleetManager } from "../src/fleet-manager.js";
import { readPauseReason, writePausedLogin, writePausedMarker } from "../src/pause-marker.js";

const dirs: string[] = [], locale = getLocale();
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "m5487-")); dirs.push(d); return d; };
const raw = (dir: string) => readFileSync(join(dir, SETUP_PROGRESS_FILE), "utf8");
afterEach(() => { setLocale(locale); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("the progress file", () => {
  const telegram: SavedPlatform = { type: "telegram", tokenEnvName: "AGEND_BOT_TOKEN", botUsername: "demo_bot", groupId: "-100", userId: "7" };
  it("is owner-only and never holds a token, whatever it is given", () => {
    const dir = scratch(); beginSetup(dir, "quickstart");
    saveAnswers(dir, { mode: "bot", platforms: [{ ...telegram, token: "123:SECRET" } as SavedPlatform] });
    expect(raw(dir)).not.toMatch(/SECRET|"token"/); expect(statSync(join(dir, SETUP_PROGRESS_FILE)).mode & 0o777).toBe(0o600);
    expect(readSetupProgress(dir)!.answers).toEqual({ mode: "bot", platforms: [telegram] });
  });
  it("adds up answer by answer, and lets them go when the files are written or the agent has answered", () => {
    const dir = scratch(); beginSetup(dir, "quickstart");
    saveAnswers(dir, { mode: "web" }); saveAnswers(dir, { backend: "claude-code" }); saveAnswers(dir, { projectRoots: [] });
    expect(readSetupProgress(dir)!.answers).toEqual({ mode: "web", backend: "claude-code", projectRoots: [] });
    dropAnswers(dir); expect(readSetupProgress(dir)!.answers).toBeUndefined(); expect(setupUnfinished(readSetupProgress(dir))).toBe(true);
    noteAnswered(dir); expect(setupUnfinished(readSetupProgress(dir))).toBe(false);
    saveAnswers(dir, { mode: "bot" }); expect(readSetupProgress(dir)!.answers).toBeUndefined();
  });
  it("a fleet set up before this version has none and never counts as unfinished; nothing is written for it", () => {
    const dir = scratch(); saveAnswers(dir, { mode: "web" }); noteAnswered(dir);
    expect(readSetupProgress(dir)).toBeNull(); expect(setupUnfinished(null)).toBe(false); expect(() => raw(dir)).toThrow();
  });
  it.each(["", "{", "[]", '{"v":2,"startedAt":"2026-12-24T00:00:00Z","by":"init"}', '{"v":1,"startedAt":"soon","by":"init"}', '{"v":1,"startedAt":"2026-12-24T00:00:00Z","by":"x"}'])("a file that cannot be used is no setup: %j", text => {
    const dir = scratch(); writeFileSync(join(dir, SETUP_PROGRESS_FILE), text); expect(readSetupProgress(dir)).toBeNull();
  });
  it("answers of the wrong shape are left out one by one", () => {
    const dir = scratch(); writeFileSync(join(dir, SETUP_PROGRESS_FILE), JSON.stringify({ v: 1, startedAt: "2026-12-24T00:00:00Z", by: "quickstart", answers: { mode: "fax", backend: "claude-code",
      agent: { name: "" }, channels: ["telegram", "icq"], projectRoots: [1], platforms: [{ ...telegram, tokenEnvName: "bad name" }, telegram] } }));
    expect(readSetupProgress(dir)!.answers).toEqual({ backend: "claude-code", platforms: [telegram] });
  });
});

describe("the check", () => {
  /** A fleet in which time passes only while the check sleeps. */
  function fleet(over: Partial<SetupCheckHost> = {}, script: (ms: number, f: { answered: boolean; needs: string[]; status: string; ready: boolean }) => void = () => {}) {
    const dir = scratch(); beginSetup(dir, "quickstart", new Date(1_000));
    const now = { ms: 0 }, f = { answered: false, needs: [] as string[], status: "running", ready: true };
    const host: SetupCheckHost = { dataDir: dir, current: () => true, firstAgent: () => "general", status: () => f.status as "running", startFailed: () => false, prepare: vi.fn(async () => {}), signIn: vi.fn(async () => "unknown" as const), ready: () => f.ready, needsYou: () => f.needs,
      answeredSince: vi.fn(() => f.answered), send: vi.fn(async () => true), now: () => now.ms, sleep: async ms => { now.ms += ms; script(now.ms, f); }, log: vi.fn(), ...over };
    return { dir, now, f, host, check: new SetupCheck(host) };
  }
  it("the status frame names an unfinished setup and post-answer panel until dismissed; Later and Dismiss are kept on the host", () => {
    const x = fleet(); expect(x.check.frame()).toEqual({ setup: { agent: "general", later: false } });
    x.check.later(); expect(x.check.frame()).toEqual({ setup: { agent: "general", later: true } }); expect(readSetupProgress(x.dir)!.laterAt).toEqual(expect.any(String));
    x.f.answered = true; expect(x.check.frame()).toEqual({ setup: { agent: "general", later: false, answered: true } });
    x.check.dismiss(); expect(x.check.frame()).toEqual({}); expect(readSetupProgress(x.dir)!.dismissedAt).toEqual(expect.any(String));
    expect(new SetupCheck({ ...x.host, dataDir: scratch() }).frame()).toEqual({});
  });
  it("the dashboard's sentences are the command line's own, in both languages", () => {
    for (const locale of ["en", "zh-TW"] as const) {
      setLocale(locale);
      for (const reason of ["signin", "usage_limit", "attention", "stopped", "not_ready", "send_failed", "no_answer", "no_agent"] as const) expect(setupLine(locale, { state: "failed", agent: "a1", reason })).toBe(reasonLine(reason, "a1"));
      expect(setupLine(locale, { state: "open", agent: "a1" })).toBe(t("setup.check.offer", "a1")); expect(setupLine(locale, { state: "answered", agent: "a1" })).toBe(t("setup.check.answered", "a1") + (locale === "zh-TW" ? "" : " ") + t("setup.check.complete"));
    }
  });
  it("asks once, and an answer makes setup complete", async () => {
    const x = fleet({}, (ms, f) => { f.answered = ms >= 20_000; });
    expect(x.check.view()).toEqual({ state: "open", agent: "general" });
    x.check.start(); x.check.start(); await x.check.settled();
    expect(x.host.send).toHaveBeenCalledOnce(); expect(x.check.view()).toEqual({ state: "answered", agent: "general" });
    expect(readSetupProgress(x.dir)).toMatchObject({ askedAt: expect.any(String), answeredAt: expect.any(String) });
    expect(x.host.answeredSince).toHaveBeenCalledWith("general", 1_000);
  });
  it("sends nothing when the agent has already answered since setup began (the person wrote first)", async () => {
    const x = fleet(); x.f.answered = true;
    expect(x.check.start()).toEqual({ state: "answered", agent: "general" }); expect(x.host.send).not.toHaveBeenCalled();
  });
  it("waits for a slow start before it asks", async () => {
    const x = fleet({}, (ms, f) => { f.ready = ms >= 60_000; f.answered = ms >= 70_000; }); x.f.ready = false;
    x.check.start(); expect(x.check.view()).toEqual({ state: "waiting", agent: "general" }); expect(x.host.send).not.toHaveBeenCalled();
    await x.check.settled(); expect(x.host.send).toHaveBeenCalledOnce(); expect(x.check.view().state).toBe("answered");
  });
  it.each<[string[], string, SetupCheckReason]>([[["backend_signin"], "running", "signin"], [["dialog", "login"], "running", "signin"], [["usage_limit"], "running", "usage_limit"],
    [["backend_missing"], "stopped", "stopped"], [[], "crashed", "stopped"], [["permission"], "running", "attention"]])("%j, %s: says %s, and sends nothing", async (needs, status, reason) => {
    const x = fleet(); Object.assign(x.f, { needs, status }); x.check.start(); await x.check.settled();
    expect(x.check.view()).toEqual({ state: "failed", agent: "general", reason }); expect(x.host.send).not.toHaveBeenCalled(); expect(x.now.ms).toBeLessThan(SETUP_PROBLEM_HOLD_MS + 3_000);
    expect(setupUnfinished(readSetupProgress(x.dir))).toBe(true);
  });
  it("a CLI that ends at its start because it has no sign-in: said at once, not after 3 minutes, and not as 'isn't running'", async () => {
    const x = fleet({ startFailed: () => true, signIn: vi.fn(async () => "invalid" as const) }); Object.assign(x.f, { status: "stopped", ready: false }); x.check.start(); await x.check.settled();
    expect(x.check.view()).toEqual({ state: "failed", agent: "general", reason: "signin" }); expect(x.now.ms).toBeLessThan(5_000);
    expect(x.host.prepare).toHaveBeenCalledExactlyOnceWith("general"); expect(x.host.send).not.toHaveBeenCalled();
  });
  it("after the sign-in, continuing starts the agent now rather than at its next automatic try", async () => {
    let failedStart = true; const x = fleet({ startFailed: () => failedStart, prepare: vi.fn(async () => { failedStart = false; }) }, (ms, f) => { f.ready = ms >= 4_000; f.answered = ms >= 9_000; });
    Object.assign(x.f, { status: "stopped", ready: false }); x.check.start(); await x.check.settled(); expect(x.check.view().state).toBe("answered"); expect(x.host.prepare).toHaveBeenCalledOnce();
  });
  it("a failed start with a sign-in is waited for, then 'isn't running'; a sign-in check that throws changes nothing", async () => {
    const x = fleet({ startFailed: () => true, signIn: vi.fn(async () => { throw Error("x"); }) }); Object.assign(x.f, { status: "stopped", ready: false }); x.check.start(); await x.check.settled();
    expect(x.check.view()).toMatchObject({ reason: "stopped" }); expect(x.now.ms).toBeGreaterThanOrEqual(SETUP_READY_MS);
  });
  it("a crashed agent without a sign-in: the sign-in is named", async () => {
    const x = fleet({ signIn: vi.fn(async () => "invalid" as const) }); Object.assign(x.f, { status: "crashed", ready: false }); x.check.start(); await x.check.settled(); expect(x.check.view()).toMatchObject({ reason: "signin" });
  });
  it("an agent that is up is never asked for its sign-in: some CLIs run without one", async () => {
    const x = fleet({ signIn: vi.fn(async () => "invalid" as const) }, (ms, f) => { f.answered = ms >= 9_000; }); x.check.start(); await x.check.settled(); expect(x.check.view().state).toBe("answered"); expect(x.host.signIn).not.toHaveBeenCalled();
  });
  it("signed in while 'Needs you' still says otherwise: it waits for that to clear, and asks", async () => {
    const x = fleet({ signIn: vi.fn(async () => "valid" as const) }, (ms, f) => { f.needs = ms < 50_000 ? ["backend_signin"] : []; f.answered = ms >= 60_000; }); x.f.needs = ["backend_signin"];
    x.check.start(); await x.check.settled(); expect(x.check.view().state).toBe("answered"); expect(x.host.send).toHaveBeenCalledOnce();
  });
  describe("another first agent", () => {
    const swap = (over: Partial<SetupCheckHost> = {}, script?: Parameters<typeof fleet>[1]) => { const at = { agent: "a" as string | null }; return Object.assign(fleet({ firstAgent: () => at.agent, ...over }, script), { at }); };
    it("replaced after a failed check, without a fleet restart: the view names the new one, and so does the next attempt", async () => {
      const x = swap(); x.check.start(); await x.check.settled(); expect(x.check.view()).toEqual({ state: "failed", agent: "a", reason: "no_answer" });
      x.at.agent = "b"; expect(x.check.view()).toEqual({ state: "open", agent: "b" });
      expect(x.check.start("b")).toEqual({ state: "waiting", agent: "b" }); await x.check.settled(); expect(vi.mocked(x.host.send).mock.calls.map(c => c[0])).toEqual(["a", "b"]);
    });
    it("no agent yet, then one is added: said at once, and then it is asked by its name", async () => {
      const x = swap(); x.at.agent = null; expect(x.check.view()).toEqual({ state: "open", agent: null }); expect(x.check.start()).toEqual({ state: "failed", agent: null, reason: "no_agent" }); expect(x.now.ms).toBe(0);
      x.at.agent = "b"; expect(x.check.view()).toEqual({ state: "open", agent: "b" }); x.check.start("b"); await x.check.settled(); expect(vi.mocked(x.host.send).mock.calls.map(c => c[0])).toEqual(["b"]);
    });
    it("the last one removed after a failed check: no name from before", async () => { const x = swap(); x.check.start(); await x.check.settled(); x.at.agent = null; expect(x.check.view()).toEqual({ state: "open", agent: null }); });
    it("replaced between the question and the yes: nothing starts, nothing is sent", () => {
      const x = swap(); x.at.agent = "b"; expect(x.check.start("a")).toEqual({ state: "open", agent: "b" }); expect(x.check.view()).toEqual({ state: "open", agent: "b" }); expect(x.host.send).not.toHaveBeenCalled();
    });
    it("replaced while it is waited for: the new one gets no message the person didn't agree to", async () => {
      const x = swap({ ready: () => x.now.ms >= 10_000 }, ms => { if (ms >= 5_000) x.at.agent = "b"; }); x.check.start("a"); await x.check.settled();
      expect(x.host.send).not.toHaveBeenCalled(); expect(x.check.view()).toEqual({ state: "open", agent: "b" });
    });
  });
  it("a screen that only looks like a problem while the CLI starts does not end the wait", async () => {
    const x = fleet({}, (ms, f) => { f.needs = ms < 3_000 ? ["dialog"] : []; f.answered = ms >= 9_000; }); x.f.needs = ["dialog"];
    x.check.start(); await x.check.settled(); expect(x.check.view().state).toBe("answered");
  });
  it("a limit hit while answering is named, not 'no answer'", async () => {
    const x = fleet({}, (ms, f) => { if (ms >= 4_000) f.needs = ["usage_limit"]; }); x.check.start(); await x.check.settled();
    expect(x.check.view()).toMatchObject({ state: "failed", reason: "usage_limit" }); expect(x.host.send).toHaveBeenCalledOnce();
  });
  it("gives up after 3 minutes without an answer; one that comes later still completes setup, and nothing is sent again", async () => {
    const x = fleet(); x.check.start(); await x.check.settled();
    expect(x.check.view()).toEqual({ state: "failed", agent: "general", reason: "no_answer" }); expect(x.now.ms).toBeGreaterThanOrEqual(SETUP_ANSWER_MS);
    x.f.answered = true; expect(x.check.view()).toEqual({ state: "answered", agent: "general" }); expect(x.host.send).toHaveBeenCalledOnce();
  });
  it("asks again only when the person starts it again", async () => {
    const x = fleet(); x.check.start(); await x.check.settled(); x.check.start(); await x.check.settled(); expect(x.host.send).toHaveBeenCalledTimes(2);
  });
  it.each<[string, Partial<SetupCheckHost>, SetupCheckReason]>([["no agent", { firstAgent: () => null }, "no_agent"], ["never ready", { ready: () => false }, "not_ready"],
    ["refused", { send: async () => false }, "send_failed"], ["a send that throws", { send: async () => { throw Error("x"); } }, "send_failed"], ["shutting down", { current: () => false }, "stopped"]])("%s", async (_n, over, reason) => {
    const x = fleet(over); x.check.start(); await x.check.settled(); expect(x.check.view()).toMatchObject({ state: "failed", reason }); expect(x.now.ms).toBeLessThanOrEqual(SETUP_READY_MS + 2_000);
  });
  it("is nothing for a fleet that was set up before", () => {
    const x = fleet(); rmSync(join(x.dir, SETUP_PROGRESS_FILE)); expect(x.check.start()).toEqual({ state: "none" }); expect(x.host.send).not.toHaveBeenCalled();
  });
  it("an agent that isn't signed in is told so, also when more is wrong", () => expect(setupProblem("crashed", ["usage_limit", "stale_auth"])).toBe("signin"));
});

describe("continuing after a sign-in, in the real fleet", () => {
  /** The fleet's own pause file, pause login and lift; only the CLI's word on its sign-in is played. */
  function paused(verdicts: string[], reason: "auth" | "operator" = "auth") {
    const dir = scratch(), fm = new FleetManager(dir) as any, home = fm.getInstanceDir("helper"); fleets.push(fm); mkdirSync(home, { recursive: true });
    fm.fleetConfig = { defaults: { backend: "claude-code" }, channels: [], instances: { helper: { working_directory: join(dir, "w") } } };
    writePausedMarker(home, 1_000, reason); writePausedLogin(home, { backend: "claude-code", profile: null });
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(true); const forget = vi.spyOn(fm.lifecycle, "forgetAuthVerdict"), ask = vi.spyOn(fm.lifecycle, "verifyBackendAuth").mockImplementation(async () => (verdicts.length > 1 ? verdicts.shift() : verdicts[0]) as never);
    return { home, forget, ask, prepare: () => fm.setupCheck().host.prepare("helper") as Promise<void> };
  }
  const fleets: any[] = [];
  afterEach(() => { for (const fm of fleets.splice(0)) { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); } });
  it("the pause for the sign-in ends once the CLI is signed in again, with the same login: the next message wakes the agent", async () => {
    const x = paused(["valid"]); await x.prepare(); expect(readPauseReason(x.home)).toBe("idle");
    expect(x.forget.mock.invocationCallOrder[0]).toBeLessThan(x.ask.mock.invocationCallOrder[0]!);   // never the answer from before the sign-in
  });
  it.each(["invalid", "unknown"])("%s: it stays", async verdict => { const x = paused([verdict]); await x.prepare(); expect(readPauseReason(x.home)).toBe("auth"); });
  it("a pause a person chose is not this one's to end", async () => { const x = paused(["valid"], "operator"); await x.prepare(); expect(readPauseReason(x.home)).toBe("operator"); });
});

describe("the ending on the command line", () => {
  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
  function terminal(views: Array<SetupCheckView | null>, answer = "") {
    const dir = scratch(); writeFileSync(join(dir, "web.token"), "tok\n"); const out: string[] = [], calls: string[] = []; let clock = 0;
    const doFetch = vi.fn(async (_url: string, init: { method: string; headers: Record<string, string> }) => { calls.push(init.method); const v = views.length > 1 ? views.shift()! : views[0]!; if (!v) throw Error("refused"); return { ok: true, json: async () => v }; });
    const ask = vi.fn(async () => answer);
    return { out, calls, ask, doFetch, run: (fleetStarting = true, startCommand?: string) => finishSetup({ dataDir: dir, port: 1, command: "agend quickstart", startCommand, say: l => out.push(strip(l)), ask, fetch: doFetch as never, now: () => clock, sleep: async ms => { clock += ms; } }, { fleetStarting }) };
  }
  const G = "general";
  it("says complete only after the answer", async () => {
    setLocale("en"); const x = terminal([null, null, { state: "open", agent: G }, { state: "waiting", agent: G }, { state: "asked", agent: G }, { state: "asked", agent: G }, { state: "answered", agent: G }]);
    expect(await x.run()).toBe("answered"); const text = x.out.join("\n");
    expect(text).toContain("general answered."); expect(text.trimEnd().endsWith("Setup is complete.")).toBe(true); expect(x.calls.filter(m => m === "POST")).toHaveLength(1); expect(x.ask).toHaveBeenCalledOnce();
    expect(x.out.filter(l => l.includes("Asked general"))).toHaveLength(1);
  });
  it("asks for the agent it named; another first agent by then is offered by its own name", async () => {
    setLocale("en"); const x = terminal([{ state: "open", agent: "a" }, { state: "open", agent: "b" }, { state: "waiting", agent: "b" }, { state: "answered", agent: "b" }]); expect(await x.run()).toBe("answered");
    expect(x.ask.mock.calls.map(c => String((c as unknown[])[0]).match(/Ask (\w+) for/)![1])).toEqual(["a", "b"]);
    expect(x.doFetch.mock.calls.filter(c => c[1].method === "POST").map(c => new URL(c[0]).searchParams.get("agent"))).toEqual(["a", "b"]);
  });
  it("no agent at all: says so, and offers nothing to nobody", async () => {
    setLocale("en"); const x = terminal([{ state: "open", agent: null }]); expect(await x.run()).toBe("unfinished"); expect(x.ask).not.toHaveBeenCalled(); expect(x.calls).toEqual(["GET"]); expect(x.out.join("\n")).toContain("There is no agent yet.");
  });
  it("a no sends nothing and says how to finish later", async () => {
    setLocale("en"); const x = terminal([{ state: "open", agent: G }], "n"); expect(await x.run()).toBe("later"); expect(x.calls).toEqual(["GET"]);
    expect(x.out.join("\n")).toContain("run agend quickstart again"); expect(x.out.join("\n")).not.toContain("Setup is complete.");
  });
  const reasons: SetupCheckReason[] = ["no_agent", "signin", "usage_limit", "attention", "stopped", "not_ready", "send_failed", "no_answer"];
  it.each(reasons)("%s: what is missing, that nothing is lost, and how to go on", async reason => {
    for (const lang of ["en", "zh-TW"] as const) {
      setLocale(lang); const x = terminal([{ state: "open", agent: G }, { state: "failed", agent: G, reason }]);
      expect(await x.run()).toBe("unfinished"); const text = x.out.join("\n");
      expect(text).toContain(reasonLine(reason, G)); expect(text).toContain(t("setup.check.unfinished")); expect(text).toContain("agend quickstart"); expect(text).not.toContain(t("setup.check.complete"));
      expect(text).not.toMatch(/setup\.check|\{\d\}/);
    }
  });
  it("AgEnD not running: says so without waiting when nobody has just started it", async () => {
    setLocale("en"); const x = terminal([null]); expect(await x.run(false)).toBe("unfinished"); expect(x.calls).toEqual(["GET"]); expect(x.out.join("\n")).toContain("Start it with agend start.");
  });
  it("after a failed service install it names the start that works (#2356)", async () => {
    setLocale("en"); const x = terminal([null]); expect(await x.run(false, "agend fleet start --direct")).toBe("unfinished"); expect(x.out.join("\n")).toContain("Start it with agend fleet start --direct.");
  });
  it("a fleet that restarts in between is asked again, and a fleet from before says nothing", async () => {
    const x = terminal([{ state: "open", agent: G }, { state: "waiting", agent: G }, null, null, { state: "open", agent: G }, { state: "waiting", agent: G }, { state: "answered", agent: G }]);
    expect(await x.run()).toBe("answered"); expect(x.calls.filter(m => m === "POST")).toHaveLength(2);
    expect(await terminal([{ state: "none" }]).run()).toBe("unavailable");
  });
  it("sends the host token in a header, never in the address", async () => {
    const x = terminal([{ state: "answered", agent: G }]); await x.run(); expect(x.doFetch.mock.calls[0]![0]).toBe("http://127.0.0.1:1/ui/setup-check"); expect(x.doFetch.mock.calls[0]![1].headers).toEqual({ "X-Agend-Token": "tok" });
  });
});
