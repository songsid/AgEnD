import * as fleetManagerModule from "../src/fleet-manager.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOLS } from "../src/channel/mcp-tools.js";
import { isCanvasWorkerTool } from "../src/web-experimental.js";
import {
  EARLY_AGENT_OP_TOOLS,
  IPC_TYPE_TOOLS,
  mayUseTool,
  resolveToolSet,
  toolsFor,
  toolForIpcType,
  resolveToolSetFromEnv,
  toolRefusedMessage,
  TOOL_PROFILES,
} from "../src/tool-permissions.js";
import { agentEndpointOps, dispatchAgentOperation, toolForAgentOp, ToolNotPermittedError } from "../src/agent-endpoint.js";
import { removeFleetDir } from "./helpers/fleet-scratch-dir.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-toolperms-"));
  dirs.push(dir);
  return dir;
}
const fleets: unknown[] = [];   // M-4102: finishStartup leaves a write in flight; removeFleetDir waits for it
afterEach(async () => {
  const started = fleets.splice(0);
  for (const dir of dirs.splice(0)) await removeFleetDir(dir, ...started);
  vi.restoreAllMocks();
});

// ── The profiles themselves did not move ────────────────────────────────────

/**
 * The four profiles exactly as they were before this module existed, written
 * out rather than imported, so the comparison is against a frozen record and
 * not against the thing being tested.
 */
const BEFORE: Record<string, string[]> = {
  standard: [
    "reply", "react", "edit_message",
    // #1823: closing its own poll early (reply's `poll`).
    "close_poll",
    "send_to_instance", "broadcast", "list_instances", "describe_instance", "delivery_status",
    "list_decisions", "post_decision", "task", "set_display_name", "set_description",
    // Persona emoji: its own status stamp, beside its own name and description.
    "list_emojis", "set_persona_emoji", "preview_emojis",
    // #1226: stickers, see-and-send like the emojis (sending is reply's own field).
    "list_stickers", "preview_stickers",
    // #1629: its own web theme (no target; the caller's own), and how it appears (read-only).
    "get_web_theme", "set_web_theme", "set_web_theme_asset", "reset_web_theme",
    "get_web_appearance", "preview_web_appearance",
    // #1629 r4-4: its own declarative widgets (no target).
    "set_web_widget", "remove_web_widget",
    // #2117: its own declarative ambient (no target).
    "set_web_ambient", "clear_web_ambient",
    // #2578: its own character in the Office view (no target; off until dashboard.office: true).
    "office_view", "office_set",
    // #2692: the Office view's skin packs (off until office_pack_access: true).
    "office_pack_check", "office_pack_upload", "office_pack_delete", "office_pack_restore", "office_pack_list", "office_set_style",
    "validate_config", "get_fleet_status", "get_usage", "get_effort", "get_instance_logs", "get_fleet_config",
    // kiro engine move: read-only kiro engine facts.
    "kiro_engine_status",
    // #2001: the prompt-cache report (its own row unless the profile reads the fleet).
    "get_cache_report",
    // #2122: the usage report (its own row unless the profile reads the fleet).
    "get_usage_report",
    // #895: self-scheduling, scoped by target in scheduleOpRefusal.
    "create_schedule", "list_schedules", "update_schedule", "delete_schedule",
  ],
  // v2.1.9: persona emoji see-only (no set_persona_emoji).
  minimal: ["reply", "send_to_instance", "delivery_status", "list_decisions", "download_attachment", "list_emojis", "preview_emojis",
    // #1226: listing and previewing stickers change nothing, like the emojis.
    "list_stickers", "preview_stickers"],
  general: [
    "reply", "react", "edit_message", "download_attachment",
    // #1823: closing its own poll early (reply's `poll`).
    "close_poll",
    "list_teams", "list_instances", "describe_instance", "get_fleet_status", "get_usage", "get_effort", "list_models", "get_cache_report", "get_usage_report",
    // Decision 36525f1b: General also has the read-only debug tools.
    "get_instance_logs", "get_fleet_config", "validate_config", "list_deployments",
    "send_to_instance", "delegate_task", "request_information", "report_result", "broadcast", "delivery_status",
    // Decision 9e3bea6c (#3043): General is AgEnD's administrator and carries every orchestration tool.
    "create_instance", "delete_instance", "replace_instance",
    "start_instance", "stop_instance", "restart_instance", "pause_instance", "wake_instance",
    "deploy_template", "teardown_deployment",
    "create_team", "delete_team", "update_team",
    "update_fleet_defaults", "update_instance_config",
    // M-3694 S-265: asks only; a fleet admin's Confirm in General makes the update.
    "propose_update",
    "get_web_settings", "set_web_settings", "quick_replies",
    "migrate_kiro_instance", "reconcile_kiro_instance", "propose_contact_change", "contact_state",
    "update_decision",
    "task", "list_decisions", "post_decision",
    // #895 added update_schedule: general could already create and delete.
    "create_schedule", "list_schedules", "update_schedule", "delete_schedule",
    // v2.1.9: persona emoji — see the server's emojis and set its own stamp.
    "list_emojis", "preview_emojis", "set_persona_emoji",
    // #1226: stickers.
    "list_stickers", "preview_stickers",
    // Its own identity — same as any worker.
    "set_display_name", "set_description",
    // #1629: its own web theme, like its own status stamp.
    "get_web_theme", "set_web_theme", "set_web_theme_asset", "reset_web_theme",
    // #2132: own-appearance family + user decision 2026-10-18 (hmsg-07371500): full family, same as worker.
    "get_web_appearance", "preview_web_appearance",
    "set_web_widget", "remove_web_widget",
    "set_web_ambient", "clear_web_ambient",
    // #2578: its own character in the Office view, as a worker's.
    "office_view", "office_set",
    // #2692: the Office view's skin packs, as a worker's.
    "office_pack_check", "office_pack_upload", "office_pack_delete", "office_pack_restore", "office_pack_list", "office_set_style",
    // kiro engine move: read-only kiro engine facts, for explaining a kiro incompatibility.
    "kiro_engine_status",
  ],
};

