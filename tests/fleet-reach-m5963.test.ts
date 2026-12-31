/**
 * M-5963: reaching the whole fleet at once is for General and the agents a person gave `tool_set: coordinator`.
 * `full` is refused too: on many fleets it is only the default. Two rights: broadcast `all: true`, and a new decision
 * with scope "fleet" (MCP tool over IPC, and the agent endpoint). The refusal names what the caller can use instead.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers, type OutboundMeta } from "../src/outbound-handlers.js";
import { SchedulerDb } from "../src/scheduler/db.js";
import { mayAddressFleet } from "../src/tool-permissions.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type Entry = { working_directory: string; tool_set?: string; general_topic?: boolean; tags?: string[] };
const at = (extra: Partial<Entry> = {}): Entry => ({ working_directory: "/work/app", ...extra });
const INSTANCES: Record<string, Entry> = {
  general: at(), front: at({ general_topic: true }), frontFull: at({ general_topic: true, tool_set: "full" }),
  lead: at({ tool_set: "coordinator" }),
  full: at({ tool_set: "full" }), worker: at({ tool_set: "worker" }), standard: at({ tool_set: "standard" }), unset: at(),
  claimsGeneral: at({ tool_set: "general" }), both: at({ tool_set: "full" }), loner: at({ tool_set: "full" }),
};
const TEAMS = { dev: { members: ["full", "worker", "standard", "unset", "claimsGeneral", "both"] }, ops: { members: ["both"] } };
const ALLOWED = ["general", "front", "frontFull", "lead"];
const REFUSED = ["full", "worker", "standard", "unset", "claimsGeneral"];

async function broadcast(who: string, args: Record<string, unknown>, senderSessionName?: string) {
  const ctx = { fleetConfig: { defaults: {}, instances: INSTANCES, teams: TEAMS },
    adapter: null, logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    instanceIpcClients: new Map(Object.keys(INSTANCES).map(n => [n, { connected: true, send: vi.fn() }])), sessionRegistry: new Map(),
    lifecycle: { daemons: new Map(), isPaused: () => false }, classicChannels: null, eventLog: { logActivity: vi.fn(), insert: vi.fn() },
    admitDurableDelivery: vi.fn((input: any) => ({ deliveryId: `delivery-${input.targetInstance}`, state: "queued", duplicate: false })),
    queueMirrorMessage: vi.fn(), lastActivityMs: () => 0 } as any;
  const meta: OutboundMeta = { instanceName: who, requestId: 1, fleetRequestId: undefined, senderSessionName, operationId: "op-1" };
  let error: string | undefined;
  await outboundHandlers.get("broadcast")!(ctx, { message: "hello", ...args }, (_r, e) => { error = e; }, meta);
  return { error, admitted: ctx.admitDurableDelivery.mock.calls.map((c: any[]) => c[0].targetInstance) as string[] };
}

function decisions() {
  const dir = mkdtempSync(join(tmpdir(), "agend-fleet-reach-")); dirs.push(dir);
  const db = new SchedulerDb(join(dir, "scheduler.db"));
  const sent: any[] = [];
  const fake: any = { scheduler: { db }, fleetConfig: { instances: INSTANCES, teams: TEAMS }, logger: { warn() {}, info() {}, debug() {} },
    instanceIpcClients: new Map(Object.keys(INSTANCES).map(n => [n, { send: (m: unknown) => sent.push(m) }])) };
  for (const m of ["checkToolPermission", "decisionSupersedes", "decisionScopeFor", "decisionHiddenFrom", "decisionProjectRootFor"]) {
    fake[m] = (FleetManager.prototype as any)[m].bind(fake);
  }
  return { db, async post(path: "ipc" | "http", who: string, args: Record<string, unknown>): Promise<any> {
    const payload = { title: "Rule", content: "x", ...args };
    if (path === "http") return (FleetManager.prototype as any).handleDecisionCrudHttp.call(fake, who, "post", payload);
    await (FleetManager.prototype as any).handleDecisionCrud.call(fake, who, { type: "fleet_decision_create", fleetRequestId: "r", payload, meta: { working_directory: "/work/app" } });
    const r = sent.at(-1); return r.error ? { error: r.error } : r.result;
  } };
}

describe("M-5963: broadcast to every running agent", () => {
  it.each(ALLOWED)("%s may", async who => {
    const r = await broadcast(who, { all: true });
    expect(r.error).toBeUndefined();
    expect(r.admitted.sort()).toEqual(Object.keys(INSTANCES).filter(n => n !== who).sort());
  });

  it.each(REFUSED)("%s may not: nothing is sent, and the refusal names its team", async who => {
    const r = await broadcast(who, { all: true });
    expect(r.error).toBe('Only General and agents with tool_set "coordinator" can broadcast to every running agent. Pass team to reach a team (your teams: dev), or targets for named agents. Nothing was sent.');
    expect(r.admitted).toEqual([]);
  });

  it("names each of several teams, and offers targets to an agent in none", async () => {
    expect((await broadcast("both", { all: true })).error).toContain("a team (your teams: dev, ops), or targets");
    expect((await broadcast("loner", { all: true })).error).toBe('Only General and agents with tool_set "coordinator" can broadcast to every running agent. You are in no team: pass targets for named agents. Nothing was sent.');
  });

  it("a session name of someone who may does not help", async () => {
    const r = await broadcast("full", { all: true }, "lead");
    expect(r.error).toContain("Only General and agents");
    expect(r.admitted).toEqual([]);
  });

  it("what the refusal offers works for the refused agent", async () => {
    expect((await broadcast("full", { team: "dev" })).admitted.sort()).toEqual(["both", "claimsGeneral", "standard", "unset", "worker"]);
    expect((await broadcast("loner", { targets: ["lead"] })).admitted).toEqual(["lead"]);
  });
});

for (const path of ["ipc", "http"] as const) {
  describe(`M-5963: a decision for the whole fleet (${path})`, () => {
    it.each(ALLOWED)("%s may", async who => {
      const f = decisions();
      expect(await f.post(path, who, { scope: "fleet" })).toMatchObject({ title: "Rule", scope: "fleet" });
      expect(f.db.listDecisions("/anywhere")).toHaveLength(1);
    });

    it.each(REFUSED)("%s may not: nothing is saved, and the refusal names its team", async who => {
      const f = decisions();
      expect((await f.post(path, who, { scope: "fleet" })).error).toBe('Only General and agents with tool_set "coordinator" can post a decision with scope "fleet". Use scope "team" (your teams: dev) or scope "project" (this folder). Nothing was saved.');
      expect(f.db.listDecisions("/work/app", { includeArchived: true })).toEqual([]);
    });

    it("an agent in no team is offered the project, and the offered scopes work", async () => {
      const f = decisions();
      expect((await f.post(path, "loner", { scope: "fleet" })).error).toBe('Only General and agents with tool_set "coordinator" can post a decision with scope "fleet". You are in no team: use scope "project" (this folder). Nothing was saved.');
      expect(await f.post(path, "loner", { scope: "project" })).toMatchObject({ scope: "project" });
      expect(await f.post(path, "full", { scope: "team" })).toMatchObject({ scope: "team", team: "dev" });
    });

    it('the other scope hints name "fleet" only to an agent that can use it', async () => {
      const f = decisions();
      expect((await f.post(path, "both", {})).error).toBe('You are in several teams (dev, ops): name one with team, or use scope "project"');
      expect((await f.post(path, "loner", { scope: "team" })).error).toBe('You are in no team: use scope "project" (this directory)');
      expect((await f.post(path, "lead", { scope: "team" })).error).toBe('You are in no team: use scope "project" (this directory) or "fleet"');
    });
  });
}

it("M-5963: an unknown agent, and a room agent with no fleet.yaml entry, may not", () => {
  expect(mayAddressFleet(undefined, "classic-room", false)).toBe(false);
  expect(mayAddressFleet({ tool_set: "Coordinator" }, "typo", false)).toBe(false);
});
