import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { managedClaudeBinding, probeManagedClaudeSource, proveManagedClaudeSource, refusalLine, SOURCE_CHECK_MS, type ManagedClaudeSpec } from "../src/claude-credential-launch.js";
import { Daemon, startupTotalMs } from "../src/daemon.js";

/** M-5996: the check before a managed Claude start. The stand-in CLI answers from a list, one entry a call. */
const actor = { adapterId: "test", userId: "admin" };
const IN = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" };
let root: string, vault: ClaudeCredentialVault, spec: ManagedClaudeSpec;
const calls = () => existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").length : 0;
/** Each answer: what it prints, with an exit code, after a wait, after a change to a file. */
const answers = (...list: { out?: unknown; raw?: string; code?: number; waitMs?: number; write?: [string, string] }[]) => writeFileSync(join(root, "answers.json"), JSON.stringify(list));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "m5996-"));
  for (const d of ["state", "work", "profile"]) mkdirSync(join(root, d), { mode: 0o700 });
  vault = new ClaudeCredentialVault(join(root, "state"));
  vault.write("spare", 0, "subscription", actor);
  const binary = join(root, "stand-in");
  writeFileSync(binary, `#!${process.execPath}
const fs = require("node:fs"), at = f => require("node:path").join(${JSON.stringify(root)}, f);
fs.appendFileSync(at("calls"), "x"); const list = JSON.parse(fs.readFileSync(at("answers.json"), "utf8")), n = fs.readFileSync(at("calls"), "utf8").length, a = list[Math.min(n, list.length) - 1];
if (a.write) fs.writeFileSync(a.write[0], a.write[1]);
setTimeout(() => { process.stdout.write(a.raw ?? JSON.stringify(a.out)); process.exitCode = a.code ?? 0; }, a.waitMs ?? 0);
`);
  chmodSync(binary, 0o700);
  writeFileSync(join(root, "own.json"), "{}");
  spec = { binding: managedClaudeBinding(join(root, "state"), "spare")!, cwd: join(root, "work"), configDir: join(root, "profile"), helperCommand: "none", settingsPaths: [join(root, "profile", "settings.json")],
    policyPaths: [join(root, "policy.json")], ready: true, binary, args: ["--settings", join(root, "own.json")], env: {} };
});
afterEach(() => { vault.close(); rmSync(root, { recursive: true, force: true }); });
const prove = (limitMs?: number) => proveManagedClaudeSource(spec, { PATH: "/usr/bin:/bin" }, limitMs);

