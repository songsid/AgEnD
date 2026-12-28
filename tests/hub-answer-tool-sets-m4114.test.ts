/**
 * M-4114: a shared agent answers a Hub question with report_result to agend-hub, whatever its tool set. Before, standard and
 * minimal had no report_result: such an agent could be shared and never answer. And minimal has no hub_offer_policy, so the
 * "settle a policy" notice sent it to a tool it lacks: its owner chooses in Needs you instead.
 */
import { describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { hubReplyRecoveryPrompt } from "../src/hub-reply-route.js";
import { SharingPolicyAttention, type PolicyAttentionDeps, type PolicyHold } from "../src/hub-sharing-policy-attention.js";
import { HUB_ANSWER_TOOLS, TOOL_PROFILES, mayUseTool, toolsFor, type ToolSetName } from "../src/tool-permissions.js";
import { TOOLS } from "../src/channel/mcp-tools.js";

const PROFILES = Object.keys(TOOL_PROFILES) as ToolSetName[];
const HUB_TOOLS = ["hub_policy", "hub_offer_policy", "hub_set_intro", "hub_room_list", "hub_room_post", "hub_room_history", "hub_room_members", "hub_people_search"];

describe("M-4114: every tool set can answer a Hub question", () => {
  it("each profile, including any added later, has every Hub answer tool", () => {
    expect(PROFILES).toEqual(expect.arrayContaining(["full", "worker", "coordinator", "general", "standard", "minimal"]));
    expect(HUB_ANSWER_TOOLS).toContain("report_result");
    for (const p of PROFILES) for (const tool of HUB_ANSWER_TOOLS) expect(mayUseTool(p, tool), `${p} ${tool}`).toBe(true);
  });

  it("the tools the answer prompt names are Hub answer tools (a new one there must be added to every profile)", () => {
    const named = new Set(TOOLS.map(t => t.name));
    const prompt = hubReplyRecoveryPrompt({ correlationId: "c1", questionBeginning: "q" } as never);
    // `reply` is named only to say it does not reach the asker.
    const tools = prompt.split(/[^a-z_]+/).filter(w => named.has(w) && w !== "reply");
    expect(tools).toEqual(["report_result"]);
    for (const tool of tools) expect(HUB_ANSWER_TOOLS).toContain(tool);
  });

  it("which Hub tools each tool set has: minimal answers and leaves owner notes; the rest also manage their sharing", () => {
    const hubOf = (p: ToolSetName) => [...toolsFor(p)].filter(t => t.startsWith("hub_") || HUB_ANSWER_TOOLS.includes(t)).sort();
    expect(hubOf("minimal")).toEqual(["hub_owner_note", "report_result"]);
    for (const p of ["standard", "worker", "coordinator", "general", "full"] as ToolSetName[])
      expect(hubOf(p), p).toEqual(expect.arrayContaining(["hub_owner_note", "report_result", ...HUB_TOOLS]));
  });

  it("standard and minimal gained report_result only, not the rest of the delegation protocol", () => {
    for (const p of ["standard", "minimal"] as ToolSetName[])
      for (const tool of ["delegate_task", "request_information"]) expect(mayUseTool(p, tool), `${p} ${tool}`).toBe(false);
  });
});

describe("M-4114: the outbound IPC lets standard and minimal send report_result to agend-hub", () => {
  async function outbound(toolSet: string, tool: string, args: Record<string, unknown>) {
    const sent: Array<Record<string, unknown>> = [], warn = vi.fn();
    const fm = {
      fleetConfig: { defaults: {}, instances: { worker: { working_directory: "/tmp/w", tool_set: toolSet } } },
      logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
      instanceIpcClients: new Map([["worker", { send: (m: Record<string, unknown>) => { sent.push(m); return true; } }]]),
      worlds: new Map(), isWebOnlyFleet: () => false, classicHubPrivateBlocked: () => false, touchActivity: () => {}, setTopicIcon: () => {}, eventLog: null,
      checkToolPermission: (FleetManager.prototype as any).checkToolPermission,
      requestContextCallOf: (FleetManager.prototype as any).requestContextCallOf,
      webChatIdentity: () => ({ generation: 0, daemon: undefined }),
    };
    try { await (FleetManager.prototype as any).handleOutboundFromInstance.call(fm, "worker", { tool, args, fleetRequestId: "r1" }); } catch { /* past the gate */ }
    return { sent, warn };
  }

  for (const toolSet of ["standard", "minimal"]) {
    it(`${toolSet}: report_result is not refused by the tool set`, async () => {
      const { sent, warn } = await outbound(toolSet, "report_result", { target_instance: "agend-hub", correlation_id: "hq-1", summary: "answer" });
      expect(sent.map(m => String(m.error ?? ""))).not.toContainEqual(expect.stringContaining("not available to this instance"));
      expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ sink: "ipc-outbound", tool: "report_result" }), expect.stringContaining("refused"));
    });
  }

  it("control: minimal is still refused a Hub policy tool it does not have", async () => {
    const { sent } = await outbound("minimal", "hub_offer_policy", {});
    expect(String(sent[0]?.error)).toContain("hub_offer_policy is not available to this instance");
  });
});