describe("tool profiles include durable delivery lookup", () => {
  it("preserves the prior profile members and adds delivery_status", () => {
    for (const [name, tools] of Object.entries(BEFORE)) {
      // M-4114: standard and minimal also answer Hub questions (report_result; the other profiles already had it).
      const hubAnswer = ["standard", "minimal"].includes(name) ? ["report_result"] : [];
      // #4657: the person's own Test Room scene, in the profiles that carry the office tools (off until scene_access is on).
      const scene = name === "minimal" ? [] : ["scene_actions", "scene_act"];
      // M-4350 PR 2: an agent proposes a sub-topic of itself (a card; a person's click starts it), in every profile but minimal.
      const subTopic = name === "minimal" ? [] : ["propose_sub_topic"];
      expect([...toolsFor(name as never)].sort(), name).toEqual([...tools, "send_to_assistant", "hub_owner_note", ...hubAnswer, ...scene, ...subTopic, ...(name === "minimal" ? [] : ["hub_policy","hub_offer_policy","hub_set_intro", "hub_room_list", "hub_room_post", "hub_room_history", "hub_room_members", "hub_people_search"])].sort());
    }
  });

  it("keeps `full` meaning every tool there is", () => {
    expect([...toolsFor("full")].sort()).toEqual(TOOLS.map(t => t.name).sort());
  });

  it("gives an instance that said nothing the worker profile", () => {
    // This is #804. Nobody ever chose to hand a worker `create_instance`; it
    // arrived by saying nothing, because "unset" meant every tool there is.
    expect(resolveToolSet({}, "worker-1")).toBe("worker");
    expect(resolveToolSet(undefined, "worker-1")).toBe("worker");
    expect(mayUseTool(resolveToolSet({}, "worker-1"), "create_instance")).toBe(false);
    expect(mayUseTool(resolveToolSet({}, "worker-1"), "report_result")).toBe(true);

    // Unchanged: a general is still a general, and an explicit choice still wins.
    expect(resolveToolSet({ general_topic: true }, "gen")).toBe("general");
    expect(resolveToolSet({}, "general")).toBe("general");
    expect(resolveToolSet({ tool_set: "minimal" }, "worker-1")).toBe("minimal");
  });

  it("still honours an explicit `full`, because it was somebody's decision", () => {
    expect(resolveToolSet({ tool_set: "full" }, "worker-1")).toBe("full");
    expect(mayUseTool(resolveToolSet({ tool_set: "full" }, "worker-1"), "create_instance")).toBe(true);
  });

  it("lets an explicit choice beat the role, in both directions", () => {
    // Without this a general cannot be narrowed and a worker cannot be widened,
    // which is the whole reason `tool_set` is writable.
    expect(resolveToolSet({ general_topic: true, tool_set: "minimal" }, "gen")).toBe("minimal");
    expect(resolveToolSet({ tool_set: "full" }, "worker-1", "worker")).toBe("full");
    // An unrecognised value is not an explicit choice, and falls to the role.
    // With the stage-3 default in place that is `worker`; a typo must never be
    // the shortest path to more tools than were asked for.
    expect(resolveToolSet({ tool_set: "nonsense" }, "worker-1", "worker")).toBe("worker");
    expect(resolveToolSet({ tool_set: "__proto__" }, "worker-1", "worker")).toBe("worker");
  });

  it("reaches `coordinator` only when somebody asks for it", () => {
    expect(mayUseTool("coordinator", "create_instance")).toBe(true);
    // Never by default: an instance that runs the fleet has to be marked.
    expect(resolveToolSet({}, "anyone")).not.toBe("coordinator");
    expect(resolveToolSet({ tool_set: "coordinator" }, "anyone")).toBe("coordinator");
  });

  it("resolves the same way on the far side of a spawn", () => {
    // mcp-server never sees fleet.yaml — only AGEND_TOOL_SET. Two copies of
    // "what does an unknown name mean" would drift the first time one is
    // edited, so there is one.
    expect(resolveToolSetFromEnv(undefined)).toBe("full");
    expect(resolveToolSetFromEnv("minimal")).toBe("minimal");
    expect(resolveToolSetFromEnv("coordinator")).toBe("coordinator");
    // A typo is not a request for more.
    expect(resolveToolSetFromEnv("wroker")).toBe("worker");
    expect(resolveToolSetFromEnv("constructor")).toBe("worker");
  });

  it("is what the daemon actually passes on", () => {
    const source = readFileSync(new URL("../src/daemon.ts", import.meta.url), "utf8");
    const block = source.slice(source.indexOf("One rule for \"is this a general\""), source.indexOf("AGEND_DISPLAY_NAME"));

    // No third argument for an ordinary instance: naming the default here would
    // be a second place to change it.
    expect(block).toContain("resolveToolSet(this.config, this.name)");
    expect(block).toContain('resolveToolSet(this.config, this.name, "general")');
    expect(block).not.toContain('"full"');
  });
});

// ── The worker profile is the one `standard` could not be ───────────────────

describe("the worker profile", () => {
  it("can complete the protocol the fleet asks of it", () => {
    // `standard` had no report_result, which is why every worker ran on `full`. M-4114 gave it report_result (a Hub
    // answer), not the rest of the delegation protocol.
    for (const tool of ["send_to_instance", "report_result", "request_information", "broadcast", "delegate_task"]) {
      expect(mayUseTool("worker", tool), tool).toBe(true);
      if (tool !== "send_to_instance" && tool !== "broadcast" && tool !== "report_result") {
        expect(mayUseTool("standard", tool), `standard should still lack ${tool}`).toBe(false);
      }
    }
  });

  it("cannot create, destroy, silence or reconfigure anything of anyone else's", () => {
    for (const tool of [
      "create_instance", "delete_instance", "replace_instance",
      "stop_instance", "pause_instance", "start_instance", "restart_instance", "wake_instance",
      "deploy_template", "teardown_deployment",
      "create_team", "delete_team", "update_team",
      "update_fleet_defaults", "update_instance_config", "update_decision",
    ]) {
      expect(mayUseTool("worker", tool), tool).toBe(false);
      expect(mayUseTool("coordinator", tool), `coordinator should have ${tool}`).toBe(true);
    }
  });

  it("holds the schedule tools, because the control on them is the target (#895)", () => {
    // A worker schedules its own heartbeats and follow-ups. What it cannot do —
    // schedule for another instance, or change one set for it — is decided by
    // scheduleOpRefusal, not by the tool being absent.
    for (const tool of ["create_schedule", "update_schedule", "delete_schedule"]) {
      expect(mayUseTool("worker", tool), tool).toBe(true);
    }
    expect(mayUseTool("minimal", "create_schedule"), "an explicit minimal stays minimal").toBe(false);
  });

  it("keeps the repo lease, which is the work rather than the running of it", () => {
    expect(mayUseTool("worker", "checkout_repo")).toBe(true);
    expect(mayUseTool("worker", "release_repo")).toBe(true);
  });
});

