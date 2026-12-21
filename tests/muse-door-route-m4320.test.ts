/**
 * M-4320 (#5053): POST /mcp/fleet — bearer gate, link gate, and the
 * General default, through the real handleWebRequest with a fake door host.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOwnerAppService, type OwnerAppHost } from "../src/connect/service.js";
import { MuseDoorTokens } from "../src/muse-door-tokens.js";
import { MuseDoorServices } from "../src/muse-door.js";
import { handleWebRequest } from "../src/web-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";

let dir = "", tokens: MuseDoorTokens, secret = "";
let ownerCurrent = true;
let deliverGate: Promise<void> | null = null;
const delivered: Array<{ agent: string; text: string; via: unknown }> = [];

const host = (): OwnerAppHost => ({
  current: () => true,
  agents: () => [{ name: "general-tg", backend: "muse", status: "idle" }, { name: "Other", backend: "muse", status: "idle" }],
  identity: (name: string) => name,
  deliver: async (agent, text, _messageId, current, via) => {
    if (deliverGate) { await deliverGate; if (!current()) return false; }   // as FleetManager's host: no handoff once not current
    delivered.push({ agent, text, via: via ? { user: (via as { user: string }).user, userId: (via as { userId: string }).userId, source: (via as { source: string }).source } : null });
    return true;
  },
  history: { pollCursor: () => "c0-0", replayFor: () => [], list: () => [], cursorOf: () => "c0-0" } as never,
  board: () => null,
});

// M-4357: the route's services, kept per token as FleetManager.museDoorService keeps them.
let services = new MuseDoorServices<ReturnType<typeof createOwnerAppService>>(), hostObj = host();
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "muse-door-route-")); tokens = new MuseDoorTokens(dir); delivered.length = 0; secret = ""; ownerCurrent = true; deliverGate = null;
  services = new MuseDoorServices(); hostObj = host(); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });

function call(body: unknown, opts: { bearer?: string | null; named?: boolean; gateway?: boolean; withService?: boolean; exAdmin?: boolean; rotated?: boolean; personId?: string; hold?: () => Promise<void> } = {}) {
  const headers: Record<string, string> = { host: "127.0.0.1:19280", "content-type": "application/json" };
  if (opts.exAdmin) ownerCurrent = false;
  if (opts.bearer === undefined) {
    if (!secret) secret = tokens.create("t", opts.personId ?? "person:test:1", "Owner").secret;
    headers.authorization = `Bearer ${secret}`;
  } else if (opts.bearer !== null) {
    headers.authorization = `Bearer ${opts.bearer}`;
  }
  return new Promise<{ status: number; body: unknown }>((resolve) => {
    const req = Object.assign(new EventEmitter(), { method: "POST", url: "/mcp/fleet", headers, destroy: vi.fn() });
    if (opts.gateway) bindGatewayRequest(req as never, { surface: "gateway", named: opts.named, exposureId: "e".repeat(32), expectedOrigin: "https://x", isCurrent: () => !opts.rotated });
    const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead: (c: number) => { status = c; }, end: (t = "") => { try { resolve({ status, body: t ? JSON.parse(String(t)) : null }); } catch { resolve({ status, body: t }); } } });
    let status = 0;
    const ctx = { dataDir: dir, webToken: null, webSessions: { findByHandle: () => null }, logger: { debug() {}, info() {}, warn() {}, error() {} },
      museDoorOwnerCurrent: (_u: string, a: string) => ownerCurrent && a === "test",
      museDoorDefaultAgent: () => "general-tg",
      ...(opts.withService === false ? {} : { museDoorService: async (id: string, live: () => ReadonlySet<string>, via: never) => { await opts.hold?.(); return services.get(hostObj, id, live, () => createOwnerAppService(hostObj, via as never)); } }) } as never;
    handleWebRequest(req as never, res as never, new URL("/mcp/fleet", "http://127.0.0.1:19280"), ctx);
    req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
}

describe("POST /mcp/fleet", () => {
  it("refuses a missing or wrong bearer with 401", async () => {
    secret = tokens.create("t", "person-1", "Owner").secret;
    const noAuth = await call({ jsonrpc: "2.0", id: 1, method: "ping" }, { bearer: null as never });
    const wrong = await call({ jsonrpc: "2.0", id: 1, method: "ping" }, { bearer: "f".repeat(64) });
    expect([noAuth.status, (noAuth.body as { error: string }).error, wrong.status]).toEqual([401, "invalid_token", 401]);
    // M-4364: the refusal names the real Settings path (the same words as the door's start_agent refusals).
    expect((wrong.body as { message: string }).message).toBe("Create a new token in Settings › Access & security › Personal assistant.");
  });

  it("refuses a revoked token", async () => {
    const created = tokens.create("t", "person-1", "Owner");
    expect(tokens.revoke(created.record.id)).toBe(true);
    const r = await call({ jsonrpc: "2.0", id: 1, method: "ping" }, { bearer: created.secret });
    expect(r.status).toBe(401);
  });

  it("answers 404 on a quick-tunnel link, 200 on the named one", async () => {
    const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const quick = await call(body, { gateway: true, named: false });
    const named = await call(body, { gateway: true, named: true });
    expect(quick.status).toBe(404);
    expect(named.status).toBe(200);
    expect(((named.body as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)).sort())
      .toEqual(["list_agents", "read_answer", "send_message", "setup_guide", "task_board"]);
  });

  it("a local send defaults to the fleet's General and delivers as the owner's assistant", async () => {
    const r = await call({ jsonrpc: "2.0", id: 7, method: "tools/call",
      params: { name: "send_message", arguments: { text: "hello" } } });
    expect(r.status).toBe(200);
    expect(delivered).toEqual([{ agent: "general-tg", text: "hello",
      via: { user: "From the personal assistant", userId: expect.stringMatching(/^muse-door:/), source: "muse-door" } }]);
  });

  it("the same admin id on another platform is refused", async () => {
    const r = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { personId: "person:other:1" });
    expect([r.status, (r.body as { error: string }).error]).toEqual([401, "invalid_token"]);
  });

  it("a named agent is kept, and answers read back", async () => {
    await call({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "send_message", arguments: { agent: "Other", text: "hi" } } });
    const read = await call({ jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "read_answer", arguments: { agent: "Other" } } });
    expect([delivered.at(-1)!.agent, read.status]).toEqual(["Other", 200]);
  });

  it("an ex-admin owner and a rotated link are refused", async () => {
    const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const gone = await call(body, { exAdmin: true });
    expect([gone.status, (gone.body as { error: string }).error]).toEqual([401, "invalid_token"]);
    const rotated = await call(body, { gateway: true, named: true, rotated: true });
    expect(rotated.status).toBe(401);
  });

  it("503 when the owner control has not started", async () => {
    const r = await call({ jsonrpc: "2.0", id: 1, method: "ping" }, { withService: false });
    expect([r.status, (r.body as { error: string }).error]).toEqual([503, "muse_door_unavailable"]);
  });

  it("503 when the context lacks the FleetManager owner hook", async () => {
    const status = await new Promise<number>((resolve) => {
      const req = Object.assign(new EventEmitter(), { method: "POST", url: "/mcp/fleet",
        headers: { host: "127.0.0.1:19280" }, destroy: vi.fn() });
      let code = 0;
      const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {},
        writeHead: (c: number) => { code = c; }, end: () => resolve(code) });
      // The FleetManager method is museDoorOwnerCurrent; a misnamed hook serves nothing.
      handleWebRequest(req as never, res as never, new URL("/mcp/fleet", "http://127.0.0.1:19280"),
        { dataDir: dir, webToken: null, webSessions: null, logger: { debug() {}, info() {}, warn() {}, error() {} },
          museDoorService: async () => null, isMuseDoorOwnerCurrent: () => true } as never);
      req.emit("data", Buffer.from("{}"));
      req.emit("end");
    });
    expect(status).toBe(503);
  });

  it("400 on malformed JSON", async () => {
    const headers: Record<string, string> = { host: "127.0.0.1:19280", authorization: `Bearer ${secret || (secret = tokens.create("t", "person:test:1", "O").secret)}` };
    const status = await new Promise<number>((resolve) => {
      const req = Object.assign(new EventEmitter(), { method: "POST", url: "/mcp/fleet", headers, destroy: vi.fn() });
      const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false, setHeader() {}, writeHead: (c: number) => { statusCode = c; }, end: () => resolve(statusCode) });
      let statusCode = 0;
      handleWebRequest(req as never, res as never, new URL("/mcp/fleet", "http://127.0.0.1:19280"),
        { dataDir: dir, webToken: null, webSessions: null, logger: { debug() {}, info() {}, warn() {}, error() {} }, museDoorService: async () => null, museDoorOwnerCurrent: () => true, museDoorDefaultAgent: () => null } as never);
      req.emit("data", Buffer.from("{oops"));
      req.emit("end");
    });
    expect(status).toBe(400);
  });
});

// Hold a call where it waits for its service: \`reached\` resolves once it is waiting there.
function holdPoint() {
  let release!: () => void, arrived!: () => void;
  const gate = new Promise<void>(r => { release = r; }), reached = new Promise<void>(r => { arrived = r; });
  return { hold: () => { arrived(); return gate; }, reached, release };
}

describe("M-4357: a retry over the door reaches the send it repeats", () => {
  const send = (args: Record<string, unknown>, opts: { bearer?: string | null } = {}) =>
    call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: args } }, opts);
  const resultOf = (r: { body: unknown }) => JSON.parse((r.body as any).result.content[0].text);

  it("a send returns its operation_id, and a retry with it returns the same result without a second delivery", async () => {
    const first = resultOf(await send({ text: "hello" }));
    expect(first).toMatchObject({ ok: true, status: "handed_off" });
    expect(first.operation_id).toMatch(/^[0-9a-f-]{36}$/);
    const again = resultOf(await send({ text: "hello", operation_id: first.operation_id }));
    expect(again).toEqual(first);
    expect(delivered).toHaveLength(1);
    const other = await send({ text: "something else", operation_id: first.operation_id });
    expect((other.body as any).error.message).toMatch(/different message/);
    expect(delivered).toHaveLength(1);
  });
  it("an operation_id the Fleet never returned is still refused (by design: no replay after a restart)", async () => {
    const r = await send({ text: "hello", operation_id: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b" });
    expect((r.body as any).error.message).toMatch(/no longer retained/);
    expect(delivered).toHaveLength(0);
  });
  it("each token has its own sends: another token cannot read back this one's operation", async () => {
    const first = resultOf(await send({ text: "hello" }));
    const otherSecret = tokens.create("t2", "person:test:1", "Owner").secret;
    const r = await send({ text: "hello", operation_id: first.operation_id }, { bearer: otherSecret });
    expect((r.body as any).error.message).toMatch(/no longer retained/);
    expect(delivered).toHaveLength(1);
  });
  it("a revoked token's service is dropped at the next door call, and a rotated token starts fresh", async () => {
    const first = resultOf(await send({ text: "hello" }));
    const oldId = tokens.list()[0]!.id;
    expect(services.has(oldId)).toBe(true);
    tokens.revoke(oldId);
    const next = tokens.create("t2", "person:test:1", "Owner");
    const r = await send({ text: "hello", operation_id: first.operation_id }, { bearer: next.secret });
    expect((r.body as any).error.message).toMatch(/no longer retained/);
    expect(services.has(oldId)).toBe(false);
    expect(services.has(next.record.id)).toBe(true);
    expect((await send({ text: "hello", operation_id: first.operation_id })).status).toBe(401);   // the revoked bearer itself
  });
  it("a call held while getting its service does not drop a token issued and used meanwhile (#5083 review)", async () => {
    const firstA = resultOf(await send({ text: "from a" }));
    const { hold, reached, release } = holdPoint();
    const held = send({ text: "from a", operation_id: firstA.operation_id }, { bearer: secret, hold } as never);
    await reached;                                   // A is waiting for its service
    const b = tokens.create("t2", "person:test:1", "Owner");
    const firstB = resultOf(await send({ text: "from b" }, { bearer: b.secret }));
    release();
    expect(resultOf(await held)).toEqual(firstA);
    expect(services.has(b.record.id)).toBe(true);
    expect(resultOf(await send({ text: "from b", operation_id: firstB.operation_id }, { bearer: b.secret }))).toEqual(firstB);
    expect(delivered.map(d => d.text)).toEqual(["from a", "from b"]);
  });
  it("a token revoked while its send is being handed off: no handoff, and the call reports the change (#5083 Fable follow-up)", async () => {
    await send({ text: "warm" });                                      // the token and its service exist
    const id = tokens.list()[0]!.id;
    let release!: () => void; deliverGate = new Promise(r => { release = r; });
    const pending = send({ text: "late" });
    await new Promise(r => setTimeout(r, 20));                         // the send is inside host.deliver
    tokens.revoke(id); release();
    const r = await pending;
    expect((r.body as any).error.message).toMatch(/connection changed/);
    expect(delivered.map(d => d.text)).toEqual(["warm"]);
  });
  it("a token revoked while its call waits for the service gets 401: no read-back, no send (#5083 review)", async () => {
    const first = resultOf(await send({ text: "hello" }));
    const id = tokens.list()[0]!.id;
    const a = holdPoint();
    const retry = send({ text: "hello", operation_id: first.operation_id }, { hold: a.hold } as never);
    const b = holdPoint();
    const fresh = send({ text: "new" }, { hold: b.hold } as never);
    await a.reached; await b.reached;                // both calls passed the token check and wait for the service
    tokens.revoke(id); a.release(); b.release();
    expect((await retry).status).toBe(401);
    expect((await fresh).status).toBe(401);
    expect(delivered.map(d => d.text)).toEqual(["hello"]);
    expect(services.has(id)).toBe(false);
  });
});

// M-4378: Settings shows each token's last use, so a person can tell whether Muse has connected at all.
describe("POST /mcp/fleet records the token's last use (M-4378)", () => {
  const lastUsed = () => tokens.list().map(t => t.lastUsedAt ?? null);
  it("an authenticated tools/list records it", async () => {
    const before = Date.now();
    const r = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(r.status).toBe(200);
    const [at] = lastUsed();
    expect(at).toEqual(expect.any(String));
    expect(Date.parse(at!)).toBeGreaterThanOrEqual(before - 1000);
  });
  it("a refused request records nothing: wrong bearer, quick link, owner no longer admin", async () => {
    secret = tokens.create("t", "person:test:1", "Owner").secret;
    expect((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { bearer: "f".repeat(64) })).status).toBe(401);
    expect((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { gateway: true, named: false })).status).toBe(404);
    expect((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { exAdmin: true })).status).toBe(401);
    expect(lastUsed()).toEqual([null]);
  });
  it("a request refused after its waits records nothing (#5111 review): revoked while the service is held", async () => {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const pending = call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { hold: () => held });
    for (let i = 0; i < 20 && !secret; i++) await new Promise(r => setTimeout(r, 5));
    await new Promise(r => setTimeout(r, 20));
    const [id] = tokens.list().map(t => t.id);
    tokens.revoke(id!);
    release();
    expect((await pending).status).toBe(401);
    expect(lastUsed()).toEqual([null]);
  });
  it("…and the owner losing admin while it is held records nothing either", async () => {
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const pending = call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { hold: () => held });
    await new Promise(r => setTimeout(r, 20));
    ownerCurrent = false;
    release();
    expect((await pending).status).toBe(401);
    expect(lastUsed()).toEqual([null]);
  });
  // M-4379 (Fable, #5111 review): last use is optional bookkeeping. A token file that can't be written must not stop the call.
  it("a last-use write that throws never stops the request: tools/list still answers 200", async () => {
    const spy = vi.spyOn(MuseDoorTokens.prototype, "markUsed").mockImplementation(() => { throw new Error("muse token file could not be written"); });
    try {
      const r = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(spy).toHaveBeenCalled();
      expect(r.status).toBe(200);
      expect(lastUsed()).toEqual([null]);
    } finally { spy.mockRestore(); }
  });
});
