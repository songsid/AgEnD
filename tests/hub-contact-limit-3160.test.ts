import { describe, expect, it, vi } from "vitest";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { FleetManager } from "../src/fleet-manager.js";
import { RequestContextPolicyError } from "../src/request-context-policy.js";

const meta = { instanceName: "worker", requestId: 1 };
function context(restricted = true) {
  return { hubContactRestricted: vi.fn(() => restricted),
    fleetConfig: { defaults: {}, instances: { worker: {}, peer: {} } }, adapter: null,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    lifecycle: { daemons: new Map(), isPaused: () => false }, instanceIpcClients: new Map([["peer", { connected: true, send: vi.fn() }]]), sessionRegistry: new Map(),
    classicChannels: null, eventLog: null, lastActivityMs: () => 0,
    deliverToInstance: vi.fn(async () => true), notifyInstanceTopic: vi.fn(),
  } as any;
}
async function call(tool: string, ctx: any, args: any) {
  const respond = vi.fn(); await outboundHandlers.get(tool)!(ctx, args, respond, meta as any); return respond;
}
describe("read-only report_result outside an answer-only turn", () => {
  function readOnly() {
    const ctx = context(false);
    ctx.fleetConfig.instances.worker.workspace_read_only = true;
    ctx.hasOpenReplyObligation = FleetManager.prototype.hasOpenReplyObligation;
    ctx.deliveryOutbox = { openReplyObligations: vi.fn((owner: string) => owner === "worker"
      ? [{ requesterInstance: "peer", correlationId: "q1" }] : []) };
    return ctx;
  }
  const denied = () => new RequestContextPolicyError("destination").message;
  const report = (ctx: any, target_instance: string, correlation_id?: string) =>
    call("report_result", ctx, { target_instance, correlation_id, summary: "answer" });

  it("answers the requester on its open correlation", async () => {
    const ctx = readOnly();
    expect((await report(ctx, "peer", "q1")).mock.calls[0]?.[1]).toBeUndefined();
    expect(ctx.deliverToInstance).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["wrong requester", "other", "q1"],
    ["missing correlation", "peer", undefined],
    ["wrong correlation", "peer", "q2"],
    ["closed request", "peer", "q1"],
    ["unavailable outbox", "peer", "q1"],
    ["failed lookup", "peer", "q1"],
  ] as const)("refuses a peer report with %s", async (reason, target, id) => {
    const ctx = readOnly();
    ctx.fleetConfig.instances.other = {};
    ctx.instanceIpcClients.set("other", ctx.instanceIpcClients.get("peer"));
    if (reason === "closed request") ctx.deliveryOutbox.openReplyObligations.mockReturnValue([]);
    if (reason === "unavailable outbox") ctx.deliveryOutbox = null;
    if (reason === "failed lookup") ctx.deliveryOutbox.openReplyObligations.mockImplementation(() => { throw Error("closed"); });
    expect(await report(ctx, target, id)).toHaveBeenCalledWith(null, denied());
    expect(ctx.deliverToInstance).not.toHaveBeenCalled();
  });

  function hub() {
    const ctx = readOnly();
    const routes = new Map([["hub-1", "worker"], ["hub-2", "another"]]);
    ctx.hubReport = vi.fn(({ caller, correlationId }) => {
      if (routes.get(correlationId) !== caller) return null;
      routes.delete(correlationId);
      return Promise.resolve({ ok: true });
    });
    return ctx;
  }

  it("delivers a live Hub answer claimed for this agent", async () => {
    const ctx = hub();
    expect((await report(ctx, "agend-hub", "hub-1")).mock.calls[0]?.[0]).toMatchObject({ sent: true });
    expect(ctx.deliverToInstance).not.toHaveBeenCalled();
  });

  it.each(["missing", "stale", "another agent", "ordinary agent fallback"])("refuses Hub delivery for %s", async reason => {
    const ctx = hub();
    if (reason === "stale") await report(ctx, "agend-hub", "hub-1");
    if (reason === "ordinary agent fallback") {
      ctx.fleetConfig.instances["agend-hub"] = {};
      ctx.instanceIpcClients.set("agend-hub", ctx.instanceIpcClients.get("peer"));
      ctx.deliveryOutbox.openReplyObligations.mockReturnValue([{ requesterInstance: "agend-hub", correlationId: "hub-1" }]);
      ctx.hubReport = undefined;
    }
    const id = reason === "missing" ? undefined : reason === "another agent" ? "hub-2" : "hub-1";
    expect(await report(ctx, "agend-hub", id)).toHaveBeenCalledWith(null, denied());
    expect(ctx.deliverToInstance).not.toHaveBeenCalled();
  });
});

