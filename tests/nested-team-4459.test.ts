/**
 * #4459: one agent builds a whole team. A coordinator creates a leader per group with tool_set "coordinator"; each leader
 * then creates its own members, puts them in a team and may delete them again. No person changes a setting or restarts
 * an agent in between. The rules are tested one by one elsewhere (tool-set-grant-m3733, creator-delete-m4372); this goes
 * through all of them in a row, with what the create itself saved, and through both checks a tool call passes: the
 * agent's own tool set, and who asked at the start of the request (request-context policy). Real FleetManager; agent
 * starts are stubbed.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeProbeWorker } from "./helpers/probe-worker.js";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { captureRequestContextCall } from "../src/request-context-call.js";
import { REQUEST_CONTEXT_POLICY_COPY } from "../src/request-context-policy.js";
import type { RequestContextV1 } from "../src/request-context-protocol.js";
import { requestContextDigest } from "../src/request-context-store.js";

const dirs: string[] = [];
const managers: FleetManager[] = [];
beforeEach(() => { FakeProbeWorker.reset(); FakeProbeWorker.answer = () => null; });
afterEach(() => {
  for (const fm of managers.splice(0)) (fm as unknown as { stopCliEnvProbes(): void }).stopCliEnvProbes();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => { const d = mkdtempSync(join(tmpdir(), "agend-4459-")); dirs.push(d); return d; };

/** A planner that may create agents, and nothing set by a person beyond that. */
function fleet() {
  const dataDir = temp(), configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, yaml.dump({ instances: { planner: { working_directory: temp(), tool_set: "coordinator" } } }));
  const fm = new FleetManager(dataDir); managers.push(fm);
  fm.loadConfig(configPath);
  vi.spyOn(fm, "createForumTopic").mockResolvedValue("901" as never);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  const may = (caller: string, tool: string) =>
    (fm as unknown as { checkToolPermission(sink: string, name: string, tool: string): { allowed: boolean } }).checkToolPermission("ipc-outbound", caller, tool).allowed;
  /** As a tool call arrives: refused by the agent's own tool set first, then the handler. */
  const call = async (caller: string, tool: string, args: Record<string, unknown>) => {
    if (!may(caller, tool)) return { result: null, error: "not in its tool set" };
    let result: any, error: string | undefined;
    await outboundHandlers.get(tool)!(fm as never, args, (r, e) => { result = r; error = e; }, { instanceName: caller } as never);
    return { result, error };
  };
  const create = async (caller: string, args: Record<string, unknown> = {}) => {
    const out = await call(caller, "create_instance", { directory: temp(), ...args });
    expect(out.error).toBeUndefined();
    return out.result.name as string;
  };
  const saved = () => yaml.load(readFileSync(configPath, "utf8")) as { instances: Record<string, Record<string, unknown>>; teams?: Record<string, { members: string[] }> };
  return { fm, may, call, create, saved };
}

describe("#4459: an agent builds a team of teams", () => {
  it("planner → a leader per group → each leader's own members and team, with no setting changed by hand", async () => {
    const f = fleet(), groups = ["art", "design", "code"], leaders: Record<string, string> = {};
    for (const group of groups) leaders[group] = await f.create("planner", { tool_set: "coordinator" });
    for (const group of groups) {
      const leader = leaders[group]!;
      expect(f.saved().instances[leader]).toMatchObject({ tool_set: "coordinator", created_by: "planner", reports_to: "planner" });
      const members = [await f.create(leader), await f.create(leader)];
      expect((await f.call(leader, "create_team", { name: group, members: [leader, ...members] })).error).toBeUndefined();
      expect(f.saved().teams![group]!.members).toEqual([leader, ...members]);
      for (const m of members) {
        expect(f.saved().instances[m]).toMatchObject({ created_by: leader, reports_to: leader });
        expect(f.may(m, "create_instance"), "a member stays a worker").toBe(false);
      }
      expect((await f.call(leader, "delete_instance", { name: members[1]! })).error).toBeUndefined();
      expect(f.saved().instances[members[1]!]).toBeUndefined();
    }
  });

  it("a leader created without tool_set is a worker, and can create nobody", async () => {
    const f = fleet(), leader = await f.create("planner");
    expect((await f.call(leader, "create_instance", { directory: temp() })).error).toBe("not in its tool set");
  });

  it("the chain never climbs: a leader grants up to its own profile, and doesn't touch another leader's members", async () => {
    const f = fleet(), art = await f.create("planner", { tool_set: "coordinator" }), code = await f.create("planner", { tool_set: "coordinator" });
    for (const tool_set of ["full", "general"]) expect((await f.call(art, "create_instance", { directory: temp(), tool_set })).error).toBeTruthy();
    const member = await f.create(code);
    expect((await f.call(art, "delete_instance", { name: member })).error).toMatch(/may delete only itself and the agents it created/);
    expect(f.saved().instances[member]).toBeDefined();
  });
});

