/**
 * #3731 phase 1: the ACP runner — what the fleet sees of an instance that runs over ACP — driven through its IPC
 * socket the way the fleet and an MCP server drive it, with a fake ACP agent behind it. Covers busy/idle, permission
 * policy, cancel, crash and respawn, hang, delivery verdicts, the chat timeline, and what survives a restart.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn as nodeSpawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { IpcClient } from "../src/channel/ipc-bridge.js";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpRunner, type AcpRunnerOptions } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE, GROK_PROFILE, type AcpProfile } from "../src/adapters/acp/profiles.js";
import { LogService, type LogSource } from "../src/log-service.js";
import type { InstanceConfig } from "../src/types.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const runners: AcpRunner[] = [];
const clients: IpcClient[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acpr-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 4000, what = "condition") => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(15); }
};

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  await Promise.all(runners.splice(0).map(r => r.stop().catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Harness {
  runner: AcpRunner; adapter: AcpAdapter; dir: string; state: string; fleet: IpcClient;
  outbound: any[]; events: Record<string, any[]>; outbox: FakeOutbox;
}

class FakeOutbox {
  calls: string[] = [];
  begin(id: string, _boot: string, attempt: number) { this.calls.push(`begin:${id}:${attempt}`); return "begun" as const; }
  markEnterStarted(id: string) { this.calls.push(`enter:${id}`); return true; }
  complete(id: string, _boot: string, _a: number, outcome: string, evidence?: string) { this.calls.push(`complete:${id}:${outcome}:${evidence}`); return true; }
  retryBeforeBegin(id: string, _b: string, _a: number, reason: string) { this.calls.push(`retry:${id}:${reason}`); return true; }
  abort() { return true; }
}

async function boot(opts: { dir?: string; state?: string; config?: Partial<InstanceConfig>; runner?: Partial<AcpRunnerOptions>; env?: Record<string, string>; profile?: AcpProfile; handover?: { text: string; accept(): void } } = {}): Promise<Harness> {
  const dir = opts.dir ?? tmp();
  const state = opts.state ?? tmp();
  // The harness asks by default (`skipPermissions: false`) so the permission tests keep their meaning; the product's default
  // (skip) is tested with `config: { skipPermissions: undefined }`.
  const config = { working_directory: dir, backend: "antigravity", cli_adapter: "acp", skipPermissions: false, ...opts.config } as InstanceConfig;
  const profile = { ...(opts.profile ?? AGY_PROFILE), args: () => [FAKE] };
  const holder: { runner?: AcpRunner } = {};
  const adapter = new AcpAdapter({
    profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger,
    env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.9", ...opts.env },
    makeRunner: a => (holder.runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend: "antigravity", logger, ...opts.runner })),
  });
  const runner = holder.runner!;
  runners.push(runner);
  const outbox = new FakeOutbox();
  runner.setDeliveryOutboxPort(outbox as any);
  const events: Record<string, any[]> = {};
  for (const name of ["message_cli_stage", "message_queued", "message_delivered", "message_confirmed", "message_failed", "crash_respawn", "crash_loop", "human_messages_cancelled", "backend_launch_warning"]) {
    runner.on(name, (data: unknown) => (events[name] ??= []).push(data));
  }
  if (opts.handover) runner.setSwitchHandover(opts.handover);
  await runner.start();
  const fleet = new IpcClient(join(dir, "channel.sock"));
  clients.push(fleet);
  await fleet.connect();
  const outbound: any[] = [];
  fleet.on("message", (m: any) => {
    if (m.type === "fleet_outbound") {
      outbound.push(m);
      fleet.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "m1" } });
    }
  });
  return { runner, adapter, dir, state, fleet, outbound, events, outbox };
}

const person = (text: string, id = "msg-1", extra: Record<string, string> = {}) =>
  ({ type: "fleet_inbound", content: text, meta: { chat_id: "chat-1", message_id: id, user: "alice", source: "web", ...extra } });
const steps = (h: Harness, thoughts = true) => h.runner.steps.snapshot(undefined, { thoughts }).steps;
const calls = (state: string): any[] => readFileSync(join(state, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
/** Every prompt the (single) session was given, in order. */
const prompted = (state: string): string[] => { try { return Object.values(JSON.parse(readFileSync(join(state, "sessions.json"), "utf8")) as Record<string, string[]>)[0] ?? []; } catch { return []; } };
const idle = (h: Harness) => until(() => h.runner.getInstanceState() === "idle" && steps(h).some(s => s.kind === "turn_end"), 5000, "the turn to end");

