/**
 * M-4254 (S-360): an AI app hands a room conversation over to one of the person's own Fleet agents (hub_room_handoff).
 * The agent joins under the room's own rule, the brief is posted in the room (visible to everyone there) mentioning the
 * agent, and the existing room delivery gives it to the agent. Offline, paused, someone else's, a personal agent and no
 * agents at all are refused before anything changes. A retry never adds or posts twice.
 */
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_MCP_SCOPES } from "../src/hub/mcp/auth.js";
import { HUB_ROOM_HANDOFF_BRIEF } from "../src/hub/mcp/catalog.js";
import type { HubExposure, PersonKey } from "../src/hub/types.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { HubRoomAgents } from "../src/hub/rooms/agents.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
const clients: Client[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const c of clients.splice(0)) await c.close(); await rig?.close(); rig = undefined; });
const resource = "https://hub.example.test/mcp", redirect = "http://127.0.0.1:43123/callback", verifier = "v".repeat(43);
const CAPS = ["welcome-caps-v1", "room-ask-v1", "room-post-v1"];

async function world() {
  rig = await s3bRig({ attachments: true });
  const member = rig.addPerson("member", "Example Person"); rig.addPerson("other", "Other Person");
  const admin = await rig.signIn("admin"), browser = await rig.signIn("member");
  const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Project", people: [personKeyString(member)] }); expect(made.status).toBe(200);
  const roomId = made.json.room.id as string;
  const current = await rig.call(admin, "GET", "/hub/v1/admin/ai-apps");
  expect((await rig.call(admin, "PATCH", "/hub/v1/admin/ai-apps", { ...current.json, enabled: true })).status).toBe(200);
  const form = (path: string, value: Record<string, string>) => fetch(rig!.base + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(value) });
  const app = async (scopes: readonly string[] = HUB_MCP_SCOPES, who = browser) => {
    const reg = await rig!.call(null, "POST", "/mcp/oauth/register", { client_name: "Example AI", redirect_uris: [redirect], token_endpoint_auth_method: "none" });
    const clientId = reg.json.client_id as string;
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", resource, state: "s", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") });
    const pending = await fetch(rig!.base + "/mcp/oauth/authorize?" + query, { redirect: "manual" });
    const request = new URL(pending.headers.get("location")!, rig!.base).searchParams.get("request")!;
    const consent = await rig!.call(who, "POST", "/hub/v1/mcp/consent", { request, scopes }); expect(consent.status).toBe(200);
    const code = new URL(consent.json.location).searchParams.get("code")!;
    const token = await form("/mcp/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource });
    expect(token.status).toBe(200); const credentials = await token.json() as { access_token: string };
    const client = new Client({ name: "rig", version: "1" }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(rig!.base + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${credentials.access_token}` } } }));
    const raw = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await raw(name, args)).content as { text: string }[])[0]!.text);
    const appId = (rig!.db.prepare("SELECT id FROM hub_mcp_apps WHERE client_id=?").get(clientId) as { id: string }).id;
    return { call, raw, appId };
  };
  /** A Fleet agent of `owner`, published on a live link (online), unless `state` says otherwise. */
  const agent = async (owner: PersonKey = member, displayName = "Example Helper", paused = false) => {
    const fleetId = randomUUID(), link = rig!.link(fleetId, owner, 1, CAPS);
    const e: HubExposure = { id: randomUUID(), fleetId, owner, displayName, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
    await rig!.http.receive(rig!.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
    if (paused) rig!.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(e.id);   // the owner paused sharing it
    return { e, link };
  };
  const allowOwnAgents = async (on = true) => expect((await rig!.call(admin, "PATCH", `/hub/v1/rooms/${roomId}`, { membersCanAddOwnAgents: on })).status).toBe(200);
  const posts = () => rig!.db.prepare("SELECT id FROM hub_room_posts WHERE room_id=? AND author_kind='person'").all(roomId) as { id: string }[];
  const agentMembers = () => rig!.db.prepare("SELECT subject FROM hub_room_members WHERE room_id=? AND kind='agent'").all(roomId) as { subject: string }[];
  const asks = () => rig!.sent.filter(s => s.frame.type === "room.ask").map(s => s.frame.payload as { exposureId: string; text: string; messageId: string });
  return { admin, browser, member, roomId, app, agent, allowOwnAgents, posts, agentMembers, asks };
}
const BRIEF = "We're choosing the Q3 vendor. Open: the price table is missing. Please collect the three quotes and summarise them here.";

it("adds the person's Fleet agent, posts the brief in the room mentioning it, and the agent gets it; a retry changes nothing", async () => {
  const w = await world(), { e, link } = await w.agent(), a = await w.app(), operationId = randomUUID();
  await w.allowOwnAgents();
  const out = await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId });
  expect(out).toMatchObject({ ok: true, operationId, status: "handed-off", room: { id: w.roomId, name: "Project" }, agent: { id: e.id, name: "Example Helper" },
    delivery: expect.stringMatching(/^(queued|sent)$/), next: expect.stringMatching(/^(The brief is waiting for Example Helper\.|The Hub sent the brief to Example Helper's Fleet\.)/) });
  const { delivery: _d, next: _n, ...same } = out;
  expect(w.agentMembers()).toEqual([{ subject: e.id }]);
  const read = await a.call("hub_room_read", { room: w.roomId });
  const post = read.data.messages.find((m: { id: string }) => m.id === out.messageId);
  expect(post).toMatchObject({ text: `Handing this over to Example Helper.\n\n${BRIEF}`, mentions: [e.id] });
  expect(rig!.db.prepare("SELECT app_id FROM hub_mcp_room_posts WHERE post_id=?").get(out.messageId)).toEqual({ app_id: a.appId });
  await expect.poll(() => w.asks().filter(q => q.exposureId === e.id).length).toBe(1);
  expect(w.asks()[0]!.text).toContain(BRIEF);
  expect(rig!.audits.filter(x => x.action === "room.agent-added")).toMatchObject([{ roomId: w.roomId, exposureId: e.id, codeId: a.appId }]);
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject(same);
  link.alive = false;   // a replay reports the handoff that happened, even once the agent went offline
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject(same);
  link.alive = true;
  expect(w.posts()).toHaveLength(1); expect(w.agentMembers()).toHaveLength(1);
  expect((await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF + " Also.", operationId })).code).toBe("conflict");
});

it("an agent already in the room needs no add right; a room manager adds their own agent with the setting off", async () => {
  const w = await world(), { e } = await w.agent(), mine = await w.agent(rig!.admin, "Admin Helper");
  expect((await rig!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/members`, { kind: "agent", id: mine.e.id })).status).toBe(200);
  await w.allowOwnAgents(); expect((await rig!.call(w.browser, "POST", `/hub/v1/rooms/${w.roomId}/members`, { kind: "agent", id: e.id })).status).toBe(200);
  await w.allowOwnAgents(false);
  const a = await w.app();
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF , operationId: randomUUID() })).toMatchObject({ ok: true, status: "handed-off" });
  expect((await rig!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.roomId}/members/${mine.e.id}`)).status).toBe(200);
  const manager = await w.app(HUB_MCP_SCOPES, w.admin);
  expect(await manager.call("hub_room_handoff", { room: w.roomId, agent: mine.e.id, brief: BRIEF , operationId: randomUUID() })).toMatchObject({ ok: true, agent: { name: "Admin Helper" } });
  expect(w.agentMembers().map(m => m.subject).sort()).toEqual([e.id, mine.e.id].sort());
});

it("refuses, with nothing added or posted: a member without the add right, offline, paused, someone else's agent, a personal agent, no agents", async () => {
  const w = await world(), a = await w.app();
  const call = (agent: string, brief = BRIEF) => a.call("hub_room_handoff", { room: w.roomId, agent, brief , operationId: randomUUID() });
  expect(await call(randomUUID())).toMatchObject({ ok: false, code: "no-agents", message: "You have no agents on the Hub. Connect a Fleet and share an agent, then try again." });
  const { e, link } = await w.agent();
  expect(await call(e.id)).toMatchObject({ ok: false, code: "add-agent-denied",
    message: "Not handed off: ask a room manager to add Example Helper, or to turn on Members can add their own agents." });
  await w.allowOwnAgents();
  const others = await w.agent(rig!.admin, "Admin Helper");
  expect(await call(others.e.id)).toMatchObject({ ok: false, code: "not-your-agent" });
  const personalAgent = randomUUID(), personal = randomUUID(), now = Date.now();
  rig!.db.prepare("INSERT INTO hub_personal_agents(id,owner,machine_id,cli,created_at,updated_at) VALUES(?,?,?,'codex',?,?)").run(personalAgent, personKeyString(w.member), randomUUID(), now, now);
  rig!.db.prepare("INSERT INTO hub_exposures(id,owner,display_name,revision,state,updated_at,source_kind,personal_agent_id) VALUES(?,?,?,1,'published',?,'personal',?)")
    .run(personal, personKeyString(w.member), "My desktop", now, personalAgent);
  expect(await call(personal)).toMatchObject({ ok: false, code: "not-your-agent" });
  const paused = await w.agent(w.member, "Paused Helper", true);
  expect(await call(paused.e.id)).toMatchObject({ ok: false, code: "agent-paused", message: "Not handed off: Paused Helper is paused." });
  const gone = await w.agent(w.member, "Gone Helper");
  await rig!.http.receive(rig!.frame("exposure.snapshot", { revision: 2, exposures: [] }, gone.link) as never, gone.link);
  expect(await call(gone.e.id)).toMatchObject({ ok: false, code: "not-your-agent" });
  link.alive = false;
  expect(await call(e.id)).toMatchObject({ ok: false, code: "agent-offline",
    message: "Not handed off: Example Helper is offline. Its Fleet isn't connected to the Hub. Start that Fleet, or hand off to another of your agents." });
  link.alive = true;
  expect(await call(e.id, "Everyone @all read this")).toMatchObject({ ok: false, code: "all-refused" });
  expect((await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: "x".repeat(HUB_ROOM_HANDOFF_BRIEF + 1) , operationId: randomUUID() })).ok).toBe(false);
  expect((await rig!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.roomId}/ai-apps`, { enabled: false })).status).toBe(200);
  expect(await call(e.id)).toMatchObject({ ok: false, code: "room-apps-off" });
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]); expect(w.asks()).toEqual([]);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({ n: 0 });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_budgets").get()).toEqual({ n: 0 });   // a refusal spends no post budget
});

