/**
 * M-4098: a broadcast with `instances` (a typo for `targets`) went to all 46 running agents: the schema dropped the
 * unknown key, and no recipients then meant everyone. Now an unknown key is refused naming the valid keys, everyone
 * needs an explicit all: true, and the ack says whom the broadcast resolved to and how many.
 */
import { describe, expect, it, vi } from "vitest";
import { outboundHandlers, type OutboundMeta } from "../src/outbound-handlers.js";
import { DeleteInstanceArgs, validateArgs } from "../src/outbound-schemas.js";
import { TOOLS } from "../src/channel/mcp-tools.js";

const meta: OutboundMeta = { instanceName: "sender", requestId: 1, fleetRequestId: undefined, senderSessionName: undefined, operationId: "op-1" };
function context() {
  const running = ["target", "target2", "target3"];
  return { fleetConfig: { defaults: {}, instances: { sender: { tool_set: "coordinator" }, target: { tags: ["ops"] }, target2: {}, target3: {} }, teams: { crew: { members: ["sender", "target2"] } } },
    adapter: null, logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    instanceIpcClients: new Map(running.map(n => [n, { connected: true, send: vi.fn() }])), sessionRegistry: new Map(),
    lifecycle: { daemons: new Map(), isPaused: () => false }, classicChannels: null, eventLog: { logActivity: vi.fn(), insert: vi.fn() },
    admitDurableDelivery: vi.fn((input: any) => ({ deliveryId: `delivery-${input.targetInstance}`, state: "queued", duplicate: false })),
    queueMirrorMessage: vi.fn(), lastActivityMs: () => 0 } as any;
}
async function broadcast(args: Record<string, unknown>) {
  const ctx = context();
  let result: any, error: string | undefined;
  await outboundHandlers.get("broadcast")!(ctx, args, (r, e) => { result = r; error = e; }, meta);
  return { result, error, admitted: ctx.admitDurableDelivery.mock.calls.map((c: any[]) => c[0].targetInstance), mirrored: ctx.queueMirrorMessage.mock.calls.length };
}

describe("M-4098: broadcast refuses what it cannot read", () => {
  it("the incident: `instances` instead of `targets` is refused, names the valid keys, and sends nothing", async () => {
    const r = await broadcast({ message: "hello", instances: ["target"] });
    expect(r.error).toContain('Unrecognized key: "instances"');
    expect(r.error).toContain("Valid keys: detail, message, targets, team, tags, task_summary, request_kind, requires_reply, all");
    expect(r.admitted).toEqual([]);
    expect(r.mirrored).toBe(0);
  });

  it.each([
    ["no team, targets or tags", {}],
    ["an empty targets list", { targets: [] }],
    ["an empty tags list", { tags: [] }],
    ["an empty team name", { team: "" }],
  ])("%s without all: true is refused and sends nothing", async (_, extra) => {
    const r = await broadcast({ message: "hello", ...extra });
    expect(r.error).toBe("broadcast needs recipients: pass team, targets or tags, or all: true to reach every running instance. Nothing was sent.");
    expect(r.admitted).toEqual([]);
  });

  it("all: true still reaches every running instance but the sender, and the ack says so", async () => {
    const r = await broadcast({ message: "hello", all: true });
    expect(r.error).toBeUndefined();
    expect(r.admitted).toEqual(["target", "target2", "target3"]);
    expect(r.result).toMatchObject({ sent: 3, to: "all running", recipients: 3 });
  });

  it("all: false is not a way to say everyone", async () => {
    const r = await broadcast({ message: "hello", all: false });
    expect(r.error).toContain("all");
    expect(r.admitted).toEqual([]);
  });

  it("all: true with a team, targets or tags is refused as ambiguous", async () => {
    for (const extra of [{ team: "crew" }, { targets: ["target"] }, { tags: ["ops"] }]) {
      const r = await broadcast({ message: "hello", all: true, ...extra });
      expect(r.error).toBe("broadcast: all: true cannot be combined with team, targets or tags. Nothing was sent.");
      expect(r.admitted).toEqual([]);
    }
  });

  it.each([
    [{ team: "crew" }, ["target2"], "team crew"],
    [{ targets: ["target3"] }, ["target3"], "targets"],
    [{ tags: ["ops"] }, ["target"], "tags"],
  ])("a scoped broadcast %j is unchanged and its ack names the scope", async (extra, to, scope) => {
    const r = await broadcast({ message: "hello", ...extra });
    expect(r.admitted).toEqual(to);
    expect(r.result).toMatchObject({ sent: to.length, to: scope, recipients: to.length });
  });

  it("the detail ack carries the resolved recipient count too", async () => {
    const r = await broadcast({ message: "hello", targets: ["target", "nobody"], detail: true });
    expect(r.result).toMatchObject({ sent_to: ["target"], failed: ["nobody"], count: 1, recipients: 2 });
  });

  it("the listed schema says so: no extra keys, and all is a literal true", () => {
    const schema = TOOLS.find(t => t.name === "broadcast")!.inputSchema as any;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.all).toMatchObject({ type: "boolean", const: true });
    expect(schema.properties.targets.description).not.toMatch(/all running/i);
  });
});

describe("M-4098 audit: delete_instance is strict", () => {
  it("a misspelt keep-the-topic key is refused instead of falling back to delete_topic's default (true)", () => {
    const v = validateArgs(DeleteInstanceArgs, { name: "worker", delete_topics: false }, "delete_instance");
    expect(v.ok).toBe(false);
    expect((v as { error: string }).error).toContain('Unrecognized key: "delete_topics". Valid keys: name, delete_topic');
    expect(validateArgs(DeleteInstanceArgs, { name: "worker", delete_topic: false }, "delete_instance")).toEqual({ ok: true, data: { name: "worker", delete_topic: false } });
  });
});