describe("Hub-question contact limit", () => {
  it.each([
    ["send_to_instance", { instance_name: "peer", message: "ask" }],
    ["delegate_task", { target_instance: "peer", task: "ask" }],
    ["request_information", { target_instance: "peer", question: "ask" }],
    ["broadcast", { targets: ["peer"], message: "ask" }],
    ["broadcast", { message: "ask" }],
    ["send_to_instance", { instance_name: "agend-hub", correlation_id: "unknown", message: "ask" }],
    ["report_result", { target_instance: "peer", summary: "ask" }],
  ])("refuses %s before any outbound admission and explains why", async (tool, args) => {
    const ctx = context(); const response = await call(tool, ctx, args);
    expect(response).toHaveBeenCalledWith(null, expect.stringContaining("this turn is answering a Hub question"));
    expect(ctx.hubContactRestricted).toHaveBeenCalledWith("worker");
    expect(ctx.deliverToInstance).not.toHaveBeenCalled();
  });
  it("M-3660: names the Hub question it is for and says when it lifts, so the agent knows it is not stuck", async () => {
    for (const [tool, args] of [["send_to_instance", { instance_name: "peer", message: "ask" }], ["broadcast", { message: "ask" }]] as const) {
      const ctx = context(); ctx.hubContactQuestion = vi.fn(() => "hub-19a46113-ebfc-4e89-b0c4-f26b2f877d32");
      const text = (await call(tool, ctx, args)).mock.calls[0]![1] as string;
      expect(text).toContain("Hub question hub-19a46113-ebfc-4e89-b0c4-f26b2f877d32");
      expect(text).toContain("not stuck: it lifts when this answer turn ends.");
      expect(text).toContain("correlation_id hub-19a46113-ebfc-4e89-b0c4-f26b2f877d32");
      expect(ctx.hubContactQuestion).toHaveBeenCalledWith("worker");
      ctx.hubContactQuestion = vi.fn(() => { throw new Error("unreadable"); });   // unknown: the general reason, never a crash
      expect((await call(tool, ctx, args)).mock.calls[0]![1]).toContain("this turn is answering a Hub question");
    }
  });
  it("keeps the reserved Hub answer route available", async () => {
    const ctx = context(); ctx.hubReport = vi.fn(async () => ({ ok: true }));
    const response = await call("report_result", ctx, { target_instance: "agend-hub", correlation_id: "hub-123", summary: "answer" });
    expect(ctx.hubReport).toHaveBeenCalled(); expect(response.mock.calls[0]?.[1]).toBeUndefined();
  });
  it("does not block ordinary work outside a Hub answer", async () => {
    const ctx = context(false); const response = await call("send_to_instance", ctx, { instance_name: "peer", message: "ask" });
    expect(response.mock.calls[0]?.[1]).toBeUndefined(); expect(ctx.deliverToInstance).toHaveBeenCalled();
  });
});

import { HubContactWindows, HUB_CONTACT_WINDOW_MS } from "../src/hub-contact-windows.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
describe("durable independent Hub-question windows", () => {
  it("survives restart, closes only the answered question and expires at the exact boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-contact-")); let now = 10;
    try {
      const file = join(dir, "windows.json"), first = new HubContactWindows(file, () => now);
      expect(first.restricted("worker")).toBe(false);
      await first.begin("worker", "hub-one"); now += 100; await first.begin("worker", "hub-two");
      const restored = new HubContactWindows(file, () => now);
      await restored.answered("someone-else", "hub-two"); await restored.answered("worker", "hub-one");
      expect(restored.restricted("worker")).toBe(true); expect(restored.restricted("peer")).toBe(false);
      now = 110 + HUB_CONTACT_WINDOW_MS - 1; expect(restored.restricted("worker")).toBe(true);
      now++; expect(restored.restricted("worker")).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("a retry does not renew the deadline; corrupt storage refuses contact and new input", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-contact-")); let now = 0;
    try {
      const file = join(dir, "windows.json"), windows = new HubContactWindows(file, () => now);
      await windows.begin("worker", "hub-one"); now = HUB_CONTACT_WINDOW_MS - 1; await windows.begin("worker", "hub-one");
      now++; expect(windows.restricted("worker")).toBe(false);
      await windows.begin("worker", "hub-two"); expect(windows.restrictingQuestion("worker")).toBe("hub-two");   // M-3660: the refusal names it
      expect(windows.restrictingQuestion("worker", (_a, cid) => cid === "hub-two")).toBeNull(); expect(windows.restrictingQuestion("peer")).toBeNull();
      writeFileSync(file, "bad"); const broken = new HubContactWindows(file, () => now);
      expect(broken.restricted("worker")).toBe(true); await expect(broken.begin("worker", "hub-two")).rejects.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