it("needs both rooms:post and agents:ask", async () => {
  const w = await world(), { e } = await w.agent(); await w.allowOwnAgents();
  for (const scopes of [["rooms:read", "rooms:post"], ["rooms:read", "agents:ask"]]) {
    const a = await w.app(scopes);
    expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF , operationId: randomUUID() })).toMatchObject({ ok: false, code: "denied" });
  }
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]);
});

it("needs a caller-held operationId", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(); await w.allowOwnAgents();
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF })).toMatchObject({ ok: false, code: "invalid" });
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]);
});

const budget = () => rig!.db.prepare("SELECT COALESCE(SUM(used),0) AS n FROM hub_mcp_budgets WHERE kind='post'").get();
/** Runs `change` while the handoff is past its preflight (its room read), before its transaction; a replay reads no room detail, so there it runs at the replay's own room lookup. */
const afterPreflight = (change: () => void) => {
  const real = HubGroupRooms.prototype.detail;
  vi.spyOn(HubGroupRooms.prototype, "detail").mockImplementationOnce(async function (this: HubGroupRooms, ...args: Parameters<HubGroupRooms["detail"]>) { const out = await real.apply(this, args); change(); return out; });
};

it("the add right lost after the preflight refuses with nothing committed, the budget given back, and the retry charges once (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(), operationId = randomUUID(); await w.allowOwnAgents();
  afterPreflight(() => rig!.db.prepare("UPDATE hub_group_rooms SET members_add_own_agents=0 WHERE id=?").run(w.roomId));
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject({ ok: false, code: "add-agent-denied" });
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({ n: 0 }); expect(budget()).toEqual({ n: 0 });
  await w.allowOwnAgents();
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject({ ok: true, status: "handed-off" });
  expect(budget()).toEqual({ n: 1 });
});