describe("a turn through the IPC socket", () => {
  it("runs a person's message: busy then idle, steps in the timeline, delivery events, proxy reply", async () => {
    const h = await boot();
    expect(h.runner.getProcessStatus()).toBe("running");
    expect(h.runner.getInstanceState()).toBe("idle");
    h.fleet.send(person("hello there #linger"));
    await until(() => h.runner.getInstanceState() === "working", 3000, "busy");
    await idle(h);
    const s = steps(h);
    expect(s.map(x => x.kind)).toEqual(["user", "thinking", "assistant", "turn_end", "tool"]);
    expect(s[4]).toMatchObject({ kind: "tool", tool: "mcp__agend__reply", cat: "message", anchor: { replyText: "OK", messageId: "m1" } });   // the text AgEnD sent as the reply, as a reply call would be
    expect(s[2]).toMatchObject({ sent: true });
    expect(s[0]).toMatchObject({ body: "hello there #linger" });
    expect(s[1]).toMatchObject({ kind: "thinking", body: "Let me think." }); // two chunks, one step
    expect(s[2]).toMatchObject({ kind: "assistant", body: "OK", status: "done" });
    expect(h.events.message_cli_stage).toEqual([{ chatId: "chat-1", messageId: "msg-1", stage: "consumed" }]);
    expect(h.events.message_delivered).toEqual([{ chatId: "chat-1", messageId: "msg-1" }]);
    expect(h.events.message_confirmed).toEqual([{ chatId: "chat-1", messageId: "msg-1" }]);
    // the agent used no reply tool: its text is sent as the reply, to this chat
    await until(() => h.outbound.length === 1, 3000, "the proxy reply");
    expect(h.outbound[0]).toMatchObject({ tool: "reply", args: { text: "OK", chat_id: "chat-1" } });
  });

  it("S-1599: a handover is the first turn, as given, answers nobody, and is taken once; a message that comes meanwhile waits", async () => {
    let taken = 0;
    const h = await boot({ handover: { text: "[system:handover]\nYou now run on Antigravity. #linger", accept: () => { taken++; } } });
    h.fleet.send(person("and now this"));
    await until(() => prompted(h.state).length === 2 && h.runner.getInstanceState() === "idle", 6000, "both turns");
    const prompts = prompted(h.state);
    expect(prompts[0]).toContain("You now run on Antigravity."); expect(prompts[0]).not.toContain("and now this");
    expect(prompts[1]).toContain("and now this");
    expect(taken).toBe(1);
    await until(() => h.outbound.length === 1, 3000, "the proxy reply");
    await sleep(100);
    expect(h.outbound.filter(o => o.tool === "reply")).toHaveLength(1);   // the person's message only
  });

  it("S-1599: a paused agent gets the handover before the message that wakes it", async () => {
    const h = await boot();
    await h.runner.pause("operator");
    let taken = 0;
    h.runner.setSwitchHandover({ text: "HANDOVER-FIRST", accept: () => { taken++; } });
    h.fleet.send(person("wake up"));
    await until(() => prompted(h.state).length === 2 && h.runner.getInstanceState() === "idle", 8000, "both turns");
    const prompts = prompted(h.state);
    expect([prompts[0]!.includes("HANDOVER-FIRST"), prompts[1]!.includes("wake up"), taken]).toEqual([true, true, 1]);
  });

  it("S-1613: before the handover is given it hears whether the stored session was opened again", async () => {
    const h = await boot();
    await h.runner.pause("operator");
    const heard: boolean[] = [];
    h.runner.setSwitchHandover({ text: "HANDOVER-FIRST", accept: () => {}, launched: resumed => { heard.push(resumed); } });
    h.fleet.send(person("wake up"));
    await until(() => prompted(h.state).length === 2 && h.runner.getInstanceState() === "idle", 8000, "both turns");
    expect([heard.at(-1), h.runner.isNewSession]).toEqual([!h.runner.isNewSession, h.runner.isNewSession]);
  });

  it("S-1599: a message never goes ahead of a handover the agent refused: it is told failed, and the next one tries both again", async () => {
    const h = await boot();
    await h.runner.pause("operator");
    let taken = 0, refuse = true;
    const prompt = h.adapter.prompt.bind(h.adapter);
    h.adapter.prompt = async (text: string) => { if (refuse && text === "HANDOVER-FIRST") throw new Error("refused"); return prompt(text); };
    h.runner.setSwitchHandover({ text: "HANDOVER-FIRST", accept: () => { taken++; } });
    h.fleet.send(person("too early", "msg-1"));
    await until(() => (h.events.message_failed ?? []).length === 1, 8000, "the message to be told failed");
    expect(h.events.message_failed![0]).toMatchObject({ messageId: "msg-1" });
    expect([h.adapter.health().process, prompted(h.state), taken]).toEqual(["running", [], 0]);
    refuse = false;
    h.fleet.send(person("now it works", "msg-2"));
    await until(() => prompted(h.state).length === 2 && h.runner.getInstanceState() === "idle", 8000, "both turns");
    const [first, second] = prompted(h.state);
    expect([first, second!.includes("now it works"), second!.includes("too early"), taken]).toEqual(["HANDOVER-FIRST", true, false, 1]);
  });

  it("S-1613: refused a second time, the message goes without the handover, which then lapses; a refused message lapses nothing", async () => {
    const h = await boot();
    let taken = 0, lapsed = 0, all = true;
    const prompt = h.adapter.prompt.bind(h.adapter);
    h.adapter.prompt = async (text: string) => { if (all || text === "HANDOVER-FIRST") throw new Error("refused"); return prompt(text); };
    h.runner.setSwitchHandover({ text: "HANDOVER-FIRST", accept: () => { taken++; }, lapse: () => { lapsed++; } });
    for (const n of [1, 2]) {
      h.fleet.send(person("not yet", `msg-${n}`));
      await until(() => (h.events.message_failed ?? []).length === n, 8000, "the message to be told failed");
    }
    expect([taken, lapsed]).toEqual([0, 0]);
    all = false;
    h.fleet.send(person("this one goes", "msg-3"));
    await until(() => prompted(h.state).length === 1 && h.runner.getInstanceState() === "idle", 8000, "its turn");
    expect([prompted(h.state)[0]!.includes("this one goes"), taken, lapsed, h.events.message_failed!.length]).toEqual([true, 0, 1, 2]);
  });

  it("S-1599: another agent's message waits in the outbox while the handover is refused", async () => {
    const h = await boot();
    h.adapter.prompt = async () => { throw new Error("refused"); };
    h.runner.setSwitchHandover({ text: "HANDOVER-FIRST", accept: () => { throw new Error("not taken"); } });
    h.fleet.send({ type: "fleet_inbound", content: "a task", meta: { from_instance: "peer", chat_id: "", user: "peer", ts: new Date().toISOString(), delivery_id: "d-1", delivery_attempt: "1" } });
    await until(() => h.outbox.calls.length > 0, 5000, "the verdict");
    expect(h.outbox.calls).toEqual(["retry:d-1:the agent did not take the handover"]);
  });

  it("does not send a proxy reply when the agent already replied with a tool", async () => {
    const h = await boot();
    h.fleet.send(person("hello #linger"));
    // the MCP server's tool call, arriving while the turn runs
    await until(() => h.runner.getInstanceState() === "working", 3000, "busy");
    const mcp = new IpcClient(join(h.dir, "channel.sock"));
    clients.push(mcp);
    await mcp.connect();
    const answered: any[] = [];
    mcp.on("message", (m: any) => { if (m.requestId === 7) answered.push(m); });
    mcp.send({ type: "mcp_ready", sessionName: "worker" });
    mcp.send({ type: "tool_call", tool: "reply", args: { text: "hi alice" }, requestId: 7 });
    await until(() => answered.length === 1, 3000, "the tool answer");
    await idle(h);
    await sleep(100);
    expect(h.outbound.filter(o => o.tool === "reply")).toHaveLength(1);
    expect(h.outbound[0].args).toMatchObject({ text: "hi alice", chat_id: "chat-1" });
  });

  it("serialises messages: the second waits for the first, and says it was queued", async () => {
    const h = await boot();
    h.fleet.send(person("one", "m-1"));
    h.fleet.send(person("two", "m-2"));
    await until(() => steps(h).filter(s => s.kind === "turn_end").length === 2, 6000, "both turns");
    expect(steps(h).filter(s => s.kind === "user").map(s => s.body)).toEqual(["one", "two"]);
    expect(h.events.message_queued).toEqual([{ chatId: "chat-1", messageId: "m-2" }]);
    expect(h.events.message_cli_stage).toEqual(["m-1", "m-2"].map(messageId => ({ chatId: "chat-1", messageId, stage: "consumed" })));
  });

  it("while it runs the instance has the fleet's pid in daemon.pid (what `agend ls` reads without the API), and not after a stop", async () => {
    const h = await boot();
    expect(readFileSync(join(h.dir, "daemon.pid"), "utf8")).toBe(String(process.pid));
    await h.runner.stop();
    expect(existsSync(join(h.dir, "daemon.pid"))).toBe(false);
  });

  it("a /steer (steer: true) for a busy agent is queued like any message: the running turn is never cancelled for it", async () => {
    const h = await boot();
    h.fleet.send(person("one #slow", "m-1"));
    await until(() => h.runner.getInstanceState() === "working", 6000, "the first turn");
    h.fleet.send({ ...person("more", "m-2"), type: "steer" });
    // The fake agent's #slow turn takes 20 s unless something cuts it short: here nothing may.
    await until(() => steps(h).filter(s => s.kind === "turn_end").length === 2, 28000, "both turns");
    expect(steps(h).filter(s => s.kind === "user").map(s => s.body)).toEqual(["one #slow", "more"]);
    expect(h.events.message_queued).toEqual([{ chatId: "chat-1", messageId: "m-2" }]);
    expect(calls(h.state).filter(c => c.method === "session/cancel")).toEqual([]);
    expect(steps(h).filter(s => s.kind === "turn_end").map(s => s.note)).toEqual(["end_turn", "end_turn"]);
    expect(h.runner.launchSupportsSteer()).toBe(false);
  }, 35000);

  it("answers the fleet's state query from the runner", async () => {
    const h = await boot();
    const got: any[] = [];
    h.fleet.on("message", (m: any) => { if (m.type === "instance_state_response") got.push(m); });
    h.fleet.send({ type: "query_instance_state", requestId: 5 });
    await until(() => got.length === 1);
    expect(got[0]).toMatchObject({ instanceName: "worker", state: "idle", processStatus: "running", requestId: 5 });
    expect(got[0].interaction).toMatchObject({ phase: "clear" });
  });
});

