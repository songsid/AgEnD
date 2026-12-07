/**
 * S-346 (Fable S-343 F5, F6, F7, F10, F15): Hub request paths do a bounded amount of work. Before/after counts are in
 * the PR body. These tests pin the "after" bounds and keep the fences that must stay (per-call floor read, M-3878).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import Database from "better-sqlite3";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { HUB_MCP_SCOPES } from "../src/hub/mcp/auth.js";
import { HUB_UI_MODULES } from "../src/hub/http/compose.js";
import { directUnread, directUnreadIn } from "../src/hub/rooms/direct-view.js";
import { person, s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubTransportStore } from "../src/hub/store.js";
import { agentPolicyDigest } from "../src/hub/representative.js";

vi.mock("node:fs", async importOriginal => { const actual = await importOriginal<typeof import("node:fs")>(); return { ...actual, readFileSync: vi.fn(actual.readFileSync) }; });

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });

/** An asker with `n` direct rooms, each with one unread answer except the first. */
async function world(n: number) {
  let at = Date.now(); const ownerKey = person(); const r = await s3bRig({ now: () => at, administrator: ownerKey }); rigs.push(r);
  const owner = r.addPerson("owner", "owner", ownerKey); r.addPerson("asker");
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const link = r.link(randomUUID(), owner);
  const exposures = Array.from({ length: n }, (_, i) => ({ id: randomUUID(), fleetId: link.fleetId, owner, displayName: `Helper ${i}`, revision: 1,
    state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: agentPolicyDigest(`helper-${i}`) }));
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures }, link) as never, link);
  const rooms: string[] = [];
  for (const e of exposures) {
    const granted = await r.fixtureGrant(o, { exposureId: e.id, exposureRevision: 1, login: "asker", days: 7 }); expect(granted.status).toBe(200);
    const room = await r.call(a, "POST", "/hub/v1/rooms", { exposureId: e.id, grantId: granted.json.grant.id }); expect(room.status).toBe(200);
    rooms.push(room.json.room.id);
  }
  return { r, o, a, link, exposures, rooms, now: () => at };
}
/** Top-level Hub transactions (a nested atomic is a savepoint inside its caller's transaction) and all atomics. */
const countTransactions = async (r: Rig, run: () => Promise<unknown>) => {
  let transactions = 0, atomics = 0;
  const orig = r.httpDeps.uow.atomic.bind(r.httpDeps.uow);
  const uow = vi.spyOn(r.httpDeps.uow, "atomic").mockImplementation(((work: any) => {
    atomics++; if (!r.db.inTransaction) transactions++;
    return orig(work);
  }) as any);
  try { await run(); return { transactions, atomics }; } finally { uow.mockRestore(); }
};

describe("F5: the v2 rooms list", () => {
  it("runs the same number of transactions for 2 and for 8 direct rooms", async () => {
    const small = await world(2), large = await world(8);
    const list = (w: Awaited<ReturnType<typeof world>>) => countTransactions(w.r, async () => {
      const res = await w.r.call(w.a, "GET", "/hub/v1/rooms?v=2"); expect(res.status).toBe(200);
      expect(res.json.rooms.filter((room: { kind?: string }) => room.kind !== "group")).toHaveLength(w.rooms.length);
    });
    const two = await list(small), eight = await list(large);
    console.log("F5 atomics", { two, eight });
    // Base 46e5235c0: 11 top-level transactions per direct room (43 → 109 for 2 → 8 rooms). Unread, presence, intro and
    // quota are now one transaction for the whole list; what remains per room is listAuthorized's own authorization proof
    // per exposure (awaited group checks), which F5 leaves alone.
    expect((eight.transactions - two.transactions) / 6).toBeLessThanOrEqual(5);
  });
});

