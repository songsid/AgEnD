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
import { HubGroupRooms, HubRoomRefusal } from "../src/hub/rooms/service.js";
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
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text);
    const appId = (rig!.db.prepare("SELECT id FROM hub_mcp_apps WHERE client_id=?").get(clientId) as { id: string }).id;
    return { call, appId };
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
  expect(out).toMatchObject({ ok: true, operationId, status: "handed-off", room: { id: w.roomId, name: "Project" }, agent: { id: e.id, name: "Example Helper" } });
  expect(w.agentMembers()).toEqual([{ subject: e.id }]);
  const read = await a.call("hub_room_read", { room: w.roomId });
  const post = read.data.messages.find((m: { id: string }) => m.id === out.messageId);
  expect(post).toMatchObject({ text: `Handing this over to @Example Helper.\n\n${BRIEF}`, mentions: [e.id] });
  expect(rig!.db.prepare("SELECT app_id FROM hub_mcp_room_posts WHERE post_id=?").get(out.messageId)).toEqual({ app_id: a.appId });
  await expect.poll(() => w.asks().filter(q => q.exposureId === e.id).length).toBe(1);
  expect(w.asks()[0]!.text).toContain(BRIEF);
  expect(rig!.audits.filter(x => x.action === "room.agent-added")).toMatchObject([{ roomId: w.roomId, exposureId: e.id, codeId: a.appId }]);
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toEqual(out);
  link.alive = false;   // a replay reports the handoff that happened, even once the agent went offline
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toEqual(out);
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

it("the add right lost between the check and the add refuses the same way, with nothing posted and the operation free", async () => {
  const w = await world(), { e } = await w.agent(), a = await w.app(), operationId = randomUUID(); await w.allowOwnAgents();
  vi.spyOn(HubGroupRooms.prototype, "add").mockRejectedValueOnce(new HubRoomRefusal(403, "denied"));
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject({ ok: false, code: "add-agent-denied" });
  expect(w.posts()).toEqual([]); expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({ n: 0 });
  expect(await a.call("hub_room_handoff", { room: w.roomId, agent: e.id, brief: BRIEF, operationId })).toMatchObject({ ok: true, status: "handed-off" });
});
