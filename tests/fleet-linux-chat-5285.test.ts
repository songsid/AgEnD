import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { FleetLinuxChat } from "../src/fleet-linux-chat.js";
import type { LinuxPairings } from "../src/linux-runtime-pairing.js";
import type { InstanceConfig } from "../src/types.js";
import { WebChatHistory } from "../src/web-chat-history.js";

function fixture() {
  const machineId = randomUUID(), agentId = randomUUID(), requestId = randomUUID();
  const config = { runtime: "linux", machine_id: machineId, native_agent_id: agentId, backend: "codex" } as unknown as InstanceConfig;
  const selection = { agentId, backend: "codex", name: "test", workspace: { kind: "private" } } as const;
  const live = { binding: { config, machineId, selection }, generation: 1, current: true, admitted: true };
  const history = new WebChatHistory();
  const emit = vi.fn();
  const receipt = { agentId, requestId, state: "completed" };
  const start = vi.fn((_machine, _generation, _input, output) => {
    output({ text: "partial" });
    return Promise.resolve(receipt);
  });
  const linux = {
    list: () => [{ id: machineId, generation: live.generation, status: "approved", online: true }],
    dispatch: { start },
  } as unknown as LinuxPairings;
  const chat = new FleetLinuxChat({ history, emit, binding: () => live.binding, stopping: () => false }, linux);
  const messageId = `linux:${requestId}:user`;
  history.record({ instance: "paired", role: "user", sender: "test", text: "hi", ts: new Date().toISOString(), messageId });
  const payload = { type: "fleet_inbound", targetSession: "paired", requestId, content: "hi",
    meta: { source: "web", message_id: messageId } };
  const deliver = () => chat.deliver("paired", config, payload, () => live.admitted, () => live.current);
  return { live, receipt, emit, start, deliver, payload, config };
}

describe("paired Linux chat handoff", () => {
  it("refuses stale requests, revoked authority, mismatched assignment and non-web input before reserving", () => {
    const { live, payload, config, deliver, start } = fixture();
    live.admitted = false;
    expect(deliver()).toBe(false);
    live.admitted = true;
    live.current = false;
    expect(deliver()).toBe(false);
    live.current = true;
    payload.meta.source = "schedule";
    expect(deliver()).toBe(false);
    payload.meta.source = "web";
    config.machine_id = randomUUID();
    expect(deliver()).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it.each(["authority", "generation", "binding", "wrong agent", "unknown"])("drops a stale result on %s", async reason => {
    const { live, receipt, deliver, emit } = fixture();
    expect(deliver()).toBe(true);
    if (reason === "authority") live.current = false;
    if (reason === "generation") live.generation++;
    if (reason === "binding") live.binding = { ...live.binding };
    if (reason === "wrong agent") receipt.agentId = randomUUID();
    if (reason === "unknown") receipt.state = "unknown";
    await Promise.resolve();
    expect(emit).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "failed"])("reports %s without projecting partial text", async state => {
    const { receipt, deliver, emit } = fixture();
    receipt.state = state;
    expect(deliver()).toBe(true);
    await Promise.resolve();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("delivery", expect.objectContaining({ delivery: state }));
  });
});