describe("#4459: the person who asked first is still the one who counts at the leader", () => {
  const ADMIN = "1001", TG_ADMIN = "2001", OTHER = "1002";
  /** The leader's turn, begun by the planner's message: the same request, one step down. */
  function leaderTurn(userId: string, platform: "discord" | "telegram" = "discord") {
    const root = randomUUID();
    const context: RequestContextV1 = { ref: { version: 1, contextId: randomUUID(), rootContextId: root, parentContextId: root }, rootEvidenceRef: "human:fixture", ingress: "owner",
      initiatingActor: { kind: "person", platform, userId }, source: { instance: "leader", incarnation: "v1" }, sourceAudience: { kind: "instance", ref: root } } as RequestContextV1;
    const lease = captureRequestContextCall({ token: randomUUID(), inputId: "admitted", context, wireSha256: requestContextDigest("input"),
      owner: { instance: "leader", incarnation: "v1", workGeneration: "work", daemonBootId: "boot", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 } }, () => true);
    return { coverage: "covered" as const, lease };
  }
  function policy(leaderAdapter: string | null = "discord", admission?: ReturnType<typeof leaderTurn>) {
    const adapters = new Map([["discord", { id: "discord", type: "discord" }], ["telegram", { id: "telegram", type: "telegram" }]]);
    const m = Object.assign(Object.create(FleetManager.prototype), { adapters, worlds: new Map(), getInstanceAdapterId: () => leaderAdapter ?? undefined, emitSseEvent: vi.fn(),
      fleetConfig: { instances: { leader: {} }, channels: [{ id: "discord", type: "discord", access: { allowed_users: [ADMIN] } }, { id: "telegram", type: "telegram", access: { allowed_users: [TG_ADMIN] } }] } });
    return (userId: string, tool: string, platform?: "discord" | "telegram") =>
      m.makeRequestContextPolicy().assert({ instance: "leader", tool, args: {}, admission: admission ?? leaderTurn(userId, platform) });
  }
  it.each(["create_instance", "create_team", "delete_instance"])("%s goes through when a fleet administrator asked the planner, and not when somebody else did", (tool) => {
    const assert = policy();
    expect(assert(ADMIN, tool).kind).toBe("ordinary");
    expect(() => assert(OTHER, tool)).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.settings);
  });

  // Administrators belong to the chat app that owns the agent (docs/SECURITY.md, #754): refused as before, with the way out.
  const { adminapp, settings } = REQUEST_CONTEXT_POLICY_COPY.en;
  it("an administrator of the other chat app is still refused, and told where to ask", () => {
    expect(() => policy("discord")(TG_ADMIN, "create_instance", "telegram")).toThrow(adminapp);
    expect(() => policy("telegram")(ADMIN, "create_instance", "discord")).toThrow(adminapp);
  });
  it("nobody else sees that text: not an administrator anywhere, the other app's number on this one, or an agent with no chat app", () => {
    expect(() => policy("discord")(OTHER, "create_instance", "telegram")).toThrow(settings);
    expect(() => policy("discord")(TG_ADMIN, "create_instance", "discord")).toThrow(settings);
    expect(() => policy("discord")(ADMIN, "create_instance", "telegram")).toThrow(settings);
    expect(() => policy(null)(TG_ADMIN, "create_instance", "telegram")).toThrow(settings);
  });
  it.each(["guest", "hub"] as const)("a %s request isn't told either, whoever sent it", (ingress) => {
    const { lease } = leaderTurn(TG_ADMIN, "telegram");
    const actor = ingress === "hub" ? { kind: "person" as const, platform: "hub" as const, hubId: "demo-hub", id: "directory/demo" } : lease.snapshot.context.initiatingActor;
    const outside = captureRequestContextCall({ ...lease.snapshot, context: { ...lease.snapshot.context, ingress, initiatingActor: actor } as RequestContextV1 }, () => true);
    let message = "";
    try { policy("discord", { coverage: "covered", lease: outside })(TG_ADMIN, "update_instance_config"); } catch (e) { message = (e as Error).message; }
    expect(message).toBe(settings);
  });
});