// ── Every way of naming a tool resolves to one ──────────────────────────────

describe("no entry path is missing from the table", () => {
  it("names a tool for every agent-endpoint op", () => {
    expect(agentEndpointOps.length).toBeGreaterThan(15);
    for (const op of agentEndpointOps) {
      expect(toolForAgentOp(op), `op ${op} resolves to no tool`).toBeTruthy();
    }
  });

  it("has a CLI command for every endpoint op, including early routes", () => {
    const cli = readFileSync(new URL("../src/agent-cli.ts", import.meta.url), "utf8");
    const body = cli.slice(cli.indexOf("switch (op)"), cli.indexOf("Unknown op:"));
    const cases = new Set([...body.matchAll(/\bcase "([a-z-]+)":/g)].map(m => m[1]));
    expect(agentEndpointOps.filter(op => !cases.has(op))).toEqual([]);
  });

  it("names a tool for every typed IPC message", () => {
    // These bypass the outbound path entirely, which is how a coordinator-only
    // tool kept a way through.
    const source = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    const router = source.slice(source.indexOf("private dispatchTypedIpc"), source.indexOf("private handleScheduleCrud"));

    for (const type of Object.keys(IPC_TYPE_TOOLS).filter(t => !isCanvasWorkerTool(IPC_TYPE_TOOLS[t]!))) {
      const family = type.startsWith("fleet_schedule_") ? "fleet_schedule_"
        : type.startsWith("fleet_decision_") ? "fleet_decision_"
        : type;
      expect(router, `${type} is in the table but the router drops it`).toContain(family);
    }
    expect(IPC_TYPE_TOOLS.fleet_decision_update).toBe("update_decision");
    expect(IPC_TYPE_TOOLS.fleet_schedule_create).toBe("create_schedule");
  });

  it("maps every tool name it claims to a tool that exists", () => {
    const real = new Set(TOOLS.map(t => t.name));
    // #2799: the CLI's effect and mod ops and their IPC types still name the removed tools, so `agend-agent effect …`
    // and a stale MCP process are told plainly (refused before any handler: canvas-worker-removed-2799).
    for (const [, tool] of Object.entries({ ...IPC_TYPE_TOOLS, ...EARLY_AGENT_OP_TOOLS })) {
      expect(real.has(tool) || isCanvasWorkerTool(tool), `${tool} is not a tool`).toBe(true);
    }
    for (const [profile, tools] of Object.entries(TOOL_PROFILES)) {
      for (const tool of tools) expect(real.has(tool), `${profile} lists ${tool}`).toBe(true);
    }
  });
});

// ── All three sinks ask, and none of them acts on the answer yet ────────────

function fleetManagerWith(toolSet: string | undefined) {
  const dir = tempDir();
  const warn = vi.fn();
  const fm = {
    fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", ...(toolSet ? { tool_set: toolSet } : {}) } } },
    logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    dataDir: dir,
  };
  return { fm, warn };
}

describe("sink 1 — the fleet's outbound IPC", () => {
  /** Everything `handleOutboundFromInstance` touches before it decides. */
  async function outbound(toolSet: string | undefined, tool: string) {
    const { FleetManager } = fleetManagerModule;
    const sent: Array<Record<string, unknown>> = [];
    const warn = vi.fn();
    const fm = {
      fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", ...(toolSet ? { tool_set: toolSet } : {}) } } },
      logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      instanceIpcClients: new Map([["worker", { send: (m: Record<string, unknown>) => { sent.push(m); return true; } }]]),
      worlds: new Map(),
      // A fleet with a channel whose adapters are not up yet (a web-only fleet answers a reply itself).
      isWebOnlyFleet: () => false,
      classicHubPrivateBlocked: () => false,
      touchActivity: () => {},
      setTopicIcon: () => {},
      eventLog: null,
      checkToolPermission: (FleetManager.prototype as unknown as Record<string, unknown>).checkToolPermission,
      hubTurnFloor: (FleetManager.prototype as any).hubTurnFloor, hubAnswerTurns: new Map(), hubContactRestricted: () => false,   // M-4283
      requestContextCallOf: (FleetManager.prototype as any).requestContextCallOf,
      // #1774: a reply's sender, taken at the handler's entry (the name's generation and daemon then).
      webChatIdentity: () => ({ generation: 0, daemon: undefined }),
    };
    const handle = (FleetManager.prototype as unknown as {
      handleOutboundFromInstance(instance: string, msg: Record<string, unknown>): Promise<void>;
    }).handleOutboundFromInstance;
    await handle.call(fm as never, "worker", { tool, args: {}, fleetRequestId: "r1" });
    return { sent, warn };
  }

  it("refuses a create_instance written straight to the socket", async () => {
    // The case that proves the defence does not rest on non-disclosure: this
    // path never touches mcp-server, so no amount of filtering the tool list
    // would have stopped it.
    const { sent, warn } = await outbound("minimal", "create_instance");

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "fleet_outbound_response", fleetRequestId: "r1", result: null });
    expect(String(sent[0]!.error)).toContain("create_instance is not available to this instance");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ sink: "ipc-outbound", profile: "minimal", tool: "create_instance", enforced: true }),
      expect.stringContaining("refused"),
    );
  });

  it("refuses before the adapters are even consulted", async () => {
    // `worlds` is empty here, which is the "channel not ready" path. A refusal
    // that only happens after that check would answer "retry shortly" to a call
    // that is never going to be allowed.
    const { sent } = await outbound("minimal", "create_instance");

    expect(String(sent[0]!.error)).not.toContain("retry shortly");
  });

  it("lets a permitted tool through to the normal path", async () => {
    // `reply` is in every profile; with no adapters it reaches the existing
    // "not ready" answer, which is proof it got past the permission check.
    const { sent } = await outbound("minimal", "reply");

    expect(String(sent[0]!.error)).toContain("adapters are not ready");
  });

  it("decides permission before anything else can answer first", () => {
    const source = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    const fn = source.slice(source.indexOf("private async handleOutboundFromInstance"));
    const checkAt = fn.indexOf('this.checkToolPermission("ipc-outbound"');
    const adaptersAt = fn.indexOf("Channel adapters are not ready");
    const dispatchAt = fn.indexOf("outboundHandlers.get(tool)");

    expect(checkAt).toBeGreaterThan(-1);
    expect(adaptersAt, "an unready adapter answers before a refusal").toBeGreaterThan(checkAt);
    expect(dispatchAt, "the tool is dispatched before it is checked").toBeGreaterThan(checkAt);
  });
});

