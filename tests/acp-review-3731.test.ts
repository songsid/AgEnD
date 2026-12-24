/**
 * #3731 design review: the must-fixes 1 and 3 and the tests the review's sections 3 and 4 name, against the ACP runner with the fake
 * agent behind it (and the fleet's pieces they rely on, called on their own).
 *
 *  - must-fix 1: an ACP turn gets no less than a tmux turn's limits. With request context off (the only mode this release has) every
 *    limit the fleet applies holds whatever the runner; what a tmux runner adds itself is refused here (a Hub question, a restricted
 *    Classic room, a start under request context). A person's message that was admitted always ends visibly: delivered, failed (❌) or
 *    cancelled (❌ with a notice); its receipt is `delivered` only with the agent's own word, from the process it was bound to.
 *  - must-fix 3: an interruption cancels only the sender's own running turn, or any turn for a fleet admin; anyone else's waits.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IpcClient } from "../src/channel/ipc-bridge.js";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpRunner } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE, GROK_PROFILE, buildChildEnv } from "../src/adapters/acp/profiles.js";
import { bindAdapter, requestContextTmuxRunner } from "../src/adapters/registry.js";
import { FleetManager, remoteCardRequiresAdmin } from "../src/fleet-manager.js";
import { bindHumanReceipt, createHumanReceipt, getHumanReceipt, initializeHumanReceipts, settleHumanReceipt, webHumanOrigin } from "../src/human-delivery-receipts.js";
import type { InstanceConfig } from "../src/types.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const runners: AcpRunner[] = [];
const clients: IpcClient[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acpv-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 6000, what = "condition") => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(15); } };
/** Waits for an outcome, then the test asserts it: a missing outcome fails on its assertion, never on a wait that runs out. */
const settle = async (cond: () => boolean, ms = 6000) => { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 25)); };
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  await Promise.all(runners.splice(0).map(r => r.stop().catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** `grok`: `_x.ai/interject`; default agy (a folded second prompt); `plain`: no way to add to a turn (the cancel path). */
async function boot(o: { grok?: boolean; plain?: boolean; env?: Record<string, string>; config?: Partial<InstanceConfig>; respawn?: number[] } = {}) {
  const dir = tmp(), state = tmp();
  const config = { working_directory: dir, backend: o.grok ? "grok" : "antigravity", cli_adapter: "acp", ...o.config } as InstanceConfig;
  const base = o.grok ? GROK_PROFILE : AGY_PROFILE;
  const profile = { ...base, ...(o.plain ? { interject: undefined } : {}), versionOf: AGY_PROFILE.versionOf, args: () => [FAKE] };
  const holder: { runner?: AcpRunner } = {};
  const adapter = new AcpAdapter({
    profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, env: { PATH: process.env.PATH },
    childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: o.grok ? "1.0.92" : "1.5.24", ...o.env },
    makeRunner: a => (holder.runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend: config.backend!, logger, ...(o.respawn ? { respawnDelaysMs: o.respawn } : {}) })),
  });
  bindAdapter(adapter);
  const runner = holder.runner!;
  runners.push(runner);
  const ev: Record<string, any[]> = {};
  for (const name of ["message_steered", "message_queued", "message_delivered", "message_confirmed", "message_failed", "human_messages_cancelled", "crash_respawn"]) runner.on(name, (d: unknown) => (ev[name] ??= []).push(d));
  await runner.start();
  const fleet = new IpcClient(join(dir, "channel.sock"));
  clients.push(fleet);
  await fleet.connect();
  fleet.on("message", (m: any) => { if (m.type === "fleet_outbound") fleet.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "m1" } }); });
  return { runner, adapter, fleet, state, ev };
}
type H = Awaited<ReturnType<typeof boot>>;
const person = (id: string, user = "alice", extra: Record<string, string> = {}) => ({ chat_id: "chat-1", message_id: id, user, user_id: `u-${user}`, source: "web", ...extra });
const agent = (id: string, from: string) => ({ chat_id: "", message_id: id, user: `instance:${from}`, user_id: `instance:${from}`, source: "cross_instance", from_instance: from });
const steps = (h: H) => h.runner.steps.snapshot(undefined, { thoughts: false }).steps;
const turnEnds = (h: H) => steps(h).filter(s => s.kind === "turn_end").map(s => s.note);
const calls = (state: string): any[] => readFileSync(join(state, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const cancels = (h: H) => calls(h.state).filter(c => "cancelled" in c);
const prompts = (h: H): string[] => Object.values(JSON.parse(readFileSync(join(h.state, "sessions.json"), "utf8")) as Record<string, string[]>).flat();
const NOTE = /was interrupted by .* before it finished/;
const working = (h: H) => until(() => h.runner.getInstanceState() === "working", 3000, "the turn to start");



describe("must-fix 1: an ACP runner never runs with fewer limits than a tmux one", () => {
  it("is never a request-context launch: no call covered, no turn snapshot or owner, no idle proof for a first activation", async () => {
    const h = await boot();
    const r = h.runner;
    expect([r.requestContextCallsRequired(), r.requestContextCall("x"), r.requestContextTurnSnapshot(), r.captureRequestContextOwner(), r.requestContextHelperReadiness()]).toEqual([false, null, null, null, null]);
    expect(await r.captureRequestContextIdle()).toBeNull();
    await expect(r.captureRequestContextRetirement()).rejects.toThrow(/unavailable/);
    expect(r.requestContextLaunchObservation()).toMatchObject({ daemonBootId: r.bootId, replacementRequired: true });
    expect(() => requestContextTmuxRunner(r)).toThrow(/not available for an instance that runs over acp/i);
  });

  it("is not started under request context, nor in a restricted Classic room; a legacy room changes nothing", async () => {
    const h = await boot();
    expect(() => h.runner.setRequestContextLocalLifecycle()).toThrow(/does not support request context yet/);
    expect(() => h.runner.bindRequestContextPolicy()).toThrow(/does not support request context yet/);
    expect(() => h.runner.setClassicRestriction({ mode: "restricted" })).toThrow(/restricted room/);
    expect(() => h.runner.setClassicRestriction({ mode: "legacy" })).not.toThrow();
  });

  it("takes no Hub question: the fleet refuses it before anything is written, and the runner refuses one as a backstop", async () => {
    const h = await boot();
    expect(() => h.runner.registerHubContactAdmission("cid", "q", async () => () => true)).toThrow(/Hub questions are not available/);
    const daemonsGet = vi.fn();
    const fake = { shuttingDown: false, requestContextAdmission: undefined, hubAgentConfig: () => ({ backend: "grok", cli_adapter: "acp" }),
      instanceRunsAcp: (name: string) => name === "worker", hubQuestionRefusal: (FleetManager.prototype as any).hubQuestionRefusal, logger: { info: vi.fn(), warn: vi.fn() }, daemons: { get: daemonsGet } };
    const delivered = await (FleetManager.prototype as any).deliverHubQuestion.call(fake, { agent: "worker", stillCurrent: () => true, correlationId: "c" });
    expect(delivered).toBe(false);
    expect(daemonsGet).not.toHaveBeenCalled();
  });
});

describe("must-fix 1: a person's message after admission ends visibly, and its receipt says only what is proven", () => {
  function receipts(h: H) {
    const db = new Database(":memory:");
    initializeHumanReceipts(db);
    h.runner.on("human_receipt_result", (r: any) => settleHumanReceipt(db, r.receipt_id, "worker", r.owner_key, r.proof, h.runner.captureHumanReceiptOwner()));
    /** The fleet's part (humanReceiptPayload + bindHumanReceiptPayload): a receipt bound to the runner's owner and the exact wire. */
    const admit = (content: string, meta: Record<string, string>) => {
      const row = createHumanReceipt(db, { targetInstance: "worker", originalBody: content, origin: webHumanOrigin(), inputKind: "fleet_inbound", managerBootId: "mb" });
      const withId = { ...meta, human_receipt_id: row.receipt_id, verification_id: row.message_id };
      const owner = h.runner.captureHumanReceiptOwner()!;
      const bound = bindHumanReceipt(db, row.receipt_id, "worker", owner, h.runner.humanReceiptWire(content, withId, "fleet_inbound"), "mb");
      return { id: row.receipt_id, meta: { ...withId, human_owner_key: owner, human_daemon_owner: owner, human_wire_sha256: bound.wire_sha256! } };
    };
    return { admit, state: (id: string) => getHumanReceipt(db, id) };
  }

  it("delivered: the agent's own word that it has the prompt is a positive proof (tag acp-turn)", async () => {
    const h = await boot();
    const r = receipts(h);
    const m = r.admit("hello", person("m1"));
    h.fleet.send({ type: "fleet_inbound", content: "hello", meta: m.meta });
    await until(() => turnEnds(h).length === 1, 6000, "the turn");
    await until(() => r.state(m.id)?.state === "delivered", 2000, "the receipt");
    expect(r.state(m.id)).toMatchObject({ state: "delivered", proof_tag: "acp-turn", proof_mode: "idle_submit" });
    expect(h.ev.message_delivered).toContainEqual({ chatId: "chat-1", messageId: "m1" });
  });

  it("cancelled while it waited (a person's /cancel, a new delivery epoch): ❌ with the cancel notice, receipt uncertain", async () => {
    const h = await boot({ plain: true });
    const r = receipts(h);
    h.fleet.send({ type: "fleet_inbound", content: "A #slow", meta: person("a") });
    await working(h);
    const m = r.admit("waits", person("m2"));
    h.fleet.send({ type: "fleet_inbound", content: "waits", meta: m.meta });
    await until(() => h.runner.inboxOrder().length === 1, 2000, "it to wait");
    h.runner.clearPendingDeliveries();
    await h.adapter.cancel();
    await until(() => (h.ev.human_messages_cancelled ?? []).length === 1, 4000, "the cancel notice");
    expect(h.ev.human_messages_cancelled![0].messages).toEqual([{ chatId: "chat-1", messageId: "m2" }]);
    expect(r.state(m.id)?.state).toBe("uncertain");
  });

  it("an epoch change between the fleet's admission and the runner's: ❌ with the cancel notice, receipt uncertain", async () => {
    const h = await boot();
    const r = receipts(h);
    const m = r.admit("late", person("m3"));
    h.runner.clearPendingDeliveries();                                         // a cancel landed in between
    h.fleet.send({ type: "fleet_inbound", content: "late", meta: m.meta, delivery_epoch: 0 });
    await until(() => (h.ev.human_messages_cancelled ?? []).length === 1, 4000, "the cancel notice");
    expect(r.state(m.id)?.state).toBe("uncertain");
    expect(turnEnds(h)).toEqual([]);
  });

  it("a stop or restart while it waited: ❌ failed (it never reached the agent), receipt uncertain — never dropped silently", async () => {
    const h = await boot({ plain: true });
    const r = receipts(h);
    h.fleet.send({ type: "fleet_inbound", content: "A #slow", meta: person("a") });
    await working(h);
    const m = r.admit("waits", person("m4"));
    h.fleet.send({ type: "fleet_inbound", content: "waits", meta: m.meta });
    await until(() => h.runner.inboxOrder().length === 1, 2000, "it to wait");
    await h.runner.stop();
    await settle(() => (h.ev.message_failed ?? []).some(s => s.messageId === "m4"), 4000);
    expect((h.ev.message_failed ?? []).map(s => s.messageId), "the person's message ends failed").toContain("m4");
    expect(r.state(m.id)?.state).toBe("uncertain");
  });

  it("the agent process dies after it took the message: delivered, then ❌ for the turn that failed; the receipt stays delivered", async () => {
    const h = await boot({ respawn: [30] });
    const r = receipts(h);
    const m = r.admit("#crash", person("m5"));
    h.fleet.send({ type: "fleet_inbound", content: "#crash", meta: m.meta });
    await until(() => (h.ev.crash_respawn ?? []).length === 1, 6000, "the respawn");
    expect(h.ev.message_delivered).toContainEqual({ chatId: "chat-1", messageId: "m5" });
    expect(h.ev.message_failed).toContainEqual({ chatId: "chat-1", messageId: "m5" });
    expect(r.state(m.id)?.state).toBe("delivered");
  });

  it("an epoch change after the fleet bound it, the message still runs: delivered on the page, but no proof — the receipt is uncertain", async () => {
    const h = await boot();
    const r = receipts(h);
    const results: any[] = [];
    h.runner.on("human_receipt_result", (x: unknown) => results.push(x));
    const m = r.admit("hello", person("m6"));
    h.runner.adoptFleetDeliveryEpoch(5);                                       // the owner it was bound to is no longer the current one
    h.fleet.send({ type: "fleet_inbound", content: "hello", meta: m.meta, delivery_epoch: 5 });
    await until(() => turnEnds(h).length === 1, 6000, "the turn");
    await sleep(50);
    expect(h.ev.message_delivered).toContainEqual({ chatId: "chat-1", messageId: "m6" });
    expect(results).toEqual([{ receipt_id: m.id, owner_key: m.meta.human_owner_key, proof: null }]);   // the runner itself gives no proof (the store would refuse one too)
    expect(r.state(m.id)?.state).toBe("uncertain");
  });
});

describe("review section 3: who answers a permission request", () => {
  const src = (f: string) => readFileSync(join(process.cwd(), "src", f), "utf8");
  /** The method each occurrence of `needle` sits in (the nearest member signature above it). */
  function callers(file: string, needle: RegExp): string[] {
    const text = src(file), out: string[] = [];
    for (const m of text.matchAll(needle)) {
      const before = text.slice(0, m.index);
      const sig = [...before.matchAll(/^ {2}(?:private |public |async |static )*([A-Za-z]+)\s*(?:<[^>]*>)?\(/gm)].pop();
      out.push(sig?.[1] ?? "?");
    }
    return out;
  }
  it("the runner answers the CLI only from the policy (onPermission) and a person's answer (answerPermissionByUser)", () => {
    expect([...new Set(callers("adapters/acp/acp-runner.ts", /\.adapter\.answerPermission\(/g))].sort()).toEqual(["answerPermissionByUser", "onPermission"]);
    // …and a person's answer comes only from the chat card and the fleet's /ui/permission route, both admin-only.
    expect(callers("adapters/acp/acp-runner.ts", /\bthis\.answerPermissionByUser\(/g)).toEqual(["answerRemoteCard"]);
    expect(callers("fleet-manager.ts", /\.answerPermissionByUser\(/g)).toEqual(["answerAcpPermission"]);
    // The adapter passes it to the client only there; the client itself only ever cancels waiting requests.
    expect(callers("adapters/acp/acp-adapter.ts", /client\??\.answerPermission\(/g)).toEqual(["answerPermission"]);
    expect(callers("adapters/acp/client.ts", /this\.answerPermission\(/g)).toEqual(["cancelAllPermissions"]);
  });
});

describe("review section 4", () => {
  it("the child's environment keys are a fixed list: fleet tokens and other variables never reach it", () => {
    const source = { PATH: "/bin", HOME: "/h", USER: "u", LANG: "C", LC_ALL: "C", TMPDIR: "/t", XDG_CONFIG_HOME: "/x", HTTPS_PROXY: "p", NO_PROXY: "n",
      XAI_API_KEY: "k", GROK_HOME: "/g", GEMINI_API_KEY: "g", AGEND_HOME: "/a", AGEND_WEB_TOKEN: "t", DISCORD_TOKEN: "d", TELEGRAM_BOT_TOKEN: "t", OPENAI_API_KEY: "o", RANDOM_SECRET: "s" };
    expect(Object.keys(buildChildEnv(GROK_PROFILE, source)).sort()).toEqual(["GROK_HOME", "HOME", "HTTPS_PROXY", "LANG", "LC_ALL", "NO_PROXY", "PATH", "TERM", "TMPDIR", "USER", "XAI_API_KEY", "XDG_CONFIG_HOME"]);
    expect(Object.keys(buildChildEnv(AGY_PROFILE, source)).sort()).toEqual(["AGY_CLI_DISABLE_AUTO_UPDATE", "GEMINI_API_KEY", "HOME", "HTTPS_PROXY", "LANG", "LC_ALL", "NO_PROXY", "PATH", "TERM", "TMPDIR", "USER", "XDG_CONFIG_HOME"]);
    expect(Object.keys(buildChildEnv(GROK_PROFILE, source, {}, true)).sort()).toEqual(["HOME", "HTTPS_PROXY", "LANG", "LC_ALL", "NO_PROXY", "PATH", "TERM", "TMPDIR", "USER", "XDG_CONFIG_HOME"]);   // a named account
  });

  it("an ACP permission card is CLI-owned: only a fleet admin's click is taken, a member's is refused before anything reaches the CLI", async () => {
    const h = await boot({ config: { skipPermissions: false } });
    const cards: any[] = [];
    h.runner.on("remote_card", (d: any) => cards.push(d.card));
    h.fleet.send({ type: "fleet_inbound", content: "#tool", meta: person("p") });
    await until(() => cards.length === 1, 5000, "the card");
    expect(cards[0]).toMatchObject({ acpPermission: true, webOnly: true });
    expect(remoteCardRequiresAdmin(cards[0])).toBe(true);
    const fake = { isFleetAdmin: (u: string) => u === "admin", classicChannels: undefined, worlds: new Map(), accessManager: { isAllowed: () => true } };
    const entry = { remoteCard: { requiresAdmin: remoteCardRequiresAdmin(cards[0]) }, instanceName: "worker", chatId: "c", adapterId: "tg" };
    expect((FleetManager.prototype as any).mayAnswerRemoteCard.call(fake, "member", entry)).toBe(false);
    expect((FleetManager.prototype as any).mayAnswerRemoteCard.call(fake, "admin", entry)).toBe(true);
    await sleep(100);
    expect(calls(h.state).some(c => c.permissionOutcome)).toBe(false);
  });

  it("an answer sent while the runner is gone is refused, not kept: when it comes back nothing is replayed", async () => {
    const fleet = { lifecycle: { daemons: new Map<string, unknown>() }, daemons: new Map<string, unknown>() };
    expect((FleetManager.prototype as any).answerAcpPermission.call(fleet, "worker", "perm-n0-x-1", "allow")).toMatch(/not running over ACP/);
    const h = await boot({ config: { skipPermissions: false } });
    fleet.lifecycle.daemons.set("worker", h.runner); fleet.daemons.set("worker", h.runner);
    h.fleet.send({ type: "fleet_inbound", content: "#tool", meta: person("web-0001") });
    await until(() => h.runner.steps.pendingPermissions().length === 1, 5000, "the request");
    await sleep(200);
    expect(calls(h.state).some(c => c.permissionOutcome)).toBe(false);          // the earlier answer was not applied to it
    expect(h.runner.steps.pendingPermissions()).toHaveLength(1);
    expect(turnEnds(h)).toEqual([]);
  });
});
