/** Owned HTTP/SQLite only: no Fleet catalog can cancel a question any more (S-345); a member's lapse check is never new consent. */
import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { HubRoomPostAdapter, isShareLapsed } from "../src/hub/member/room-post.js";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_AGENT_CATALOG_LAPSE_CAPABILITY } from "../src/hub/agent-catalog-model.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });
async function world() {
  const r = rig = await s3bRig();
  const owner = r.admin, asker = r.addPerson("asker", "Asker"), fleetId = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, s => {
    s.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  const link = r.link(fleetId, owner, 1, ["welcome-caps-v1", "room-ask-v1", "agent-catalog-v1", "exposure-request-v1", HUB_AGENT_CATALOG_LAPSE_CAPABILITY]);
  r.http.memberConnected!(link);
  const exposureId = randomUUID();
  const snapshot = async (revision: number) => r.http.receive(r.frame("exposure.snapshot", { revision, exposures: [{ id: exposureId, fleetId, owner,
    displayName: "Notes", revision, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  await snapshot(1);
  const o = await r.signIn("admin"), a = await r.signIn("asker");
  const group = await r.call(o, "POST", "/hub/v1/rooms", { name: "Planning", people: [personKeyString(asker)] });
  expect(group.status).toBe(200); const groupId = group.json.room.id;
  expect((await r.call(o, "POST", `/hub/v1/rooms/${groupId}/members`, { kind: "agent", id: exposureId })).status).toBe(200);
  const grant = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
  expect(grant.status).toBe(200);
  const direct = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id });
  expect(direct.status).toBe(200); const directId = direct.json.room.id;
  let report = 0;
  const catalog = async (lapsed: boolean, revision = 1) => r.http.receive(r.frame("agent.catalog", { enabled: true, requests: true, revision: String(++report).padStart(64, "0"), agents: [{
    instance: "notes", displayName: "Notes", description: "Takes notes", avatar: null, kind: "agent", general: false, shareable: true,
    exposure: { id: exposureId, revision, state: "published", ...(lapsed ? { lapsed: true } : {}) },
  }] }, link) as never, link);
  const ask = async (room: string) => r.call(a, "POST", `/hub/v1/rooms/${room}/messages`, { text: "What is next?", mentions: room === groupId ? [exposureId] : [], idempotencyKey: randomUUID() });
  return { r, o, a, groupId, directId, catalog, ask, snapshot, exposureId, link, grant };
}
it("refuses a catalog that claims a lapse as incompatible, so it cancels no question", async () => {
  const w = await world();
  await expect(w.catalog(true)).rejects.toMatchObject({ code: "incompatible" });
  await expect(w.catalog(false, 2)).rejects.toMatchObject({ code: "incompatible" });
  const group = await w.ask(w.groupId), direct = await w.ask(w.directId);
  expect(group.status).toBe(200);
  expect(direct.json.receipt).toMatchObject({ stage: "queued" });
  expect(direct.json.receipt.reasonCode).toBeUndefined();
  expect(w.r.sent.filter(s => s.frame.type === "room.ask")).toHaveLength(1);
});
it("backend switch: real incarnation rotation exposes the owner notice and room-tool cause; consent never follows", async () => {
  const home = mkdtempSync(join(tmpdir(), "agend-share-lapse-")), fm = new FleetManager(home);
  const db = new Database(":memory:");
  try {
    const manager = fm as any;
    manager.fleetConfig = { instances: { notes: { backend: "claude-code", working_directory: home }, unchanged: { backend: "codex", working_directory: home } } };
    const consent = { agent: "notes", token: manager.hubAgentToken("notes") }, unchanged = manager.hubAgentToken("unchanged");
    const committed = { consentId: "synthetic-consent", exposure: { state: "published" } };
    const lapsed = () => isShareLapsed("notes", committed, consent, manager.hubAgentToken("notes"));
    expect(lapsed()).toBe(false);
    manager.fleetConfig.instances.notes.backend = "codex"; manager.observeHubAgentIncarnations();
    expect(lapsed()).toBe(true); expect(manager.hubAgentToken("unchanged")).toBe(unchanged);
    const needs = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined,
      hubShareLapses: [{ agent: "notes", key: manager.hubAgentToken("notes"), since: 1000 }] });
    expect(needs).toMatchObject([{ instance: "notes", reason: "hub_share_lapsed" }]);
    const tools = new HubRoomPostAdapter({ db, binding: "synthetic", encryptionKey: Buffer.alloc(32, 7), current: () => true,
      local: () => null, lapsed });
    const caller = { agent: "notes", current: () => true };
    for (const result of [await tools.rooms(caller), await tools.members(caller, "Planning"), await tools.people(caller, "Owner"),
      await tools.post(caller, { room: "Planning", text: "Hello", operationId: randomUUID() })]) {
      expect(result).toMatchObject({ ok: false, code: "share_needs_reshare", message: expect.stringContaining("backend") });
    }
    manager.fleetConfig.instances.notes.backend = "claude-code"; manager.observeHubAgentIncarnations();
    expect(lapsed()).toBe(true); // A→B→A is a third incarnation; an old consent never revives.
  } finally { db.close(); fm.stormWindow.shutdown(); rmSync(home, { recursive: true, force: true }); }
});