describe("sink 2 — the typed IPC handlers", () => {
  it("is checked on the dispatch, before the handler runs", () => {
    const source = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    const branch = source.slice(source.indexOf("toolForIpcType(msg.type) !== null"), source.indexOf("instance_process_state"));

    expect(branch).toContain('this.checkToolPermission("ipc-typed"');
    const checkAt = branch.indexOf("checkToolPermission");
    const dispatchAt = branch.indexOf("dispatchTypedIpc");
    expect(dispatchAt, "dispatched before checked").toBeGreaterThan(checkAt);
    // And a refusal answers rather than dropping the message: these are
    // request/response, so silence leaves the caller waiting forever.
    expect(branch).toContain("refuseTypedIpc");
  });

  it("routes every typed message through the one door that is checked", () => {
    // A sixth type added later cannot be dispatched without appearing in
    // IPC_TYPE_TOOLS first, which is what stops the check being forgotten again.
    const source = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    for (const dead of ['msg.type === "fleet_schedule_create"', 'msg.type === "fleet_task"', 'msg.type === "fleet_set_description"']) {
      expect(source, `${dead} still has its own dispatch branch`).not.toContain(dead);
    }
  });
});

describe("sink 3 — the agent endpoint", () => {
  /**
   * Only ops whose handler this context actually stubs.
   *
   * A permitted op still runs, so one that reaches a real lifecycle handler
   * runs it against a context that has no lifecycle — and the resulting
   * TypeError escapes as an unhandled rejection rather than a failed
   * assertion, which turns a green report into a non-zero exit. Which tool
   * each op maps to is covered by the op-table tests; what these need is a
   * call that finishes.
   */
  async function callAgent(op: string, toolSet: string | undefined) {
    const warn = vi.fn();
    const ctx = {
      dataDir: tempDir(),
      fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", ...(toolSet ? { tool_set: toolSet } : {}) } } },
      logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      handleTaskCrudHttp: async () => ({ ok: true }),
      handleScheduleCrudHttp: async () => ({ ok: true }),
    };
    const result = await dispatchAgentOperation(ctx as never, "worker", op, {});
    return { warn, result };
  }

  it("refuses an op the profile does not allow", async () => {
    const ctx = {
      dataDir: tempDir(),
      fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", tool_set: "minimal" } } },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    };

    const err = await dispatchAgentOperation(ctx as never, "worker", "spawn", {}).catch(e => e as Error);

    expect(err).toBeInstanceOf(ToolNotPermittedError);
    expect((err as ToolNotPermittedError).status).toBe(403);
    expect((err as Error).message).toContain("create_instance is not available");
  });

  it("answers 403 rather than 400, because it is not a malformed request", () => {
    const source = readFileSync(new URL("../src/agent-endpoint.ts", import.meta.url), "utf8");

    // Refused by policy is 403; an op nobody has heard of is the caller's
    // mistake at 400. Both beat 200-with-an-error-body, which reads as success.
    expect(source).toContain("err instanceof ToolNotPermittedError ? 403");
    expect(source).toContain("err instanceof UnknownAgentOpError ? err.status");
  });

  it("checks the early-returning ops too, which never reach OP_MAP", async () => {
    // `decision-update` is answered before the map is consulted, so a table
    // built from the map alone would have let it straight through. (This used
    // to be `schedule-create`; since #895 a worker may schedule for itself, and
    // its target is checked further in, by performScheduleOp.)
    const ctx = {
      dataDir: tempDir(),
      fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", tool_set: "worker" } } },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      handleDecisionCrudHttp: async () => ({ ok: true }),
    };

    const err = await dispatchAgentOperation(ctx as never, "worker", "decision-update", {}).catch(e => e as Error);

    expect(err).toBeInstanceOf(ToolNotPermittedError);
    expect((err as Error).message).toContain("update_decision");
  });

  it("still lets a worker do the things a worker does", async () => {
    const ctx = {
      dataDir: tempDir(),
      fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", tool_set: "worker" } } },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      handleTaskCrudHttp: async () => ({ ok: true }),
    };

    await expect(dispatchAgentOperation(ctx as never, "worker", "task", {})).resolves.toEqual({ ok: true });
  });

  it("says nothing when the profile allows it", async () => {
    const { warn, result } = await callAgent("task", "full");

    expect(warn).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true });
  });

  it("names a tool for every op agent-cli can actually send", async () => {
    // Built from the CLI's own switch, not from the endpoint's map — `usage`
    // and `decision-post` live only in the CLI, and an op with no name is an op
    // with no permission check.
    const cli = readFileSync(new URL("../src/agent-cli.ts", import.meta.url), "utf8");
    const body = cli.slice(cli.indexOf("switch (op)"));
    const ops = [...body.matchAll(/^\s*(?:\/\/ .*\n\s*)?case "([a-z][a-z-]*)":/gm)].map(m => m[1]!);
    // The task sub-actions are arguments, not ops.
    const subActions = new Set(["create", "list", "claim", "done", "update", "get", "mine", "projects", "move", "comment"]);

    const unnamed = [...new Set(ops)].filter(op => !subActions.has(op) && toolForAgentOp(op) === null);

    expect(unnamed, `these ops reach the endpoint with no permission check: ${unnamed.join(", ")}`).toEqual([]);
    expect(toolForAgentOp("usage")).toBe("get_usage");
    expect(toolForAgentOp("decision-post")).toBe("post_decision");
  });

  it("checks before any branch, including the early returns", () => {
    const source = readFileSync(new URL("../src/agent-endpoint.ts", import.meta.url), "utf8");
    const fn = source.slice(source.indexOf("export async function dispatchAgentOperation"));
    const checkAt = fn.indexOf("toolForAgentOp(op)");
    const firstBranch = fn.indexOf('op.startsWith("schedule-")');

    expect(checkAt).toBeGreaterThan(-1);
    expect(firstBranch, "an op is handled before it is checked").toBeGreaterThan(checkAt);
  });
});

// ── A key that only exists on Object.prototype is not a profile ─────────────