it("the agent going offline or paused after the preflight is refused inside the commit: no join, no post, no delivery (Prism #4980)", async () => {
  const w = await world(), { e, link } = await w.agent(), a = await w.app(); await w.allowOwnAgents();
  afterPreflight(() => { link.alive = false; });
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() })).toMatchObject({ ok: false, code: "agent-offline" });
  link.alive = true;
  afterPreflight(() => rig!.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(e.id));
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() })).toMatchObject({ ok: false, code: "agent-paused" });
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]); expect(w.asks()).toEqual([]);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_room_deliveries").get()).toEqual({ n: 0 }); expect(budget()).toEqual({ n: 0 });
});

it("the person's agent pace refusing the post leaves the agent out of the room (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), other = await w.agent(w.member, "Other Helper"), a = await w.app(); await w.allowOwnAgents();
  expect((await rig!.call(w.browser, "POST", `/hub/v1/rooms/${w.roomId}/members`, { kind: "agent", id: other.e.id })).status).toBe(200);
  for (let i = 0; i < 10; i++) expect((await rig!.call(w.browser, "POST", `/hub/v1/rooms/${w.roomId}/messages`, { text: `@Other Helper ${i}`, mentions: [other.e.id], idempotencyKey: randomUUID() })).status).toBe(200);
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() })).toMatchObject({ ok: false, code: "agents-paced", message: expect.stringContaining("10 a minute") });
  expect(w.agentMembers()).toEqual([{ subject: other.e.id }]);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_room_posts WHERE room_id=? AND author_kind='system' AND author_name='Example Helper'").get(w.roomId)).toEqual({ n: 0 });
  expect(budget()).toEqual({ n: 0 });
});