describe("F5: batched unread", () => {
  it("directUnreadIn counts the same as directUnread room by room", async () => {
    const w = await world(3), core = new HubCore(w.r.httpDeps, w.r.sql);
    // Room 0: two answered questions, room 1: one answered and one read, room 2: a question with no answer yet.
    const ask = async (roomId: string) => { const res = await w.r.call(w.a, "POST", `/hub/v1/rooms/${roomId}/messages`, { idempotencyKey: randomUUID(), text: "hi" });
      expect(res.status).toBe(200); return (w.r.db.prepare("SELECT id FROM hub_messages WHERE room_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(roomId) as { id: string }).id; };
    const answer = (id: string) => { const answerId = randomUUID(); w.r.db.prepare("UPDATE hub_messages SET answer_id=? WHERE id=?").run(answerId, id); return answerId; };
    answer(await ask(w.rooms[0]!)); answer(await ask(w.rooms[0]!));
    answer(await ask(w.rooms[1]!));
    const read = await ask(w.rooms[1]!), readAnswer = answer(read);
    w.r.db.prepare("INSERT INTO hub_direct_room_reads(room_id,message_id,answer_id) VALUES(?,?,?)").run(w.rooms[1], read, readAnswer);
    await ask(w.rooms[2]!);
    const rows = w.rooms.map(id => ({ id, state: "active" })) as never[];
    const batched = core.atomic(db => directUnreadIn(db, w.rooms));
    expect(w.rooms.map(id => batched.get(id) ?? 0)).toEqual([2, 1, 0]);
    expect(rows.map(room => directUnread(core, room))).toEqual([2, 1, 0]);
    expect(core.atomic(db => directUnreadIn(db, []))).toEqual(new Map());
  });
});

describe("F6: member-link frames", () => {
  it("bindingCurrent reads a scalar fleet head: no store.read, no structuredClone, the floor on every call", async () => {
    const w = await world(1), fleetId = w.link.fleetId;
    w.r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.fleet", result: "completed", at: w.now() }, state => {
      state.fleets.push({ id: fleetId, owner: w.exposures[0]!.owner, generation: 1, status: "active", credentialHash: "a".repeat(64) });
    });
    const version = w.r.store.readVersion().revocationVersion;
    const read = vi.spyOn(w.r.store, "read"), clone = vi.spyOn(globalThis, "structuredClone");
    const image = vi.spyOn(HubTransportStore.prototype as unknown as { checkedImage(): unknown }, "checkedImage");
    for (let i = 0; i < 10; i++) expect(w.r.pairing.bindingCurrent(fleetId, 1, version)).toBe(true);
    expect(read).not.toHaveBeenCalled(); expect(clone).not.toHaveBeenCalled();
    expect(image).toHaveBeenCalledTimes(10);   // the SQL image and private floor, still checked per frame (M-3878)
    expect(w.r.pairing.bindingCurrent(fleetId, 2, version)).toBe(false);
    expect(w.r.pairing.bindingCurrent(fleetId, 1, version + 1)).toBe(false);
    expect(w.r.pairing.bindingRow(fleetId, 1, version)).toBe(true);
    read.mockRestore(); clone.mockRestore();
    w.r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.revoke", result: "completed", at: w.now() }, state => {
      state.fleets.find(f => f.id === fleetId)!.status = "revoked";
    });
    expect(w.r.pairing.bindingCurrent(fleetId, 1, version)).toBe(false);
    expect(w.r.pairing.bindingRow(fleetId, 1, version)).toBe(false);
  });
});

describe("F7: the request fence", () => {
  it("runs the liveness check a bounded number of times per request and still refuses once fenced", async () => {
    const w = await world(1);
    const live = vi.spyOn(HubCore.prototype, "live");
    expect((await w.r.call(w.a, "GET", "/hub/v1/session")).status).toBe(200);
    const perSession = live.mock.calls.length; live.mockClear();
    console.log("F7 live() per GET /hub/v1/session", perSession);
    // Base 46e5235c0: 4 per GET /hub/v1/session (api, session(), atomic outside and inside); now api + atomic inside.
    expect(perSession).toBeLessThanOrEqual(2);
    expect(perSession).toBeGreaterThanOrEqual(1);
    w.r.disable();
    const fenced = await w.r.call(w.a, "GET", "/hub/v1/rooms?v=2");
    expect(fenced.status).not.toBe(200);
  });
  it("catches a transport revision bump between two requests (the floor is still read per call)", async () => {
    const w = await world(2);
    expect((await w.r.call(w.a, "GET", "/hub/v1/rooms?v=2")).status).toBe(200);
    // Another writer's revision the private floor never saw (or a lost write): every next store read is uncertain.
    w.r.db.prepare("UPDATE hub_transport_state SET state=json_set(state,'$.revision',json_extract(state,'$.revision')+1)").run();
    const after = await w.r.call(w.a, "GET", "/hub/v1/rooms?v=2");
    expect(after.status).toBe(503);
    expect(w.r.pairing.bindingCurrent(w.link.fleetId, 1)).toBe(false);
  });
  it("a fenced Hub whose transaction cannot open still answers unavailable, not an internal error", async () => {
    const w = await world(1), core = new HubCore(w.r.httpDeps, w.r.sql);
    w.r.disable();
    const atomic = vi.spyOn(w.r.httpDeps.uow, "atomic").mockImplementation(() => { throw new TypeError("The database connection is not open"); });
    expect(() => core.atomic(() => 1)).toThrow("unavailable");
    atomic.mockRestore();
  });
  it("a fenced process refuses before it opens a transaction (no write lock taken)", async () => {
    const w = await world(1); let alive = true;
    const core = new HubCore(w.r.httpDeps, w.r.sql, () => alive), atomic = vi.spyOn(w.r.httpDeps.uow, "atomic");
    expect(core.atomic(() => 1)).toBe(1); expect(atomic).toHaveBeenCalledTimes(1);
    alive = false; atomic.mockClear();
    expect(() => core.atomic(() => 1)).toThrow("unavailable");
    expect(atomic).not.toHaveBeenCalled();
    atomic.mockRestore();
  });
});

