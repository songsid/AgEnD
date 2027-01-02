/**
 * M-4350 PR 2: sub-topics inside FleetManager — the create path (no topic on any fleet, the parent's settings, the
 * record), what a child is refused, where its reply goes, the notes riding a person's message, the chat row's card,
 * and the status row.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, symlinkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFleetConfig } from "../src/config.js";
import { additionalFolderDialog, ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { agentEndpointOps, dispatchAgentOperation, toolForAgentOp, ToolNotPermittedError } from "../src/agent-endpoint.js";
import { Daemon } from "../src/daemon.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import * as availability from "../src/backend-availability.js";
import { readOnlyWorkspaceExcludesHome } from "../src/classic-cli-guard.js";
import { conversionPlan, conversionSource } from "../src/sub-topic-conversion.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { FleetManager } from "../src/fleet-manager.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { SUB_TOPIC_CREATE_REFUSAL, SUB_TOPIC_DEPTH_REFUSAL, type SubTopicRecord } from "../src/sub-topic.js";

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const CHANNEL = "channel:\n  type: telegram\n  mode: topic\n  bot_token_env: T\n  group_id: -100\n  access: { mode: locked, allowed_users: [1] }\n";
const record: SubTopicRecord = { title: "Fix", started_by: "Ann", started_at: "2026-12-11T00:00:00.000Z", state: "open", folder: "folder" };

function fleet(extra = CHANNEL) {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-m4350-")); dirs.push(dataDir);
  vi.stubEnv("AGEND_HOME", dataDir);
  const configPath = join(dataDir, "fleet.yaml");
  const parentDir = join(dataDir, "parent"); mkdirSync(parentDir);
  writeFileSync(configPath, `instances:\n  dev:\n    working_directory: ${parentDir}\n    topic_id: 5\n    model: opus\n    tool_set: worker\n${extra}`);
  const fm = new FleetManager(dataDir) as any;
  fm.loadConfig(configPath);
  const topic = vi.spyOn(fm, "createForumTopic").mockResolvedValue("901");
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  vi.spyOn(fm, "saveFleetConfig").mockImplementation(() => {});
  return { fm, dataDir, topic, parentDir };
}

describe("M-4350 PR 2: sub-topics in the Fleet", () => {
  it("archive cancels the whole pending lane, clears attention and refuses a new send", async () => {
    const { fm, dataDir } = fleet();
    const child = "dev-sub1";
    fm.fleetConfig.instances[child] = { working_directory: dataDir, parent: "dev", sub_topic: { ...record } };
    const box = new DeliveryOutbox(join(dataDir, "archive.db"));
    fm.deliveryOutbox = box;
    const add = (id: string, target = child) => box.admit({ operationId: id, sourceKey: id, sourceInstance: "sender",
      sourceDaemonBootId: "source-boot", targetInstance: target, kind: "fleet_inbound", correlationId: id,
      payload: { content: id, meta: {} } }).delivery.deliveryId;
    try {
      const first = add("first"), queued = add("queued"), other = add("other", "dev");
      const claim = box.claimNext("fleet", () => "boot", new Set())!;
      expect(claim.deliveryId).toBe(first);
      expect(box.retryBeforeBegin(first, "boot", claim.attemptNo, "offline")).toBe(true);
      const failed = add("failed");
      expect(box.failBeforeBegin(failed, "expired")).toBe(true);
      fm.webChatHistory.record({ instance: child, role: "user", sender: "Person", text: "hello",
        ts: new Date().toISOString(), messageId: "web-old", retryOwner: "web:operator" });
      fm.webChatHistory.setDelivery(child, "web-old", "failed");
      fm.startNeedsYou();
      const attention = () => fm.needsYouItems().filter((i: any) => i.instance === child && i.reason === "delivery_failed");
      expect(attention()).toHaveLength(2);
      fm.subTopics().archive(child, "idle", Date.now());
      await vi.waitFor(() => expect(attention()).toEqual([]));
      for (const id of [first, queued]) {
        expect(box.queryStatusForInstance("sender", { deliveryId: id }).items)
          .toMatchObject([{ state: "cancelled", error_summary: "archived", safe_to_retry: false }]);
      }
      expect(box.get(other)?.state).toBe("queued");
      expect(box.get(failed)?.state).toBe("failed");
      const reply = vi.fn();
      await outboundHandlers.get("send_to_instance")!(fm, { instance_name: child, message: "again" }, reply,
        { instanceName: "dev", requestId: 1, fleetRequestId: undefined, senderSessionName: undefined });
      expect(reply).toHaveBeenCalledWith(null, "This sub-topic is archived, so it can't receive messages.");
      expect(box.pendingTargets().has(child)).toBe(false);
    } finally {
      await fm.needsYou?.stop();
      box.close();
    }
  });

  it.each([false, true])("archive fences a late dispatch (submission begun=%s)", begun => {
    const { dataDir } = fleet();
    const box = new DeliveryOutbox(join(dataDir, "race.db"));
    try {
      const target = "dev-sub1";
      const { deliveryId } = box.admit({ operationId: "op", sourceKey: "key", sourceInstance: "dev",
        sourceDaemonBootId: "source", targetInstance: target, kind: "fleet_inbound", payload: { content: "test" } }).delivery;
      const { attemptNo } = box.claimNext("fleet", () => "boot", new Set())!;
      if (begun) expect(box.begin(deliveryId, "boot", attemptNo)).toBe("begun");
      box.cancelArchivedTarget(target);
      expect(box.begin(deliveryId, "boot", attemptNo)).toBe("stale");
      expect(box.get(deliveryId)?.state).toBe("cancelled");
      expect(box.pendingTargets().has(target)).toBe(false);
    } finally { box.close(); }
  });

  it("handleCreate makes the child as asked: exact name, no topic on a channel fleet, the parent's settings, the record, its creator", async () => {
    const h = fleet();
    const folder = join(h.dataDir, "sub-topics", "dev-sub1"); mkdirSync(folder, { recursive: true });
    let result: any, error: string | undefined, startedIn: string | undefined;
    await h.fm.lifecycle.handleCreate({ topic_name: "dev-sub1", description: "Fix", directory: folder }, (r: unknown, e?: string) => { result = r; error = e; },
      undefined, undefined, "dev", "dev", undefined, undefined, undefined,
      { parent: "dev", name: "dev-sub1", record, inherited: { model: "opus", tool_set: "worker" }, beforeStart: (dir: string) => { startedIn = dir; } });
    expect(error).toBeUndefined();
    expect(result).toMatchObject({ success: true, name: "dev-sub1" });
    expect(h.topic).not.toHaveBeenCalled();
    const c = h.fm.fleetConfig.instances["dev-sub1"];
    expect(c).toMatchObject({ parent: "dev", sub_topic: record, model: "opus", tool_set: "worker", created_by: "dev" });
    expect(c.topic_id).toBeUndefined();
    expect(startedIn).toBe(folder);
    // A taken name is refused, never renamed.
    let again: string | undefined;
    await h.fm.lifecycle.handleCreate({ topic_name: "dev-sub1", directory: folder }, (_r: unknown, e?: string) => { again = e; },
      undefined, undefined, "dev", "dev", undefined, undefined, undefined, { parent: "dev", name: "dev-sub1", record, inherited: {} });
    expect(again).toBeTruthy();
  });

  it("a child may not create agents or start sub-topics, whatever its tool set; its parent may propose", () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: record, tool_set: "full" };
    for (const tool of ["create_instance", "deploy_template", "replace_instance"]) {
      expect(h.fm.checkToolPermission("ipc-outbound", "dev-sub1", tool), tool).toEqual({ allowed: false, message: SUB_TOPIC_CREATE_REFUSAL });
    }
    expect(h.fm.checkToolPermission("ipc-outbound", "dev-sub1", "propose_sub_topic")).toEqual({ allowed: false, message: SUB_TOPIC_DEPTH_REFUSAL });
    expect(h.fm.checkToolPermission("ipc-outbound", "dev-sub1", "reply").allowed).toBe(true);
    expect(h.fm.checkToolPermission("ipc-outbound", "dev", "propose_sub_topic").allowed).toBe(true);
    // §12: never shared on the Hub — not even offered.
    expect(h.fm.hubMemberAgents().map((a: { name: string }) => a.name)).toEqual(["dev"]);
  });

  it.each([
    ["spawn", { topic_name: "extra", directory: "/tmp/x" }],
    ["deploy", { template: "team", directory: "/tmp/x" }],
    ["replace", { name: "dev-sub1" }],
  ])("M-5913: agend-agent %s refuses a child as the MCP path does, whatever its tool set, and reaches no handler", async (op, args) => {
    const h = fleet();
    const create = vi.spyOn(h.fm.lifecycle, "handleCreate").mockImplementation(async (_args: unknown, respond: any) => { respond({ success: true }); });
    const handler = vi.spyOn(outboundHandlers, "get");
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: record };
    for (const tool_set of ["full", "coordinator", "worker", "minimal", undefined]) {
      h.fm.fleetConfig.instances["dev-sub1"].tool_set = tool_set;
      const call = dispatchAgentOperation(h.fm, "dev-sub1", op, args);
      await expect(call, String(tool_set)).rejects.toBeInstanceOf(ToolNotPermittedError);
      await expect(call, String(tool_set)).rejects.toThrow(SUB_TOPIC_CREATE_REFUSAL);
    }
    expect(handler).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("M-5914: a read-only agent's commands get the MCP path's answer, one by one: only reply and report_result pass this check", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances.dev.tool_set = "full";
    h.fm.fleetConfig.instances.dev.workspace_read_only = true;
    const handler = vi.spyOn(outboundHandlers, "get"), passed: string[] = [];
    for (const op of agentEndpointOps) {
      const tool = toolForAgentOp(op)!, mcp = h.fm.checkToolPermission("ipc-outbound", "dev", tool);
      if (mcp.allowed) { passed.push(op); continue; }
      const call = dispatchAgentOperation(h.fm, "dev", op, {});
      await expect(call, op).rejects.toBeInstanceOf(ToolNotPermittedError);
      await expect(call, op).rejects.toThrow("read_only_unavailable");
      expect(mcp.message, op).toBe("read_only_unavailable");
    }
    expect(passed.sort()).toEqual(["reply", "report"]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("M-5913: the same command from an ordinary agent with that tool set still creates one", async () => {
    const h = fleet();
    const create = vi.spyOn(h.fm.lifecycle, "handleCreate").mockImplementation(async (_args: unknown, respond: any) => { respond({ success: true }); });
    h.fm.fleetConfig.instances.dev.tool_set = "full";
    await dispatchAgentOperation(h.fm, "dev", "spawn", { topic_name: "extra", directory: h.parentDir });
    expect(create).toHaveBeenCalledOnce();
  });

  it("a child's reply goes to its web chat on a channel fleet, never to the group (and not 'retry shortly')", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: record };
    const sent: Array<{ error?: string; result?: unknown }> = [];
    h.fm.instanceIpcClients.set("dev-sub1", { send: (m: { error?: string }) => { sent.push(m); return true; } });
    await h.fm.handleOutboundFromInstance("dev-sub1", { type: "fleet_outbound", tool: "reply", args: { text: "conclusion" }, requestId: 1 });
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent.at(-1)?.error).toBeUndefined();
    expect(h.fm.webChatHistory.list("dev-sub1").map((m: { role: string; text: string }) => [m.role, m.text])).toEqual([["agent", "conclusion"]]);
    // The parent's own reply on the same fleet still waits for its adapter.
    h.fm.instanceIpcClients.set("dev", { send: (m: { error?: string }) => { sent.push(m); return true; } });
    await h.fm.handleOutboundFromInstance("dev", { type: "fleet_outbound", tool: "reply", args: { text: "x" }, requestId: 2 });
    expect(sent.at(-1)?.error).toBe("Channel adapters are not ready — retry shortly");
  });

  it("held notes ride a person's eligible message, never exact-byte input; dropped only once its receipt says delivered (Prism #5126 r1, 6)", async () => {
    const h = fleet();
    const notes = h.fm.subTopics();
    // A note, held as the controller does on a start.
    (notes as any).hold("dev", { kind: "started", title: "Fix", child: "dev-sub1" });
    expect(h.fm.pendingReactionsMeta("dev").meta).toEqual({});                    // no content: no notes
    expect(h.fm.pendingReactionsMeta("dev", "/raw y").meta).toEqual({});           // exact bytes: they wait
    const carried = h.fm.pendingReactionsMeta("dev", "hello");
    expect(carried.meta.sub_topic_notes).toContain("- Started: Fix (dev-sub1)");
    const token = carried.meta.sub_topic_notes_carry;
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.fm.pendingReactionsMeta("dev", "again").meta.sub_topic_notes).toBeUndefined();   // on its way: not told twice
    // deliverHumanToInstance takes the token off before the receipt (never delivered) and binds it to the receipt.
    let delivered: any;
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, p: unknown) => { delivered = p; return true; }) as any);
    vi.spyOn(h.fm, "humanReceiptPayload").mockImplementation((_n: unknown, p: any) => ({ ...p, meta: { ...p.meta, human_receipt_id: "R1" } }));
    expect(await h.fm.deliverHumanToInstance("dev", { type: "fleet_inbound", content: "hello", meta: carried.meta }, undefined, "hello")).toBe(true);
    expect(delivered.meta.sub_topic_notes).toContain("- Started: Fix");
    expect(delivered.meta.sub_topic_notes_carry).toBeUndefined();
    // The receipt: queued (still on its way), then uncertain (held again), then a new message's receipt delivered (gone).
    const receipts: Record<string, string> = { R1: "queued" };
    h.fm.deliveryOutbox = { getHumanReceipt: (id: string) => receipts[id] ? { state: receipts[id] } : undefined };
    expect(h.fm.pendingReactionsMeta("dev", "x").meta.sub_topic_notes).toBeUndefined();
    receipts.R1 = "uncertain";
    const retold = h.fm.pendingReactionsMeta("dev", "x");
    expect(retold.meta.sub_topic_notes).toContain("- Started: Fix");
    vi.mocked(h.fm.humanReceiptPayload).mockImplementation((_n: unknown, p: any) => ({ ...p, meta: { ...p.meta, human_receipt_id: "R2" } }));
    await h.fm.deliverHumanToInstance("dev", { type: "fleet_inbound", content: "x", meta: retold.meta }, undefined, "x");
    receipts.R2 = "delivered";
    expect(h.fm.pendingReactionsMeta("dev", "y").meta).toEqual({});
  });

  it("notes kept on disk are carried after a restart even with no child left (the controller is made on first use)", () => {
    const h = fleet();
    h.fm.saveFleetConfig.mockRestore(); // persist the parent nonce along with the held note
    (h.fm.subTopics() as any).hold("dev", { kind: "closed", title: "Fix", child: "dev-sub1", text: "B." });
    const restarted = new FleetManager(h.dataDir) as any;
    restarted.loadConfig(join(h.dataDir, "fleet.yaml"));
    expect(restarted.subTopicsCtl).toBeNull();
    expect(restarted.pendingReactionsMeta("dev", "hi").meta.sub_topic_notes).toContain("- Closed: Fix (dev-sub1). Conclusion: B.");
  });

  it("an instance's message carries notes for its attempt only: a later attempt (a retry rebuilt from the row) holds them again (Prism #5126 r2, 2)", () => {
    const h = fleet();
    (h.fm.subTopics() as any).hold("dev", { kind: "started", title: "Fix", child: "dev-sub1" });
    const first = h.fm.subTopicNotesMeta("dev", "a message");
    first.carry("delivery:D1:1");
    const rows: Record<string, { state: string; attemptNo: number }> = { D1: { state: "retry_wait", attemptNo: 1 } };
    h.fm.deliveryOutbox = { get: (id: string) => rows[id] };
    expect(h.fm.subTopicNotesMeta("dev", "x")).toBeNull();                         // on its way
    rows.D1 = { state: "delivering", attemptNo: 2 };                                 // the retry: attempt 2 carries nothing yet
    const retry = h.fm.subTopicNotesMeta("dev", "a message");
    expect(retry.meta.sub_topic_notes).toContain("- Started: Fix");                 // held again, for attempt 2
    retry.carry("delivery:D1:2");
    rows.D1 = { state: "delivered", attemptNo: 2 };
    expect(h.fm.subTopicNotesMeta("dev", "x")).toBeNull();                         // dropped: attempt 2 delivered them
    expect((h.fm.subTopics() as any).notes.get("dev")).toBeUndefined();
  });

  it("the conclusion prompt is held at the hand-off until a probe sent behind every earlier input says nothing is on its way and the child was seen idle after the last finished (Prism #5126 r3-r5)", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, state: "closing" } };
    let opts: any;
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, _p: unknown, o: unknown) => { opts = o; return await opts.beforeInput() ? true : false; }) as any);
    // The child's connection, in order: inputs written before a probe are counted when the probe is answered.
    const wire: Array<{ type: string; id?: string }> = [];
    let onTheWay = 0, settledAt = 0;
    const answerInOrder = () => queueMicrotask(() => {
      while (wire.length) {
        const m = wire.shift()!;
        if (m.type === "fleet_inbound") onTheWay++;
        if (m.type === "sub_topic_quiet_probe") h.fm.subTopicQuietWaiters.get(m.id!)?.({ empty: onTheWay === 0, settledAt });
      }
    });
    h.fm.instanceIpcClients.set("dev-sub1", { connected: true, send: (m: any) => { if (m.type !== "query_instance_state") wire.push(m); if (!buffered) answerInOrder(); return true; } });
    let buffered = false;
    h.fm.daemons.set("dev-sub1", { getInstanceState: () => "idle" });
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() + 1 });
    const host = (h.fm as any).subTopicHost();
    let stamped: number | null = null;
    const tell = (wait: number, stillCurrent?: () => boolean) => host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: wait, ...(stillCurrent ? { stillCurrent } : {}), onInput: (ms: number) => { stamped = ms; } });
    // Quiet: nothing written before the probe, idle seen after the last settle: stamped.
    expect(await tell(5000)).toBe(true);
    expect(typeof stamped).toBe("number");
    expect(opts).toMatchObject({ subTopicSystem: true, waitForIdle: false });
    // The pre-receipt case: an input the Fleet wrote is still buffered when the probe goes; an unsolicited idle observation
    // (newer than the last delivery) has arrived meanwhile. The probe's answer comes after that input, so it is not quiet.
    stamped = null; buffered = true;
    wire.push({ type: "fleet_inbound" });
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() + 2 });
    const held = tell(300);
    await new Promise(res => setTimeout(res, 20)); buffered = false; answerInOrder();
    expect(await held).toBe(false);
    expect(stamped).toBeNull();
    // That input pasted and answered: settled later than the last observation, so it waits for a newer idle one.
    onTheWay = 0; settledAt = Date.now() + 60_000;
    expect(await tell(300)).toBe(false);
    settledAt = 0;
    // Idle observed before the last delivery: waits too.
    h.fm.lastDeliveryAt.set("dev-sub1", Date.now() + 60_000);
    expect(await tell(300)).toBe(false);
    h.fm.lastDeliveryAt.delete("dev-sub1");
    // A reconnect after a write to this daemon (Prism #5126 r6, r7): write A may still be buffered on the old client, and
    // no probe on the new one can order it — even after a later write B on the new client. No conclusion.
    const oldClient = h.fm.instanceIpcClients.get("dev-sub1");
    const proc = h.fm.daemons.get("dev-sub1");
    h.fm.wroteToDaemon.set("dev-sub1", proc);                                     // write A
    h.fm.ipcStreamUncertain.set("dev-sub1", proc);                                // the client replaced (as the install does)
    h.fm.lastDeliveryAt.set("dev-sub1", Date.now() - 1000);                       // write B, later, on the new client
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() });
    expect(await tell(5000)).toBe(false);
    expect(stamped).toBeNull();
    // A new daemon process never sees the old stream: proven again, stamped — and the hand-off is bound to the probe's
    // client: a swap after the proof makes the send's own check refuse.
    h.fm.daemons.set("dev-sub1", { getInstanceState: () => "idle" });
    expect(await tell(5000)).toBe(true);
    expect(opts.stillCurrent()).toBe(true);
    h.fm.instanceIpcClients.set("dev-sub1", { connected: true, send: () => true });
    expect(opts.stillCurrent()).toBe(false);
    h.fm.instanceIpcClients.set("dev-sub1", oldClient);
    h.fm.lastDeliveryAt.delete("dev-sub1"); stamped = null;
    // The close ends on the very poll that first sees it quiet: the close is asked first, so nothing goes in.
    expect(await tell(5000, () => false)).toBe(false);
    expect(stamped).toBeNull();
    // No longer closing mid-hold: it stops and sends nothing.
    onTheWay = 1;
    setTimeout(() => { h.fm.fleetConfig.instances["dev-sub1"].sub_topic = { ...record, state: "open" }; }, 50);
    expect(await tell(5000)).toBe(false);
    expect(stamped).toBeNull();
  });

  it("an archived or closing sub-topic takes no delivery but the Fleet's own sub-topic work, at entry and at the input boundary (Prism #5126 r1, 7)", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, state: "archived" } };
    const sends: unknown[] = [];
    vi.spyOn(h.fm, "sendWhenConnected").mockImplementation((async (_n: string, p: unknown, _e: unknown, still?: () => boolean) => { if (still && !still()) return false; sends.push(p); return true; }) as any);
    expect(await h.fm.deliverToInstance("dev-sub1", { type: "fleet_inbound", content: "hi", meta: {} })).toBe(false);
    expect(await h.fm.deliverToInstance("dev-sub1", { type: "fleet_inbound", content: "conclude", meta: {} }, { subTopicSystem: true, waitForIdle: false })).not.toBe(false);
    expect(sends).toHaveLength(1);
    // Admitted while open, closed before the input: the boundary check refuses it.
    h.fm.fleetConfig.instances["dev-sub1"].sub_topic = { ...record, state: "open" };
    vi.mocked(h.fm.sendWhenConnected).mockImplementation(async (_n: string, p: unknown, _e: unknown, still?: () => boolean) => {
      h.fm.fleetConfig.instances["dev-sub1"].sub_topic = { ...record, state: "closing" };
      if (still && !still()) return false; sends.push(p); return true;
    });
    expect(await h.fm.deliverToInstance("dev-sub1", { type: "fleet_inbound", content: "late", meta: {} }, { waitForIdle: false })).toBe(false);
    expect(sends).toHaveLength(1);
  });

  it("a status row keeps its sub-topic card; an agent's or a person's row never has one", () => {
    const h = fleet();
    h.fm.emitSseEvent("message", { instance: "dev", role: "status", sender: "AgEnD", text: "Sub-topic started: Fix", ts: new Date().toISOString(),
      links: [{ offset: 19, length: 3, url: "/ui/chat/dev-sub1" }], subTopic: { kind: "started", title: "Fix", child: "dev-sub1" } });
    h.fm.emitSseEvent("message", { instance: "dev", role: "agent", sender: "dev", text: "x", ts: new Date().toISOString(), subTopic: { kind: "started", title: "Fix" } });
    const rows = h.fm.webChatHistory.list("dev");
    expect(rows[0]).toMatchObject({ role: "status", subTopic: { kind: "started", title: "Fix", child: "dev-sub1" }, links: [{ offset: 19, length: 3, url: "/ui/chat/dev-sub1" }] });
    expect(rows[1].subTopic).toBeUndefined();
  });

  it("the status names a child's parent and state (the sidebar nests it)", () => {
    const h = fleet("");
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, folder: "worktree", branch: "sub/dev/fix" } };
    const row = h.fm.getUiStatus().instances.find((i: { name: string }) => i.name === "dev-sub1");
    expect(row).toMatchObject({ parent: "dev", sub_topic: { title: "Fix", state: "open", folder: "worktree", branch: "sub/dev/fix", started_by: "Ann" } });
    expect(h.fm.getUiStatus().instances.find((i: { name: string }) => i.name === "dev").sub_topic).toBeUndefined();
  });

  it("M-4418: each input route is numbered in the sequence of the process its client was installed for; a client of a replaced process writes no input", () => {
    const h = fleet();
    const proc1 = {}, proc2 = {}, sent: any[] = [];
    let ok = true;
    h.fm.daemons.set("w", proc1);
    const b: any = { connected: true, send: (m: any) => { if (ok) sent.push(m); return ok; } };
    (h.fm as any).stampInputs("w", b);
    b.send({ type: "fleet_inbound", content: "a" });
    b.send({ type: "raw_paste", content: "scheduled, silent" });                // every turn-producing route is numbered
    b.send({ type: "steer", content: "s" });
    b.send({ type: "sub_topic_quiet_probe", id: "p" });                         // not input: unnumbered
    ok = false; expect(b.send({ type: "fleet_inbound", content: "lost" })).toBe(false);   // not written: no number used
    ok = true; b.send({ type: "btw", content: "c" });
    expect(sent.map((m) => m.inputSeq ?? null)).toEqual([1, 2, 3, null, 4]);
    expect((h.fm as any).inputsStampedNow("w")).toBe(4);
    // The process replaced: the old client writes no input (its number would be one the new process never sees) ...
    h.fm.daemons.set("w", proc2);
    expect(b.send({ type: "fleet_inbound", content: "stale" })).toBe(false);
    expect(b.send({ type: "query_instance_state" })).toBe(true);                // non-input still goes
    expect((h.fm as any).inputsStampedNow("w")).toBe(0);
    // ... and a client installed for the new process starts its sequence.
    const c: any = { connected: true, send: (m: any) => { sent.push(m); return true; } };
    (h.fm as any).stampInputs("w", c);
    c.send({ type: "fleet_inbound", content: "d" });
    expect(sent.at(-1).inputSeq).toBe(1);
    expect((h.fm as any).inputsStampedNow("w")).toBe(1);
  });

  it("M-4418: a reconnect after a delivery: the conclusion goes when the daemon proves every input stamped before the probe arrived; a gap keeps it out", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, state: "closing" } };
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, _p: unknown, o: any) => (await o.beforeInput()) ? true : false) as any);
    const proc = { getInstanceState: () => "idle" };
    h.fm.daemons.set("dev-sub1", proc);
    let through = 1;
    h.fm.instanceIpcClients.set("dev-sub1", { connected: true, send: (m: any) => {
      if (m.type === "sub_topic_quiet_probe") queueMicrotask(() => h.fm.subTopicQuietWaiters.get(m.id)?.({ empty: true, settledAt: 0, inputsThrough: through }));
      return true;
    } });
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() + 1 });
    (h.fm as any).inputsStamped.set(proc, 2);                                  // two inputs written to this process
    h.fm.wroteToDaemon.set("dev-sub1", proc); h.fm.ipcStreamUncertain.set("dev-sub1", proc);
    let stamped: number | null = null;
    const host = (h.fm as any).subTopicHost();
    const tell = () => host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 3000, onInput: (ms: number) => { stamped = ms; } });
    // Input 2 is still on the replaced stream (the daemon has 1): no conclusion, and the stream stays unproven.
    expect(await tell()).toBe(false);
    expect(stamped).toBeNull();
    expect(h.fm.ipcStreamUncertain.has("dev-sub1")).toBe(true);
    // It arrived: every stamped input is in — proven again, and the conclusion goes.
    through = 2;
    expect(await tell()).toBe(true);
    expect(typeof stamped).toBe("number");
    expect(h.fm.ipcStreamUncertain.has("dev-sub1")).toBe(false);
    // An older daemon (no numbers in its answer) proves nothing: kept out, as before.
    h.fm.ipcStreamUncertain.set("dev-sub1", proc); stamped = null;
    h.fm.instanceIpcClients.set("dev-sub1", { connected: true, send: (m: any) => {
      if (m.type === "sub_topic_quiet_probe") queueMicrotask(() => h.fm.subTopicQuietWaiters.get(m.id)?.({ empty: true, settledAt: 0 }));
      return true;
    } });
    expect(await tell()).toBe(false);
    expect(stamped).toBeNull();
  });

  it("M-4418 (Prism on #5166): a proof asked on client B is not applied after B is replaced by C, nor when an input went after the probe", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, state: "closing" } };
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, _p: unknown, o: any) => (await o.beforeInput()) ? true : false) as any);
    const proc = { getInstanceState: () => "idle" };
    h.fm.daemons.set("dev-sub1", proc);
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() + 60_000 });
    (h.fm as any).inputsStamped.set(proc, 2);
    h.fm.wroteToDaemon.set("dev-sub1", proc); h.fm.ipcStreamUncertain.set("dev-sub1", proc);
    let heldB: (() => void) | null = null, cThrough = 2;
    const B = { connected: true, send: (m: any) => {
      if (m.type === "sub_topic_quiet_probe") heldB = () => h.fm.subTopicQuietWaiters.get(m.id)?.({ empty: true, settledAt: 0, inputsThrough: 2 });
      return true;
    } };
    const C = { connected: true, send: (m: any) => {
      if (m.type === "sub_topic_quiet_probe") queueMicrotask(() => h.fm.subTopicQuietWaiters.get(m.id)?.({ empty: true, settledAt: 0, inputsThrough: cThrough }));
      return true;
    } };
    h.fm.instanceIpcClients.set("dev-sub1", B);
    let stamped: number | null = null;
    const host = (h.fm as any).subTopicHost();
    const done = host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 1500, onInput: (ms: number) => { stamped = ms; } });
    await vi.waitFor(() => expect(heldB).not.toBeNull());
    // Behind the probe: input 3 goes onto B, then B is replaced by C (another reconnect after a delivery).
    (h.fm as any).inputsStamped.set(proc, 3);
    h.fm.instanceIpcClients.set("dev-sub1", C); (h.fm as any).ipcClientGen.set("dev-sub1", ((h.fm as any).ipcClientGen.get("dev-sub1") ?? 0) + 1);
    heldB!();                                                                   // B's proof through 2 lands now
    // Not applied (another client, another install, and input 3 is past it); C can't show 3 arrived: no conclusion.
    expect(await done).toBe(false);
    expect(stamped).toBeNull();
    expect(h.fm.ipcStreamUncertain.has("dev-sub1")).toBe(true);
    // Input 3 arrives (C's answer covers it): proven on C, and the conclusion goes.
    cThrough = 3;
    expect(await host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 1500, onInput: (ms: number) => { stamped = ms; } })).toBe(true);
    expect(h.fm.ipcStreamUncertain.has("dev-sub1")).toBe(false);
  });

  it("M-4418 (Prism on #5166): a direct numbered write (a steer through the client, not deliverToInstance) marks its process as written to", () => {
    const h = fleet();
    const proc = {};
    h.fm.daemons.set("w", proc);
    const b: any = { connected: true, send: () => true };
    (h.fm as any).stampInputs("w", b);
    expect(h.fm.wroteToDaemon.has("w")).toBe(false);
    b.send({ type: "query_instance_state" });                                   // not input: no mark
    expect(h.fm.wroteToDaemon.has("w")).toBe(false);
    b.send({ type: "steer", content: "first, direct" });
    // The reconnect rule (a client replaced after a write to this same process) now sees it, so the next close asks
    // the drain proof for this number.
    expect(h.fm.wroteToDaemon.get("w")).toBe(proc);
    expect((h.fm as any).inputsStampedNow("w")).toBe(1);
  });

  it("M-4418 (Prism on #5166): the quiet proof binds the input numbers — an input after the probe asks again; one after the proof, before the hand-off, fails the send; the conclusion's own write does not", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, state: "closing" } };
    let opts: any, payload: any;
    let afterProof: (() => void) | null = null;
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, p: unknown, o: any) => { opts = o; payload = p; const ok = await o.beforeInput(); if (ok) afterProof?.(); return ok; }) as any);
    const proc = { getInstanceState: () => "idle" };
    h.fm.daemons.set("dev-sub1", proc);
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() + 60_000 });
    (h.fm as any).inputsStamped.set(proc, 1);
    let probes = 0, sneak = true;
    h.fm.instanceIpcClients.set("dev-sub1", { connected: true, send: (m: any) => {
      if (m.type === "sub_topic_quiet_probe") {
        probes++;
        if (sneak) { sneak = false; (h.fm as any).inputsStamped.set(proc, 2); (h.fm as any).lastStampedInput.set("dev-sub1", { n: 2, op: null }); }   // after the probe went
        const through = (h.fm as any).inputsStampedNow("dev-sub1");
        queueMicrotask(() => h.fm.subTopicQuietWaiters.get(m.id)?.({ empty: true, settledAt: 0, inputsThrough: through }));
      }
      return true;
    } });
    let stamped: number | null = null;
    const host = (h.fm as any).subTopicHost();
    expect(await host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 5000, onInput: (ms: number) => { stamped = ms; } })).toBe(true);
    expect(probes).toBeGreaterThanOrEqual(2);                                   // the first proof did not stand: asked again
    expect(typeof stamped).toBe("number");
    // Proven at mark 2. The conclusion's own write (mark 3, written by this hand-off: its operation token) keeps the fence
    // for the bookkeeping after the send; nothing else does.
    expect(opts.stillCurrent()).toBe(true);
    expect(typeof payload.meta.sub_topic_op).toBe("string");
    (h.fm as any).inputsStamped.set(proc, 3); (h.fm as any).lastStampedInput.set("dev-sub1", { n: 3, op: payload.meta.sub_topic_op });
    expect(opts.stillCurrent()).toBe(true);
    (h.fm as any).inputsStamped.set(proc, 2); (h.fm as any).lastStampedInput.set("dev-sub1", { n: 2, op: null });
    // Again: an input lands between the proof and the hand-off.
    afterProof = () => { (h.fm as any).inputsStamped.set(proc, 3); (h.fm as any).lastStampedInput.set("dev-sub1", { n: 3, op: null }); };
    expect(await host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 5000, onInput: () => {} })).toBe(true);
    expect(opts.stillCurrent()).toBe(false);                                     // the send's own check refuses the hand-off
  });

  it("M-4418 (Prism on #5166): a raw paste with the conclusion's very words, before the hand-off, is another input — the hand-off refuses; the conclusion's own write (its token) is excused", async () => {
    const h = fleet();
    h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: "/tmp/x", parent: "dev", sub_topic: { ...record, state: "closing" } };
    const proc = { getInstanceState: () => "idle" };
    h.fm.daemons.set("dev-sub1", proc);
    h.fm.instanceStateCache.set("dev-sub1", { state: "idle", observedAt: Date.now() + 60_000 });
    const wire: any[] = [];
    const client: any = { connected: true, send: (m: any) => {
      wire.push(m);
      if (m.type === "sub_topic_quiet_probe") { const through = (h.fm as any).inputsStampedNow("dev-sub1"); queueMicrotask(() => h.fm.subTopicQuietWaiters.get(m.id)?.({ empty: true, settledAt: 0, inputsThrough: through })); }
      return true;
    } };
    (h.fm as any).stampInputs("dev-sub1", client);                             // the real numbering on this client
    h.fm.instanceIpcClients.set("dev-sub1", client);
    client.send({ type: "fleet_inbound", content: "earlier", meta: {} });      // input 1
    let fence: any, payload: any;
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, p: any, o: any) => {
      payload = p; fence = o;
      if (!(await o.beforeInput())) return false;
      client.send({ type: "raw_paste", content: "conclude" });                  // byte-identical words, before the hand-off
      if (!o.stillCurrent()) return false;                                     // the hand-off's own check, right before its write
      client.send(p);
      return true;
    }) as any);
    const host = (h.fm as any).subTopicHost();
    expect(await host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 3000, onInput: () => {} })).toBe(false);
    expect(wire.filter((m) => m.type === "fleet_inbound" && m.content === "conclude")).toHaveLength(0);   // the conclusion never went
    // The conclusion's own write after a clean proof: excused by its token, for the bookkeeping after the send.
    vi.spyOn(h.fm, "deliverToInstance").mockImplementation((async (_n: string, p: any, o: any) => {
      payload = p; fence = o;
      if (!(await o.beforeInput()) || !o.stillCurrent()) return false;
      client.send(p);
      return o.stillCurrent();
    }) as any);
    expect(await host.tell("dev-sub1", "conclude", { system: true, quietWaitMs: 3000, onInput: () => {} })).toBe(true);
    expect(wire.filter((m) => m.type === "fleet_inbound" && m.content === "conclude")).toHaveLength(1);
    expect(fence.stillCurrent()).toBe(true);
    expect(typeof payload.meta.sub_topic_op).toBe("string");
  });
});

describe("sub-topic removal and guest scope", () => {
  it("refuses tool discard even with a creator grant or a self-delete", async () => {
    const { fm } = fleet();
    fm.fleetConfig.instances.kid = { working_directory: "/fixture", parent: "dev", sub_topic: { ...record, folder: "worktree" } };
    const remove = vi.spyOn(fm, "removeInstanceAndTopic").mockResolvedValue({ deleted: true });
    for (const grant of [() => true, undefined]) {
      const reply = vi.fn();
      await fm.lifecycle.handleDelete({ name: "kid", discard_changes: true }, reply, grant);
      expect(reply).toHaveBeenCalledWith(null, expect.stringMatching(/person/i));
    }
    fm.fleetConfig.instances.kid.sub_topic = record;
    await fm.lifecycle.handleDelete({ name: "kid" }, vi.fn());
    expect(remove).not.toHaveBeenCalled();
  });

  it("excludes children from legacy and explicit guest grants and hides worktree paths", async () => {
    const { guestChatRefusal, guestMessage } = await import("../src/web-guest-access.js");
    const { fm } = fleet();
    fm.fleetConfig.instances.kid = { working_directory: "/fixture", parent: "dev", sub_topic: record };
    fm.fleetConfig.web = { guests: { enabled: true } };
    const owner = { adapterId: "a", userId: "1" };
    fm.worlds.set("a", { accessManager: { isAllowed: () => true, getMode: () => "locked" } });
    fm.getInstanceAdapterId = () => "a";
    const guest = { owner, scope: () => fm.guestScope(owner), chat: () => true } as any;
    for (const grants of [undefined, { "a:1": { instances: ["dev", "kid"] } }]) {
      fm.fleetConfig.web.guests.grants = grants;
      expect([...guest.scope()]).toEqual(["dev"]);
      expect(guestChatRefusal(guest, "kid")?.status).toBe(404);
    }
    expect(guestMessage({ instance: "dev", subTopic: { kind: "closed", title: "A", path: "/private" } } as any, guest)).not.toHaveProperty("subTopic.path");
  });

  it("removes only a dedicated folder on committed deletion", async () => {
    const { authorizeExplicitInstanceRemoval } = await import("../src/instance-removal.js");
    const { existsSync, symlinkSync } = await import("node:fs");
    const { fm, dataDir, parentDir } = fleet();
    vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
    vi.spyOn(fm.lifecycle, "agentProcessGroup").mockResolvedValue(null);
    const root = join(dataDir, "sub-topics");
    mkdirSync(root);
    for (const name of ["owned", "linked", "other"]) {
      const folder = join(root, name);
      if (name === "linked") symlinkSync(parentDir, folder, "dir");
      else mkdirSync(folder);
      fm.fleetConfig.instances[name] = { working_directory: name === "other" ? parentDir : folder, parent: "dev", sub_topic: record };
      await fm.lifecycle.remove(name, authorizeExplicitInstanceRemoval("sub-topic-retention"));
      expect(existsSync(folder)).toBe(name !== "owned");
      expect(existsSync(parentDir)).toBe(true);
    }
  });
});

it.each(["outside", "link", "sibling", "inside"])("M-4458 checks the %s Git destination against project_roots", async kind => {
  const { fm, dataDir, parentDir } = fleet();
  const repo = join(parentDir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base", "--allow-empty"]);
  symlinkSync(dataDir, join(parentDir, "link"), "dir");
  fm.fleetConfig.project_roots = [kind === "sibling" ? repo : parentDir];
  const destination = kind === "outside" ? join(dataDir, "outside") : kind === "link" ? "../link/new" :
    kind === "inside" ? "../nested/new" : undefined;
  let error: string | undefined;
  await fm.lifecycle.handleCreate({ topic_name: "branch-test", directory: repo, branch: "topic", worktree_path: destination },
    (_r: unknown, e?: string) => { error = e; });
  if (kind === "inside") {
    expect(error).toBeUndefined();
    expect(existsSync(join(parentDir, "nested/new/.git"))).toBe(true);
  } else {
    expect(error).toContain("not under project_roots");
    expect(execFileSync("git", ["-C", repo, "branch", "--list", "topic"], { encoding: "utf8" })).toBe("");
  }
});

describe("#5733 the idle reminder", () => {
  it("the reminder's own history row is not activity: real activity before it counts, and day 7 archives without input (Prism on #5735)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const h = fleet();
      const DAY = 24 * 3_600_000, T0 = Date.parse(record.started_at);
      h.fm.fleetConfig.instances["dev-sub1"] = { working_directory: h.parentDir, parent: "dev", sub_topic: { ...record } };
      vi.spyOn(h.fm, "lastActivityMs").mockReturnValue(0);
      const ctl = h.fm.subTopics();
      Object.assign(ctl.host, { pause: vi.fn(async () => {}), paused: () => true, event: vi.fn() });
      // Real activity on day 1, then the reminder on day 7 of that stretch (its row is recorded for real).
      const active = T0 + DAY;
      h.fm.emitSseEvent("message", { instance: "dev-sub1", role: "agent", sender: "dev-sub1", text: "done for now", ts: new Date(active).toISOString() });
      vi.setSystemTime(active + 6 * DAY);
      await ctl.sweep();
      const rows = h.fm.webChatHistory.list("dev-sub1");
      expect(rows.at(-1)).toMatchObject({ role: "status", subTopic: { kind: "idle_reminder", title: "Fix", child: "dev-sub1", stretch: new Date(active).toISOString() } });
      expect(h.fm.lastSubTopicActivity("dev-sub1")).toBe(active);
      vi.setSystemTime(active + 7 * DAY - 1);
      await ctl.sweep();
      expect(h.fm.fleetConfig.instances["dev-sub1"].sub_topic.state).toBe("open");
      expect(h.fm.webChatHistory.list("dev-sub1").filter((m: any) => m.subTopic?.kind === "idle_reminder")).toHaveLength(1);
      // After a restart the history comes back as it was saved (the stored form, through JSON, restored as at start):
      // the reminder row still isn't activity.
      const saved = JSON.parse(JSON.stringify(h.fm.webChatHistory.list("dev-sub1").map((m: unknown) => h.fm.webChatHistory.stored(m))));
      const again = new FleetManager(h.dataDir) as any;
      again.loadConfig(join(h.dataDir, "fleet.yaml"));
      again.fleetConfig.instances["dev-sub1"] = structuredClone(h.fm.fleetConfig.instances["dev-sub1"]);
      expect(again.webChatHistory.restore("dev-sub1", saved)).toBe(2);
      vi.spyOn(again, "lastActivityMs").mockReturnValue(0);
      vi.spyOn(again, "saveFleetConfig").mockImplementation(() => {});
      expect(again.webChatHistory.list("dev-sub1").at(-1)?.subTopic?.kind).toBe("idle_reminder");
      expect(again.lastSubTopicActivity("dev-sub1")).toBe(active);
      const ctl2 = again.subTopics();
      Object.assign(ctl2.host, { pause: vi.fn(async () => {}), paused: () => true, event: vi.fn() });
      vi.setSystemTime(active + 7 * DAY);
      await ctl2.sweep();
      expect(again.fleetConfig.instances["dev-sub1"].sub_topic).toMatchObject({ state: "archived", archived_by: "idle" });
      expect(again.webChatHistory.list("dev-sub1").filter((m: any) => m.subTopic?.kind === "idle_reminder")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("posts in the child's own web chat as an idle_reminder card; with no live Discord thread, nothing is sent there", () => {
    const { fm } = fleet();
    const emit = vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
    fm.subTopics().host.idleReminder!("dev-sub1", "Watch it", new Date(0).toISOString());
    expect(emit).toHaveBeenCalledWith("message", expect.objectContaining({
      instance: "dev-sub1", role: "status", sender: "AgEnD", text: "Sub-topic idle for 6 days: Watch it",
      subTopic: { kind: "idle_reminder", title: "Watch it", child: "dev-sub1", stretch: new Date(0).toISOString() },
    }));
  });
});

describe("Discord sub-topic proposal buttons", () => {
  const guild = "101", room = "202", message = "303";
  async function proposal(late = false) {
    const { fm } = fleet();
    const config = { type: "discord", id: "primary", group_id: guild, access: { allowed_users: ["1"] } };
    fm.fleetConfig.channels = [config];
    fm.fleetConfig.channel = config;
    const dev = fm.fleetConfig.instances.dev;
    dev.channel_id = "primary";
    dev.topic_id = room;
    const sent = { chatId: guild, threadId: room, messageId: message };
    let release!: () => void;
    const wait = new Promise<void>(r => { release = r; });
    const adapter = { id: "primary", type: "discord", sendText: vi.fn(async (_chat: string, _text: string, _opts: any) => {
      if (late) await wait;
      return sent;
    }), editMessageRemoveButtons: vi.fn(async () => {}) };
    fm.worlds.set("primary", { groupId: guild, adapter, channelConfig: config });
    fm.adapters.set("primary", adapter);
    vi.spyOn(fm, "markStatusDirty").mockImplementation(() => {});
    vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
    const ctl = fm.subTopics();
    const create = vi.fn(async (_args: unknown, sub: any) => {
      const error = sub.admit();
      return error ? { error } : { name: sub.name };
    });
    Object.assign(ctl.host, { create, tell: vi.fn(async () => true), event: vi.fn() });
    const { id } = ctl.propose("dev", { title: "Check", summary: "private summary", brief: "private brief" });
    await Promise.resolve();
    const click = async (action = "start", user = "1", more = {}, source = adapter) => {
      const ack = vi.fn();
      const humanOrigin = nativeHumanOrigin("discord", "primary", user, "Operator", false, null,
        { anchor: message, event: "event" }, { kind: "guild", id: guild, roomId: room });
      await fm.receiveAdapterCallback({ ...sent, callbackData: "subtopic:" + id + ":" + action, userId: user,
        humanOrigin, clickedButtonPresent: true, ack, ...more }, "primary", source, () => true);
      return ack.mock.calls[0]?.[0];
    };
    return { fm, dev, adapter, ctl, id, click, config, create, release };
  }

  it("uses the web controller once, with the summary, and retires both views", async () => {
    const h = await proposal();
    const [where, text, opts] = h.adapter.sendText.mock.calls[0]!;
    expect(where).toBe(guild);
    expect(text).not.toContain("private");
    expect(opts).toMatchObject({ threadId: room, allowedMentions: { parse: [] },
      replyButtons: ["start", "decline"].map(a => ({ id: "subtopic:" + h.id + ":" + a })) });
    const rev = h.fm.subTopicProposalsRev;
    const starting = h.click();
    expect(await h.ctl.answer(h.id, "dev", "decline", "Web")).toHaveProperty("error");
    await starting;
    expect(h.ctl.proposal(h.id)).toMatchObject({ state: "started", by: "Operator" });
    expect(h.ctl.host.tell.mock.calls[0][1]).toContain("private summary");
    expect(h.fm.subTopicProposalsRev).toBeGreaterThan(rev);
    expect(h.adapter.editMessageRemoveButtons).toHaveBeenCalledWith(guild, message, expect.stringContaining("Check"), room);
    expect(await h.click()).toBeTruthy();
    expect(h.create).toHaveBeenCalledOnce();
  });

  it("a web answer while the Discord post is in flight settles the late message", async () => {
    const h = await proposal(true);
    await h.ctl.answer(h.id, "dev", "decline", "Web");
    h.release();
    await vi.waitFor(() => expect(h.adapter.editMessageRemoveButtons).toHaveBeenCalledOnce());
    expect(await h.click()).toBeTruthy();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("privately refuses non-admin, missing origin, copied and stale clicks without consuming the proposal", async () => {
    const h = await proposal();
    expect(await h.click("decline", "2")).toBeTruthy();
    for (const bad of [{ humanOrigin: undefined }, { clickedButtonPresent: false }, { messageId: "other" },
      { threadId: "other" }, { chatId: "other" }, { userId: "2" }]) expect(await h.click("start", "1", bad)).toBeTruthy();
    expect(await h.click("start", "1", {}, { ...h.adapter })).toBeTruthy();
    h.dev.topic_id = "another";
    expect(await h.click()).toBeTruthy();
    h.dev.topic_id = room;
    expect(h.ctl.proposal(h.id).state).toBe("pending");
    expect(h.adapter.sendText).toHaveBeenCalledOnce();
    expect(h.adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
    await h.click("decline");
    expect(h.ctl.proposal(h.id).state).toBe("declined");
    expect(h.adapter.editMessageRemoveButtons).toHaveBeenCalledOnce();
    expect(await h.ctl.answer(h.id, "dev", "start", "Web")).toHaveProperty("error");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("checks the native guild even when the adapter normalized chatId, and rejects a replacement parent", async () => {
    const h = await proposal();
    const humanOrigin = nativeHumanOrigin("discord", "primary", "1", "Operator", false, null,
      { anchor: message, event: "event" }, { kind: "guild", id: "other", roomId: room });
    expect(await h.click("start", "1", { humanOrigin })).toBeTruthy();
    expect(h.ctl.proposal(h.id).state).toBe("pending");
    h.dev.agent_nonce = "replacement";
    expect(await h.click()).toBeTruthy();
    expect(h.create).not.toHaveBeenCalled();
    expect(h.adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
  });

  it("persists the bound message and the first answer across controller restarts", async () => {
    const h = await proposal();
    h.fm.subTopicsCtl = null;
    await h.click("decline");
    expect(h.adapter.editMessageRemoveButtons).toHaveBeenCalledOnce();
    h.fm.subTopicsCtl = null;
    expect(h.fm.subTopics().proposal(h.id).state).toBe("declined");
    expect(await h.click()).toBeTruthy();
  });

  it("rechecks admin at commit, and leaves a refused start pending", async () => {
    const h = await proposal();
    const original = h.create.getMockImplementation()!;
    h.create.mockImplementationOnce((args, sub) => { h.config.access.allowed_users = []; return original(args, sub); });
    expect(await h.click()).toBeTruthy();
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.ctl.proposal(h.id).state).toBe("pending");
    expect(h.adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
  });

  it("enforces the existing open-child cap", async () => {
    const h = await proposal();
    for (let n = 1; n <= 6; n++) h.fm.fleetConfig.instances["dev-sub" + n] = { parent: "dev", sub_topic: { ...record } };
    expect(await h.click()).toBeTruthy();
    expect(h.create).not.toHaveBeenCalled();
    expect(h.ctl.proposal(h.id).state).toBe("pending");
  });
});

it("creates a room child through handleCreate, retains requester identity both ways and shares both caps", async () => {
  const { fm, dataDir, topic } = fleet();
  const channel = { type: "discord", id: "primary", group_id: "1", access: { allowed_users: ["admin"] } };
  fm.fleetConfig.channels = [channel];
  fm.fleetConfig.channel = channel;
  const room = { instanceName: "room", channelId: "2", adapterId: "primary", createdAt: "first", restrictedMode: true };
  fm.classicChannels = {
    getAll: () => [room], getBackendByInstance: () => "codex", getModel: () => "room-model", isAdmin: () => false,
    getInstanceByChannel: () => "room", getChannelIdByInstance: (n: string) => n === "room" ? "2" : undefined,
    getAdapterIdByInstance: () => "primary", getDefaults: () => ({}),
  };
  mkdirSync(join(dataDir, "workspaces", "room"), { recursive: true });
  const ctl = fm.subTopics();
  Object.assign(ctl.host, { verifyRoom: async () => true, history: () => [], tell: async () => true,
    paused: () => true, wake: async () => {}, chatLine: vi.fn(), event: vi.fn() });
  const service = fm.contactService();
  const person = (userId: string) => ({ platform: "discord", adapterId: "primary", userId, label: userId });
  service.host.store.inheritOrigin("room", { kind: "human", people: [person("visitor")], receiptIds: [], chain: ["room"] });
  const start = () => ctl.start({ parent: "room", startedBy: "admin", title: "Plan", discord: false });
  expect(await start()).toEqual({ child: "room-sub1" });
  const all = fm.fleetConfig.instances, child = all["room-sub1"];
  expect(all.room).toBeUndefined();
  expect(child).toMatchObject({ parent: "room", channel_id: "primary", backend: "codex", model: "room-model",
    sub_topic: { room: fm.classicSubTopicParent("room").agent_nonce, discord: false } });
  expect(topic).not.toHaveBeenCalled();
  expect(service.origin("room-sub1").people).toEqual([person("visitor")]);
  expect(service.needsApplication("room-sub1")).toBe(true);
  room.restrictedMode = false;
  expect(service.needsApplication("room-sub1")).toBe(false);
  room.restrictedMode = true;
  service.host.store.inheritOrigin("room-sub1", { kind: "human", people: [person("reader")], receiptIds: [], chain: ["room-sub1"] });
  child.sub_topic.state = "closing";
  await ctl.finishClose("room-sub1", "Done");
  expect(service.origin("room").people).toContainEqual(person("reader"));
  expect(child.sub_topic.state).toBe("archived");
  expect(await ctl.reopen("room-sub1")).toEqual({ ok: true });
  for (let i = 2; i <= 6; i++) all["room-sub" + i] = structuredClone(child);
  expect(await start()).toMatchObject({ code: "sub_topic_cap_agent", limit: 6 });
  delete all["room-sub3"];
  for (let i = 0; i < 25; i++) all["dev-sub" + i] = { parent: "dev", sub_topic: { ...record } };
  expect(await start()).toMatchObject({ code: "sub_topic_cap_fleet", limit: 30 });
  child.sub_topic.state = "archived";
  room.createdAt = "replacement";
  expect(await ctl.reopen("room-sub1")).toHaveProperty("error");
});

describe("conversion uses an independent private instance", () => {
  it("compares canonical folder boundaries and permits managed workspaces below the home", () => {
    const { dataDir } = fleet();
    const home = join(dataDir, "state"), workspace = join(home, "workspaces", "reader");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(join(dataDir, "sta"));
    expect(readOnlyWorkspaceExcludesHome(workspace, home)).toBe(true);
    expect(readOnlyWorkspaceExcludesHome(join(dataDir, "sta"), home)).toBe(true);
    expect(readOnlyWorkspaceExcludesHome(home, home)).toBe(false);
    expect(readOnlyWorkspaceExcludesHome(dataDir, home)).toBe(false);
    expect(readOnlyWorkspaceExcludesHome(workspace, join(dataDir, "missing"))).toBe(false);
    if (process.platform !== "win32") {
      const alias = join(dataDir, "alias");
      symlinkSync(home, alias);
      expect(readOnlyWorkspaceExcludesHome(alias, home)).toBe(false);
      expect(readOnlyWorkspaceExcludesHome(home, alias)).toBe(false);
    }
  });

  it.skipIf(process.platform !== "linux" || process.arch !== "x64")(
    "holds unsafe folders at Fleet start and daemon respawn before any CLI preparation", async () => {
      const { fm, dataDir, parentDir } = fleet();
      const ancestor = join(dataDir, ".."), homeLink = join(dataDir, "home-link"), parentLink = join(dataDir, "parent-link");
      symlinkSync(dataDir, homeLink);
      symlinkSync(ancestor, parentLink);
      const unsafe = [dataDir, ancestor, homeLink, parentLink];
      const config = { ...fm.fleetConfig.instances.dev, backend: "claude-code", workspace_read_only: true,
        working_directory: parentDir, agent_mode: "mcp", only_agend_connectors: true, skipPermissions: false,
        mcp_servers: [], mcp_servers_in_hub_answers: false };
      fm.fleetConfig.instances.dev = config;
      fm.lifecycle.start.mockRestore();
      vi.stubEnv("IS_SANDBOX", "1");
      vi.spyOn(availability, "resolveBackendBinary").mockResolvedValue(process.execPath);
      const start = vi.spyOn(Daemon.prototype, "start").mockResolvedValue(undefined);
      const held = () => fm.needsYouItems().some((item: any) => item.instance === "dev" && item.reason === "read_only_unavailable");
      for (const working_directory of unsafe) {
        fm.lifecycle.readOnlyHolds.clear();
        await expect(fm.lifecycle.start("dev", { ...config, working_directory }, true)).rejects.toThrow("read_only_unavailable");
        expect(held(), working_directory).toBe(true);
        expect(start).not.toHaveBeenCalled();
      }
      // Start a normal reader with only the final daemon start stubbed, retaining Fleet's hold listener.
      fm.lifecycle.readOnlyHolds.clear();
      await fm.lifecycle.start("dev", config, true);
      expect(start).toHaveBeenCalledOnce();
      expect(held()).toBe(false);
      const daemon = fm.daemons.get("dev") as any;
      daemon.spawnGate = undefined;
      daemon.assertSessionOomAdmission = vi.fn();
      daemon.buildBackendConfig = vi.fn(() => { throw Error("unexpected CLI preparation"); });
      for (const working_directory of unsafe) {
        daemon.emit("read_only_hold", false);
        expect(held()).toBe(false);
        daemon.config = { ...config, working_directory };
        await expect(daemon.trySpawn(true)).rejects.toThrow("read_only_unavailable");
        expect(held(), working_directory).toBe(true);
        expect(daemon.buildBackendConfig).not.toHaveBeenCalled();
      }
    });

  it("persists the read-only choice, caps Hub and owner tools, and surfaces an incompatible restart", async () => {
    const { fm, dataDir } = fleet();
    fm.saveFleetConfig.mockRestore();
    const host = fm.subTopicHost().conversion;
    const parent = { ...fm.fleetConfig.instances.dev, backend: "claude-code", mcp_servers: ["owner"] };
    const child = { ...parent, parent: "dev", sub_topic: record };
    const preview = (backend: string) => ({ child: "topic", expires: Date.now() + 10000,
      source: conversionSource("topic", { ...child, backend }, parent, host) });
    const body = { title: "Review", summary: "Reviewed.", instructions: "", connectors: [], profile: "minimal", readOnly: true };
    for (const backend of ["codex", "grok", "opencode", "opencode2", "muse", "antigravity", "kiro-cli"])
      expect(conversionPlan(preview(backend), body)).toBeNull();
    if (process.platform !== "linux" || process.arch !== "x64") return;
    const source = preview("claude-code");
    expect(conversionPlan(source, { ...body, connectors: ["owner"] })).toBeNull();
    expect(conversionPlan(source, { ...body, readOnly: "yes" })).toBeNull();
    const plan = conversionPlan(source, body)!;
    expect(await host.launch({ ...plan, current: () => true })).toBe(true);
    const saved = loadFleetConfig(join(dataDir, "fleet.yaml")).instances[plan.name]!;
    expect(saved).toMatchObject({ workspace_read_only: true, only_agend_connectors: true,
      skipPermissions: false, agent_mode: "mcp", mcp_servers: [], mcp_servers_in_hub_answers: false });
    expect(fm.checkToolPermission("ipc-outbound", plan.name, "report_result").allowed).toBe(true);
    expect(fm.checkToolPermission("ipc-outbound", plan.name, "delegate_task").allowed).toBe(false);
    fm.lifecycle.start.mockRestore();
    await expect(fm.lifecycle.start(plan.name, { ...saved, backend: "codex" }, true)).rejects.toThrow("read_only_unavailable");
    expect(fm.needsYouItems()).toContainEqual(expect.objectContaining({ instance: plan.name, reason: "read_only_unavailable" }));
  });

  it.each(["claude-code", "codex"])("starts with the same restricted settings as reload under %s defaults", async backend => {
    const { fm, dataDir } = fleet(CHANNEL + `defaults:
  backend: ${backend}
  model: sonnet
  backend_options:
    claude-code: { credential_profile: team }
  skipPermissions: true
  systemPrompt: private
  tool_set: full
  mcp_servers: [secret]
  mcp_servers_in_hub_answers: true
  auto_pause_after: 45
`);
    fm.saveFleetConfig.mockRestore();
    const host = fm.subTopicHost().conversion;
    const parent = { ...fm.fleetConfig.instances.dev, backend: "claude-code",
      backend_options: { "claude-code": { credential_profile: "personal" } } };
    const child = { ...parent, parent: "dev", sub_topic: record, model: "" };
    const source = conversionSource("topic", child, parent, host);
    expect(source.account).toBe("team");
    const plan = conversionPlan({ child: "topic", source, expires: Date.now() + 10000 },
      { title: "Review", summary: "Reviewed.", instructions: "", connectors: [], profile: "minimal" })!;
    expect(plan.settings).not.toHaveProperty("backend_options");
    expect(await host.launch({ ...plan, current: () => true })).toBe(true);
    const launched = fm.lifecycle.start.mock.calls[0][1];
    const reloaded = loadFleetConfig(join(dataDir, "fleet.yaml")).instances[plan.name];
    for (const config of [launched, reloaded]) {
      expect(config).toMatchObject({ backend: "claude-code", backend_options: { "claude-code": { credential_profile: "team" } },
        auto_pause_after: 45, systemPrompt: "", skipPermissions: false, general_topic: false,
        tool_set: "minimal", only_agend_connectors: true, mcp_servers: [], mcp_servers_in_hub_answers: false });
      expect(config.model).toBe(backend === "claude-code" ? "sonnet" : undefined);
    }
  });

  it.each([false, true])("never publishes under connector sharing default %s", async enabled => {
    const { createHubMemberExposureApi } = await import("../src/hub/member/exposure-api.js");
    const { fm, topic } = fleet();
    fm.fleetConfig.defaults = { ...fm.fleetConfig.defaults, mcp_servers_in_hub_answers: enabled,
      skipPermissions: true, tool_set: "full", mcp_servers: ["secret"], systemPrompt: "private" };
    const host = fm.subTopicHost();
    const publish = vi.fn();
    const hub = createHubMemberExposureApi({
      agents: () => fm.hubMemberAgents(), store: { list: () => [], publish } as any, afterCommit: vi.fn(),
    });
    fm.hubMemberExposureApi = hub;
    const name = "independent-agent";
    expect(await host.conversion.launch({ name, nonce: "test-nonce", current: () => true,
      settings: { agent_nonce: "test-nonce", backend: "claude-code", tool_set: "minimal", general_topic: false,
        mcp_servers: [], skipPermissions: false, systemPrompt: "", mcp_servers_in_hub_answers: false } })).toBe(true);
    expect(topic).not.toHaveBeenCalled();
    expect(fm.fleetConfig.instances[name]).toMatchObject({ general_topic: false, mcp_servers_in_hub_answers: false, tool_set: "minimal",
      mcp_servers: [], skipPermissions: false, systemPrompt: "" });
    expect(hub.list().find(row => row.agent === name)).toMatchObject({ state: "withdrawn", exposureId: null });
    expect(publish).not.toHaveBeenCalled();
    expect(existsSync(join(fm.getInstanceDir(name), "conversion-fresh"))).toBe(true);
  });

  it("keeps an interrupted launch out of startup and sharing without blocking a replacement", () => {
    const { fm } = fleet();
    const instances = fm.fleetConfig.instances;
    const conversion = { name: "target", nonce: "a".repeat(32), wake: true, request: "example" };
    instances.child = { working_directory: "/child", parent: "dev", sub_topic: { ...record, state: "closing", conversion } };
    instances.target = { working_directory: "/new", agent_nonce: conversion.nonce };
    const offered = () => fm.hubMemberAgents().map((row: { name: string }) => row.name);
    const boot = () => fm.configuredStartupInstanceNames(fm.fleetConfig, false);
    expect(boot()).not.toContain("target");
    expect(offered()).toEqual(["dev"]);
    instances.child.sub_topic.conversion.accepted = true;
    expect(boot()).toContain("target");
    expect(offered()).toEqual(["dev", "target"]);
    instances.child.sub_topic.conversion.accepted = false;
    instances.target.agent_nonce = "b".repeat(32);
    expect(boot()).toContain("target");
    expect(offered()).toEqual(["dev", "target"]);
  });

  it("launches only in a new managed folder and rolls back on start failure", async () => {
    const { fm, dataDir } = fleet();
    const parent = structuredClone(fm.fleetConfig.instances.dev);
    const host = fm.subTopicHost();
    vi.mocked(fm.lifecycle.start).mockRejectedValueOnce(new Error("start failed"));
    vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
    const name = "converted", nonce = "test-nonce";
    const settings = { agent_nonce: nonce, skipPermissions: false, backend: "claude-code" };
    expect(await host.conversion.launch({ name, nonce, settings, current: () => true })).toBe(false);
    expect(fm.lifecycle.start).toHaveBeenCalledWith(name, expect.objectContaining({
      working_directory: join(dataDir, "workspaces", name),
    }), true);
    expect(await host.conversion.rollback(name, nonce)).toBe(true);
    expect(fm.fleetConfig.instances[name]).toBeUndefined();
    expect(fm.fleetConfig.instances.dev).toEqual(parent);
  });

  it("leaves an existing folder intact on start failure", async () => {
    const { fm, dataDir } = fleet();
    const folder = mkdtempSync(join(tmpdir(), "curated-")); dirs.push(folder);
    const { readFileSync, readdirSync } = await import("node:fs");
    writeFileSync(join(folder, "README"), "preserved");
    const host = fm.subTopicHost();
    vi.mocked(fm.lifecycle.start).mockRejectedValueOnce(new Error("start failed"));
    vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
    const name = "converted", nonce = "test-nonce";
    const folderId = host.conversion.folder(folder);
    expect(folderId).toBeTruthy();
    const settings = { agent_nonce: nonce, skipPermissions: false, backend: "claude-code",
      conversion_reference: { path: folderId.path, dev: String(folderId.dev), ino: String(folderId.ino), nonce } };
    expect(await host.conversion.launch({ name, nonce, settings, current: () => true })).toBe(false);
    expect(fm.lifecycle.start).toHaveBeenCalledWith(name, expect.objectContaining({
      working_directory: join(dataDir, "workspaces", name), conversion_reference: settings.conversion_reference,
    }), true);
    expect(await host.conversion.rollback(name, nonce)).toBe(true);
    expect(fm.fleetConfig.instances[name]).toBeUndefined();
    expect(readdirSync(folder)).toEqual(["README"]);
    expect(readFileSync(join(folder, "README"), "utf8")).toBe("preserved");
  });
});

describe("Claude session folder approval", () => {
  const pane = readFileSync(join(__dirname, "fixtures", "claude-2.1.358-add-dir-dialog.pane.txt"), "utf8");
  const dialog = additionalFolderDialog("/tmp/reference", "launch");
  const identity = dialog.remoteCard!(pane)!.identity;
  function relay() {
    const keys: string[] = [];
    const state = { pane, current: true, admin: true };
    const daemon = Object.assign(Object.create(Daemon.prototype), {
      folderRequest: { identity, current: () => state.current },
      runtimeDialogs: () => [dialog],
      logger: { info: vi.fn() },
      paneWriteLock: { run: (fn: () => unknown) => fn() },
      tmux: {
        capturePane: async () => state.pane,
        sendSpecialKey: async (key: string) => {
          keys.push(key);
          state.pane = key === "Down" ? pane.replace("❯ No", "  No").replace("   Yes", " ❯ Yes") : "";
          return true;
        },
      },
    });
    const click = (n: number) => daemon.answerRemoteCard(identity, { kind: "option", n }, () => state.admin);
    return { daemon, keys, state, click };
  }

  const operator = { platform: "host", adapterId: "host", userId: "operator", label: "Operator" };

  it.each([1, 2])("lets the verified web-only operator answer folder choice %i", async n => {
    const { fm } = fleet("");
    const { daemon, keys } = relay();
    vi.spyOn(fm.lifecycle, "folderAnswerTarget").mockReturnValue(daemon);
    try {
      await fm.postRemoteCard("dev", { ...dialog.remoteCard!(pane), approval: true });
      const [card] = fm.projectWebPrompts({ actor: operator });
      expect(card.kind).toBe("answer");
      const click = (actor: typeof operator | null) =>
        fm.clickWebPrompt("dev", card.nonce, `opt-${n}`, undefined, true, undefined, undefined, () => ({ actor }));
      for (const actor of [null, { ...operator, adapterId: "other" }, { ...operator, userId: "other" }, { ...operator, platform: "telegram" }]) {
        expect(fm.projectWebPrompts({ actor })).toEqual([]);
        expect((await click(actor)).status).toBe(409);
      }
      expect(keys).toEqual([]);
      expect((await click(operator)).status).toBe(200);
      expect(keys).toEqual(n === 1 ? ["Enter"] : ["Down", "Enter"]);
    } finally { fm.retireRemoteCard("dev", identity); }
  });

  it("refuses a web-only operator who loses verification during a folder click", async () => {
    const { fm } = fleet("");
    const { daemon, keys } = relay();
    vi.spyOn(fm.lifecycle, "folderAnswerTarget").mockReturnValue(daemon);
    try {
      await fm.postRemoteCard("dev", { ...dialog.remoteCard!(pane), approval: true });
      const [card] = fm.projectWebPrompts({ actor: operator });
      const read = vi.fn(() => ({ actor: null as typeof operator | null })).mockReturnValueOnce({ actor: operator });
      const result = await fm.clickWebPrompt("dev", card.nonce, "opt-2", undefined, true, undefined, undefined, read);
      expect(result.status).toBe(409);
      expect(keys).toEqual([]);
    } finally { fm.retireRemoteCard("dev", identity); }
  });

  it("keeps the folder private and refuses a dashboard click after admin revocation", async () => {
    const { fm } = fleet();
    const actor = { platform: "telegram", adapterId: "owner", userId: "1" };
    fm.worlds.set("owner", { adapter: { type: "telegram" } });
    const admin = vi.spyOn(fm, "isFleetAdmin").mockReturnValue(true);
    const send = vi.spyOn(fm, "remoteCardPlace");
    try {
      await fm.postRemoteCard("dev", { ...dialog.remoteCard!(pane), approval: true });
      expect(send).not.toHaveBeenCalled();
      expect(fm.projectWebPrompts({ actor: operator })).toEqual([]);
      expect(fm.projectWebPrompts({ actor: null })).toEqual([]);
      const [card] = fm.projectWebPrompts({ actor });
      expect(card.kind).toBe("answer");
      expect(JSON.stringify(card)).toContain("/tmp/reference");
      admin.mockReturnValue(false);
      expect(fm.projectWebPrompts({ actor })).toEqual([]);
      const click = await fm.clickWebPrompt("dev", card.nonce, card.actions[0].id, undefined, true, undefined, undefined, () => ({ actor }));
      expect(click.status).toBe(409);
    } finally { fm.retireRemoteCard("dev", identity); }
  });

  it("requires this launch’s exact folder list even when a prior session had access", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-reference-")); dirs.push(dir);
    const backend = new ClaudeCodeBackend(dir);
    const path = "/tmp/reference";
    const write = (id: string, added_dirs: string[]) => writeFileSync(join(dir, "statusline.json"),
      JSON.stringify({ _agendLaunchId: id, workspace: { added_dirs } }));
    expect(backend.referenceGranted(path)).toBeNull();
    write("previous", [path]);
    expect(backend.referenceGranted(path)).toBeNull();
    const { id } = backend.modelObservationLaunch();
    for (const dirs of [[], [path + "2"], [path, "/other"]]) {
      write(id, dirs);
      expect(backend.referenceGranted(path)).toBe(false);
    }
    write(id, [path]);
    expect(backend.referenceGranted(path)).toBe(true);
  });

  it.each([true, false])("checks the terminal answer against the active launch (granted %s)", async granted => {
    vi.useFakeTimers();
    try {
      const { daemon, keys, state } = relay();
      daemon.config = { conversion_reference: { path: "/tmp/reference" } };
      daemon.folderRequest = undefined;
      daemon.referenceCurrent = () => true;
      daemon.trackRemoteCard = vi.fn();
      daemon.killProcessTree = vi.fn();
      daemon.tmux.killWindow = vi.fn();
      daemon.firstDeliveryDelay = { recordReady: vi.fn() };
      daemon.backend = { readInputRow: () => ({ text: "" }), referenceGranted: vi.fn().mockReturnValueOnce(null).mockReturnValue(granted) };
      const starting = daemon.confirmReferenceStart();
      const result = granted ? expect(starting).resolves.toBeUndefined() : expect(starting).rejects.toThrow("referenceCancelled");
      await vi.advanceTimersByTimeAsync(500);
      state.pane = "composer";
      await vi.advanceTimersByTimeAsync(1000);
      await result;
      expect(daemon.firstDeliveryDelay.recordReady).toHaveBeenCalledTimes(granted ? 1 : 0);
      expect(daemon.tmux.killWindow).toHaveBeenCalledTimes(granted ? 0 : 1);
      expect(keys).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("holds an unanswered menu until timeout and stops only the pending launch", async () => {
    vi.useFakeTimers();
    try {
      const { daemon, keys } = relay();
      daemon.folderRequest = undefined;
      daemon.referenceCurrent = () => true;
      daemon.trackRemoteCard = vi.fn();
      daemon.killProcessTree = vi.fn();
      daemon.tmux.killWindow = vi.fn();
      const stopped = expect(daemon.confirmReferenceStart()).rejects.toThrow("referenceCancelled");
      await vi.advanceTimersByTimeAsync(121_000);
      await stopped;
      expect(daemon.tmux.killWindow).toHaveBeenCalledOnce();
      expect(daemon.folderRequest).toBeUndefined();
      expect(keys).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("keeps the settled No row selected until a verified click for this launch", async () => {
    expect(dialog).toMatchObject({ keys: [], humanOnly: true, holdOnly: true });
    expect(dialog.remoteCard!(pane)).toMatchObject({ cursor: 0, humanOnly: true, webOnly: true, noSkip: true });
    const { daemon, keys, state, click } = relay();
    const yes = { kind: "option", n: 2 };
    expect(await daemon.answerRemoteCard(identity, yes)).toEqual({ outcome: "stale" });
    expect(await daemon.answerRemoteCard("claude-reference:old", yes, () => true)).toEqual({ outcome: "stale" });
    state.admin = false;
    expect(await click(2)).toEqual({ outcome: "stale" });
    state.admin = true;
    state.current = false;
    expect(await click(2)).toEqual({ outcome: "stale" });
    state.current = true;
    for (const wrong of [pane.replace("/tmp/reference", "/tmp/reference2"), pane.replace("Learn more", "Trust forever"), ""]) {
      state.pane = wrong;
      expect(await click(2)).toEqual({ outcome: "stale" });
    }
    expect(keys).toEqual([]);
  });

  it("rechecks the administrator after moving the cursor and before Enter", async () => {
    const { daemon, keys } = relay();
    const result = await daemon.answerRemoteCard(identity, { kind: "option", n: 2 }, () => !keys.length);
    expect(result.outcome).toBe("stopped");
    expect(keys).toEqual(["Down"]);
    expect(daemon.folderRequest.answer).toBeUndefined();
  });

  it.each([1, 2])("relays the verified choice %i just once", async n => {
    const { daemon, keys, click } = relay();
    expect(await click(n)).toEqual({ outcome: "answered" });
    expect(daemon.folderRequest.answer).toBe(n);
    expect(await click(n)).toEqual({ outcome: "stale" });
    expect(keys).toEqual(n === 1 ? ["Enter"] : ["Down", "Enter"]);
  });
});