it("a failed receipt write commits nothing; the exact retry hands off once (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(), operationId = randomUUID(); await w.allowOwnAgents();
  rig!.db.exec("CREATE TEMP TRIGGER fail_receipt BEFORE UPDATE OF message_id ON hub_mcp_calls BEGIN SELECT RAISE(ABORT,'receipt'); END");
  const failed = await a.raw("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId }); expect(failed.isError).toBe(true);
  rig!.db.exec("DROP TRIGGER fail_receipt");
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({ n: 0 }); expect(budget()).toEqual({ n: 0 });
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject({ ok: true, status: "handed-off" });
  expect(w.posts()).toHaveLength(1); expect(w.agentMembers()).toHaveLength(1); expect(budget()).toEqual({ n: 1 });
});

it("a reused operationId with a different input is a conflict before any agent check (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), off = await w.agent(w.member, "Offline Helper"), a = await w.app(), operationId = randomUUID(); await w.allowOwnAgents();
  expect((await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).ok).toBe(true);
  off.link.alive = false;
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: off.e.id, brief: BRIEF, operationId })).toMatchObject({ ok: false, code: "conflict" });
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: randomUUID(), brief: BRIEF, operationId })).toMatchObject({ ok: false, code: "conflict" });
});

it("an agent whose name reads like @all is handed off normally: the lead line names it without @ (Fable #4980 F1)", async () => {
  const w = await world(), { e } = await w.agent(w.member, "All Hands"), a = await w.app(); await w.allowOwnAgents();
  const out = await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() });
  expect(out).toMatchObject({ ok: true, status: "handed-off", agent: { name: "All Hands" } });
  const post = (await a.call("hub_room_read", { room: w.roomId })).data.messages.find((m: { id: string }) => m.id === out.messageId);
  expect(post).toMatchObject({ text: `Handing this over to All Hands.\n\n${BRIEF}`, mentions: [e.id] });
  await expect.poll(() => w.asks().filter(q => q.exposureId === e.id).length).toBe(1);
});

it("a frozen agent is not offered (Fable #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(); await w.allowOwnAgents();
  await rig!.fixtureFreeze(w.browser, e.id, 1);
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() })).toMatchObject({ ok: false, code: expect.stringMatching(/^(not-your-agent|no-agents)$/) });
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]);
});

it("a brief the room does not deliver to the agent commits nothing (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(); await w.allowOwnAgents();
  vi.spyOn(HubRoomAgents.prototype, "enqueue").mockImplementationOnce(() => {});
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() }))
    .toMatchObject({ ok: false, code: "not-delivered", message: "Not handed off: Example Helper can't take a question in this room right now. Try again later." });
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]); expect(budget()).toEqual({ n: 0 });
});

it("a replay says what the delivery's state means: waiting, delivered, answered or closed (Prism #4980)", async () => {
  const w = await world(), { e, link } = await w.agent(), a = await w.app(), operationId = randomUUID(); await w.allowOwnAgents();
  const input = { room: w.roomId, agent: e.id, brief: BRIEF, operationId };
  const out = await a.call("hub_room_handoff", input);
  const state = (v: string) => rig!.db.prepare("UPDATE hub_room_deliveries SET state=? WHERE parent_id=?").run(v, out.messageId);
  link.alive = false;   // the replay never depends on the agent being online
  state("queued"); expect(await a.call("hub_room_handoff", input)).toMatchObject({ delivery: "queued",
    next: "The brief is waiting for Example Helper. The Hub sends it when Example Helper's Fleet is ready. Any answer appears in the room (hub_room_read with wait)." });
  state("sent"); expect(await a.call("hub_room_handoff", input)).toMatchObject({ delivery: "sent",
    next: "The Hub sent the brief to Example Helper's Fleet. Any answer appears in the room (hub_room_read with wait), and people there can mention Example Helper too." });
  state("answered"); expect(await a.call("hub_room_handoff", input)).toMatchObject({ delivery: "answered", next: "Example Helper responded to the brief in the room, with an answer or a reaction (hub_room_read)." });
  state("retired"); expect(await a.call("hub_room_handoff", input)).toMatchObject({ delivery: "closed",
    next: "The brief's question to Example Helper closed without an answer. The brief stays in the room, and people there can mention Example Helper again." });
});

