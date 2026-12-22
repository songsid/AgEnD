/**
 * #3731 phase 1, the ACP protocol layer: line framing, frame decoding, the per-CLI profiles and their version gate, the update
 * translator, and the client (JSON-RPC over the child's stdio) — against recorded (redacted) real captures from grok 1.0.77 and
 * agy 1.5.8 / 1.5.9, and against a small fake ACP agent in tests/fixtures/acp for what a real CLI cannot be made to do on demand.
 * Nothing here is wired to an instance yet.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawn as nodeSpawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LineFramer, decodeFrame } from "../src/adapters/acp/frames.js";
import { AcpClient, AcpRpcError, AcpTransportError, type PermissionRequest } from "../src/adapters/acp/client.js";
import type { ProcessPorts } from "../src/adapters/acp/processes.js";
import { AGY_PROFILE, GROK_PROFILE, behaviourGate, buildChildEnv, checkVersion, compareVersions, versionAtLeast, type AcpProfile } from "../src/adapters/acp/profiles.js";
import { UpdateTranslator } from "../src/adapters/acp/translate.js";
import { splitAcpModel } from "../src/adapters/acp/model-id.js";
import type { AdapterEvent } from "../src/adapters/types.js";

const FIX = join(import.meta.dirname, "fixtures", "acp");
const FAKE = join(FIX, "fake-acp-agent.mjs");
const REPLAY = join(FIX, "replay-agent.mjs");

const dirs: string[] = [];
const clients: AcpClient[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acp-3731-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 5000, what = "condition") => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(15); } };
/** Wait until `cond` holds or `ms` pass, and say which: the test then asserts on what happened, rather than timing out. */
const settle = async (cond: () => boolean, ms = 5000): Promise<boolean> => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) return false; await sleep(15); } return true; };
/**
 * Whether `pid` still runs. A process that was killed but not yet reaped (a zombie: in a container with no init, nothing reaps an orphan) has
 * ended: on Linux its state in /proc/<pid>/stat says so. Elsewhere, whether a signal can reach it.
 */