describe("the sign-in check before a start", () => {
  it("waits longer than the old five seconds", () => { expect(SOURCE_CHECK_MS).toBeGreaterThanOrEqual(30_000); });

  it("AgEnD waits for the first output longer than the check may take, for a new conversation too", () => {
    expect(startupTotalMs(undefined, true) * 0.6).toBeGreaterThan(SOURCE_CHECK_MS);
    expect(startupTotalMs(25_000, true) * 0.6).toBeGreaterThan(SOURCE_CHECK_MS);
    expect(startupTotalMs(120_000, true)).toBe(120_000);
    expect(startupTotalMs(undefined, false)).toBe(25_000);
    expect(startupTotalMs(40_000, false)).toBe(40_000);
  });

  it("lets the start through on the chosen sign-in, with one check", () => {
    answers({ out: IN });
    expect(prove()).toBeNull();
    expect(calls()).toBe(1);
  });

  it.each([
    ["an answer that cannot be read", { raw: "" }],
    ["a failed check", { out: IN, code: 1 }],
    ["a moment without a sign-in", { out: { loggedIn: false, authMethod: "none", apiProvider: "firstParty" }, code: 1 }],
  ])("%s that passes by itself does not end the start", (_n, first) => {
    answers(first, { out: IN });
    expect(prove()).toBeNull();
    expect(calls()).toBe(2);
  });

  it.each([
    ["a good answer", { out: IN }],
    ["a bad answer", { raw: "" }],
  ])("settings that change during the check refuse at once, whatever it answered: %s", (_n, answer) => {
    answers({ ...answer, write: [join(root, "profile", "remote-settings.json"), '{"channelsEnabled":true}'] }, { out: IN });
    expect(prove()).toBe("settings-changed");
    expect(calls()).toBe(1);
  });

  it("settings that change between the two tries refuse too", () => {
    // The first check gives no answer, and its settings change once AgEnD has looked at them again.
    const f = join(root, "profile", "settings.json"), real = performance.now.bind(performance), current = vi.spyOn(performance, "now");
    let calledAfterFirst = 0;
    current.mockImplementation(() => { if (calls() === 1 && !calledAfterFirst++) writeFileSync(f, '{"model":"other"}'); return real(); });
    answers({ raw: "" }, { out: IN });
    try { expect(prove()).toBe("settings-changed"); } finally { current.mockRestore(); }
    expect(calledAfterFirst).toBeGreaterThan(0);
    expect(calls()).toBe(2);
  });

  it("settings that may change the sign-in refuse before any check", () => {
    writeFileSync(join(root, "profile", "settings.json"), '{"apiKeyHelper":"x"}');
    answers({ out: IN });
    expect(prove()).toBe("settings-refused");
    expect(calls()).toBe(0);
  });

  it.each([
    ["signed-out", { out: { loggedIn: false }, code: 1 }],
    ["other-source", { out: { ...IN, authMethod: "api_key" } }],
    ["other-source", { out: { ...IN, apiProvider: "bedrock" } }],
    ["check-failed", { raw: "not json" }],
    ["check-failed", { raw: "null" }],
  ] as const)("refuses for good with its reason: %s", (why, answer) => {
    answers(answer);
    expect(prove()).toBe(why);
    expect(calls()).toBe(2);
  });

  it("a check that takes too long refuses at the limit and is not started again", () => {
    answers({ out: IN, waitMs: 20_000 });
    const t = performance.now();
    expect(prove(700)).toBe("check-slow");
    expect(performance.now() - t).toBeLessThan(5_000);
    expect(calls()).toBe(1);
  });

  it("another account chosen meanwhile refuses at once, without a second try", () => {
    answers({ out: IN });
    vault.write("spare", vault.metadata("spare")!.revision, "subscription", actor);
    expect(prove()).toBe("account-changed");
    expect(calls()).toBe(1);
  });

  it("the reason never holds what the check printed", () => {
    answers({ raw: "someone@example.invalid secret-word" });
    const why = probeManagedClaudeSource(spec, { PATH: "/usr/bin:/bin" });
    expect(why).toBe("check-failed");
    expect(refusalLine(why!)).toBe("AgEnD did not start Claude: Claude's sign-in check gave no usable answer.");
  });
});

describe("a failed start in the log", () => {
  const look = async (tmux: unknown) => {
    const warn = vi.fn(), d = Object.create(Daemon.prototype) as any;
    d.tmux = tmux; d.logger = { warn, debug: vi.fn() };
    await d.logFailedStart("resume", 1);
    return warn.mock.calls;
  };

  it("holds the exit code and the last output, read with the history", async () => {
    const capturePaneWithHistory = vi.fn(async () => `AgEnD did not start Claude: Claude's sign-in check did not answer in time.\n\nPane is dead (status 1)\n`);
    const [[fields]] = await look({ getPaneStatus: async () => ({ alive: false, exitCode: 1 }), capturePaneWithHistory });
    expect(fields).toMatchObject({ kind: "resume", attempt: 1, ended: true, exitCode: 1 });
    expect(fields.lastOutput).toContain("did not answer in time");
    expect(capturePaneWithHistory).toHaveBeenCalled();
  });

  it("holds no mail address and no key", async () => {
    const key = "sk-ant-api03-" + "a".repeat(40);
    const [[fields]] = await look({ getPaneStatus: async () => ({ alive: false, exitCode: 1 }), capturePaneWithHistory: async () => `Logged in as someone@example.invalid\n${key}` });
    expect(fields.lastOutput).toContain("<mail>");
    expect(JSON.stringify(fields)).not.toMatch(/example\.invalid|a{40}/);
  });

  it("says that nothing is known when the pane cannot be read, and never fails the start", async () => {
    const [[fields]] = await look({ getPaneStatus: async () => null, capturePaneWithHistory: async () => { throw new Error("gone"); } });
    expect(fields).toMatchObject({ ended: null, exitCode: null, lastOutput: null });
    await expect(look({ getPaneStatus: async () => { throw new Error("gone"); } })).resolves.toEqual([]);
  });
});