describe("state changes reach the fleet as they happen", () => {
  it("a turn is reported working, then idle, over the instance socket (the dashboard's status follows)", async () => {
    const h = await boot();
    const got: string[] = [];
    h.fleet.on("message", (m: any) => { if (m.type === "instance_state") got.push(m.state); });
    h.fleet.send(person("hello"));
    await idle(h);
    await until(() => got.includes("idle") && got.includes("working"), 3000, "both states to be reported");
    expect(got.indexOf("working")).toBeLessThan(got.lastIndexOf("idle"));
  });
});

describe("permissions", () => {
  it("with skipPermissions: false it asks: the request waits as a step with only the one-shot choices, and the instance reports waiting", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 4000, "the permission request");
    const perm = steps(h).find(s => s.kind === "permission")!;
    expect(perm).toMatchObject({ status: "running", subject: "/work/hello.txt" });
    expect(perm.options!.map(o => o.kind)).toEqual(["allow_once", "reject_once"]); // allow_always is never offered
    expect(h.runner.getInteractionSnapshot()).toMatchObject({ phase: "waiting", kind: "permission" });
    expect(calls(h.state).some(l => l.permissionOutcome)).toBe(false);
  });

  it("allow answers the one-shot allow option; the tool runs", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    const id = h.runner.steps.pendingPermissions()[0]!.stepId;
    expect(h.runner.answerPermissionByUser(id, "allow")).toBeNull();
    await idle(h);
    expect(calls(h.state).find(l => l.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "selected", optionId: "allow-once" });
    expect(steps(h).find(s => s.kind === "permission")).toMatchObject({ status: "done", note: "Yes" });
    expect(steps(h).find(s => s.kind === "tool")).toMatchObject({ status: "done" });
    expect(h.runner.answerPermissionByUser(id, "allow")).toMatch(/no such permission request/);
  });

  it("the page names a request by its step's id (perm-<id>); that answers it too", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    const stepId = steps(h).find(s => s.kind === "permission")!.id;
    expect(stepId).toMatch(/^perm-/);
    expect(h.runner.answerPermissionByUser(stepId, "allow")).toBeNull();
    await idle(h);
    expect(calls(h.state).find(l => l.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "selected", optionId: "allow-once" });
  });

  it("deny answers the one-shot refusal", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    expect(h.runner.answerPermissionByUser(h.runner.steps.pendingPermissions()[0]!.stepId, "deny")).toBeNull();
    await idle(h);
    expect(calls(h.state).find(l => l.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "selected", optionId: "reject-once" });
    expect(steps(h).find(s => s.kind === "tool")).toMatchObject({ status: "failed" });
  });

  const written = (h: Harness) => calls(h.state).filter(l => l.permissionOutcome).map(l => l.permissionOutcome);
  for (const [label, config] of [["by default (skipPermissions unset)", { skipPermissions: undefined }], ["with skipPermissions: true", { skipPermissions: true }]] as const) {
    it(`${label} the runner answers allow-once itself, never an 'always' option, and shows no card`, async () => {
      const h = await boot({ config });
      h.fleet.send(person("#tool"));
      await idle(h);
      expect(written(h)).toEqual([{ outcome: "selected", optionId: "allow-once" }]);
      expect(steps(h).filter(s => s.kind === "permission")).toHaveLength(0);
      expect(h.runner.steps.pendingPermissions()).toHaveLength(0);
      // The tool call it was for says so.
      expect(steps(h).find(s => s.kind === "tool")).toMatchObject({ status: "done", auto: true });
    });
  }

  it("with skipPermissions: false the same tool call waits, shows a card, and is not marked auto", async () => {
    const h = await boot({ config: { skipPermissions: false } });
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 4000, "the permission card");
    expect(steps(h).filter(s => s.kind === "permission")).toHaveLength(1);
    expect(steps(h).find(s => s.kind === "tool")?.auto).toBeUndefined();
    expect(written(h)).toEqual([]);
  });

  it("with no allow-once on offer (only 'always' and a refusal) it asks, even when skipping: no other option is picked", async () => {
    const h = await boot({ config: { skipPermissions: true } });
    h.fleet.send(person("#tool #onlyalways"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 4000, "the permission card");
    expect(steps(h).find(s => s.kind === "permission")).toMatchObject({ status: "running" });
    expect(steps(h).find(s => s.kind === "permission")!.options!.map(o => o.kind)).toEqual(["reject_once"]);   // never an *_always on the page
    expect(written(h)).toEqual([]);
    expect(h.runner.answerPermissionByUser(h.runner.steps.pendingPermissions()[0]!.stepId, "deny")).toBeNull();
    await idle(h);
    expect(written(h)).toEqual([{ outcome: "selected", optionId: "reject-once" }]);
  });

  it("is asked again for the next request: approval is not remembered", async () => {
    const h = await boot();
    for (const n of [1, 2]) {
      h.fleet.send(person("#tool", `m-${n}`));
      await until(() => h.runner.steps.pendingPermissions().length === 1, 4000, `request ${n}`);
      h.runner.answerPermissionByUser(h.runner.steps.pendingPermissions()[0]!.stepId, "allow");
      await until(() => steps(h).filter(s => s.kind === "turn_end").length === n, 5000, `turn ${n}`);
    }
    expect(calls(h.state).filter(l => l.permissionOutcome)).toHaveLength(2);
  });
});

