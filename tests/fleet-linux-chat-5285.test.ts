import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as native from "../src/windows-cli-api.js";
import { scratchChat } from "./fixtures/linux-runtime-5285/chat.js";
import { WebSendDedupe } from "../src/web-send-dedupe.js";
import { OPERATOR } from "../src/web-prefs.js";
import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { FleetLinuxChat } from "../src/fleet-linux-chat.js";
import type { LinuxPairings } from "../src/linux-runtime-pairing.js";
import type { InstanceConfig } from "../src/types.js";
import { WebChatHistory } from "../src/web-chat-history.js";

function fixture() {
  const machineId = randomUUID(), agentId = randomUUID(), requestId = randomUUID();
  const config = { runtime: "linux", machine_id: machineId, native_agent_id: agentId, backend: "codex" } as unknown as InstanceConfig;
  const selection = { agentId, backend: "codex", name: "test", workspace: { kind: "private" } } as const;
  const live = { binding: { config, machineId, selection }, generation: 1, online: true, current: true, admitted: true };
  const history = new WebChatHistory();
  const emit = vi.fn();
  const receipt = { agentId, requestId, state: "completed" };
  const start = vi.fn((_machine, _generation, _input, output) => {
    output({ text: "partial" });
    return Promise.resolve(receipt);
  });
  const linux = {
    list: () => [{ id: machineId, generation: live.generation, status: "approved", online: live.online }],
    dispatch: { start },
  } as unknown as LinuxPairings;
  const chat = new FleetLinuxChat({ history, emit, binding: () => live.binding, stopping: () => false }, linux);
  const messageId = `linux:${requestId}:user`;
  history.record({ instance: "paired", role: "user", sender: "test", text: "hi", ts: new Date().toISOString(), messageId });
  const payload = { type: "fleet_inbound", targetSession: "paired", requestId, content: "hi",
    meta: { source: "web", message_id: messageId } };
  const deliver = () => chat.deliver("paired", config, payload, () => live.admitted, () => live.current);
  return { live, receipt, emit, start, deliver, payload, config, history };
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

  it.each(["guest", "cross-instance", "sender", "command", "offline", "sandbox"])("refuses %s before reserving", reason => {
    const { live, payload, config, deliver, start } = fixture();
    if (reason === "guest") Object.assign(payload.meta, { web_guest: true });
    if (reason === "cross-instance") Object.assign(payload.meta, { is_cross_instance: true });
    if (reason === "sender") Object.assign(payload.meta, { from_instance: "other" });
    if (reason === "command") payload.content = "  /raw input";
    if (reason === "offline") live.online = false;
    if (reason === "sandbox") config.native_sandbox = "workspace-write";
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

  it("does not publish a second reply when history already contains the completed turn", async () => {
    const { history, receipt, emit, deliver } = fixture();
    history.record({ instance: "paired", role: "agent", sender: "paired", text: "previous", ts: new Date().toISOString(),
      messageId: `linux:${receipt.requestId}:reply` });
    expect(deliver()).toBe(true);
    await Promise.resolve();
    expect(emit).toHaveBeenCalledWith("delivery", expect.objectContaining({ delivery: "delivered" }));
    expect(emit).not.toHaveBeenCalledWith("message", expect.anything());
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

describe("paired Linux Fleet delivery and dashboard", () => {
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), "linux-chat-"));
    const machineId = randomUUID();
    let complete!: () => void;
    const start = vi.fn((_machine, _generation, input, output) => new Promise(resolve => {
      complete = () => {
        output({ text: "late" });
        resolve({ agentId: input.agentId, requestId: input.requestId, state: "completed" });
      };
    }));
    const chat = await scratchChat(dir, {
      list: () => [{ id: machineId, generation: 1, status: "approved", online: true }],
      dispatch: { start },
    } as unknown as LinuxPairings, machineId);
    chat.enable();
    return { chat, start, finish: () => complete(), close() { chat.close(); rmSync(dir, { recursive: true, force: true }); } };
  }

  it("requires server-captured current config and continuing authority without falling back to a daemon", async () => {
    const { chat, close } = await setup();
    try {
      const deliver = vi.fn(() => true);
      chat.delivery.fleetLinuxChat = { deliver };
      const options = { stillCurrent: () => true, authorityCurrent: () => true };
      const send = (opts: object) => chat.delivery.deliverToInstance("paired", { type: "fleet_inbound" }, opts);
      expect(await send(options)).toBe(false);
      chat.fleetConfig.instances.paired = { ...chat.config };
      expect(await send({ ...options, linuxChatConfig: chat.config })).toBe(false);
      const linuxChatConfig = chat.fleetConfig.instances.paired;
      expect(await send({ stillCurrent: options.stillCurrent, linuxChatConfig })).toBe(false);
      expect(deliver).not.toHaveBeenCalled();
      expect(chat.fallback).not.toHaveBeenCalled();
      expect(await send({ ...options, linuxChatConfig })).toBe(true);
    } finally { close(); }
  });

  it("refuses a public-link administrator before admitting a paired Linux turn", async () => {
    const { chat, start, close } = await setup();
    try {
      expect(await chat.send("hi", randomUUID(), "paired", {}, "gateway"))
        .toMatchObject({ status: 403, error: "admin_required" });
      expect(start).not.toHaveBeenCalled();
      expect(await chat.read()).toEqual([]);
    } finally { close(); }
  });

  it("rejects gateway authority at handoff even if the first Linux guard was missed", async () => {
    const { chat, start, close } = await setup();
    // Bind before admissionOf snapshots the session. Both reads see the same valid
    // public-link admin, so a session mismatch cannot mask a missing Linux recheck.
    const authorize = native.nativeCliAuthorization;
    const first = vi.spyOn(native, "nativeCliAuthorization").mockImplementationOnce((req, url, ctx) => {
      chat.asGateway(req);
      return authorize(req, url, ctx);
    });
    const deliver = vi.fn((_name, _config, _payload, _current, authorityCurrent: () => boolean) => authorityCurrent());
    chat.delivery.fleetLinuxChat = { deliver };
    try {
      expect(await chat.send("hi", randomUUID(), "paired", {}, "admin"))
        .toMatchObject({ status: 503, reason: "delivery_changed" });
      expect(first).toHaveReturnedWith(true);
      expect(deliver).toHaveReturnedWith(false);
      expect(start).not.toHaveBeenCalled();
    } finally { first.mockRestore(); close(); }
  });

  it("rejects a guest marker and unsupported message forms at web admission", async () => {
    const { chat, start, close } = await setup();
    try {
      expect(await chat.send("hi", randomUUID(), "paired", {}, "guest")).toMatchObject({ status: 403 });
      expect(await chat.send("hi", randomUUID(), "paired", {}, "guestMarker")).toMatchObject({ status: 403, error: "admin_required" });
      for (const extra of [{ attachments: ["a".repeat(32)] }, { scene: { session: "b".repeat(32) } },
        { replyTo: { boot: "c", id: 1 } }, { message: " /raw text" }]) {
        expect(await chat.send("hi", randomUUID(), "paired", extra, "admin")).toMatchObject({ status: 400, error: "invalid_request" });
      }
      expect(start).not.toHaveBeenCalled();
    } finally { close(); }
  });

  it.each(["edit", "logout", "unchanged"])("pins the request domain and checks dashboard authority on completion after %s", async scenario => {
    const { chat, finish, close } = await setup();
    try {
      const clientId = randomUUID();
      const sent = await chat.send("hi", clientId, "paired", {}, "admin");
      const id = (domain: string) => {
        const hex = createHash("sha256").update(domain + "\0" + WebSendDedupe.key(OPERATOR, "paired", clientId)).digest("hex");
        return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
      };
      expect(sent).toMatchObject({ status: 200, messageId: `linux:${id("agend-linux-web")}:user` });
      expect(sent.messageId).not.toContain(id("agend-native-web"));
      const before = await chat.read();
      expect(before).toHaveLength(1);
      // Keep the bridge binding unchanged. Only the web admission sees this edit.
      if (scenario === "edit") chat.fleetConfig.instances.paired = { ...chat.config };
      if (scenario === "logout") chat.revoke();
      finish();
      await Promise.resolve();
      if (scenario === "unchanged") expect(await chat.read()).toMatchObject([{ delivery: "delivered" }, { text: "late" }]);
      else expect(await chat.read()).toEqual(before);
    } finally { close(); }
  });
});
