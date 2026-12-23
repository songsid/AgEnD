/**
 * #3731 design review, must-fix 4, at run time: a release outside a behaviour's verified range takes its safe path (own tools ask, an
 * interjection waits in the queue), and the "unverified version" state is shown on the instance in the dashboard. The ranges and their
 * fixtures are tests/acp-version-gates-3731.test.ts.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { IpcClient } from "../src/channel/ipc-bridge.js";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpRunner } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE, GROK_PROFILE } from "../src/adapters/acp/profiles.js";
import { bindAdapter } from "../src/adapters/registry.js";
import type { InstanceConfig } from "../src/types.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");

// ── the safe paths, with the runner and the fake agent ──
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const runners: AcpRunner[] = [];
const clients: IpcClient[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acpg-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 6000, what = "condition") => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(15); } };
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  await Promise.all(runners.splice(0).map(r => r.stop().catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function boot(o: { grok?: boolean; version: string; config?: Partial<InstanceConfig>; env?: Record<string, string> }) {
  const dir = tmp(), state = tmp();
  const backend = o.grok ? "grok" : "antigravity";
  const config = { working_directory: dir, backend, cli_adapter: "acp", ...o.config } as InstanceConfig;
  const profile = { ...(o.grok ? GROK_PROFILE : AGY_PROFILE), versionOf: AGY_PROFILE.versionOf, args: () => [FAKE] };
  const holder: { runner?: AcpRunner } = {};
  const adapter = new AcpAdapter({ profile, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger, env: { PATH: process.env.PATH },
    childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: o.version, ...o.env },
    makeRunner: a => (holder.runner = new AcpRunner(a, { name: "worker", config, instanceDir: dir, topicMode: true, backend, logger })) });
  bindAdapter(adapter);
  const runner = holder.runner!; runners.push(runner);
  const steered: any[] = []; runner.on("message_steered", (d: unknown) => steered.push(d));
  await runner.start();
  const fleet = new IpcClient(join(dir, "channel.sock")); clients.push(fleet); await fleet.connect();
  fleet.on("message", (m: any) => { if (m.type === "fleet_outbound") fleet.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "m1" } }); });
  return { runner, adapter, fleet, state, steered, config };
}
const meta = (id: string) => ({ chat_id: "chat-1", message_id: id, user: "alice", user_id: "u-alice", source: "web" });
const calls = (state: string): any[] => readFileSync(join(state, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const turnEnds = (r: AcpRunner) => r.steps.snapshot(undefined, { thoughts: false }).steps.filter(s => s.kind === "turn_end").map(s => s.note);

describe("a release outside a behaviour's range takes its safe path", () => {
  it("own tools: on a verified release the reply tool is allowed once without asking; on an unverified one it asks like any tool", async () => {
    const ok = await boot({ grok: true, version: "1.0.92", config: { skipPermissions: false } });
    ok.fleet.send({ type: "fleet_inbound", content: "#owntool", meta: meta("a") });
    await until(() => ok.runner.steps.pendingPermissions().length === 1, 5000, "create_instance asks");
    expect(ok.runner.steps.pendingPermissions().map(p => (p.tool as any).title)).toEqual(["agend_acp__create_instance"]);
    const newer = await boot({ grok: true, version: "1.0.93", config: { skipPermissions: false } });
    newer.fleet.send({ type: "fleet_inbound", content: "#owntool", meta: meta("b") });
    await until(() => newer.runner.steps.pendingPermissions().length === 1, 5000, "the reply asks");
    expect(newer.runner.steps.pendingPermissions().map(p => (p.tool as any).title)).toEqual(["agend_acp__reply"]);   // it asks, it is not allowed
    expect(calls(newer.state).some(c => c.permissionOutcome)).toBe(false);
  });


});