describe("M-4114: an agent without hub_offer_policy is not told to use it; its owner chooses in Needs you", () => {
  const hold: PolicyHold = { agent: "mini", holdId: "h1", since: 1, expiresAt: 86_400_001, count: 1 };
  const fallback = { id: "f1", holdId: "h1", choices: [{ level: 1 as const, title: "t", text: "x" }] };
  function rig(cannotOffer?: (a: string) => boolean) {
    const deps: PolicyAttentionDeps = {
      holds: () => [hold], isRoom: () => false, unavailable: () => false, ...(cannotOffer ? { cannotOffer } : {}),
      offerFor: () => null, fallbackFor: () => fallback, admitNotice: vi.fn(), withdrawStale: vi.fn(),
      remind: vi.fn(async () => "sent" as const), now: () => 1_000, wasReminded: () => false, markReminded: () => {},
      setTimer: () => ({}), clearTimer: () => {}, poke: vi.fn(),
    };
    const w = new SharingPolicyAttention(deps); w.reconcile(); return { w, deps };
  }

  it("cannot offer: no notice, and Needs you carries the owner's choices", () => {
    const { w, deps } = rig(a => a === "mini");
    expect(deps.admitNotice).not.toHaveBeenCalled();
    expect(w.items()[0]!.fallback?.id).toBe("f1");
  });

  it("can offer (or the check fails): told as before, and no direct choice yet", () => {
    for (const cannotOffer of [undefined, () => false, () => { throw Error("config gone"); }]) {
      const { w, deps } = rig(cannotOffer);
      expect(deps.admitNotice).toHaveBeenCalledTimes(1);
      expect(w.items()[0]!.fallback).toBeUndefined();
    }
  });

  it("a read-only agent with a standard tool set goes straight to the owner's choices", () => {
    const fm = Object.create(FleetManager.prototype) as any;
    fm.fleetConfig = { defaults: {}, instances: {
      mini: { working_directory: "/w", tool_set: "standard", workspace_read_only: true },
    } };
    expect(mayUseTool("standard", "hub_offer_policy")).toBe(true);
    const { w, deps } = rig(fm.hubPolicyAttentionOf().deps.cannotOffer);
    expect(deps.admitNotice).not.toHaveBeenCalled();
    expect(w.items()[0]?.fallback).toEqual(fallback);
    w.stop();
  });

  it("the Fleet answers it from the agent's own tool set", () => {
    const fm = Object.create(FleetManager.prototype) as any;
    fm.fleetConfig = { defaults: {}, instances: { mini: { working_directory: "/w", tool_set: "minimal" }, std: { working_directory: "/w", tool_set: "standard" }, plain: { working_directory: "/w" } } };
    fm.shuttingDown = false; fm.logger = { warn: vi.fn() };
    const deps = (fm.hubPolicyAttentionOf() as any).deps as PolicyAttentionDeps;
    expect(deps.cannotOffer!("mini")).toBe(true);
    expect(deps.cannotOffer!("std")).toBe(false);
    expect(deps.cannotOffer!("plain")).toBe(false);
    expect(deps.cannotOffer!("a-classic-room")).toBe(false);   // not an instance: isRoom decides
  });
});