it("a replay waiting behind the same operation reads only through current access: room AI apps off, or no longer a member (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(); await w.allowOwnAgents();
  const me = rig!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(w.roomId, personKeyString(w.member)) as { id: string };
  const race = async (change: () => void) => {
    const input = { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() }, real = HubGroupRooms.prototype.handoff;
    let release!: () => void; const gate = new Promise<void>(y => { release = y; });
    const held = vi.spyOn(HubGroupRooms.prototype, "handoff").mockImplementationOnce(async function (this: HubGroupRooms, ...args: Parameters<HubGroupRooms["handoff"]>) { const out = await real.apply(this, args); await gate; return out; });
    const first = a.raw("hub_room_handoff", input);
    for (let i = 0; i < 100 && !held.mock.calls.length; i++) await new Promise(y => setTimeout(y, 5));
    const replay = a.raw("hub_room_handoff", input);   // waits in the operation's queue behind the first call
    await new Promise(y => setTimeout(y, 50)); change(); release();
    await first; return JSON.parse(((await replay).content as { text: string }[])[0]!.text);
  };
  expect((await race(() => rig!.db.prepare("INSERT INTO hub_mcp_room_policy(room_id,enabled) VALUES(?,0) ON CONFLICT(room_id) DO UPDATE SET enabled=0").run(w.roomId))).ok).toBe(false);
  rig!.db.prepare("UPDATE hub_mcp_room_policy SET enabled=1 WHERE room_id=?").run(w.roomId);
  expect(await race(() => rig!.db.prepare("DELETE FROM hub_room_members WHERE id=?").run(me.id))).toMatchObject({ ok: false, code: "not-found" });
});

it("any refusal after the reservation with no receipt gives the operation and budget back; a committed receipt survives a later failure (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(); await w.allowOwnAgents();
  afterPreflight(() => rig!.db.prepare("UPDATE hub_group_rooms SET archived=1 WHERE id=?").run(w.roomId));
  expect((await a.raw("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() })).isError).toBe(true);
  expect(w.posts()).toEqual([]); expect(w.agentMembers()).toEqual([]);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({ n: 0 }); expect(budget()).toEqual({ n: 0 });
  rig!.db.prepare("UPDATE hub_group_rooms SET archived=0 WHERE id=?").run(w.roomId);
  const real = HubGroupRooms.prototype.handoff, operationId = randomUUID();
  vi.spyOn(HubGroupRooms.prototype, "handoff").mockImplementationOnce(async function (this: HubGroupRooms, ...args: Parameters<HubGroupRooms["handoff"]>) { await real.apply(this, args); throw new Error("lost after commit"); });
  const out = await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId });
  expect(out).toMatchObject({ ok: true, status: "handed-off" });
  expect(rig!.db.prepare("SELECT message_id FROM hub_mcp_calls WHERE operation_id=?").get(operationId)).toEqual({ message_id: out.messageId });
  expect(w.posts()).toHaveLength(1); expect(budget()).toEqual({ n: 1 });
});

it("a replay after the person left and rejoined (history since joining) no longer shows the earlier handoff (Prism #4980)", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(), input = { room: w.roomId, agent: e.id, brief: BRIEF, operationId: randomUUID() }; await w.allowOwnAgents();
  expect((await a.call("hub_room_handoff", input)).ok).toBe(true);
  const me = rig!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(w.roomId, personKeyString(w.member)) as { id: string };
  expect((await rig!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.roomId}/members/${me.id}`)).status).toBe(200);
  expect((await rig!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/members`, { kind: "person", id: personKeyString(w.member) })).status).toBe(200);
  expect(await a.call("hub_room_handoff", input)).toMatchObject({ ok: false, code: "not-found" });
});
