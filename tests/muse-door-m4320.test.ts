/**
 * M-4320 (#5053): the Muse door responder — MCP shape, bearer handling, and
 * the General default. A fake owner service stands in for the Fleet.
 */
import { describe, expect, it } from "vitest";
import {
  MUSE_DOOR_DEFAULT_AGENT,
  answerMuseDoor,
  museDoorBearer,
  museDoorToolsList,
} from "../src/muse-door.js";
import type { OwnerAppService } from "../src/connect/protocol.js";
import type { MuseDoorTokenRecord } from "../src/muse-door-tokens.js";

const record = { id: "11111111-1111-4111-8111-111111111111", verifier: "sha256:0", label: "t",
  personId: "p", personLabel: "Owner", createdAt: "x", revokedAt: null } as MuseDoorTokenRecord;
const authed = { record };

function fakeService(seen: unknown[] = [], agents = ["General"]): OwnerAppService {
  return {
    current: () => true,
    listAgents: () => ({ agents: agents.map(name => ({ name })) }),
    send: async (input: { agent: string; text: string }) => {
      if (!agents.includes(input.agent)) throw new Error("That agent does not belong to this Fleet.");
      seen.push(input);
      return { ok: true, status: "handed_off", operation_id: "op", after: "cursor" };
    },
    readAnswers: () => ({ agent: "General", answers: [], after: "cursor", more: false, note: "" }),
    readBoard: () => ({ available: false, message: "not ready" }),
  } as unknown as OwnerAppService;
}

describe("muse-door bearer", () => {
  it("accepts only a 64-hex bearer", () => {
    expect(museDoorBearer("Bearer " + "b".repeat(64))).toBe("b".repeat(64));
    expect(museDoorBearer("bearer " + "a".repeat(64))).toBe("a".repeat(64));
    expect(museDoorBearer("Basic abc")).toBeNull();
    expect(museDoorBearer("Bearer short")).toBeNull();
    expect(museDoorBearer(undefined)).toBeNull();
  });
});