describe("F15: /ui/js", () => {
  it("serves a module from memory with a strong ETag and revalidates to 304", async () => {
    const w = await world(1), file = HUB_UI_MODULES[0]!, path = `/ui/js/${file}`;
    const reads = vi.mocked(fs.readFileSync); reads.mockClear();
    const first = await w.r.call(null, "GET", path);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(first.headers.get("cache-control")).toBe("no-cache");
    const again = await w.r.call(null, "GET", path);
    expect(again.status).toBe(200); expect(again.text).toBe(first.text); expect(again.headers.get("etag")).toBe(etag);
    const revalidated = await w.r.call(null, "GET", path, undefined, { "If-None-Match": etag });
    expect(revalidated.status).toBe(304); expect(revalidated.text).toBe("");
    expect((await w.r.call(null, "GET", path, undefined, { "If-None-Match": '"other"' })).status).toBe(200);
    const moduleReads = reads.mock.calls.filter(([p]) => String(p).endsWith(`/${file}`)).length;
    console.log("F15 disk reads for 4 requests", moduleReads);
    expect(moduleReads).toBe(1);   // base 46e5235c0: one readFileSync per request (4)
    expect((await w.r.call(null, "GET", "/ui/js/not-a-module.js")).status).not.toBe(200);
  });
});

describe("F10: MCP requests", () => {
  const resource = "https://hub.example.test/mcp", redirect = "http://127.0.0.1:43123/callback", verifier = "v".repeat(43);
  const clients: Client[] = [];
  afterEach(async () => { for (const c of clients.splice(0)) await c.close(); });
  async function mcpWorld(agents: number) {
    let now = Date.now(); const r = await s3bRig({ now: () => now }); rigs.push(r);
    const member = r.addPerson("member", "Example Person");
    const admin = await r.signIn("admin"), browser = await r.signIn("member");
    const current = await r.call(admin, "GET", "/hub/v1/admin/ai-apps");
    expect((await r.call(admin, "PATCH", "/hub/v1/admin/ai-apps", { ...current.json, enabled: true })).status).toBe(200);
    const link = r.link(randomUUID(), member);
    const exposures = Array.from({ length: agents }, (_, i) => ({ id: randomUUID(), fleetId: link.fleetId, owner: member, displayName: `Helper ${i}`, revision: 1,
      state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }));
    await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures }, link) as never, link);
    const reg = await r.call(null, "POST", "/mcp/oauth/register", { client_name: "Example AI", redirect_uris: [redirect], token_endpoint_auth_method: "none" });
    const clientId = reg.json.client_id as string;
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", resource, state: "s", code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url") });
    const auth = await fetch(r.base + "/mcp/oauth/authorize?" + query, { redirect: "manual" });
    const request = new URL(auth.headers.get("location")!, r.base).searchParams.get("request")!;
    const consent = await r.call(browser, "POST", "/hub/v1/mcp/consent", { request, scopes: HUB_MCP_SCOPES }); expect(consent.status).toBe(200);
    const code = new URL(consent.json.location).searchParams.get("code")!;
    const token = await fetch(r.base + "/mcp/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource }) });
    expect(token.status).toBe(200);
    const credentials = await token.json() as { access_token: string };
    const client = new Client({ name: "S-346 rig", version: "1" }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(r.base + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${credentials.access_token}` } } }));
    const call = async (name: string) => JSON.parse(((await client.callTool({ name, arguments: {} })).content as { text: string }[])[0]!.text);
    return { r, call };
  }
  it("hub_agent_list reads agent intros in one transaction and resolves the app once per request", async () => {
    const one = await mcpWorld(1), five = await mcpWorld(5);
    const measure = async (w: Awaited<ReturnType<typeof mcpWorld>>) => {
      const tokens = vi.spyOn(Database.prototype, "prepare");
      const counts = await countTransactions(w.r, async () => { expect((await w.call("hub_agent_list")).data.agents.length).toBeGreaterThan(0); });
      const tokenReads = tokens.mock.calls.filter(([sql]) => String(sql).includes("FROM hub_mcp_tokens")).length;
      const appReads = tokens.mock.calls.filter(([sql]) => String(sql).includes("FROM hub_mcp_apps WHERE id=?")).length;
      tokens.mockRestore(); return { ...counts, tokenReads, appReads };
    };
    const a = await measure(one), b = await measure(five);
    console.log("F10", { one: a, five: b });
    // Base 46e5235c0: 116 / 120 transactions for 1 / 5 agents (one per agent for its intro), 38 token and 44 app reads.
    // Now: the same count for 1 and 5 agents, and the second app resolution plus the split token/app reads are gone.
    expect(b.transactions).toBe(a.transactions);
    expect(a.transactions).toBeLessThan(116); expect(a.tokenReads).toBeLessThan(38); expect(a.appReads).toBeLessThan(44);
  });
});