const alive = (pid: number): boolean => {
  if (process.platform === "linux") {
    try { const stat = readFileSync(`/proc/${pid}/stat`, "utf8"); return !/^[ZX]$/.test(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] ?? ""); } catch { return false; }
  }
  try { process.kill(pid, 0); return true; } catch { return false; }
};
afterEach(async () => {
  await Promise.all(clients.splice(0).map(c => c.close(200).catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("line framing", () => {
  it("joins a line cut in pieces and splits several lines from one piece", () => {
    const f = new LineFramer();
    expect(f.push('{"a":')).toEqual([]);
    expect(f.push('1}\n{"b":2}\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
    expect(f.push(":3}\r\n")).toEqual(['{"c":3}']);
  });
  it("keeps a multi-byte character that is cut between two chunks", () => {
    const f = new LineFramer();
    const bytes = Buffer.from('{"t":"é✓"}\n');
    const cut = bytes.indexOf(Buffer.from("✓")) + 1;
    expect(f.push(bytes.subarray(0, cut))).toEqual([]);
    expect(f.push(bytes.subarray(cut))).toEqual(['{"t":"é✓"}']);
  });
  it("drops an over-long line whole, reports it once, and keeps the next line", () => {
    const seen: number[] = [];
    const f = new LineFramer({ maxLineBytes: 16, onOverflow: n => seen.push(n) });
    expect(f.push("x".repeat(10))).toEqual([]);
    expect(f.push("y".repeat(40) + "\nshort\n")).toEqual(["short"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(16);
  });
});

describe("frame decoding", () => {
  it("treats id 0 as a request id and a null id as unusable", () => {
    expect(decodeFrame('{"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{}}')).toMatchObject({ kind: "request", id: 0 });
    expect(decodeFrame('{"jsonrpc":"2.0","id":null,"method":"x"}')).toMatchObject({ kind: "notification" });
    expect(decodeFrame('{"jsonrpc":"2.0","id":{},"method":"x"}')).toMatchObject({ kind: "invalid" });
  });
  it("never throws on garbage", () => {
    for (const bad of ["", "{", "[]", "null", "42", '{"id":1}', '{"jsonrpc":"2.0"}']) expect(() => decodeFrame(bad)).not.toThrow();
    expect(decodeFrame("{")).toMatchObject({ kind: "invalid" });
  });
  it("reads a result and an error", () => {
    expect(decodeFrame('{"jsonrpc":"2.0","result":{"a":1},"id":"7"}')).toMatchObject({ kind: "response", id: "7" });
    expect(decodeFrame('{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"auth"}}')).toMatchObject({ kind: "error", id: 2, code: -32000 });
  });
});

describe("profiles and the version gate", () => {
  it("the policy is a floor for starting, and a verified range per non-standard behaviour (#3731 review, must-fix 4), not a list", () => {
    expect([GROK_PROFILE.minVersion, AGY_PROFILE.minVersion]).toEqual(["1.0.77", "1.5.8"]);
    expect(GROK_PROFILE.verified).toMatchObject({ ownTool: { from: "1.0.77", through: "1.0.92" }, interject: { from: "1.0.92", through: "1.0.92" } });
    expect(AGY_PROFILE.verified).toMatchObject({ ownTool: { from: "1.5.9", through: "1.5.9" }, interject: { from: "1.5.24", through: "1.5.29" }, cancelAfterLoad: { from: "1.5.24", through: "1.5.29" } });
    expect(Object.hasOwn(GROK_PROFILE, "supportedVersions") || Object.hasOwn(AGY_PROFILE, "supportedVersions")).toBe(false);
  });
  it("refuses a release older than the floor, saying the floor and how to upgrade, and not that it falls back to tmux", () => {
    for (const [profile, version, floor, hint] of [[GROK_PROFILE, "1.0.76", "1.0.77", "grok update"], [AGY_PROFILE, "1.5.7", "1.5.8", "agy update"], [AGY_PROFILE, "1.4.99", "1.5.8", "agy update"]] as const) {
      const v = checkVersion(profile, profile === GROK_PROFILE ? { _meta: { agentVersion: version } } : { agentInfo: { version } });
      expect(v.ok, version).toBe(false);
      if (!v.ok) { expect(v.message).toContain(version); expect(v.message).toContain(floor); expect(v.message).toContain(hint); expect(v.message).toMatch(/does not fall back to tmux/); }
    }
  });
  it("starts every release at or above the floor; one outside a behaviour's verified range is warned, naming what takes its safe path", () => {
    expect(checkVersion(GROK_PROFILE, { _meta: { agentVersion: "1.0.92" } })).toEqual({ ok: true, version: "1.0.92", verified: true });
    for (const version of ["1.5.8", "1.5.9", "1.5.10", "1.5.24", "1.6.0", "2.0.0", "1.5.10-beta.1"]) {
      const v = checkVersion(AGY_PROFILE, { agentInfo: { version } });
      expect(v, version).toMatchObject({ ok: true, verified: false });              // no agy release is in every range (ownTool 1.5.9; the rest 1.5.24–1.5.29)
      expect((v as { warning: string }).warning).toContain(version);
      expect((v as { warning: string }).warning).toMatch(/own tools ask, interjections wait in the queue/);
    }
    expect((checkVersion(AGY_PROFILE, { agentInfo: { version: "1.5.24" } }) as { warning: string }).warning).toContain("ownTool (verified 1.5.9)");
    expect((checkVersion(GROK_PROFILE, { _meta: { agentVersion: "1.0.93" } }) as { warning: string }).warning).toMatch(/ownTool \(verified 1\.0\.77–1\.0\.92\), interject \(verified 1\.0\.92\)/);
    expect(checkVersion(AGY_PROFILE, {})).toMatchObject({ ok: true, version: null, verified: false });
    expect(checkVersion(AGY_PROFILE, { agentInfo: { version: "nightly" } })).toMatchObject({ ok: true, verified: false });
  });
  it("compares numbers, not strings (1.5.10 is newer than 1.5.9, 1.10.0 than 1.9.9)", () => {
    expect([compareVersions("1.5.10", "1.5.9"), compareVersions("1.10.0", "1.9.9"), compareVersions("1.5.9", "1.5.9"), compareVersions("1.0.99", "1.0.100"), compareVersions("x", "1.0.0")]).toEqual([1, 1, 0, -1, null]);
  });
  it("what depends on the release is decided per behaviour: verified inside its range, unverified above, below or unreadable, absent where the profile does not use it", () => {
    expect([versionAtLeast("1.5.0", "1.5.0"), versionAtLeast("1.4.9", "1.5.0"), versionAtLeast("1.5.10", "1.5.0"), versionAtLeast(null, "1.5.0"), versionAtLeast("nightly", "1.5.0"), versionAtLeast(null, undefined)]).toEqual([true, false, true, false, false, true]);
    expect(["1.0.76", "1.0.77", "1.0.92", "1.0.93", null, "nightly"].map(v => behaviourGate(GROK_PROFILE, "ownTool", v))).toEqual(["unverified", "verified", "verified", "unverified", "unverified", "unverified"]);
    expect(["1.0.91", "1.0.92", "1.0.93"].map(v => behaviourGate(GROK_PROFILE, "interject", v))).toEqual(["unverified", "verified", "unverified"]);
    expect([behaviourGate(GROK_PROFILE, "cancelAfterLoad", "1.0.92"), behaviourGate(AGY_PROFILE, "cancelAfterLoad", "1.5.24")]).toEqual(["absent", "verified"]);
  });
  it("starts grok without auto-update and without a shared leader, and passes effort and model", () => {
    expect(GROK_PROFILE.args({ model: "m", effort: "high", skipPermissions: false })).toEqual(["--no-auto-update", "agent", "--no-leader", "--model", "m", "--reasoning-effort", "high", "stdio"]);
    expect(AGY_PROFILE.args({ skipPermissions: false })).toEqual(["acp"]);
  });
  it("skipPermissions (the default) starts each CLI with its own auto-approve flag: grok `agent --always-approve stdio`, agy `acp --dangerously-skip-permissions`", () => {
    for (const options of [{}, { skipPermissions: true }, { skipPermissions: undefined }]) {
      expect(GROK_PROFILE.args(options)).toEqual(["--no-auto-update", "agent", "--no-leader", "--always-approve", "stdio"]);
      expect(AGY_PROFILE.args(options)).toEqual(["acp", "--dangerously-skip-permissions"]);
    }
    expect(GROK_PROFILE.args({ model: "m", skipPermissions: true })).toEqual(["--no-auto-update", "agent", "--no-leader", "--always-approve", "--model", "m", "stdio"]);
  });
  it("builds the child's environment from an allow-list: no fleet or web secrets", () => {
    const env = buildChildEnv(GROK_PROFILE, { PATH: "/bin", HOME: "/h", XAI_API_KEY: "k", AGEND_TOKEN: "secret", AGEND_WEB_SECRET: "s", DISCORD_TOKEN: "d", OPENAI_API_KEY: "o", LC_ALL: "C" });
    expect(env).toMatchObject({ PATH: "/bin", HOME: "/h", XAI_API_KEY: "k", LC_ALL: "C", TERM: "dumb" });
    expect(Object.keys(env).some(k => /AGEND|DISCORD|OPENAI/.test(k))).toBe(false);
    expect(buildChildEnv(AGY_PROFILE, { PATH: "/bin" })).toMatchObject({ AGY_CLI_DISABLE_AUTO_UPDATE: "1" });
  });
});

describe("a configured model id, as the agent offers models", () => {
  it("an agy slug that carries its effort level is the offered base model plus that level", () => {
    expect(splitAcpModel("gemini-4-carbon-high", ["gemini-4-carbon", "gemini-4-hydrogen"])).toEqual({ model: "gemini-4-carbon", level: "high" });
  });
  it("an id the agent offers as it is stays as it is (grok's ids, or an agent that lists the variants)", () => {
    expect(splitAcpModel("grok-4.20", ["grok-4.20", "grok-code"])).toEqual({ model: "grok-4.20" });
    expect(splitAcpModel("gemini-4-carbon-high", ["gemini-4-carbon-high", "gemini-4-carbon"])).toEqual({ model: "gemini-4-carbon-high" });
  });
  it("nothing to apply when neither the id nor its base is offered", () => {
    expect(splitAcpModel("gemini-9-high", ["gemini-4-carbon"])).toBeNull();
    expect(splitAcpModel("unknown", [])).toBeNull();
  });
});

describe("update translation", () => {
  it("merges a call's updates, tolerates them out of order, and never moves a finished call back", () => {
    const t = new UpdateTranslator();
    const tool = (u: Record<string, unknown>) => t.translate({ sessionUpdate: "tool_call_update", toolCallId: "a", ...u }) as Extract<AdapterEvent, { kind: "tool" }>[];
    expect(tool({ status: "completed", rawOutput: { ok: 1 } })[0]).toMatchObject({ id: "a", status: "completed" });
    const first = t.translate({ sessionUpdate: "tool_call", toolCallId: "a", title: "read", kind: "read" })[0] as Extract<AdapterEvent, { kind: "tool" }>;
    expect(first).toMatchObject({ title: "read", toolKind: "read", status: "completed", rawOutput: { ok: 1 } });
    expect(tool({ status: "in_progress" })[0]!.status).toBe("completed");
  });
  it("ignores update kinds it does not know and bad shapes", () => {
    const t = new UpdateTranslator();
    expect(t.translate({ sessionUpdate: "available_commands_update", availableCommands: [] })).toEqual([]);
    expect(t.translate(null)).toEqual([]);
    expect(t.translate({ sessionUpdate: "tool_call" })).toEqual([]);
  });
});

/** A client on `args` under node, with the translator on its session updates and every permission request collected. */
function clientFor(args: string[], env: Record<string, string> = {}, over: Partial<ConstructorParameters<typeof AcpClient>[0]> = {}) {
  const events: AdapterEvent[] = [];
  const permissions: PermissionRequest[] = [];
  const notifications: string[] = [];
  const warnings: string[] = [];
  const translator = new UpdateTranslator();
  const client = new AcpClient({
    command: process.execPath, args, cwd: tmp(), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    onNotification: (method, params) => { notifications.push(method); if (method === "session/update") events.push(...translator.translate((params as { update?: unknown })?.update)); },
    onPermissionRequest: r => { permissions.push(r); },
    onWarning: m => { warnings.push(m); },
    ...over,
  });
  clients.push(client);
  return { client, events, permissions, notifications, warnings };
}
const opened = async (client: AcpClient): Promise<{ init: unknown; sessionId: string }> => {
  const init = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const { sessionId } = await client.request<{ sessionId: string }>("session/new", { cwd: "/work", mcpServers: [] });
  return { init, sessionId };
};
const prompt = (client: AcpClient, sessionId: string, text: string) => client.request<{ stopReason: string }>("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
const messages = (events: AdapterEvent[]) => events.filter(e => e.kind === "message").map(e => (e as { text: string }).text).join("");

/** Run a recorded capture through the client and the translator, answering a permission request with its `allow_once` option. */
async function replay(file: string, profile: AcpProfile, chunk = 0) {
  const h = clientFor([REPLAY, join(FIX, file)], chunk ? { REPLAY_CHUNK: String(chunk) } : {});
  const answered: string[] = [];
  const { client } = h;
  const over = { onPermissionRequest: (r: PermissionRequest) => {
    h.permissions.push(r);
    const allow = r.options.find(o => o.kind === "allow_once")!;
    answered.push(`${r.key}:${allow.optionId}`);
    expect(client.answerPermission(r.key, { optionId: allow.optionId })).toBe(true);
  } };
  Object.assign((client as unknown as { opts: object }).opts, over);
  await client.start();
  const { init, sessionId } = await opened(client);
  const result = await prompt(client, sessionId, "recorded");
  return { ...h, answered, result, verdict: checkVersion(profile, init) };
}

describe("recorded real captures, through the client and the translator", () => {
  it.each([[1], [7]])("grok 1.0.77, a short turn (read in %i-byte pieces)", async chunk => {
    const { events, result, verdict } = await replay("grok-1.0.77-short.jsonl", GROK_PROFILE, chunk);
    expect(verdict).toMatchObject({ ok: true, version: "1.0.77" });
    expect(result.stopReason).toBe("end_turn");
    expect(events.filter(e => e.kind === "message")).toEqual([{ kind: "message", text: "OK" }]);
  });

  it("grok 1.0.77, a tool turn: permission id 0 is a request (not a notification), answered with allow_once; the call runs to completion", async () => {
    const { events, answered, permissions } = await replay("grok-1.0.77-tool.jsonl", GROK_PROFILE);
    expect(answered).toEqual(["n0:allow-once"]);
    expect(permissions[0]!.options).toEqual(expect.arrayContaining([expect.objectContaining({ optionId: "allow-edits-session", kind: "allow_always" })]));
    const tools = events.filter(e => e.kind === "tool") as Extract<AdapterEvent, { kind: "tool" }>[];
    expect(tools[0]).toMatchObject({ status: "pending" });
    expect(tools.at(-1)).toMatchObject({ status: "completed", toolKind: "edit" });
    expect(messages(events)).toContain("DONE");
  });

  it("agy 1.5.8, a short turn: usage and the echoed user message", async () => {
    const { events, verdict } = await replay("agy-1.5.8-short.jsonl", AGY_PROFILE);
    expect(verdict).toMatchObject({ ok: true, version: "1.5.8" });
    expect(events).toContainEqual({ kind: "usage", used: 8740, size: 1048576 });
    expect(events.find(e => e.kind === "user")).toMatchObject({ text: expect.stringContaining("Think for a moment") });
    expect(events.filter(e => e.kind === "message")).toEqual([{ kind: "message", text: "OK" }]);
  });

  it.each(["short", "tool"])("agy 1.5.9, the %s capture replays as 1.5.8's does", async which => {
    const { events, result } = await replay(`agy-1.5.9-${which}.jsonl`, AGY_PROFILE);
    expect(result.stopReason).toBe("end_turn");
    expect(messages(events)).toMatch(which === "short" ? /OK/ : /DONE/);
  });

  it("agy 1.5.8, a tool turn: thought chunk, permission id \"1\" (a string), completed write", async () => {
    const { events, answered } = await replay("agy-1.5.8-tool.jsonl", AGY_PROFILE);
    expect(answered).toEqual(["s1:allow"]);
    expect(events.find(e => e.kind === "thought")).toMatchObject({ text: expect.stringContaining("hi") });
    expect(events.filter(e => e.kind === "tool").at(-1)).toMatchObject({ status: "completed", toolKind: "edit" });
  });

  it("a recorded 1.0.77 handshake is refused under a profile whose floor is newer", async () => {
    const { verdict } = await replay("grok-1.0.77-short.jsonl", { ...GROK_PROFILE, minVersion: "2.0.0" });
    expect(verdict).toMatchObject({ ok: false });
  });
});

describe("the client against the fake agent", () => {
  const fake = (extra: Record<string, string> = {}, over: Partial<ConstructorParameters<typeof AcpClient>[0]> = {}) => {
    const state = tmp();
    const h = clientFor([FAKE], { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.8", ...extra }, over);
    return { ...h, state, calls: (): any[] => readFileSync(join(state, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) };
  };

  it("runs a turn: requests are answered by id, updates arrive as notifications, the turn ends", async () => {
    const { client, events, notifications } = fake();
    await client.start();
    const { sessionId } = await opened(client);
    expect((await prompt(client, sessionId, "hello")).stopReason).toBe("end_turn");
    expect(notifications.every(m => m === "session/update")).toBe(true);
    expect(events.filter(e => e.kind === "thought").map(e => (e as { text: string }).text).join("")).toBe("Let me think.");
    expect(events).toContainEqual({ kind: "usage", used: 100, size: 1000 });
    expect(messages(events)).toBe("OK");
  });

  it("copes with a record cut inside a multi-byte character, and with updates out of order", async () => {
    const { client, events } = fake();
    await client.start();
    const { sessionId } = await opened(client);
    await prompt(client, sessionId, "#split");
    expect(messages(events)).toBe("héllo wörld ✓");
    const second = fake();
    await second.client.start();
    const s2 = await opened(second.client);
    await prompt(second.client, s2.sessionId, "#ordering");
    const tools = second.events.filter(e => e.kind === "tool") as Extract<AdapterEvent, { kind: "tool" }>[];
    expect(tools.at(-1)).toMatchObject({ id: "t1", status: "completed", title: "read" });
  });

  it("answers fs/* and terminal/* requests from the agent with 'method not found', so neither ever works", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    await prompt(h.client, sessionId, "#fsprobe");
    const log = h.calls();
    expect(log.find(c => c.fsprobe)?.fsprobe.error.code).toBe(-32601);
    expect(log.find(c => c.terminalprobe)?.terminalprobe.error.code).toBe(-32601);
  });

  it("a permission request waits for an answer; a second answer to it, or one to an unknown key, is refused", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const turn = prompt(h.client, sessionId, "#tool");
    await until(() => h.permissions.length === 1, 5000, "the permission request");
    const [req] = h.permissions as [PermissionRequest];
    expect(req.options.map(o => o.kind)).toEqual(["allow_always", "allow_once", "reject_once"]);
    expect(h.client.pendingPermissionKeys).toEqual([req.key]);
    expect(h.client.answerPermission(req.key, { optionId: "allow-once" })).toBe(true);
    expect(h.client.answerPermission(req.key, { optionId: "allow-once" })).toBe(false);
    expect(h.client.answerPermission("n999", { optionId: "allow-once" })).toBe(false);
    expect((await turn).stopReason).toBe("end_turn");
    expect(h.calls().find(c => c.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(messages(h.events)).toBe("written");
  });

  it("cancelling the waiting requests answers each 'cancelled' on the wire; nothing is ever answered with an allow by the client itself", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const turn = prompt(h.client, sessionId, "#tool");
    await until(() => h.permissions.length === 1, 5000, "the permission request");
    expect(h.client.cancelAllPermissions()).toEqual([h.permissions[0]!.key]);
    expect((await turn).stopReason).toBe("cancelled");
    expect(h.calls().find(c => c.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "cancelled" });
    expect(h.client.pendingPermissionKeys).toEqual([]);
  });

  it("more waiting permission requests than allowed are answered 'cancelled' at once, never left hanging or allowed", async () => {
    const h = fake({}, { maxPermissions: 0 });
    await h.client.start();
    const { sessionId } = await opened(h.client);
    expect((await prompt(h.client, sessionId, "#tool")).stopReason).toBe("cancelled");
    expect(h.permissions).toEqual([]);
    expect(h.warnings).toContain("refused a permission request: too many waiting, or a repeated id");
  });

  it("an error answer is an AcpRpcError (authentication required is -32000)", async () => {
    const h = fake({ FAKE_ACP_AUTH: "1" });
    await h.client.start();
    await h.client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const err = await h.client.request("session/new", { cwd: "/work", mcpServers: [] }).then(() => null, (e: unknown) => e as AcpRpcError);
    expect(err).toBeInstanceOf(AcpRpcError);
    expect(err?.authRequired).toBe(true);
  });

  /**
   * A real agent process behind a stand-in child whose stdout and stderr the test feeds. Until `hold()` the process's output is passed on as it
   * comes. After it, the output is kept back: the stand-in emits `exit` when the process exits, writes what was kept only `LATE_MS` later
   * (once the process's own pipes have ended), then ends both streams, and only then emits `close`. So `exit` certainly comes first, and the
   * agent's last words arrive a whole `LATE_MS` after it. (Pausing the real streams cannot make that order: Node resumes a child's stdio itself
   * right after `exit`.)
   */
  const LATE_MS = 300;
  const lateReader = () => {
    let held = false;
    const spawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
      const real = nodeSpawn(command, args as string[], options);
      const out = new PassThrough(), err = new PassThrough(), kept: [PassThrough, Buffer][] = [];
      const pipesEnded = Promise.all([once(real.stdout!, "end"), once(real.stderr!, "end")]);
      const relayEnded = Promise.all([once(out, "end"), once(err, "end")]);
      for (const [from, to] of [[real.stdout!, out], [real.stderr!, err]] as const) from.on("data", (c: Buffer) => { if (held) kept.push([to, c]); else to.write(c); });
      const child = Object.assign(new EventEmitter(), { pid: real.pid, stdin: real.stdin, stdout: out, stderr: err, kill: (sig?: NodeJS.Signals) => real.kill(sig) });
      real.once("spawn", () => child.emit("spawn"));
      real.once("error", e => child.emit("error", e));
      real.once("exit", (code, signal) => {
        child.emit("exit", code, signal);
        setTimeout(() => void (async () => {
          await pipesEnded;
          for (const [to, c] of kept) to.write(c);
          out.end(); err.end();
          await relayEnded;
          child.emit("close", code, signal);
        })(), LATE_MS);
      });
      return child;
    }) as never;
    return { spawn, hold: () => { held = true; } };
  };

  it("an answer the agent wrote just before it exited settles its request: the request gets that error, not a transport error", async () => {
    const late = lateReader();
    const h = fake({ FAKE_ACP_LAST_WORDS: "2" }, { spawn: late.spawn });
    const exits: unknown[] = [];
    h.client.on("exit", e => exits.push(e));
    await h.client.start();
    await h.client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    late.hold();
    const err = await h.client.request("session/new", { cwd: "/work", mcpServers: [] }).then(() => null, (e: unknown) => e as Error);
    expect(err, `${err?.name}: ${err?.message?.slice(0, 160)}`).toBeInstanceOf(AcpRpcError);
    expect((err as AcpRpcError).code).toBe(-32000);
    expect(err?.message).toBe("Authentication required: sign in again");
    expect(await settle(() => exits.length > 0, 2000)).toBe(true);   // then the exit is reported (once its pipes closed), once
    expect(exits).toEqual([{ code: 1, signal: null }]);
    expect(h.client.isRunning).toBe(false);
  });

  it("a request the agent never answered is failed only once its stderr has been read to the end: the error carries its last line", async () => {
    const late = lateReader();
    const h = fake({ FAKE_ACP_LAST_WORDS: "2", FAKE_ACP_LAST_WORDS_ANSWER: "none" }, { spawn: late.spawn });
    await h.client.start();
    await h.client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    late.hold();
    const err = await h.client.request("session/new", { cwd: "/work", mcpServers: [] }).then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(AcpTransportError);
    expect(err?.message).toMatch(/^the agent process exited \(code 1\): /);
    expect(err?.message).toMatch(/LAST-STDERR-LINE$/);
  });

  it("an agent that exits while something it started still holds its stdout open: what is pending is failed after the drain time, not left waiting", async () => {
    const h = fake({}, { drainMs: 300 });
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const exits: unknown[] = [];
    h.client.on("exit", e => exits.push(e));
    const started = Date.now();
    try {
      const err = await Promise.race([prompt(h.client, sessionId, "#exithold").then(() => null, (e: unknown) => e as Error), sleep(3000).then(() => "still waiting after 3 s")]);
      expect(err).toBeInstanceOf(AcpTransportError);
      expect((err as Error).message).toMatch(/exited \(code 0\)/);
      expect(exits).toEqual([{ code: 0, signal: null }]);
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      let tool: number | undefined;
      try { tool = h.calls().find(c => c.toolPid)?.toolPid; } catch { /* log may not exist yet */ }
      if (tool && alive(tool)) { try { process.kill(tool, "SIGKILL"); } catch { /* already gone */ } }
    }
  });

  it("a permission request arriving during the exit-to-close drain window is ignored and leaves no pending permission keys", async () => {
    const out = new PassThrough(), err = new PassThrough(), stdin = new PassThrough();
    const fakeChild = Object.assign(new EventEmitter(), { pid: 999991, stdin, stdout: out, stderr: err, kill: () => true });
    const h = fake({}, {
      processGroup: false,
      drainMs: 2000,
      spawn: (() => { queueMicrotask(() => fakeChild.emit("spawn")); return fakeChild; }) as never,
    });
    const exits: unknown[] = [];
    h.client.on("exit", e => exits.push(e));
    await h.client.start();
    fakeChild.emit("exit", 0, null);
    out.write(JSON.stringify({
      jsonrpc: "2.0",
      id: 42,
      method: "session/request_permission",
      params: {
        sessionId: "s-drain",
        toolCall: { toolCallId: "t1", title: "run" },
        options: [{ optionId: "allow-once", name: "Allow", kind: "allow_once" }],
      },
    }) + "\n");
    await sleep(30);
    expect(h.permissions).toEqual([]);
    expect(h.client.pendingPermissionKeys).toEqual([]);
    out.end(); err.end();
    fakeChild.emit("close", 0, null);
    expect(exits).toEqual([{ code: 0, signal: null }]);
    expect(h.permissions).toEqual([]);
    expect(h.client.pendingPermissionKeys).toEqual([]);
  });

  it("stdout and stderr data arriving after finish() (drainMs expired) trigger no callbacks and do not mutate lastActivityAt or stderr", async () => {
    const out = new PassThrough(), err = new PassThrough(), stdin = new PassThrough();
    const fakeChild = Object.assign(new EventEmitter(), { pid: 999992, stdin, stdout: out, stderr: err, kill: () => true });
    const h = fake({}, {
      processGroup: false,
      drainMs: 40,
      spawn: (() => { queueMicrotask(() => fakeChild.emit("spawn")); return fakeChild; }) as never,
    });
    const exits: unknown[] = [];
    h.client.on("exit", e => exits.push(e));
    await h.client.start();
    err.write("BEFORE-FINISH\n");
    out.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_thought_chunk" } } }) + "\n");
    await sleep(10);
    fakeChild.emit("exit", 0, null);
    expect(await settle(() => exits.length === 1, 1000)).toBe(true);
    const notifCount = h.notifications.length;
    const warnCount = h.warnings.length;
    const lastBefore = h.client.lastActivityAt;
    const stderrBefore = h.client.stderr;
    await sleep(20);
    // Detached grandchild still holding pipes writes after finish()
    out.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk" } } }) + "\n");
    out.write("not-json-at-all\n");
    out.write(JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { toolCallId: "t2" }, options: [{ optionId: "a", name: "Allow", kind: "allow_once" }] },
    }) + "\n");
    err.write("AFTER-FINISH-GRANDCHILD\n");
    await sleep(30);
    expect(h.notifications.length).toBe(notifCount);
    expect(h.warnings.length).toBe(warnCount);
    expect(h.permissions).toEqual([]);
    expect(h.client.pendingPermissionKeys).toEqual([]);
    expect(h.client.lastActivityAt).toBe(lastBefore);
    expect(h.client.stderr).toBe(stderrBefore);
    expect(h.client.stderr).not.toContain("AFTER-FINISH-GRANDCHILD");
    out.end(); err.end();
  });

  it("a child that exits in the middle of a turn fails what is pending with a transport error, once, and says how it ended", async () => {
    const h = fake();
    const exits: unknown[] = [];
    h.client.on("exit", e => exits.push(e));
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const err = await prompt(h.client, sessionId, "#crash").then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(AcpTransportError);
    expect(err?.message).toMatch(/exited \(code 3\)/);
    expect(exits).toEqual([{ code: 3, signal: null }]);
    expect(h.client.isRunning).toBe(false);
    await expect(h.client.request("session/prompt", {})).rejects.toBeInstanceOf(AcpTransportError);
  });

  it("a request with a deadline that passes is failed, not left waiting", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const err = await h.client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "#slow" }] }, { timeoutMs: 100 }).then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(AcpTransportError);
    expect(err?.message).toMatch(/no answer within 100 ms/);
  });

  it("close ends the child and what it started in its process group, and in a session of its own (a tool under setsid)", async () => {
    for (const setsid of [false, true]) {
      const h = fake();
      await h.client.start();
      const { sessionId } = await opened(h.client);
      void prompt(h.client, sessionId, setsid ? "#bgsleep #setsid" : "#bgsleep").catch(() => undefined);
      await until(() => { try { return h.calls().some(c => c.toolPid); } catch { return false; } }, 5000, "the tool");
      const { toolPid, agentPid } = h.calls().find(c => c.toolPid);
      expect(alive(toolPid)).toBe(true);
      await h.client.close(500);
      await until(() => !alive(agentPid) && !alive(toolPid), 5000, "the agent and its tool to be gone");
    }
  });

  it("a permission request id repeated while the first waits is answered cancelled on the wire; the caller sees one request, and the first can still be answered", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const turn = prompt(h.client, sessionId, "#dupperm");
    const answered = () => { try { return h.calls().some(c => c.answer?.id === 7); } catch { return false; } };
    await settle(() => answered() || h.permissions.length > 1);
    expect(h.permissions.map(p => p.key)).toEqual(["n7"]);                // the repeat never reached the caller
    expect(h.calls().filter(c => c.answer).map(c => c.answer)).toEqual([{ id: 7, result: { outcome: { outcome: "cancelled" } } }]);
    expect(h.warnings).toContain("refused a permission request: too many waiting, or a repeated id");
    expect(h.client.answerPermission("n7", { optionId: "allow-once" })).toBe(true);
    expect((await turn).stopReason).toBe("end_turn");
    expect(h.calls().filter(c => c.answer).map(c => c.answer)).toEqual([
      { id: 7, result: { outcome: { outcome: "cancelled" } } },
      { id: 7, result: { outcome: { outcome: "selected", optionId: "allow-once" } } },
    ]);
    expect(h.permissions).toHaveLength(1);
  });

  it("a permission request with nothing to choose (no options, or none with both an optionId and a kind) is refused with -32602 and never reaches the caller", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const turn = prompt(h.client, sessionId, "#noopts");
    const answers2 = () => { try { return h.calls().filter(c => c.answer).length >= 2; } catch { return false; } };
    await settle(() => answers2() || h.permissions.length > 0);
    expect(h.permissions).toEqual([]);                                  // nothing reached the caller
    expect((await turn).stopReason).toBe("end_turn");
    const answers = h.calls().filter(c => c.answer).map(c => [c.answer.id, c.answer.error?.code, c.answer.result]);
    expect(answers).toEqual([[21, -32602, undefined], [22, -32602, undefined]]);
    expect(h.permissions).toEqual([]);
    expect(h.client.pendingPermissionKeys).toEqual([]);
  });

  it("an agent that ends by itself takes what it left running in its process group with it", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const turn = prompt(h.client, sessionId, "#exitleave").catch((e: unknown) => e);
    await until(() => { try { return h.calls().some(c => c.toolPid); } catch { return false; } }, 5000, "the tool");
    const { toolPid, agentPid } = h.calls().find(c => c.toolPid);
    expect(await turn).toBeInstanceOf(AcpTransportError);           // the agent exited on its own; close() was never called
    await until(() => !alive(agentPid), 5000, "the agent to be gone");
    let gone = false;
    for (let i = 0; i < 100 && !gone; i++) { gone = !alive(toolPid); if (!gone) await sleep(30); }
    expect(gone, `the tool (pid ${toolPid}) the agent left in its group is still running`).toBe(true);
  });

  it("close escalates to SIGKILL: an agent that ignores SIGTERM and the end of its input is gone after the grace period", async () => {
    const h = fake({ FAKE_ACP_IGNORE_TERM: "1" });
    await h.client.start();
    await opened(h.client);
    const pid = h.client.pid!;
    const closed = await Promise.race([h.client.close(300).then(() => "closed"), sleep(4000).then(() => "still waiting")]);
    expect(closed).toBe("closed");
    expect(h.calls().some(c => c.sigterm === "ignored")).toBe(true);   // it did get the SIGTERM first
    expect(alive(pid)).toBe(false);
  });

  it("once the agent has exited, a permission request it left waiting can no longer be answered", async () => {
    const h = fake();
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const turn = prompt(h.client, sessionId, "#permcrash").catch((e: unknown) => e);
    await until(() => h.permissions.length === 1, 5000, "the permission request");
    expect(await turn).toBeInstanceOf(AcpTransportError);
    expect(h.client.isRunning).toBe(false);
    expect(h.client.pendingPermissionKeys).toEqual([]);
    expect(h.client.answerPermission(h.permissions[0]!.key, { optionId: "allow-once" })).toBe(false);
  });

  it("a request whose deadline passed no longer counts against the requests allowed in flight", async () => {
    const h = fake({}, { maxPending: 1 });
    await h.client.start();
    const { sessionId } = await opened(h.client);
    const err = await h.client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "#slow" }] }, { timeoutMs: 100 }).then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toMatch(/no answer within 100 ms/);
    const next = await h.client.request("initialize", { protocolVersion: 1, clientCapabilities: {} }).then(v => v, (e: unknown) => (e as Error).message);
    expect(next).toMatchObject({ protocolVersion: 1 });
  });

  it("without a process group of its own (a platform or double that has none), close signals the lone child and no group", async () => {
    const signals: string[] = [];
    const ports: ProcessPorts = { startTicks: () => null, bootId: () => null, alive: () => false, groupAlive: () => false, killGroup: (g, s) => { signals.push(`${g}:${s}`); }, descendantGroups: () => [], sleep: async () => undefined };
    const h = fake({}, { processGroup: false, processes: ports });
    await h.client.start();
    await opened(h.client);
    await h.client.close(200);
    expect(h.client.isRunning).toBe(false);
    expect(signals).toEqual([]);
  });
});