describe("the instance's own agend tools", () => {
  it("a shell call that only claims to be an agend tool is asked, not allowed", async () => {
    const h = await boot();
    h.fleet.send(person("#spoof"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "the permission card");
    const perm = steps(h).find(s => s.kind === "permission")!;
    expect(perm).toMatchObject({ status: "running" });
    expect(perm.options).toHaveLength(2);
    expect(calls(h.state).some(l => l.permissionOutcome)).toBe(false);
  });

  // The fake agent sends grok's own-tool request shape (`_meta["x.ai/tool"]` use_tool): a grok profile, on a release verified for it (the fake
  // reports its version the way agy does, so agy's reading of it is kept).
  const grok = { ...GROK_PROFILE, versionOf: AGY_PROFILE.versionOf };
  it("with skipPermissions: false a reply tool request is allowed once without asking; a fleet-changing one still asks", async () => {
    const h = await boot({ config: { skipPermissions: false }, profile: grok, env: { FAKE_ACP_VERSION: "1.0.92" } });
    h.fleet.send(person("#owntool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "the create_instance request");
    const perms = steps(h).filter(s => s.kind === "permission");
    expect(perms.map(s => s.subject)).toEqual(["agend_acp__create_instance"]);        // the reply left no card
    expect(perms[0]).toMatchObject({ status: "running" });
    expect(calls(h.state).filter(l => l.permissionOutcome)).toHaveLength(1);        // only the reply was answered
    // the call the runner allowed says so; the one a person still has to decide does not
    expect(steps(h).find(s => s.id === "t-agend_acp__reply")?.auto).toBe(true);
    expect(steps(h).find(s => s.id === "t-agend_acp__create_instance")?.auto).toBeUndefined();
  });

  it("one CLI's request shape is never read as the other's: grok's own-tool shape sent to an agy instance asks like any tool", async () => {
    const h = await boot({ config: { skipPermissions: false } });          // agy, on 1.5.9 (its own-tool shape verified there)
    h.fleet.send(person("#owntool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "the reply request");
    expect(steps(h).filter(s => s.kind === "permission").map(s => s.subject)).toEqual(["agend_acp__reply"]);   // not allowed: it waits for a person
    expect(calls(h.state).filter(l => l.permissionOutcome)).toHaveLength(0);
  });

  it("with skipPermissions (the default) the fleet-changing tools are allowed too, as in a terminal, and no card appears", async () => {
    const h = await boot({ config: { skipPermissions: undefined } });
    h.fleet.send(person("#owntool"));
    await until(() => calls(h.state).filter(l => l.permissionOutcome).length === 2, 5000, "both requests answered");
    expect(steps(h).filter(s => s.kind === "permission")).toHaveLength(0);
    expect(h.runner.steps.pendingPermissions()).toHaveLength(0);
  });
});

describe("cancel", () => {
  it("with a request waiting: it is answered 'cancelled', the turn ends, nothing is allowed, and a queued message is dropped", async () => {
    const h = await boot();
    h.fleet.send(person("#tool", "m-1"));
    h.fleet.send(person("later", "m-2"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    // what FleetManager.cancelInstance does: drop what has not started, then cancel through the adapter
    h.runner.clearPendingDeliveries();
    await h.adapter.cancel();
    await until(() => steps(h).some(s => s.kind === "turn_end"), 4000, "the turn to end");
    expect(calls(h.state).find(l => l.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "cancelled" });
    expect(steps(h).find(s => s.kind === "permission")).toMatchObject({ status: "interrupted", note: "cancelled" });
    expect(steps(h).find(s => s.kind === "turn_end")).toMatchObject({ note: "cancelled" });
    await until(() => h.runner.getInstanceState() === "idle");
    await sleep(100);
    expect(steps(h).filter(s => s.kind === "user")).toHaveLength(1); // "later" never started
    // The running message reached the agent (its turn was cut short, not its delivery): delivered, never left "processing" (must-fix 1).
    expect(h.events.message_confirmed ?? []).toEqual([{ chatId: "chat-1", messageId: "m-1" }]);
    expect(h.events.human_messages_cancelled?.[0]?.messages ?? await (async () => { await sleep(700); return h.events.human_messages_cancelled?.[0]?.messages; })()).toEqual([{ chatId: "chat-1", messageId: "m-2" }]);
  });

  it("a running turn is interrupted with session/cancel", async () => {
    const h = await boot();
    h.fleet.send(person("#slow"));
    await until(() => steps(h).some(s => s.kind === "thinking"), 4000, "the turn to start");
    h.runner.clearPendingDeliveries();
    await h.adapter.cancel();
    await until(() => steps(h).some(s => s.kind === "turn_end"), 4000);
    expect(steps(h).find(s => s.kind === "turn_end")).toMatchObject({ note: "cancelled" });
    expect(calls(h.state).some(l => l.in === "session/cancel")).toBe(true);
  });

  it("a user's cancel decision from the chat button cancels the turn", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    expect(h.runner.answerPermissionByUser(h.runner.steps.pendingPermissions()[0]!.stepId, "cancel")).toBeNull();
    await until(() => steps(h).some(s => s.kind === "turn_end"), 4000);
    expect(calls(h.state).find(l => l.permissionOutcome)?.permissionOutcome).toEqual({ outcome: "cancelled" });
  });
});

describe("crash, respawn and hang", () => {
  it("respawns after the agent dies mid-turn, resumes the same conversation, and fails that turn visibly", async () => {
    const h = await boot({ runner: { respawnDelaysMs: [30] } });
    const id = h.adapter.sessionId();
    h.fleet.send(person("#crash"));
    await until(() => (h.events.crash_respawn ?? []).length === 1, 6000, "the respawn");
    expect(h.adapter.sessionId()).toBe(id);
    expect(h.adapter.isNewSession).toBe(false);
    expect(h.runner.getProcessStatus()).toBe("running");
    expect(steps(h).some(s => s.kind === "error")).toBe(true);
    expect(h.events.message_failed).toEqual([{ chatId: "chat-1", messageId: "msg-1" }]);
    h.fleet.send(person("hello again", "m-2"));
    await until(() => steps(h).some(s => s.kind === "assistant" && s.body === "OK"), 5000, "a normal turn after the respawn");
  });

  it("stops respawning after repeated crashes and says so", async () => {
    const h = await boot({ runner: { respawnDelaysMs: [10], crashLoop: { count: 2, windowMs: 60_000 } } });
    h.fleet.send(person("#crash 1", "c-1"));
    await until(() => (h.events.crash_respawn ?? []).length === 1, 6000);
    h.fleet.send(person("#crash 2", "c-2"));
    await until(() => h.runner.isCrashLoop, 6000, "the crash loop");
    expect(h.events.crash_loop).toHaveLength(1);
    expect(h.runner.notAcceptingReason()).toBe("crash loop");
    await sleep(200);
    expect(h.runner.getProcessStatus()).not.toBe("running");
  });

  it("reports a hang when a running turn has gone quiet, and clears it when the agent speaks again", async () => {
    const h = await boot({ runner: { hangAfterMs: 120, hangCheckEveryMs: 10_000 } });
    const hangs: any[] = [];
    h.runner.getHangDetector().on("hang", d => hangs.push(d));
    h.fleet.send(person("#slow"));
    await until(() => h.runner.getInstanceState() === "working", 3000);
    await sleep(250);
    h.runner.checkHang();
    expect(hangs).toHaveLength(1);
    expect(h.runner.getInstanceState()).toBe("stuck");
    h.runner.checkHang();
    expect(hangs).toHaveLength(1); // once per episode
    h.runner.clearPendingDeliveries();
    await h.adapter.cancel();
    await until(() => h.runner.getInstanceState() === "idle", 4000);
  });

  it("a permission request waiting for a person is not a hang", async () => {
    const h = await boot({ runner: { hangAfterMs: 50, hangCheckEveryMs: 10_000 } });
    const hangs: any[] = [];
    h.runner.getHangDetector().on("hang", d => hangs.push(d));
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    await sleep(150);
    h.runner.checkHang();
    expect(hangs).toHaveLength(0);
  });
});

describe("the delivery outbox", () => {
  const durable = { delivery_id: "d-1", delivery_attempt: "1" };
  it("records one verdict per attempt: delivered, with the evidence the agent gave", async () => {
    const h = await boot();
    h.fleet.send(person("hello", "m-1", durable));
    await idle(h);
    expect(h.outbox.calls.filter(c => c.startsWith("begin") || c.startsWith("enter") || c.startsWith("complete"))).toEqual([
      "begin:d-1:1", "enter:d-1", "complete:d-1:delivered:acp:user-message-echo",
    ]);
  });
  it("an agent that dies before it showed any sign of having the message leaves the attempt uncertain", async () => {
    const h = await boot({ runner: { respawnDelaysMs: [10_000] }, env: { FAKE_ACP_NO_ECHO: "1" } });
    h.fleet.send(person("#crash", "m-1", durable));
    await until(() => h.outbox.calls.some(c => c.startsWith("complete")), 6000, "a verdict");
    expect(h.outbox.calls.filter(c => c.startsWith("complete"))).toHaveLength(1);
  });
  it("a message dropped by a cancel before it started is handed back for retry, not delivered", async () => {
    const h = await boot();
    h.runner.clearPendingDeliveries();
    h.fleet.send({ ...person("old", "m-1", durable), delivery_epoch: 0 });
    await until(() => h.outbox.calls.some(c => c.startsWith("retry")), 3000, "the retry");
    expect(h.outbox.calls.some(c => c.includes("complete"))).toBe(false);
  });
});

describe("what survives a restart", () => {
  it("shows the earlier conversation again, never its thinking, and resumes the session", async () => {
    const h = await boot();
    h.fleet.send(person("remember me"));
    await idle(h);
    const id = h.adapter.sessionId();
    await h.runner.stop();
    const file = readFileSync(join(h.dir, "acp-steps.jsonl"), "utf8");
    expect(file).toContain("remember me");
    expect(file).not.toContain("Let me think");

    const h2 = await boot({ dir: h.dir, state: h.state });
    expect(h2.adapter.sessionId()).toBe(id);
    expect(h2.adapter.isNewSession).toBe(false);
    const again = steps(h2);
    expect(again.map(s => s.kind)).toEqual(["user", "assistant", "turn_end", "tool"]);
    expect(again.some(s => s.kind === "thinking")).toBe(false);
  });
});

describe("request ids restart with every agent process", () => {
  it("a permission request after a restart is its own step, not the earlier boot's (both asked as id 0)", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    h.runner.clearPendingDeliveries();
    await h.adapter.cancel();
    await until(() => steps(h).some(s => s.kind === "turn_end"));
    await h.runner.stop();
    const h2 = await boot({ dir: h.dir, state: h.state });
    h2.fleet.send(person("#tool", "m-9"));
    await until(() => h2.runner.steps.pendingPermissions().length === 1, 5000, "the new request");
    const perms = steps(h2).filter(s => s.kind === "permission");
    expect(perms).toHaveLength(2);
    expect(new Set(perms.map(p => p.id)).size).toBe(2);
    expect(perms[0]).toMatchObject({ status: "interrupted" });
    expect(perms[1]).toMatchObject({ status: "running" });
    expect(perms[1]!.options).toHaveLength(2);
    expect(h2.runner.answerPermissionByUser(perms[1]!.id, "allow")).toBeNull();
    await until(() => steps(h2).filter(s => s.kind === "turn_end").length === 2);
  });
});

describe("a permission answer names AgEnD's step id, bound to this instance and the agent process that asked (#3731 review, must-fix 2)", () => {
  it("the agent's own JSON-RPC request id is never accepted, even while that request waits", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    const pending = h.runner.steps.pendingPermissions()[0]!;
    expect(pending.requestId).toBe("n0");
    expect(h.runner.answerPermissionByUser(pending.requestId, "allow")).toMatch(/no such permission request/);
    expect(h.runner.answerPermissionByUser("0", "allow")).toMatch(/no such permission request/);
    expect(h.runner.steps.pendingPermissions()).toHaveLength(1);
    expect(calls(h.state).some(l => l.permissionOutcome)).toBe(false);
  });

  it("an answer from before a respawn is refused, and is not applied to the new request that has the same raw id", async () => {
    const h = await boot({ runner: { respawnDelaysMs: [30] } });
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    const before = h.runner.steps.pendingPermissions()[0]!;
    process.kill(h.adapter.pid!, "SIGKILL");
    await until(() => (h.events.crash_respawn ?? []).length === 1, 6000, "the respawn");
    expect(h.runner.steps.pendingPermissions()).toHaveLength(0);
    h.fleet.send(person("#tool", "m-2"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "the new process's request");
    const after = h.runner.steps.pendingPermissions()[0]!;
    expect(after.requestId).toBe(before.requestId);                 // the new process numbers its requests from the start again
    expect(after.stepId).not.toBe(before.stepId);
    // A stale page (or a replayed POST /ui/permission) names the old step, or the raw id: neither answers anything.
    expect(h.runner.answerPermissionByUser(before.stepId, "allow")).toMatch(/no such permission request/);
    expect(h.runner.answerPermissionByUser(before.requestId, "allow")).toMatch(/no such permission request/);
    await sleep(100);
    expect(calls(h.state).some(l => l.permissionOutcome)).toBe(false);
    expect(h.runner.steps.pendingPermissions().map(p => p.stepId)).toEqual([after.stepId]);
    expect(steps(h).find(s => s.id === before.stepId)).toMatchObject({ status: "interrupted" });
    // The new request is answered by its own step id only.
    expect(h.runner.answerPermissionByUser(after.stepId, "allow")).toBeNull();
    await until(() => calls(h.state).some(l => l.permissionOutcome), 4000, "the answer on the wire");
  });

  it("a waiting step recorded under an earlier agent process is refused, even when its raw id matches a live request of the current one", async () => {
    const h = await boot();
    h.fleet.send(person("#tool"));
    await until(() => h.runner.steps.pendingPermissions().length === 1);
    const live = h.runner.steps.pendingPermissions()[0]!;
    // A step left from the previous process with the same raw id (as a step store restored from before a respawn would hold it).
    h.runner.steps.apply({ kind: "permission", requestId: live.requestId, tool: { title: "old", kind: "other" }, options: live.options.map(o => ({ ...o })) }, live.generation - 1);
    const stale = h.runner.steps.pendingPermissions().find(p => p.generation !== live.generation)!;
    expect(stale.requestId).toBe(live.requestId);
    expect(h.runner.answerPermissionByUser(stale.stepId, "allow")).toMatch(/agent process that asked has ended/);
    await sleep(100);
    expect(calls(h.state).some(l => l.permissionOutcome)).toBe(false);
    expect(h.runner.steps.pendingPermissions().map(p => p.stepId)).toContain(live.stepId);
  });

  it("another instance's step id answers nothing here", async () => {
    const a = await boot(), b = await boot();
    a.fleet.send(person("#tool"));
    b.fleet.send(person("#tool"));
    await until(() => a.runner.steps.pendingPermissions().length === 1 && b.runner.steps.pendingPermissions().length === 1);
    const fromA = a.runner.steps.pendingPermissions()[0]!.stepId;
    expect(b.runner.steps.pendingPermissions()[0]!.stepId).not.toBe(fromA);
    expect(b.runner.answerPermissionByUser(fromA, "allow")).toMatch(/no such permission request/);
    expect(calls(b.state).some(l => l.permissionOutcome)).toBe(false);
  });
});

describe("review fixes: route pinning, wake timeout drain, IPC wake rejection, batch cancel, crash-loop limit, raw_paste masking", () => {
  it("[P1] queuing a second forum topic never overwrites the active turn's proxy reply or MCP tool route", async () => {
    const h = await boot();
    const mcp = new IpcClient(join(h.dir, "channel.sock"));
    clients.push(mcp);
    await mcp.connect();
    mcp.send({ type: "mcp_ready", sessionName: "worker" });
    await sleep(30);

    // Topic A holds on a permission request while Topic B queues in the same chat.
    h.fleet.send(person("#tool", "m-a", { chat_id: "forum-1", thread_id: "topic-A", adapter_id: "tg-1" }));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "topic A permission");
    h.fleet.send(person("second topic", "m-b", { chat_id: "forum-1", thread_id: "topic-B", adapter_id: "tg-2" }));
    await until(() => (h.events.message_queued ?? []).length === 1, 3000, "topic B queued");

    // While Topic A is still active, an MCP react tool call must route to Topic A (and tg-1), not Topic B.
    const reactAnswered = new Promise<any>(res => mcp.once("message", m => res(m)));
    mcp.send({ type: "tool_call", tool: "react", args: { message_id: "m-a", emoji: "👀" }, requestId: 77 });
    await reactAnswered;
    const reactOut = h.outbound.find(o => o.tool === "react");
    expect(reactOut?.args).toMatchObject({ chat_id: "forum-1", thread_id: "topic-A" });
    expect(reactOut?.adapterId).toBe("tg-1");

    // Note: react marks t.outbound = true, so also verify proxy reply on a fresh held turn without MCP outbound calls.
    expect(h.runner.answerPermissionByUser(h.runner.steps.pendingPermissions()[0]!.stepId, "allow")).toBeNull();
    await until(() => h.outbound.some(o => o.tool === "reply" && o.args?.thread_id === "topic-B"), 5000, "topic B proxy reply");

    // Now test proxy reply specifically for Topic A while Topic B is queued.
    h.outbound.length = 0;
    h.fleet.send(person("#tool", "m-a2", { chat_id: "forum-2", thread_id: "topic-A2", adapter_id: "tg-A" }));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "topic A2 permission");
    h.fleet.send(person("second topic 2", "m-b2", { chat_id: "forum-2", thread_id: "topic-B2", adapter_id: "tg-B" }));
    await until(() => (h.events.message_queued ?? []).length >= 2, 3000, "topic B2 queued");
    expect(h.runner.answerPermissionByUser(h.runner.steps.pendingPermissions()[0]!.stepId, "allow")).toBeNull();
    await until(() => h.outbound.filter(o => o.tool === "reply").length === 2, 5000, "both proxy replies");
    const replies = h.outbound.filter(o => o.tool === "reply");
    expect(replies[0]!.args).toMatchObject({ chat_id: "forum-2", thread_id: "topic-A2" });
    expect(replies[0]!.adapterId).toBe("tg-A");
    expect(replies[1]!.args).toMatchObject({ chat_id: "forum-2", thread_id: "topic-B2" });
    expect(replies[1]!.adapterId).toBe("tg-B");
  });

  it("[P2] a wake timeout retires and drains the slow session/load so a later wake succeeds cleanly instead of failing with 'already started'", async () => {
    const dir = tmp(), state = tmp();
    const config = { working_directory: dir, backend: "antigravity", cli_adapter: "acp", skipPermissions: false } as InstanceConfig;
    const profile = { ...AGY_PROFILE, args: () => [FAKE] };
    let delayLoadMs = 0;
    const spawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
      const real = nodeSpawn(command, args as string[], options);
      const out = new PassThrough();
      let buf = "";
      real.stdout!.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          // Delay the session/load response (id 2) when requested to reproduce the 30s wake timeout race with scaled timers.
          let isLoadResp = false;
          try { const m = JSON.parse(line); isLoadResp = m.id === 2 && !m.method && delayLoadMs > 0; } catch { /* ignore */ }
          if (isLoadResp) setTimeout(() => { if (!out.writableEnded) out.write(line + "\n"); }, delayLoadMs);
          else if (!out.writableEnded) out.write(line + "\n");
        }
      });
      real.stdout!.on("end", () => { if (!out.writableEnded) out.end(); });
      const child = Object.assign(new EventEmitter(), {
        pid: real.pid, stdin: real.stdin, stdout: out, stderr: real.stderr,
        kill: (sig?: NodeJS.Signals) => real.kill(sig),
      });
      real.once("spawn", () => child.emit("spawn"));
      real.once("error", e => child.emit("error", e));
      real.once("exit", (c, s) => child.emit("exit", c, s));
      real.once("close", (c, s) => child.emit("close", c, s));
      return child;
    }) as never;

    let runner!: AcpRunner;
    const adapter = new AcpAdapter({
      profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, spawn,
      env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.9" },
      makeRunner: a => (runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend: "antigravity", logger, wakeTimeoutMs: 120 })),
    });
    runners.push(runner);
    await runner.start();
    await runner.pause("operator");
    expect(runner.isPaused).toBe(true);

    // Slow session/load outlives the scaled 120 ms wake timeout.
    delayLoadMs = 450;
    await expect(runner.wake(120)).rejects.toThrow(/wake timed out/);
    // Wait past the original 450 ms load delay: the timed-out launch was retired and never completed in the background.
    await sleep(500);
    expect(runner.isPaused).toBe(true);
    expect(adapter.health().process).not.toBe("running");

    // Next wake succeeds cleanly (never "the ACP adapter is already started").
    delayLoadMs = 0;
    await runner.wake(5000);
    expect(runner.isPaused).toBe(false);
    expect(adapter.health().process).toBe("running");
  });

  it("[P2] runItem rechecks delivery epoch and stop/write-fence after awaiting wake, before sending a prompt", async () => {
    const h = await boot();
    await h.runner.pause("operator");
    let releaseWake!: () => void;
    const origStart = h.adapter.start.bind(h.adapter);
    h.adapter.start = async (ctx) => {
      await new Promise<void>(r => { releaseWake = r; });
      return origStart(ctx);
    };
    const receipts: any[] = [];
    h.runner.on("human_receipt_result", r => receipts.push(r));
    h.fleet.send(person("cancelled during wake", "m-wake-cancel", { human_receipt_id: "r-wc", human_owner_key: "k-wc" }));
    await until(() => typeof releaseWake === "function", 3000, "wake started");
    // Cancel arrives while wake is still in flight.
    h.runner.clearPendingDeliveries();
    releaseWake();
    await h.runner.waitForDeliveryWritesToDrain(3000);
    expect(receipts.find(r => r.receipt_id === "r-wc")?.proof).toBeNull();
    expect(calls(h.state).some(c => c.text && String(c.text).includes("cancelled during wake"))).toBe(false);

    // Also test write-fence arriving during wake.
    await h.runner.pause("operator");
    let releaseWake2!: () => void;
    h.adapter.start = async (ctx) => {
      await new Promise<void>(r => { releaseWake2 = r; });
      return origStart(ctx);
    };
    h.fleet.send(person("fenced during wake", "m-wake-fence", { human_receipt_id: "r-wf", human_owner_key: "k-wf" }));
    await until(() => typeof releaseWake2 === "function", 3000, "wake 2 started");
    h.runner.fenceDeliveryWritesForStop();
    releaseWake2();
    await h.runner.waitForDeliveryWritesToDrain(3000);
    expect(h.events.message_failed ?? []).toContainEqual(expect.objectContaining({ messageId: "m-wake-fence" }));
    expect(receipts.find(r => r.receipt_id === "r-wf")?.proof).toBeNull();
    expect(calls(h.state).some(c => c.text && String(c.text).includes("fenced during wake"))).toBe(false);
  });

  it("[P2] an IPC fleet_inbound wake rejection settles an ordinary human message with message_failed and a receipt", async () => {
    const h = await boot();
    await h.runner.pause("operator");
    let wakeTried = false;
    h.adapter.start = async () => { wakeTried = true; throw new Error("CLI broken on wake"); };
    const receipts: any[] = [];
    h.runner.on("human_receipt_result", r => receipts.push(r));
    h.fleet.send(person("hello while paused", "m-ipc-wake-fail", { human_receipt_id: "r-iwf", human_owner_key: "k-iwf" }));
    await until(() => wakeTried, 3000, "wake attempt");
    await h.runner.waitForPauseWakeTransition();
    await h.runner.waitForDeliveryWritesToDrain(2000);
    await sleep(50);
    expect(h.events.message_failed ?? []).toContainEqual(expect.objectContaining({ chatId: "chat-1", messageId: "m-ipc-wake-fail" }));
    expect(receipts).toContainEqual({ receipt_id: "r-iwf", owner_key: "k-iwf", proof: null });
  });

  it("[P2] cancel (card Cancel or sendEscape) retires all waiting permission steps together before any next card can be posted, even with delayed turn_end", async () => {
    const h = await boot();
    const posted: string[] = [];
    const gone: string[] = [];
    h.runner.on("remote_card", (e: any) => posted.push(e.card.identity));
    h.runner.on("remote_card_gone", (e: any) => gone.push(e.identity));

    // Hold adapter.cancel() so turn_end is delayed while we inspect immediate step/card retirement.
    h.adapter.cancel = async () => { /* delayed turn_end: no immediate turn_end */ };
    h.fleet.send(person("#tool", "m-c1"));
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "first pending permission");
    const first = h.runner.steps.pendingPermissions()[0]!;
    // Inject a second waiting permission request on the same active generation before cancelling.
    h.runner.steps.apply({
      kind: "permission", requestId: "n99",
      tool: { toolCallId: "tc-2", title: "second tool", kind: "execute" },
      options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "deny", name: "Deny", kind: "reject_once" }],
    }, first.generation);
    expect(h.runner.steps.pendingPermissions()).toHaveLength(2);
    expect(posted).toEqual([`acp-permission:${first.stepId}`]);

    // Clicking Cancel on the first card must retire BOTH steps and must NOT post a card for the second.
    expect(h.runner.answerPermissionByUser(first.stepId, "cancel")).toBeNull();
    expect(h.runner.steps.pendingPermissions()).toEqual([]);
    expect(posted).toEqual([`acp-permission:${first.stepId}`]);
    expect(gone).toEqual([`acp-permission:${first.stepId}`]);

    // Same for sendEscape() with two pending permissions.
    posted.length = 0; gone.length = 0;
    h.runner.steps.apply({
      kind: "permission", requestId: "n100",
      tool: { toolCallId: "tc-3", title: "third tool", kind: "execute" },
      options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "deny", name: "Deny", kind: "reject_once" }],
    }, first.generation);
    h.runner.steps.apply({
      kind: "permission", requestId: "n101",
      tool: { toolCallId: "tc-4", title: "fourth tool", kind: "execute" },
      options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "deny", name: "Deny", kind: "reject_once" }],
    }, first.generation);
    const third = h.runner.steps.pendingPermissions()[0]!;
    expect(h.runner.steps.pendingPermissions()).toHaveLength(2);
    expect(posted).toEqual([`acp-permission:${third.stepId}`]);
    await h.runner.sendEscape();
    expect(h.runner.steps.pendingPermissions()).toEqual([]);
    expect(posted).toEqual([`acp-permission:${third.stepId}`]);
    expect(gone).toEqual([`acp-permission:${third.stepId}`]);
  });

  it("[P2] repeated failed respawn handshakes hit the crash-loop limit instead of retrying forever", async () => {
    const h = await boot({ runner: { respawnDelaysMs: [20], crashLoop: { count: 3, windowMs: 60_000 } } });
    let failStarts = 0;
    h.adapter.start = async () => { failStarts++; throw new Error("handshake failed"); };
    // First crash (count 1) triggers respawn; two failed handshakes (counts 2 and 3) hit the limit of 3.
    process.kill(h.adapter.pid!, "SIGKILL");
    await until(() => failStarts >= 2, 4000, "two failed respawn handshakes");
    await sleep(100);
    expect(h.events.crash_loop ?? []).toHaveLength(1);
    expect(h.runner.isCrashLoop).toBe(true);
    expect(failStarts).toBe(2); // no further retries
  });

  it("[Security] raw_paste warning masks secrets in its 60-character preview", async () => {
    const warns: any[] = [];
    const spyLogger = { info() {}, warn(o: object, m?: string) { warns.push({ o, m }); }, error() {}, debug() {} };
    const h = await boot({ runner: { logger: spyLogger } });
    const secret = ["hunter", "2SecretPW99"].join("");
    h.fleet.send({ type: "raw_paste", content: `curl -u bot --password ${secret} https://x.example` });
    await until(() => warns.some(w => /terminal input was not sent/.test(w.m ?? "")), 3000, "raw_paste warning");
    const entry = warns.find(w => /terminal input was not sent/.test(w.m ?? ""));
    expect(entry.o.preview).not.toContain(secret);
    expect(entry.o.preview).toContain("[REDACTED]");
  });

  it("[P2-re-review] a child exiting during initialize is counted once: 1 crash + 1 init exit recovers cleanly under limit 3, and a 2nd init exit hits crash_loop with no extra spawn", async () => {
    const makeWithSpawn = async (exitOnSpawns: ReadonlySet<number>, crashLoop = { count: 3, windowMs: 60_000 }, respawnDelaysMs = [25]) => {
      const dir = tmp(), state = tmp();
      const config = { working_directory: dir, backend: "antigravity", cli_adapter: "acp", skipPermissions: false } as InstanceConfig;
      const profile = { ...AGY_PROFILE, args: () => [FAKE] };
      let spawns = 0;
      const spawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
        spawns++;
        const env = { ...(options.env as Record<string, string>), ...(exitOnSpawns.has(spawns) ? { FAKE_ACP_EXIT_INIT: "1" } : {}) };
        return nodeSpawn(command, args as string[], { ...options, env });
      }) as never;
      let runner!: AcpRunner;
      const adapter = new AcpAdapter({
        profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, spawn,
        env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.9" },
        makeRunner: a => (runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend: "antigravity", logger, respawnDelaysMs, crashLoop })),
      });
      runners.push(runner);
      const events: Record<string, any[]> = {};
      for (const name of ["crash_respawn", "crash_loop"]) runner.on(name, (d: unknown) => (events[name] ??= []).push(d));
      await runner.start();
      return { runner, adapter, events, getSpawns: () => spawns };
    };

    // Case 1: threshold 3 — 1 initial crash + 1 respawn exiting during initialize (2 crashes total) must NOT trip crash_loop; spawn #3 succeeds.
    const c1 = await makeWithSpawn(new Set([2]));
    process.kill(c1.adapter.pid!, "SIGKILL");
    await until(() => (c1.events.crash_respawn ?? []).length >= 1 || (c1.events.crash_loop ?? []).length >= 1, 5000, "respawn or crash_loop");
    await sleep(120);
    expect(c1.events.crash_loop ?? []).toEqual([]);
    expect(c1.runner.isCrashLoop).toBe(false);
    expect(c1.events.crash_respawn ?? []).toHaveLength(1);
    expect(c1.adapter.health().process).toBe("running");
    expect(c1.getSpawns()).toBe(3);

    // Case 2: threshold 3 — 1 initial crash + 2 respawns exiting during initialize (3 crashes total) trips crash_loop once and spawns nothing more.
    const c2 = await makeWithSpawn(new Set([2, 3]));
    process.kill(c2.adapter.pid!, "SIGKILL");
    await until(() => (c2.events.crash_loop ?? []).length >= 1, 5000, "crash_loop at 3rd failure");
    await sleep(150);
    expect(c2.events.crash_loop ?? []).toHaveLength(1);
    expect(c2.runner.isCrashLoop).toBe(true);
    expect(c2.adapter.health().process).not.toBe("running");
    expect(c2.getSpawns()).toBe(3);

    // Case 3: reaching crash_loop clears and guards any already-scheduled respawn timer so no replacement child starts after the limit.
    const c3 = await makeWithSpawn(new Set(), { count: 2, windowMs: 60_000 }, [80]);
    process.kill(c3.adapter.pid!, "SIGKILL");
    await until(() => c3.adapter.health().process !== "running", 3000, "initial crash exit");
    await sleep(15); // 80 ms respawn timer is now armed, spawn #2 has not started yet
    expect(c3.getSpawns()).toBe(1);
    (c3.runner as any).recordCrashAndRespawn(); // 2nd crash hits limit 2 while timer is pending
    await sleep(160); // well past the 80 ms timer
    expect(c3.events.crash_loop ?? []).toHaveLength(1);
    expect(c3.runner.isCrashLoop).toBe(true);
    expect(c3.getSpawns()).toBe(1);
  });

  it("[P2-re-review] pause() -> wake() -> pushChannelMessage() before pause settles joins the waking transition and sends one prompt with no message_failed", async () => {
    const dir = tmp(), state = tmp();
    const config = { working_directory: dir, backend: "antigravity", cli_adapter: "acp", skipPermissions: false } as InstanceConfig;
    const profile = { ...AGY_PROFILE, args: () => [FAKE] };
    let spawns = 0;
    const spawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
      spawns++;
      return nodeSpawn(command, args as string[], options);
    }) as never;
    let runner!: AcpRunner;
    const adapter = new AcpAdapter({
      profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, spawn,
      env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.9" },
      makeRunner: a => (runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend: "antigravity", logger })),
    });
    runners.push(runner);
    const events: Record<string, any[]> = {};
    for (const name of ["message_failed", "message_confirmed", "auto_woke"]) runner.on(name, (d: unknown) => (events[name] ??= []).push(d));
    await runner.start();
    const fleet = new IpcClient(join(dir, "channel.sock"));
    clients.push(fleet);
    await fleet.connect();
    const outbound: any[] = [];
    fleet.on("message", (m: any) => {
      if (m.type === "fleet_outbound") {
        outbound.push(m);
        fleet.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "m-pw-reply" } });
      }
    });

    // Hold adapter.stop() inside pause() so both wake() and pushChannelMessage() arrive while pauseWake === "pausing".
    let releasePause!: () => void;
    let stopEntered = false;
    const origStop = adapter.stop.bind(adapter);
    adapter.stop = async () => {
      stopEntered = true;
      await new Promise<void>(r => { releasePause = r; });
      adapter.stop = origStop;
      return origStop();
    };

    const pauseDone = runner.pause("operator");
    await until(() => stopEntered, 2000, "pause entered adapter.stop");
    const wakeDone = runner.wake();
    runner.pushChannelMessage("hello across pause-wake", { chat_id: "chat-1", message_id: "m-pw", user: "alice", source: "web" });

    releasePause();
    await Promise.all([pauseDone, wakeDone]);
    await runner.waitForDeliveryWritesToDrain(5000);

    expect(events.message_failed ?? []).toEqual([]);
    expect(runner.isPaused).toBe(false);
    expect(spawns).toBe(2); // initial start + 1 wake (no duplicate launch)
    const prompts = calls(state).filter(c => c.in === "session/prompt");
    expect(prompts).toHaveLength(1);
    expect(outbound.filter(o => o.tool === "reply")).toHaveLength(1);
  });
});