describe("inherited keys are not answers", () => {
  it("refuses to treat prototype names as tool sets", () => {
    // `"constructor" in PROFILE_SETS` is true, so this used to pass and then
    // throw `.has is not a function` inside the sink — a crash reachable by
    // writing `tool_set: constructor` in fleet.yaml.
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(resolveToolSet({ tool_set: name }, "w", "worker"), name).toBe("worker");
      expect(() => mayUseTool(resolveToolSet({ tool_set: name }, "w", "worker"), "reply")).not.toThrow();
    }
  });

  it("refuses to treat prototype names as IPC types or ops", () => {
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(toolForIpcType(name), name).toBeNull();
      expect(toolForAgentOp(name), name).toBeNull();
    }
    // And the real ones still resolve.
    expect(toolForIpcType("fleet_decision_update")).toBe("update_decision");
    expect(toolForAgentOp("spawn")).toBe("create_instance");
  });
});

// ── What a refused agent is told ────────────────────────────────────────────

describe("the refusal explains itself", () => {
  it("names the profile, the tool, and what to do instead", () => {
    const message = toolRefusedMessage("worker", "create_instance");

    // A refused agent reads this as an instruction, so it has to contain one.
    expect(message).toContain("create_instance");
    expect(message).toContain("worker");
    expect(message).toContain("report_result");
    expect(message).toContain("tool_set: coordinator");
  });

  it("does not suggest coordinator for an own-appearance tool", () => {
    // Own-appearance tools have no target and act only on the caller's look.
    // Suggesting `tool_set: coordinator` for a cosmetic change is wrong: it
    // grants far more than needed. (#2132)
    for (const tool of [
      "set_web_widget", "remove_web_widget", "set_web_ambient", "clear_web_ambient",
      "get_web_appearance", "preview_web_appearance",
      "get_web_theme", "set_web_theme", "set_web_theme_asset", "reset_web_theme",
      "office_view", "office_set",
    ]) {
      const message = toolRefusedMessage("minimal", tool);
      expect(message, `${tool}: must not suggest coordinator`).not.toContain("tool_set: coordinator");
      expect(message, `${tool}: must name the tool`).toContain(tool);
      expect(message, `${tool}: must name a fix`).toMatch(/tool_set: worker|tool_set: standard/);
    }
  });

  it("still suggests coordinator for orchestration tools", () => {
    for (const tool of ["create_instance", "delete_instance", "update_fleet_defaults", "update_decision"]) {
      const message = toolRefusedMessage("worker", tool);
      expect(message, tool).toContain("tool_set: coordinator");
    }
  });

  it("still suggests coordinator for worker-only cross-instance tools", () => {
    // delegate_task, report_result, checkout_repo etc. are in WORKER but are
    // not own-appearance tools — they are protocol/repo tools. The refusal
    // should still point to a coordinator, not just a wider profile.
    for (const tool of ["delegate_task", "report_result", "checkout_repo", "get_instance_logs"]) {
      const message = toolRefusedMessage("minimal", tool);
      expect(message, `${tool}: should still suggest coordinator`).toContain("tool_set: coordinator");
    }
  });

  it("standard/delegate_task: no 'own-instance', no circular suggestion (#2134 R1)", () => {
    // standard doesn't have delegate_task. The suggestion must point to a
    // profile that HAS the tool (coordinator does) and must never be the
    // current profile (standard) or suggest standard has no target.
    const message = toolRefusedMessage("standard", "delegate_task");
    expect(message).not.toContain("own-appearance");
    expect(message).not.toContain("own-instance");
    // Must not suggest the current profile or a profile that lacks the tool.
    expect(message).not.toMatch(/tool_set: standard/);
    expect(message).toContain("tool_set: coordinator");
  });
});

// ── Drift guard: every profile with set_web_theme has the full own-appearance family ──

describe("own-appearance family consistency (#2132)", () => {
  /**
   * The full own-appearance family — tools that have no target and act only on
   * the caller. Every profile that lets an instance style itself (set_web_theme)
   * must include ALL of them with NO exceptions.
   * User decision 2026-10-18 (hmsg-07371500): general carries the full family,
   * same as a worker.
   */
  const OWN_APPEARANCE = [
    "get_web_theme", "set_web_theme", "set_web_theme_asset", "reset_web_theme",
    "get_web_appearance", "preview_web_appearance",
    "set_web_widget", "remove_web_widget",
    "set_web_ambient", "clear_web_ambient",
  ] as const;

  it("every profile with set_web_theme has ALL own-appearance tools — no exceptions (#2132 + hmsg-07371500)", () => {
    for (const [name, tools] of Object.entries(TOOL_PROFILES)) {
      const set = new Set(tools);
      if (!set.has("set_web_theme")) continue; // minimal doesn't style itself
      for (const tool of OWN_APPEARANCE) {
        expect(set.has(tool), `${name} has set_web_theme but is missing ${tool}`).toBe(true);
      }
    }
  });

  it("general has the full own-appearance family including ambient (#2132 + hmsg-07371500)", () => {
    for (const tool of OWN_APPEARANCE) {
      expect(TOOL_PROFILES.general, `general must have ${tool}`).toContain(tool);
    }
  });

  it("general equals coordinator except repository leases and its contact tools (confirmed proposals; the read-only contact_state, M-3693)", () => {
    const excluded = new Set(["checkout_repo", "release_repo"]);
    expect([...toolsFor("general")].sort()).toEqual([...toolsFor("coordinator")].filter(t => !excluded.has(t)).concat("propose_contact_change", "contact_state").sort());
  });
});

// ── One rule for what a general is ──────────────────────────────────────────

describe("the general check no longer disagrees with itself", () => {
  it("treats an instance named general as a general, like everywhere else does", async () => {
    // The daemon read `general_topic` alone while `isGeneralInstance` also
    // accepted the name, so this instance was a worker in one place and a
    // general in the other.
    const { isGeneralInstance } = await import("../src/general-instance.js");
    const config = { instances: { general: { working_directory: "/tmp/g" } } } as never;

    expect(isGeneralInstance(config, "general")).toBe(true);
    expect(resolveToolSet({}, "general")).toBe("general");
  });

  it("is wired that way in the daemon, not just in the helper", () => {
    const source = readFileSync(new URL("../src/daemon.ts", import.meta.url), "utf8");
    const block = source.slice(source.indexOf("One rule for \"is this a general\""), source.indexOf("AGEND_DISPLAY_NAME"));

    expect(block).toContain("generalByName(this.name, this.config)");
    expect(block).toContain("resolveToolSet(this.config, this.name");
  });
});