describe("the child is started without a shell, with exactly the environment it is given", () => {
  /** A stand-in agent that answers `initialize` with its own environment's names and argv. */
  const ENV_AGENT = `process.stdin.on("data", d => { for (const l of String(d).split("\\n").filter(Boolean)) { const m = JSON.parse(l); process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { env: Object.keys(process.env).sort(), argv: process.argv.slice(1) } }) + "\\n"); } });`;

  it("spawns the command itself (shell: false) with the arguments as given and the environment replaced, not merged", async () => {
    const seen: { command: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
    const { spawn } = await import("node:child_process");
    const spy = ((command: string, args: readonly string[], options: Record<string, unknown>) => { seen.push({ command, args, options }); return spawn(command, args as string[], options); }) as never;
    const env = buildChildEnv(GROK_PROFILE, { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/h", XAI_API_KEY: "k", AGEND_TOKEN: "secret" });
    const client = new AcpClient({ command: process.execPath, args: ["-e", ENV_AGENT, "a b;c", "$(x)"], env, cwd: tmp(), spawn: spy, onNotification: () => undefined, onPermissionRequest: () => undefined });
    clients.push(client);
    await client.start();
    const answer = await client.request<{ env: string[]; argv: string[] }>("initialize", {});
    expect(seen[0]!.options).toMatchObject({ shell: false, env });
    expect(answer.argv).toEqual(["a b;c", "$(x)"]);                       // passed through as words, never through a shell
    // Exactly what it was given, nothing of the parent's. (The suite's process guard adds its own hooks to every child it spawns.)
    const guard = new Set(["AGEND_TEST_EXECUTABLE_FIXTURES", "AGEND_TEST_GUARD_LOG", "NODE_OPTIONS"]);
    expect(answer.env.filter(k => !guard.has(k))).toEqual(["HOME", "PATH", "TERM", "XAI_API_KEY"]);
  });

  it("the child's environment is a fixed list: common process basics plus the profile's own variables; fleet and web secrets never pass", () => {
    const source: NodeJS.ProcessEnv = {
      PATH: "/bin", HOME: "/h", USER: "u", LOGNAME: "u", SHELL: "/bin/sh", LANG: "C.UTF-8", LC_ALL: "C", TMPDIR: "/t", TZ: "UTC", XDG_CONFIG_HOME: "/c",
      SSL_CERT_FILE: "/s", SSL_CERT_DIR: "/d", NODE_EXTRA_CA_CERTS: "/n", https_proxy: "p", HTTP_PROXY: "p", no_proxy: "x", WSL_DISTRO_NAME: "w", WSL_INTEROP: "i",
      XAI_API_KEY: "k", GROK_HOME: "/g", GEMINI_API_KEY: "g", GOOGLE_CLOUD_PROJECT: "p", ANTIGRAVITY_X: "a",
      AGEND_TOKEN: "s", AGEND_WEB_SECRET: "s", AGEND_HOME: "/a", TELEGRAM_BOT_TOKEN: "t", PROXY_AUTH_TOKEN: "p", HTTPS_PROXY_PASSWORD: "p", DISCORD_TOKEN: "d", OPENAI_API_KEY: "o", ANTHROPIC_API_KEY: "a", NODE_OPTIONS: "--x", npm_config_x: "1",
    };
    const common = ["HOME", "HTTP_PROXY", "LANG", "LC_ALL", "LOGNAME", "NODE_EXTRA_CA_CERTS", "PATH", "SHELL", "SSL_CERT_DIR", "SSL_CERT_FILE", "TERM", "TMPDIR", "TZ", "USER", "WSL_DISTRO_NAME", "WSL_INTEROP", "XDG_CONFIG_HOME", "https_proxy", "no_proxy"];
    const keys = (env: Record<string, string>) => Object.keys(env).sort();
    expect(keys(buildChildEnv(GROK_PROFILE, source))).toEqual([...common, "GROK_HOME", "XAI_API_KEY"].sort());
    expect(keys(buildChildEnv(AGY_PROFILE, source))).toEqual([...common, "AGY_CLI_DISABLE_AUTO_UPDATE", "ANTIGRAVITY_X", "GEMINI_API_KEY", "GOOGLE_CLOUD_PROJECT"].sort());
    // A named account is its own sign-in: the default account's variables are not passed on.
    expect(keys(buildChildEnv(GROK_PROFILE, source, { GROK_HOME: "/named" }, true))).toEqual([...common, "GROK_HOME"].sort());
    expect(buildChildEnv(GROK_PROFILE, source, { GROK_HOME: "/named" }, true).GROK_HOME).toBe("/named");
  });
});