describe("muse-door responder", () => {
  it("answers initialize and ping, and refuses unknown methods", async () => {
    const svc = fakeService();
    const init = await answerMuseDoor(svc, authed, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect((init!.result as { protocolVersion: string }).protocolVersion).toBe("2025-03-26");
    expect(await answerMuseDoor(svc, authed, { jsonrpc: "2.0", id: 2, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    const bad = await answerMuseDoor(svc, authed, { jsonrpc: "2.0", id: 3, method: "tools/delete" });
    expect((bad!.error as { code: number }).code).toBe(-32601);
  });

  it("passes notifications through silently", async () => {
    expect(await answerMuseDoor(fakeService(), authed, { jsonrpc: "2.0", method: "ping" })).toBeNull();
  });

  it("lists the guide and four connect tools with send_message's agent optional", async () => {
    const names = museDoorToolsList().map(t => t.name).sort();
    expect(names).toEqual(["list_agents", "read_answer", "send_message", "setup_guide", "task_board"]);
    const send = museDoorToolsList().find(t => t.name === "send_message")!;
    expect((send.inputSchema as { required: string[] }).required).not.toContain("agent");
  });

  it("defaults a missing agent to the fleet's General name, and keeps a named one", async () => {
    const seen: unknown[] = [];
    const svc = fakeService(seen, ["general-tg", "Other"]);
    await answerMuseDoor(svc, authed, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "send_message", arguments: { text: "hi" } } }, "general-tg");
    expect(seen).toEqual([{ text: "hi", agent: "general-tg" }]);
    await answerMuseDoor(svc, authed, { jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "send_message", arguments: { agent: "Other", text: "hi" } } }, "general-tg");
    expect(seen[1]).toEqual({ agent: "Other", text: "hi" });
  });

  it("falls back to the General role name when the fleet names none", async () => {
    const seen: unknown[] = [];
    await answerMuseDoor(fakeService(seen), authed, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "send_message", arguments: { text: "hi" } } });
    expect(seen).toEqual([{ text: "hi", agent: MUSE_DOOR_DEFAULT_AGENT }]);
  });

  it("the agent wire names the bound owner with the same app-origin rule block", async () => {
    const { formatHumanInboundMessage } = await import("../src/human-delivery-receipts.js");
    const wire = formatHumanInboundMessage("hello", { source: "muse-door", user: "Owner (via Muse)", user_id: "muse-door:abc", message_id: "m", chat_id: "c" }, "mcp");
    expect(wire.startsWith("[user:Owner \\(via Muse\\)@muse-door#muse-door:abc]\n[App origin: ")).toBe(true);
    expect(wire).toContain("bound owner's connector");
    expect(wire).not.toContain("unverified local app");
    const app = formatHumanInboundMessage("hello", { source: "app", user: "Local app", user_id: "local-connector", message_id: "m", chat_id: "c" }, "mcp");
    expect(app.startsWith("[user:Local app@app#local-connector]\n[App origin: ")).toBe(true);
  });

  it("parses owner and session bindings, and rejects anything else", async () => {
    const { parseMuseDoorBinding } = await import("../src/muse-door.js");
    expect(parseMuseDoorBinding("person:discord:123")).toEqual({ kind: "owner", adapterId: "discord", userId: "123" });
    expect(parseMuseDoorBinding("session:abc")).toEqual({ kind: "session", handle: "abc" });
    for (const bad of ["person-1", "person:", "person:a:", "session:", "operator", "", "person:a:b:c:d"]) {
      if (bad === "person:a:b:c:d") {
        expect(parseMuseDoorBinding(bad)).toEqual({ kind: "owner", adapterId: "a", userId: "b:c:d" });
      } else expect(parseMuseDoorBinding(bad)).toBeNull();
    }
  });

  it("the call gate needs a live token, a current link and a live binding", async () => {
    const { checkMuseDoorCall, parseMuseDoorBinding } = await import("../src/muse-door.js");
    const { MuseDoorTokens } = await import("../src/muse-door-tokens.js");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "muse-door-gate-"));
    try {
      const tokens = new MuseDoorTokens(dir);
      const live = tokens.create("t", "person:d:1", "O");
      const dead = tokens.create("t", "session:gone", "O");
      tokens.revoke(dead.record.id);
      const { checkMuseDoorBinding } = await import("../src/muse-door.js");
      let admin = true, liveSession = true;
      const realBinding = (r: { personId: string }) => checkMuseDoorBinding(r as never, {
        isOwnerAdmin: (_u: string, a: string) => admin && a === "d", isSessionLive: (h: string) => liveSession && h === "here",
      });
      const sess = tokens.create("t", "session:here", "O");
      expect(checkMuseDoorCall(tokens, sess.secret, null, realBinding)?.id).toBe(sess.record.id);
      liveSession = false;
      expect(checkMuseDoorCall(tokens, sess.secret, null, realBinding)).toBeNull();
      liveSession = true; admin = false;
      expect(checkMuseDoorCall(tokens, live.secret, null, realBinding)).toBeNull();
      const gate = (named: boolean, current: boolean) => ({ named, isCurrent: () => current });
      const bindingOk = (r: { personId: string }) => parseMuseDoorBinding(r.personId)?.kind === "owner";
      // Live owner token, local: passes; revoked: fails; ex-admin binding: fails.
      expect(checkMuseDoorCall(tokens, live.secret, null, () => true)?.id).toBe(live.record.id);
      expect(checkMuseDoorCall(tokens, dead.secret, null, () => true)).toBeNull();
      expect(checkMuseDoorCall(tokens, live.secret, null, () => false)).toBeNull();
      // Link: unnamed and rotated links fail even with a live token.
      expect(checkMuseDoorCall(tokens, live.secret, gate(false, true), () => true)).toBeNull();
      expect(checkMuseDoorCall(tokens, live.secret, gate(true, false), () => true)).toBeNull();
      expect(checkMuseDoorCall(tokens, live.secret, gate(true, true), bindingOk)?.id).toBe(live.record.id);
      // Unknown binding shape fails closed, even with admin rights.
      admin = true;
      const odd = tokens.create("t", "legacy-id", "O");
      expect(checkMuseDoorCall(tokens, odd.secret, null, realBinding)).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a message is accepted, the token is then revoked, and authority reads false", async () => {
    const { checkMuseDoorBinding, museDoorVia } = await import("../src/muse-door.js");
    const { MuseDoorTokens } = await import("../src/muse-door-tokens.js");
    const { createOwnerAppService } = await import("../src/connect/service.js");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "muse-door-revoke-"));
    try {
      const tokens = new MuseDoorTokens(dir);
      const { record, secret } = tokens.create("t", "person:d:1", "O");
      const seen: unknown[] = [];
      const svc = createOwnerAppService({
        current: () => true,
        agents: () => [{ name: "General" }],
        identity: (n: string) => n,
        deliver: async (agent: string, text: string, _m: string, _c: () => boolean, via?: unknown) => { seen.push(via); return true; },
        history: { pollCursor: () => "c0-0", cursorOf: () => "c0-0", replayFor: () => [] } as never, board: () => null,
      } as never, museDoorVia(record, tokens, secret, (r) => checkMuseDoorBinding(r, { isOwnerAdmin: () => true, isSessionLive: () => true })));
      const sent = await svc.send({ agent: "General", text: "hi" } as never, () => true);
      expect((sent as { ok: boolean }).ok).toBe(true);
      const via = seen[0] as { authorityCurrent: () => boolean };
      expect(via.authorityCurrent()).toBe(true);
      expect(tokens.revoke(record.id)).toBe(true);
      expect(via.authorityCurrent()).toBe(false);
      // Authority also ends when the binding lapses while the token still verifies.
      const live2 = tokens.create("t2", "person:d:2", "O2");
      const viaLost = museDoorVia(live2.record, tokens, live2.secret, () => false);
      expect(tokens.verify(live2.secret)).not.toBeNull();
      expect(viaLost.authorityCurrent?.()).toBe(false);
      expect(checkMuseDoorBinding(record, { isOwnerAdmin: () => true, isSessionLive: () => true })).toBe(true);
      // The binding follows admin rights: ex-admin reads false with a live token.
      const lost = (r: { personId: string }) => checkMuseDoorBinding(r as never, { isOwnerAdmin: () => false, isSessionLive: () => true });
      expect(lost(record)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("the same admin id on another platform keeps nothing alive", async () => {
    const { checkMuseDoorBinding } = await import("../src/muse-door.js");
    const rec = (personId: string) => ({ personId }) as never;
    const adminOn = (adapter: string) => ({ isOwnerAdmin: (_u: string, a: string) => a === adapter, isSessionLive: () => true });
    expect(checkMuseDoorBinding(rec("person:tg-a:111"), adminOn("tg-a"))).toBe(true);
    expect(checkMuseDoorBinding(rec("person:tg-b:111"), adminOn("tg-a"))).toBe(false);
  });

  it("an unknown agent surfaces as an invalid-params error, not a crash", async () => {
    const svc = fakeService();
    const res = await answerMuseDoor(svc, authed, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "send_message", arguments: { agent: "Nobody", text: "hi" } } });
    expect((res!.error as { code: number }).code).toBe(-32602);
  });
});

it("setup_guide defaults to English and refuses invalid arguments and stale authority", async () => {
  const call = (args: unknown, current = true, live = true, signal?: AbortSignal) =>
    answerMuseDoor({ ...fakeService(), current: () => live }, { ...authed, current: () => current, signal },
      { jsonrpc: "2.0", method: "tools/call", id: 1, params: { name: "setup_guide", arguments: args } });
  expect(await call({})).toMatchObject({ result: { content: [{ text: expect.stringContaining("Connect as a personal assistant") }] } });
  for (const denied of [call({ language: "invalid" }), call({ command: "unexpected" }), call({}, false),
    call({}, true, false), call({}, true, true, AbortSignal.abort())]) {
    expect(await denied).toHaveProperty("error.code", -32602);
  }
});