// ── The remaining places a call could end without an answer ─────────────────

describe("every typed handler answers, even when it cannot do the work", () => {
  it("says so when the scheduler is not running, instead of going quiet", async () => {
    // These are request/response over IPC. `return` with no message leaves the
    // caller waiting for something that is never coming, which is a hang, not
    // an error — and a hung agent is the harder failure to diagnose.
    const { FleetManager } = fleetManagerModule;
    for (const [type, responseType] of [
      ["fleet_decision_create", "fleet_decision_response"],
      ["fleet_task", "fleet_task_response"],
      ["fleet_schedule_list", "fleet_schedule_response"],
    ] as const) {
      const sent: Array<Record<string, unknown>> = [];
      const fm = {
        instanceIpcClients: new Map([["w", { send: (m: Record<string, unknown>) => { sent.push(m); return true; } }]]),
        scheduler: null,
        fleetConfig: { defaults: {}, instances: { w: {} } },
        logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      };
      const proto = FleetManager.prototype as unknown as Record<string, (i: string, m: unknown) => void>;
      const handler = type === "fleet_task" ? proto.handleTaskCrud
        : type === "fleet_schedule_list" ? proto.handleScheduleCrud
        : proto.handleDecisionCrud;

      handler.call(fm as never, "w", { type, fleetRequestId: "r1", payload: {}, meta: {} });

      expect(sent, type).toHaveLength(1);
      expect(sent[0]).toMatchObject({ type: responseType, fleetRequestId: "r1" });
      expect(String(sent[0]!.error)).toContain("scheduler is not running");
      // Not a stack trace wearing an error message: the agent reading this
      // cannot act on "Cannot read properties of null".
      expect(String(sent[0]!.error)).not.toContain("Cannot read properties");
    }
  });
});

describe("an op the endpoint has never heard of", () => {
  it("is a client error, not a success carrying an error message", async () => {
    // 200 with `{error}` in the body reads as success to anything that checks
    // the status code.
    const { UnknownAgentOpError } = await import("../src/agent-endpoint.js");
    const ctx = {
      dataDir: tempDir(),
      fleetConfig: { defaults: {}, instances: { worker: { tool_set: "full" } } },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    };

    const err = await dispatchAgentOperation(ctx as never, "worker", "not-a-real-op", {}).catch(e => e as Error);

    expect(err).toBeInstanceOf(UnknownAgentOpError);
    expect((err as { status: number }).status).toBe(400);
  });
});

// ── The profile the error messages tell people to write ─────────────────────

describe("what fleet.yaml will accept", () => {
  it("accepts every profile a refusal or a notice asks for", async () => {
    // Both the refusal message and the migration notice say "set
    // `tool_set: coordinator`". If the validator rejects that, the only
    // widening anyone can actually save is `full` — 47 tools, which is where
    // #804 came from. Following our own advice has to work.
    const { validateFleetConfig } = await import("../src/config-validator.js");
    for (const profile of ["worker", "coordinator", "full", "standard", "minimal"]) {
      const result = validateFleetConfig({
        instances: { w: { working_directory: "/tmp/w", tool_set: profile } },
      } as never);
      expect(result.errors.filter(e => e.path.endsWith("tool_set")), profile).toEqual([]);
    }
  });

  it("still refuses `general`, which is an identity rather than a choice", () => {
    // It comes from `general_topic`. Letting someone write it would make two
    // ways of being a general, which can disagree.
    return import("../src/config-validator.js").then(({ validateFleetConfig }) => {
      const result = validateFleetConfig({
        instances: { w: { working_directory: "/tmp/w", tool_set: "general" } },
      } as never);

      expect(result.errors.map(e => e.path)).toContain("instances.w.tool_set");
    });
  });

  it("refuses a name that is not a profile at all", async () => {
    const { validateFleetConfig } = await import("../src/config-validator.js");

    for (const bad of ["coordinater", "__proto__", "FULL"]) {
      const result = validateFleetConfig({
        instances: { w: { working_directory: "/tmp/w", tool_set: bad } },
      } as never);
      expect(result.errors.map(e => e.path), bad).toContain("instances.w.tool_set");
    }
  });

  it("names the settable profiles in the error, so the fix is in the message", async () => {
    const { validateFleetConfig } = await import("../src/config-validator.js");
    const result = validateFleetConfig({
      instances: { w: { working_directory: "/tmp/w", tool_set: "nope" } },
    } as never);

    const message = result.errors.find(e => e.path.endsWith("tool_set"))!.message;
    expect(message).toContain("coordinator");
    expect(message).toContain("worker");
    expect(message).not.toContain("general");
  });
});

describe("the startup notice is actually wired up", () => {
  it("is sent when a real fleet finishes starting", async () => {
    // Removing the call from finishStartup left every other test green.
    const { FleetManager } = fleetManagerModule;
    const dir = tempDir();
    writeFileSync(join(dir, "fleet.yaml"), [
      "defaults:", "  tool_set: full", "instances:", "  w:", "    working_directory: /tmp/w", "",
    ].join("\n"));
    const fm = new FleetManager(dir); fleets.push(fm);
    fm.loadConfig(join(dir, "fleet.yaml"));
    const warn = vi.spyOn((fm as unknown as { logger: { warn: (...a: unknown[]) => void } }).logger, "warn");

    (fm as unknown as { finishStartup(): void }).finishStartup();

    const notices = warn.mock.calls.filter(c => String(c[1] ?? "").includes("tool permissions have changed"));
    expect(notices, "no migration notice was sent").toHaveLength(1);
    expect(String(notices[0]![1])).toContain("defaults.tool_set: full");
  });
});

// ── Decision 9e3bea6c (#3043): General is AgEnD's administrator ─────────────

