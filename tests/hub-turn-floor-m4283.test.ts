/**
 * M-4283 (Hub security review 12/9):
 *  H1 — agents, teams, schedules, rules, task writes, forwards, steer and broadcast are refused in every Hub answer
 *       turn, whether or not the request-context policy is installed (before, only that policy refused them; without it
 *       a Hub turn was held only to contacts and broadcast).
 *  H2 — teardown_deployment, like delete_instance, is for General or the agent that deployed it (recorded by
 *       deploy_template, never from tool args); with no record, General only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { dispatchAgentOperation, toolForAgentOp, ToolNotPermittedError } from "../src/agent-endpoint.js";
import { assertRequestContextOperation, hubTurnFloorCode, REQUEST_CONTEXT_POLICY_COPY, RequestContextPolicyError } from "../src/request-context-policy.js";
import { captureRequestContextCall } from "../src/request-context-call.js";
import { requestContextDigest } from "../src/request-context-store.js";
import type { RequestContextV1 } from "../src/request-context-protocol.js";
import { COMPOSITE_TOOLS, TOOLS } from "../src/channel/mcp-tools.js";
import { EARLY_AGENT_OP_TOOLS, IPC_TYPE_TOOLS, TOOL_PROFILES } from "../src/tool-permissions.js";
import { CONNECTOR_CALL_TOOL } from "../src/connector-tools.js";
import { randomUUID } from "node:crypto";

const dirs: string[] = [];
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const copy = REQUEST_CONTEXT_POLICY_COPY.en;

describe("H1: what the floor refuses", () => {
  it("names the policy's own code for each orchestration tool", () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["create_instance", {}, "agents"], ["deploy_template", {}, "agents"], ["create_team", {}, "teams"],
      ["create_schedule", {}, "schedules"], ["update_schedule", {}, "schedules"], ["delete_schedule", {}, "schedules"],
      ["post_decision", {}, "decisions"], ["update_decision", {}, "decisions"],
      ["task", { action: "create" }, "tasks"], ["task", { action: "update" }, "tasks"], ["task", { action: "claim" }, "tasks"], ["task", {}, "tasks"],
      ["broadcast", {}, "broadcast"],
      ["send_to_instance", { forwards: ["hmsg-1"] }, "forwards"], ["delegate_task", { forwards: ["hmsg-1"] }, "forwards"],
      ["report_result", { target_instance: "agend-hub", forwards: ["hmsg-1"] }, "forwards"], ["request_information", { receipt_id: "r" }, "forwards"],
      ["send_to_instance", { steer: true }, "steer"], ["send_to_instance", { requestedKind: "steer" }, "steer"],
      ["delete_instance", {}, "settings"], ["teardown_deployment", {}, "settings"], ["replace_instance", {}, "settings"],
      ["start_instance", {}, "settings"], ["stop_instance", {}, "settings"], ["restart_instance", {}, "settings"],
      ["pause_instance", {}, "settings"], ["wake_instance", {}, "settings"], ["update_instance_config", {}, "settings"],
      ["migrate_kiro_instance", {}, "settings"], ["reconcile_kiro_instance", {}, "settings"],
      ["update_team", {}, "settings"], ["delete_team", {}, "settings"],
    ];
    for (const [tool, args, code] of cases) expect(hubTurnFloorCode(tool, args), `${tool} ${JSON.stringify(args)}`).toBe(code);
  });

  it("denies by default (Fable F1): settings, the owner's private reads, channel posts and the rest", () => {
    for (const tool of ["set_web_settings", "update_fleet_defaults", "set_display_name", "set_description", "office_set", "checkout_repo", "release_repo",
      "propose_update", "propose_contact_change", "hub_set_intro", "hub_offer_policy", "close_poll", "set_web_theme", "not_a_tool"]) {
      expect(hubTurnFloorCode(tool, {}), tool).toBe("settings");
    }
    // M-4356: a channel post says why (the turn answers a Hub question) and what to do instead.
    for (const tool of ["reply", "edit_message", "react"]) expect(hubTurnFloorCode(tool, {}), tool).toBe("hubturn");
    for (const tool of ["get_instance_logs", "get_fleet_config", "get_web_settings", "get_usage", "get_cache_report", "hub_policy"]) expect(hubTurnFloorCode(tool, {}), tool).toBe("fleet");
    expect(hubTurnFloorCode("react", { message_id: "web-1" })).toBe("hubturn");
    expect(hubTurnFloorCode("hub_room_post", { room: "r", forwards: ["x"] })).toBe("forwards");
    expect(hubTurnFloorCode("web_appearance", { action: "nope" })).toBe("invalid");
    expect(hubTurnFloorCode("web_appearance", { action: "set", args: {} })).not.toBeNull();
  });

  it("lets through the policy's Hub reads, plain contacts, the Hub's own outputs and connector calls", () => {
    for (const action of ["list", "get", "mine", "projects"]) expect(hubTurnFloorCode("task", { action })).toBeNull();
    for (const tool of ["list_instances", "describe_instance", "list_schedules", "list_decisions", "list_teams", "delivery_status", "download_attachment", "hub_room_list", "hub_room_history", "office_view"]) {
      expect(hubTurnFloorCode(tool, { receipt_id: "r" }), tool).toBeNull();
    }
    for (const tool of ["send_to_instance", "request_information", "report_result", "delegate_task"]) {
      expect(hubTurnFloorCode(tool, { steer: false, forwards: [] }), tool).toBeNull();
    }
    expect(hubTurnFloorCode("report_result", { target_instance: "agend-hub", correlation_id: "c" })).toBeNull();
    expect(hubTurnFloorCode("hub_room_post", { room: "r", text: "t" })).toBeNull();
    expect(hubTurnFloorCode("react", { message_id: `hub-room-${randomUUID()}`, emoji: "👍" })).toBeNull();
    expect(hubTurnFloorCode("react", { message_id: `hub-${randomUUID()}`, emoji: "👍" })).toBeNull();
    expect(hubTurnFloorCode(CONNECTOR_CALL_TOOL, { tool: "x" })).toBeNull();
  });

  it("matches the installed policy for a covered Hub request on every tool the Fleet knows", () => {
    const id = randomUUID(), room = randomUUID();
    const context: RequestContextV1 = { ref: { version: 1, contextId: id, rootContextId: id }, rootEvidenceRef: "fixture", ingress: "hub",
      initiatingActor: { kind: "person", platform: "hub", hubId: "demo-hub", id: "directory/demo-person" }, source: { instance: "demo-source", incarnation: "v1" },
      sourceAudience: { kind: "room", ref: room } };
    const lease = captureRequestContextCall({ token: randomUUID(), inputId: "admitted", context, wireSha256: requestContextDigest("input"),
      owner: { instance: "demo-source", incarnation: "v1", workGeneration: "work", daemonBootId: "boot", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 } }, () => true);
    const policy = (tool: string, args: Record<string, unknown>): string | null => {
      try { assertRequestContextOperation({ instance: "demo-source", tool, args, admission: { coverage: "covered", lease } }, "en"); return null; }
      catch (error) { if (error instanceof RequestContextPolicyError) return error.reason; throw error; }
    };
    const tools = new Set<string>([...TOOLS.map(t => t.name), ...Object.values(TOOL_PROFILES).flat(), ...Object.values(IPC_TYPE_TOOLS), ...Object.values(EARLY_AGENT_OP_TOOLS),
      ...COMPOSITE_TOOLS.flatMap(c => [c.name, ...Object.values(c.actions)]), "hub_room_status"]);
    expect(tools.size).toBeGreaterThan(80);
    const variants = (tool: string): Array<Record<string, unknown>> => [
      { room }, { target_instance: "agend-hub", correlation_id: "c", room }, { target_instance: "peer", forwards: ["x"] }, { target_instance: "peer", steer: true },
      ...["list", "get", "create", "update", "claim"].map(action => ({ action })),
      ...(tool === "react" ? [{ message_id: `hub-room-${randomUUID()}` }] : []),
      ...COMPOSITE_TOOLS.filter(c => c.name === tool).flatMap(c => Object.keys(c.actions).map(action => ({ action, args: {} }))),
    ];
    // Decided by their handlers here: these need the request context the floor doesn't have (delegate_task's team, the
    // owner's switch for MCP servers, a Hub room post's audience and a room history's room). A react on a Hub room question
    // is allowed by both (M-4370), so it is compared like any other call.
    const contextBound = (tool: string, args: Record<string, unknown>, decided: string | null) =>
      decided === "team" && (tool === "delegate_task" || args.request_kind === "task")
      || tool === CONNECTOR_CALL_TOOL && decided === "settings"
      || tool === "hub_room_post" && decided === "audience" || tool === "hub_room_history" && decided === "room";
    let compared = 0;
    const mismatches: string[] = [];
    for (const tool of tools) for (const args of variants(tool)) {
      const decided = policy(tool, args), floor = hubTurnFloorCode(tool, args);
      if (contextBound(tool, args, decided)) { expect(floor, `${tool} ${JSON.stringify(args)}`).toBeNull(); continue; }
      if (floor !== decided) mismatches.push(`${tool} ${JSON.stringify(args)}: policy ${decided}, floor ${floor}`);
      compared++;
    }
    expect(mismatches).toEqual([]);
    expect(compared).toBeGreaterThan(800);
    // M-4370: the react on the question goes on (its owner, hubReact, admits only that question's agent); the owner's chat doesn't.
    expect(policy("react", { message_id: `hub-room-${randomUUID()}`, emoji: "👍" })).toBeNull();
    expect(policy("react", { message_id: `hub-${randomUUID()}`, emoji: "👍" })).toBeNull();
    expect(policy("react", { message_id: "web-1", emoji: "👍" })).toBe("hubturn");
    expect(policy("react", { message_id: "hub-room-not-a-uuid", emoji: "👍" })).toBe("hubturn");
    // …and only for a Hub person: the same react in a Hub-ingress context whose actor is unknown (the only other actor
    // Hub ingress takes) is refused by hubOperation.
    const other: RequestContextV1 = { ...context, initiatingActor: { kind: "unknown", reason: "unidentified" } };
    const otherLease = captureRequestContextCall({ token: randomUUID(), inputId: "admitted", context: other, wireSha256: requestContextDigest("input"),
      owner: { instance: "demo-source", incarnation: "v1", workGeneration: "work", daemonBootId: "boot", spawnGeneration: 1, launchFenceEpoch: 0, deliveryEpoch: 0 } }, () => true);
    expect(() => assertRequestContextOperation({ instance: "demo-source", tool: "react", args: { message_id: `hub-room-${randomUUID()}`, emoji: "👍" }, admission: { coverage: "covered", lease: otherLease } }, "en"))
      .toThrow(expect.objectContaining({ reason: "uncovered" }));
  });
});

describe("H1: when the floor applies", () => {
  const floor = (turn: string | null | undefined, restricted: boolean | Error, tool = "create_schedule", args: Record<string, unknown> = {}) => {
    const warn = vi.fn();
    const ctx = {
      hubAnswerTurns: new Map(turn === undefined ? [] : [["dev", turn]]),
      hubContactRestricted: () => { if (restricted instanceof Error) throw restricted; return restricted; },
      logger: { warn },
    };
    return { result: (FleetManager.prototype as any).hubTurnFloor.call(ctx, "dev", tool, args) as string | null, warn };
  };
  it("refuses while answering a Hub question or inside its contact window, and fails closed when the window can't be read", () => {
    expect(floor("hub-q1", false).result).toBe(copy.schedules);
    expect(floor(null, true).result).toBe(copy.schedules);
    expect(floor(undefined, new Error("unreadable")).result).toBe(copy.schedules);
    const { warn } = floor("hub-q1", false, "post_decision");
    expect(warn).toHaveBeenCalledWith({ instance: "dev", tool: "post_decision", code: "decisions" }, "hub-turn floor: refused");
  });
  it("lets the agent answer its own chat while the question only waits, never from the answer turn or an unknown turn", () => {
    for (const tool of ["reply", "edit_message", "react"]) {
      expect(floor(null, true, tool).result, tool).toBeNull();
      expect(floor("hub-q1", true, tool).result, tool).toBe(copy.hubturn);    // M-4356: a known Hub answer turn says so
      expect(floor("hub-q1", new Error("unreadable"), tool).result, tool).toBe(copy.hubturn);
      expect(floor(undefined, true, tool).result, tool).toBe(copy.hubunknown);  // an unknown turn: never claims a Hub turn
      expect(floor(undefined, new Error("unreadable"), tool).result, tool).toBe(copy.hubunknown);   // a failed window read too
    }
    expect(floor(null, true, "set_display_name").result).toBe(copy.settings);
    expect(floor(null, true, "get_fleet_config").result).toBe(copy.fleet);
  });
  it("lets the same call through outside a Hub answer, and lets other calls through inside one", () => {
    expect(floor(null, false).result).toBeNull();
    expect(floor(undefined, false).result).toBeNull();
    expect(floor("hub-q1", true, "list_instances").result).toBeNull();
    expect(floor("hub-q1", true, "send_to_instance", { instance_name: "peer", message: "hi" }).result).toBeNull();
  });
});

describe("H1: sink 1 (every MCP call) refuses with no request-context policy installed", () => {
  function harness() {
    const root = temp("agend-m4283-");
    const fm = new FleetManager(root);
    fm.fleetConfig = { defaults: {}, instances: { dev: { working_directory: root, tool_set: "full" } } } as never;
    vi.spyOn(fm as never as { touchActivity(): void }, "touchActivity").mockImplementation(() => {});
    vi.spyOn(fm as never as { setTopicIcon(): void }, "setTopicIcon").mockImplementation(() => {});
    const send = vi.fn((_m: Record<string, unknown>) => true);
    fm.instanceIpcClients.set("dev", { send } as never);
    const handlers = new Map<string, ReturnType<typeof vi.fn>>();
    const get = outboundHandlers.get.bind(outboundHandlers);
    vi.spyOn(outboundHandlers, "get").mockImplementation(tool => {
      const handler = vi.fn(async (_ctx: unknown, _args: unknown, respond: (r: unknown, e?: string) => void) => respond({ handled: tool }));
      handlers.set(tool, handler);
      return get(tool) ? handler as never : undefined;
    });
    const dispatch = async (tool: string, args: Record<string, unknown>) => {
      send.mockClear(); handlers.clear();
      await (fm as unknown as { handleOutboundFromInstance(n: string, m: Record<string, unknown>): Promise<void> })
        .handleOutboundFromInstance("dev", { tool, args, fleetRequestId: "r" });
      const answer = send.mock.calls[0]![0] as { result: unknown; error?: string };
      return { ...answer, ran: handlers.get(tool)?.mock.calls.length ?? 0 };
    };
    return { fm, dispatch };
  }
  const orchestration: Array<[string, Record<string, unknown>, keyof typeof copy]> = [
    ["create_instance", { directory: "/tmp/x" }, "agents"], ["create_team", { name: "t", members: [] }, "teams"],
    ["create_schedule", { cron: "* * * * *", message: "m" }, "schedules"], ["post_decision", { title: "t", content: "c" }, "decisions"],
    ["task", { action: "create", title: "t" }, "tasks"], ["broadcast", { message: "m", all: true }, "broadcast"],
    ["send_to_instance", { instance_name: "peer", message: "m", forwards: ["hmsg-1"] }, "forwards"],
    ["send_to_instance", { instance_name: "peer", message: "m", steer: true }, "steer"],
    ["teardown_deployment", { name: "d" }, "settings"],
  ];
  it("refuses each before its handler runs while the agent answers a Hub question", async () => {
    const { fm, dispatch } = harness();
    expect((fm as any).requestContextPolicy).toBeUndefined();
    (fm as any).hubAnswerTurns.set("dev", "hub-q1");
    for (const [tool, args, code] of orchestration) {
      const out = await dispatch(tool, args);
      expect(out.error, tool).toBe(copy[code]);
      expect(out.ran, tool).toBe(0);
    }
    expect((await dispatch("list_instances", {})).ran).toBe(1);
  });
  it("runs each once the turn has ended", async () => {
    const { fm, dispatch } = harness();
    (fm as any).hubAnswerTurns.set("dev", null);
    let handled = 0;
    for (const [tool, args, code] of orchestration) {
      const out = await dispatch(tool, args);
      expect(out.error, tool).not.toBe(copy[code]);
      // Schedules, rules and tasks come over typed IPC (sink 2), not as an outbound tool: answered, never floored here.
      if (["create_schedule", "post_decision", "task"].includes(tool)) continue;
      expect(out.error, tool).toBeUndefined();
      expect(out.ran, tool).toBe(1);
      handled++;
    }
    expect(handled).toBe(6);
  });
});

describe("H1: sinks 2 and 3", () => {
  it("sink 2 (typed IPC) asks the floor with the call's payload between the permission check and the dispatch", () => {
    const source = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    const branch = source.slice(source.indexOf("toolForIpcType(msg.type) !== null"), source.indexOf("instance_process_state"));
    const checkAt = branch.indexOf('this.checkToolPermission("ipc-typed"');
    const floorAt = branch.indexOf("this.hubTurnFloor(name, toolForIpcType(msg.type)!, (msg.payload ?? {}) as Record<string, unknown>)");
    expect(checkAt).toBeGreaterThan(-1);
    expect(floorAt).toBeGreaterThan(checkAt);
    expect(branch.indexOf("if (floor) this.refuseTypedIpc(name, msg, floor);")).toBeGreaterThan(floorAt);
    expect(branch.indexOf("else if (typed.allowed)")).toBeGreaterThan(floorAt);
    expect(branch.indexOf("this.dispatchTypedIpc(name, msg)")).toBeGreaterThan(floorAt);
  });

  it("sink 3 (agent endpoint and native MCP) refuses with 403 before any handler, with the call's tool and args", async () => {
    const asked: unknown[] = [];
    const ctx = {
      dataDir: temp("agend-m4283-ep-"),
      fleetConfig: { defaults: {}, instances: { worker: { tool_set: "full" } } },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      handleTaskCrudHttp: vi.fn(async () => ({ ok: true })),
      handleScheduleCrudHttp: vi.fn(async () => ({ ok: true })),
      hubTurnFloor: (agent: string, tool: string, args: Record<string, unknown>) => {
        asked.push([agent, tool, args]);
        return hubTurnFloorCode(tool, args) ? "FLOOR" : null;
      },
    };
    expect(toolForAgentOp("schedule-create")).toBe("create_schedule");
    for (const [op, args] of [["task", { action: "create", title: "t" }], ["schedule-create", { cron: "* * * * *" }]] as const) {
      const err = await dispatchAgentOperation(ctx as never, "worker", op, { ...args }).catch(e => e as Error);
      expect(err, op).toBeInstanceOf(ToolNotPermittedError);
      expect((err as Error).message).toBe("FLOOR");
    }
    expect(asked[0]).toEqual(["worker", "task", { action: "create", title: "t" }]);
    expect(ctx.handleTaskCrudHttp).not.toHaveBeenCalled();
    expect(ctx.handleScheduleCrudHttp).not.toHaveBeenCalled();
    await expect(dispatchAgentOperation(ctx as never, "worker", "task", { action: "list" })).resolves.toEqual({ ok: true });
  });
});

describe("H2: teardown_deployment is for General or the agent that deployed it", () => {
  function ctxFor(instances: Record<string, Record<string, unknown>>) {
    const deleted: string[] = [];
    const team = { members: Object.entries(instances).filter(([, entry]) => (entry.tags as string[] | undefined)?.includes("deployment:pack")).map(([name]) => name) };
    const ctx = {
      fleetConfig: { defaults: {}, instances, teams: { pack: team } },
      saveFleetConfig: vi.fn(),
      lifecycle: { handleDelete: vi.fn(async (a: { name: string }, respond: (r: unknown, e?: string) => void, granted: () => boolean) => {
        if (!granted()) { respond(null, "grant ended"); return; }
        deleted.push(a.name);
        delete instances[a.name];
        respond({});
      }) },
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    } as any;
    return { ctx, deleted };
  }
  async function teardown(ctx: any, caller: string | undefined) {
    let result: unknown, error: string | undefined;
    await outboundHandlers.get("teardown_deployment")!(ctx, { name: "pack" }, (r, e) => { result = r; error = e; }, { instanceName: caller } as any);
    return { result, error };
  }
  const tag = ["deployment:pack"];
  const nonce = "a".repeat(32);
  const deployed = { tags: tag, deployed_by: "lead", created_by: "lead", creator_nonce: nonce };
  const notYours = 'teardown_deployment denied: only the agent that deployed "pack", or General, can tear it down. Nothing was deleted.';
  const unknown = 'teardown_deployment denied: AgEnD has no record of who deployed "pack", so only General can tear it down. Nothing was deleted.';

  it("lets the creator tear down its own deployment", async () => {
    const { ctx, deleted } = ctxFor({ lead: { agent_nonce: nonce }, a: { ...deployed }, b: { ...deployed } });
    const out = await teardown(ctx, "lead");
    expect(out.error).toBeUndefined();
    expect(deleted).toEqual(["a", "b"]);
    expect(ctx.fleetConfig.teams.pack).toBeUndefined();
  });

  it("refuses another agent, one of the deployment's own agents, and a caller with no name; nothing is deleted", async () => {
    for (const caller of ["other", "a", undefined]) {
      const { ctx, deleted } = ctxFor({ lead: {}, other: {}, a: { tags: tag, deployed_by: "lead" } });
      const out = await teardown(ctx, caller);
      expect(out.error, String(caller)).toBe(notYours);
      expect(deleted).toEqual([]);
      expect(ctx.fleetConfig.teams.pack).toBeDefined();
      expect(ctx.saveFleetConfig).not.toHaveBeenCalled();
    }
  });

  it("with no recorded creator (an older deployment, or an agent added with the tag) only General may, and says so", async () => {
    for (const instances of [
      { lead: {}, a: { tags: tag }, b: { tags: tag } } as Record<string, Record<string, unknown>>,
      { lead: {}, a: { tags: tag, deployed_by: "lead" }, intruder: { tags: tag } },
    ]) {
      const { ctx, deleted } = ctxFor(instances);
      const out = await teardown(ctx, "lead");
      expect(out.error).toBe(unknown);
      expect(deleted).toEqual([]);
    }
    const { ctx, deleted } = ctxFor({ admin: { general_topic: true }, a: { tags: tag }, b: { tags: tag, deployed_by: "lead" } });
    expect((await teardown(ctx, "admin")).error).toBeUndefined();
    expect(deleted).toEqual(["a", "b"]);
  });

  it.each([undefined, "b".repeat(32)])("refuses name reuse with nonce %s and legacy name-only grants", async agentNonce => {
    const { ctx, deleted } = ctxFor({ lead: { agent_nonce: agentNonce }, a: { ...deployed } });
    expect((await teardown(ctx, "lead")).error).toBe(notYours);
    expect(deleted).toEqual([]);
    expect(ctx.fleetConfig.teams.pack.members).toEqual(["a"]);

    ctx.fleetConfig.instances.lead.agent_nonce = nonce;
    delete ctx.fleetConfig.instances.a.creator_nonce;
    expect((await teardown(ctx, "lead")).error).toBe(notYours);
    expect(deleted).toEqual([]);
  });

  it("rechecks the deployer nonce in each asynchronous deletion and keeps the team on failure", async () => {
    const { ctx } = ctxFor({ lead: { agent_nonce: nonce }, a: { ...deployed }, b: { ...deployed } });
    const deleted: string[] = [];
    ctx.lifecycle.handleDelete.mockImplementation(async ({ name }: { name: string }, respond: (r: unknown, error?: string) => void, granted: () => boolean) => {
      await Promise.resolve();
      if (name === "b") ctx.fleetConfig.instances.lead.agent_nonce = "b".repeat(32);
      if (!granted()) { respond(null, "grant ended"); return; }
      deleted.push(name);
      delete ctx.fleetConfig.instances[name];
      respond({});
    });
    expect((await teardown(ctx, "lead")).result).toMatchObject({ success: false, deleted: ["a"], team_deleted: false });
    expect(deleted).toEqual(["a"]);
    expect(ctx.fleetConfig.instances.b).toBeDefined();
    expect(ctx.fleetConfig.teams.pack).toBeDefined();
    expect(ctx.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("General's teardown refuses a same-name member replacement before its turn", async () => {
    const { ctx, deleted } = ctxFor({ admin: { general_topic: true }, a: { tags: tag }, b: { tags: tag } });
    const replacement = { agent_nonce: "b".repeat(32) };
    ctx.lifecycle.handleDelete.mockImplementationOnce(async ({ name }: { name: string }, respond: (r: unknown) => void) => {
      expect(name).toBe("a");
      await Promise.resolve();
      deleted.push(name);
      delete ctx.fleetConfig.instances[name];
      ctx.fleetConfig.instances.b = replacement;
      respond({});
    });

    const out = await teardown(ctx, "admin");
    expect(out.error).toBeUndefined();
    expect(out.result).toMatchObject({
      success: false, deleted: ["a"], team_deleted: false,
      errors: [expect.stringMatching(/^b: teardown_deployment denied/)],
    });
    expect(ctx.fleetConfig.instances.b).toBe(replacement);
    expect(ctx.lifecycle.handleDelete).toHaveBeenCalledTimes(1);
    expect(ctx.fleetConfig.teams.pack).toBeDefined();
    expect(ctx.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("keeps a different team created under the same name during teardown", async () => {
    const { ctx } = ctxFor({ lead: { agent_nonce: nonce }, a: { ...deployed } });
    const replacement = { members: ["other"] };
    ctx.lifecycle.handleDelete.mockImplementation(async ({ name }: { name: string }, respond: (r: unknown) => void) => {
      delete ctx.fleetConfig.instances[name];
      ctx.fleetConfig.teams.pack = replacement;
      respond({});
    });
    expect((await teardown(ctx, "lead")).result).toMatchObject({ success: true, deleted: ["a"], team_deleted: false });
    expect(ctx.fleetConfig.teams.pack).toBe(replacement);
    expect(ctx.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("a name that is no deployment still answers as before", async () => {
    const { ctx } = ctxFor({ lead: {} });
    expect((await teardown(ctx, "lead")).error).toBe('No deployment found with name "pack"');
  });
});

describe("H2: deploy_template records the creator; tool args can't", () => {
  async function fleet() {
    const dataDir = temp("agend-m4283-fleet-");
    const configPath = join(dataDir, "fleet.yaml");
    writeFileSync(configPath, yaml.dump({
      instances: { lead: { working_directory: temp("agend-m4283-lead-"), tool_set: "coordinator" } },
      templates: { pack: { instances: { dev: {} }, team: true } },
    }));
    const fm = new FleetManager(dataDir);
    vi.spyOn(fm as any, "startCliEnvProbeWorker").mockReturnValue({ promise: Promise.resolve(null), stopped: Promise.resolve(), terminate() {} });
    fm.loadConfig(configPath);
    vi.spyOn(fm, "createForumTopic").mockResolvedValue("901" as never);
    vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
    const saved = () => (yaml.load(readFileSync(configPath, "utf8")) as { instances: Record<string, Record<string, unknown>> }).instances;
    const call = async (tool: string, args: Record<string, unknown>, caller: string) => {
      let result: any, error: string | undefined;
      await outboundHandlers.get(tool)!(fm as never, args, (r, e) => { result = r; error = e; }, { instanceName: caller } as any);
      return { result, error };
    };
    return { saved, call };
  }

  it("writes deployed_by for the caller into fleet.yaml", async () => {
    const { saved, call } = await fleet();
    const out = await call("deploy_template", { template: "pack", directory: temp("agend-m4283-dir-"), name: "pack" }, "lead");
    expect(out.error).toBeUndefined();
    const made = Object.entries(saved()).filter(([, c]) => (c.tags as string[] | undefined)?.includes("deployment:pack"));
    expect(made).toHaveLength(1);
    expect(made[0]![1]).toMatchObject({ deployed_by: "lead", created_by: "lead", creator_nonce: saved().lead!.agent_nonce });
    expect(saved().lead!.agent_nonce).toMatch(/^[a-f0-9]{32}$/);
    expect(saved().lead!.deployed_by).toBeUndefined();
    const removed = await call("teardown_deployment", { name: "pack" }, "lead");
    expect(removed.result).toMatchObject({ success: true, deleted: [made[0]![0]], team_deleted: true });
    expect(saved()[made[0]![0]]).toBeUndefined();
  });

  it("create_instance and update_instance_config never write it from their arguments", async () => {
    const { saved, call } = await fleet();
    const out = await call("create_instance", { directory: temp("agend-m4283-dir-"), tags: ["deployment:pack"], deployed_by: "lead" }, "lead");
    expect(out.error).toBeUndefined();
    const name = out.result.name as string;
    expect(saved()[name]!.deployed_by).toBeUndefined();
    await call("update_instance_config", { name, config: { deployed_by: "lead" } }, "lead");
    expect(saved()[name]!.deployed_by).toBeUndefined();
  });
});