describe("general administrator orchestration tools (decision 9e3bea6c, #3043)", () => {
  const REQUIRED_ORCHESTRATION_TOOLS = [
    "delete_instance",
    "stop_instance",
    "pause_instance",
    "update_instance_config",
    "update_fleet_defaults",
    "create_team",
  ] as const;

  it("reuses the ORCHESTRATION constant in TOOL_PROFILES.general without duplicate entries", () => {
    const source = readFileSync(new URL("../src/tool-permissions.ts", import.meta.url), "utf8");
    const generalBlock = source.slice(
      source.indexOf("general: ["),
      source.indexOf("],", source.indexOf("general: [")) + 2,
    );
    expect(generalBlock).toContain("...ORCHESTRATION");
    expect(source).toContain("9e3bea6c");
    expect(source).not.toContain("a dispatcher has no business deleting instances");
    // No duplicate tool names in general profile array
    expect(new Set(TOOL_PROFILES.general).size).toBe(TOOL_PROFILES.general.length);
  });

  it("checks ordinary agents and restricted Classic rooms without a child policy resolver", () => {
    const check = (fleetManagerModule.FleetManager.prototype as unknown as {
      checkToolPermission(sink: string, instance: string, tool: string): { allowed: boolean; message: string };
    }).checkToolPermission;
    const context = {
      fleetConfig: { defaults: {}, instances: { worker: {} } },
      classicChannels: { getAll: () => [{ instanceName: "room", restrictedMode: true }] },
      logger: { warn: vi.fn(), debug: vi.fn() },
    };
    expect(check.call(context, "ipc-outbound", "worker", "reply").allowed).toBe(true);
    expect(check.call(context, "ipc-outbound", "room", "create_instance")).toMatchObject({
      allowed: false, message: expect.stringContaining("Classic room is restricted"),
    });
  });

  it("allows General to call delete_instance, stop_instance, pause_instance, update_instance_config, update_fleet_defaults and create_team through the real permission check, while refusing a worker", async () => {
    const { FleetManager } = fleetManagerModule;
    const check = (FleetManager.prototype as unknown as {
      checkToolPermission(sink: string, instance: string, tool: string): { allowed: boolean; message: string };
    }).checkToolPermission;
    const fm = {
      fleetConfig: {
        defaults: {},
        instances: {
          general: { working_directory: "/tmp/g", general_topic: true },
          worker: { working_directory: "/tmp/w" },
        },
      },
      logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    };

    for (const tool of REQUIRED_ORCHESTRATION_TOOLS) {
      expect(mayUseTool("general", tool), `mayUseTool("general", "${tool}")`).toBe(true);
      expect(mayUseTool("worker", tool), `mayUseTool("worker", "${tool}")`).toBe(false);
      expect(check.call(fm as never, "ipc-outbound", "general", tool), `checkToolPermission general ${tool}`).toEqual({
        allowed: true,
        message: "",
      });
      const workerCheck = check.call(fm as never, "ipc-outbound", "worker", tool);
      expect(workerCheck.allowed, `checkToolPermission worker ${tool}`).toBe(false);
      expect(workerCheck.message, `checkToolPermission worker ${tool}`).toContain(
        `${tool} is not available to this instance: it runs with the "worker" tool set`,
      );
    }
  });

  it("allows General through the real ipc-outbound sink for all six orchestration tools while refusing a worker at the same sink", async () => {
    const { FleetManager } = fleetManagerModule;
    const handle = (FleetManager.prototype as unknown as {
      handleOutboundFromInstance(instance: string, msg: Record<string, unknown>): Promise<void>;
    }).handleOutboundFromInstance;

    for (const tool of REQUIRED_ORCHESTRATION_TOOLS) {
      const generalSent: Array<Record<string, unknown>> = [];
      const workerSent: Array<Record<string, unknown>> = [];
      const warn = vi.fn();
      const fm = {
        fleetConfig: {
          defaults: {},
          instances: {
            general: { working_directory: "/tmp/g", general_topic: true },
            worker: { working_directory: "/tmp/w" },
          },
        },
        logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
        instanceIpcClients: new Map([
          ["general", { send: (m: Record<string, unknown>) => { generalSent.push(m); return true; } }],
          ["worker", { send: (m: Record<string, unknown>) => { workerSent.push(m); return true; } }],
        ]),
        worlds: new Map(),
        isWebOnlyFleet: () => false,
        classicHubPrivateBlocked: () => false,
        touchActivity: () => {},
        setTopicIcon: () => {},
        eventLog: null,
        checkToolPermission: (FleetManager.prototype as unknown as Record<string, unknown>).checkToolPermission,
        hubTurnFloor: (FleetManager.prototype as any).hubTurnFloor, hubAnswerTurns: new Map(), hubContactRestricted: () => false,   // M-4283
      requestContextCallOf: (FleetManager.prototype as any).requestContextCallOf,
        webChatIdentity: () => ({ generation: 0, daemon: undefined }),
      };

      await handle.call(fm as never, "general", { tool, args: {}, fleetRequestId: `gen-${tool}` });
      await handle.call(fm as never, "worker", { tool, args: {}, fleetRequestId: `wrk-${tool}` });

      // General passed checkToolPermission and reached downstream validation/adapter readiness
      expect(generalSent, `general ${tool}`).toHaveLength(1);
      expect(String(generalSent[0]!.error), `general ${tool} must not be refused by tool_set`).not.toContain(
        "is not available to this instance",
      );
      expect(String(generalSent[0]!.error), `general ${tool} reached downstream`).toMatch(
        /Invalid args for |adapters are not ready/,
      );

      // Worker was refused at the permission gate before reaching adapters
      expect(workerSent, `worker ${tool}`).toHaveLength(1);
      expect(String(workerSent[0]!.error), `worker ${tool} must be refused`).toContain(
        `${tool} is not available to this instance: it runs with the "worker" tool set`,
      );
    }
  });

  it("lets General set tool_set while explicitly refusing skipPermissions (36525f1b)", async () => {
    const { outboundHandlers } = await import("../src/outbound-handlers.js");
    const targetInstance: Record<string, unknown> = { description: "before", skipPermissions: false };
    const ctx = {
      fleetConfig: {
        defaults: {},
        instances: {
          general: { working_directory: "/tmp/g", general_topic: true },
          worker: targetInstance,
        },
      },
      classicChannels: { getAll: () => [] },
      saveFleetConfig: vi.fn(),
      dataDir: tempDir(),
    };
    const generalMeta = {
      instanceName: "general",
      requestId: undefined,
      fleetRequestId: undefined,
      senderSessionName: undefined,
    };

    // 1. The General-only exception writes the requested profile directly.
    let result1: unknown;
    let error1: string | null | undefined;
    await outboundHandlers.get("update_instance_config")!(
      ctx as never,
      { name: "worker", config: { tool_set: "full" } } as never,
      (r, e) => { result1 = r; error1 = e; },
      generalMeta,
    );
    expect(result1).toMatchObject({ success: true });
    expect(error1).toBeUndefined();
    expect(targetInstance.tool_set).toBe("full");
    expect(ctx.saveFleetConfig).toHaveBeenCalledOnce();
    ctx.saveFleetConfig.mockClear();

    // 2. skipPermissions refuses the whole patch, even for General.
    let result2: unknown;
    let error2: string | null | undefined;
    await outboundHandlers.get("update_instance_config")!(
      ctx as never,
      { name: "worker", config: { description: "after", skipPermissions: true } } as never,
      (r, e) => { result2 = r; error2 = e; },
      generalMeta,
    );
    expect(error2).toMatch(/skipPermissions.*#804\/#814/);
    expect(result2).toBeNull();
    expect(targetInstance.description).toBe("before");
    expect(targetInstance.skipPermissions).toBe(false);
    expect(ctx.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("keeps create_instance's skipPermissions refusal for General while preserving internal schema pass-through", async () => {
    const { outboundHandlers } = await import("../src/outbound-handlers.js");
    const { CreateInstanceArgs } = await import("../src/outbound-schemas.js");
    const handleCreate = vi.fn().mockResolvedValue(undefined);
    const ctx = {
      fleetConfig: {
        defaults: {},
        instances: { general: { working_directory: "/tmp/g", general_topic: true } },
      },
      classicChannels: { getAll: () => [] },
      saveFleetConfig: vi.fn(),
      lifecycle: { handleCreate },
      getWorldForInstance: vi.fn(),
      dataDir: tempDir(),
      adapters: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    };
    const generalMeta = {
      instanceName: "general",
      requestId: undefined,
      fleetRequestId: undefined,
      senderSessionName: undefined,
    };

    for (const forbidden of [{ skipPermissions: true }, { skipPermissions: false }]) {
      let result: unknown;
      let error: string | null | undefined;
      await outboundHandlers.get("create_instance")!(
        ctx as never,
        { directory: "/tmp/proj", ...forbidden } as never,
        (r, e) => { result = r; error = e; },
        generalMeta,
      );
      expect(result).toBeNull();
      expect(error).toMatch(/privilege boundary/);
      expect(handleCreate).not.toHaveBeenCalled();
    }

    // Schema pass-through remains intact for internal callers (e.g. deploy_template)
    const parsed = CreateInstanceArgs.safeParse({
      directory: "/tmp/proj",
      tool_set: "coordinator",
      skipPermissions: false,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({
        directory: "/tmp/proj",
        tool_set: "coordinator",
        skipPermissions: false,
      });
    }
  });

  it("keeps fleet-manager's sensitive-config confirmation by a fleet admin unchanged", async () => {
    const { EventEmitter } = await import("node:events");
    const { FleetManager } = fleetManagerModule;
    const { SettingsConfirmationStore } = await import("../src/settings-confirmation.js");
    const dir = tempDir();
    const fm = new FleetManager(dir) as any;
    fm.configPath = join(dir, "fleet.yaml");
    fm.fleetConfig = {
      defaults: {},
      instances: {
        general: { working_directory: dir, general_topic: true, topic_id: "200", channel_id: "primary" },
      },
      channels: [{
        id: "primary",
        type: "discord",
        mode: "topic",
        bot_token_env: "TEST_BOT_TOKEN",
        group_id: "100",
        options: { general_channel_id: "200" },
        access: { mode: "locked", allowed_users: ["admin-user"] },
      }],
    };
    const a = Object.assign(new EventEmitter(), {
      id: "primary",
      type: "discord",
      topology: "channels",
      getHealthSnapshot: () => ({ status: "connected" }),
      notifyAlert: vi.fn(async (chatId: string, _alert: unknown, options: { threadId?: string }) => ({
        chatId,
        messageId: "prompt-msg",
        threadId: options?.threadId,
      })),
      editMessageRemoveButtons: vi.fn(async () => {}),
    });
    fm.adapters.set("primary", a);
    fm.adapter = a;
    fm.getInstanceAdapterId = () => "primary";
    fm.daemons.set("general", new EventEmitter());
    fm.adapterState.set("primary", { status: "connected", retryCount: 0 });
    fm.getAdapterForInstance = () => fm.adapter;
    fm.getGroupIdForInstance = () => "100";

    const apply = vi.fn(async (_current: () => boolean, execution: { commit: (fn: () => string) => unknown }) =>
      execution.commit(() => "applied"),
    );
    const store = new SettingsConfirmationStore({
      notify: view => fm.promptSettingsChange(store, view),
      audit: vi.fn(),
    });
    fm.settingsConfirmation = { store };
    try {
      const { view } = store.propose({
        session: "browser",
        key: "request",
        bytes: 1,
        source: "web_session",
        section: "access",
        requestedBy: "admin browser",
        fingerprint: "effect",
        summary: ["fleet.channels.primary.access.allowed_users: add fleet admin (F) ID 42"],
        authority: { connections: [], primaryGeneral: true, unknown: false },
        current: () => true,
        unchanged: async () => true,
        snapshot: () => null,
        apply: apply as never,
      });

      await vi.waitFor(() => expect(fm.pendingNonceButtons.size).toBe(1));
      const entry: any = [...fm.pendingNonceButtons.values()][0];
      expect(store.get(view.id, "browser")!.state).toBe("pending");
      expect(apply).not.toHaveBeenCalled();

      // Non-admin cannot confirm the sensitive access/token change
      await fm.dispatchAdapterCallback(
        {
          callbackData: `settings-confirm:${entry.nonce}:confirm`,
          chatId: entry.chatId,
          threadId: entry.threadId,
          messageId: entry.messageId,
          userId: "non-admin",
          ack: vi.fn(),
        },
        "primary",
        a,
      );
      expect(apply).not.toHaveBeenCalled();
      expect(store.get(view.id, "browser")!.state).toBe("pending");

      // Fleet admin (in allowed_users) confirms and applies the change
      await fm.dispatchAdapterCallback(
        {
          callbackData: `settings-confirm:${entry.nonce}:confirm`,
          chatId: entry.chatId,
          threadId: entry.threadId,
          messageId: entry.messageId,
          userId: "admin-user",
          ack: vi.fn(),
        },
        "primary",
        a,
      );
      expect(apply).toHaveBeenCalledOnce();
      expect(store.get(view.id, "browser")!.state).toBe("applied");
    } finally {
      store.close();
      for (const entry of fm.pendingNonceButtons.values()) clearTimeout((entry as any).timer);
    }
  });
});
