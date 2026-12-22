import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { HUB_UI_MODULES } from "../src/hub/http/compose.js";
import { HUB_FLEET_INFO_CAPABILITY } from "../src/hub/fleet-info.js";
import { personKeyString } from "../src/hub/identity.js";
import { freezeRetiredPersonalExposures } from "../src/hub/personal/retirement.js";
import { FEATURES, rigs, world } from "./helpers/hub-owner-manage-world.js";

afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.close();
});

it("retires personal agents without rewriting Fleet exposures, grants, pauses or expiry dates", async () => {
  const w = await world();
  const grant = await w.grant();
  expect(grant).toHaveProperty("grantId");
  expect(await w.call(w.link, "sharing", { exposureId: w.e1, revision: 1, sharingEpoch: 0, paused: true }, randomUUID())).toEqual({});
  const { db } = w.r;
  const agent = randomUUID(), exposure = randomUUID();
  db.prepare("INSERT INTO hub_personal_agents(id,owner,machine_id,cli,created_at,updated_at) VALUES(?,?,?,'codex',?,?)")
    .run(agent, personKeyString(w.owner), randomUUID(), w.now(), w.now());
  db.prepare(`INSERT INTO hub_exposures(id,owner,display_name,revision,state,updated_at,source_kind,personal_agent_id)
    VALUES(?,?,?,3,'published',?,'personal',?)`).run(exposure, personKeyString(w.owner), "Example personal agent", w.now(), agent);

  const fleetRows = () => db.prepare("SELECT * FROM hub_exposures WHERE source_kind='fleet' ORDER BY id").all();
  const grants = () => db.prepare("SELECT * FROM hub_grants ORDER BY id").all();
  const before = { exposures: fleetRows(), grants: grants() };
  freezeRetiredPersonalExposures(db);
  const personal = db.prepare("SELECT state,frozen_through FROM hub_exposures WHERE id=?").get(exposure);
  expect(personal).toEqual({ state: "frozen", frozen_through: 3 });
  freezeRetiredPersonalExposures(db);
  expect({ exposures: fleetRows(), grants: grants() }).toEqual(before);
  expect(await w.call(w.link, "view", {})).toMatchObject({ exposures: [{ id: w.e1, state: "paused" }] });
});

it("keeps the pointer shell and New chat endpoint and removes browser sharing operations", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner");
  const reader = await w.r.signIn("reader");
  expect(await w.grant()).toHaveProperty("grantId");
  const legacyApps = await fetch(`${w.r.base}/ui/hub?view=ai-apps`, { redirect: "manual" });
  expect(legacyApps.status).toBe(302);
  expect(legacyApps.headers.get("location")).toBe("/ui/hub/exposures?section=ai-apps");
  for (const path of ["/ui/hub/exposures", "/ui/hub/exposures?agent=old&grant=1", "/ui/hub/exposures?section=ai-apps", "/ui/hub/personal-agent"]) {
    expect((await w.r.call(owner, "GET", path)).status).toBe(200);
  }
  expect((await w.r.call(reader, "GET", "/hub/v1/exposures")).json.askable).toEqual([
    expect.objectContaining({ exposure: expect.objectContaining({ id: w.e1 }) }),
  ]);
  // M-4225: who may ask, Pause and recent questions are back on the Hub (hub-owner-who-may-ask-m4225); sharing an agent stays in Fleet.
  for (const [method, path] of [
    ["GET", "/hub/v1/me/agents"], ["POST", "/hub/v1/me/agent-sharing"],
    ["POST", `/hub/v1/exposures/${w.e1}/freeze`], ["GET", "/hub/v1/admin/personal-agents"],
  ]) {
    expect((await w.r.call(owner, method, path)).status).toBe(404);
  }
  expect(await w.r.call(owner, "POST", "/hub/v1/me/personal-agent/enrollment")).toMatchObject({
    status: 410, json: { code: "hubPointer.personalRetired" },
  });
  expect(hubLinkCapabilities(w.r.http)).not.toEqual(expect.arrayContaining(["agent-catalog-v1"]));
  expect(hubLinkCapabilities(w.r.http)).not.toContain("exposure-request-v1");
  expect(hubLinkCapabilities(w.r.http)).not.toContain("agent-catalog-lapse-v1");
  expect(HUB_UI_MODULES).not.toContain("hub-my-agents.js");
});

it("reports whether each owned Fleet supports shared-agent management and retains offline reports", async () => {
  const w = await world();
  const browser = await w.r.signIn("owner");
  const reader = await w.r.signIn("reader");
  const features = [...FEATURES, HUB_FLEET_INFO_CAPABILITY];
  let connected = true;
  const link = { ...w.r.link(w.fleetId, w.owner, 1, features), current: () => connected };
  const report = (ownerManage?: true) => w.r.http.receive(w.r.frame("fleet.info", {
    version: "2.4.0", runsAsService: false, ...(ownerManage ? { ownerManage } : {}),
  }, link), link);
  const fleets = async () => (await w.r.call(browser, "GET", "/hub/v1/me/fleets")).json.fleets;
  w.r.http.memberConnected!(link);
  w.link2.alive = false;
  expect(await fleets()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: w.fleetId, connected: true, ownerManage: null }),
    expect.objectContaining({ id: w.fleet2, connected: false, ownerManage: null }),
  ]));
  await report();
  expect(await fleets()).toContainEqual(expect.objectContaining({ id: w.fleetId, connected: true, ownerManage: false }));
  await report(true);
  expect(await fleets()).toContainEqual(expect.objectContaining({ id: w.fleetId, connected: true, ownerManage: true }));
  connected = false;
  expect(await fleets()).toContainEqual(expect.objectContaining({ id: w.fleetId, connected: false, ownerManage: true }));
  const older = w.r.link(w.fleetId, w.owner, 2, FEATURES);
  w.r.http.memberConnected!(older);
  expect(await fleets()).toContainEqual(expect.objectContaining({ id: w.fleetId, connected: true, ownerManage: false }));
  expect((await w.r.call(reader, "GET", "/hub/v1/me/fleets")).json.fleets).toEqual([]);
});

it("M-5221: each owned Fleet carries the generation that revoking it needs", async () => {
  const w = await world(), browser = await w.r.signIn("owner");
  const listed = (await w.r.call(browser, "GET", "/hub/v1/me/fleets")).json.fleets;
  expect(listed.length).toBeGreaterThan(0);
  const stored = w.r.store.read().fleets;
  for (const row of listed) expect(row.generation).toBe(stored.find(f => f.id === row.id)!.generation);
});

it("shows only the owner's unexpired pairings and names the ones that have a Fleet label", async () => {
  const w = await world();
  const owner = await w.r.signIn("owner"), reader = await w.r.signIn("reader"), admin = await w.r.signIn("admin");
  const create = async () => {
    const offered = await w.r.call(admin, "POST", "/hub/v1/admin/pairings", { login: "owner" });
    expect(offered.status).toBe(200);
    return w.r.pairing.pair({ code: offered.json.code });
  };
  const manual = await create(), named = await create(), expired = await create();
  w.r.store.mutate({ requestId: randomUUID(), at: w.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.pairings.find(row => row.id === named.pairingId)!.automatic = {
      label: "Sample Fleet", initiatingSessionId: randomUUID(),
    };
    state.pairings.find(row => row.id === expired.pairingId)!.expiresAt = w.now();
  });
  const response = await w.r.call(owner, "GET", "/hub/v1/pairings");
  expect(response.status).toBe(200);
  expect(response.json.pairings).toEqual([
    { id: manual.pairingId, fingerprint: manual.fingerprint, expiresAt: manual.expiresAt, ownerConfirmed: false, adminApproved: false, kind: "manual" },
    { id: named.pairingId, fingerprint: named.fingerprint, expiresAt: named.expiresAt, ownerConfirmed: false, adminApproved: false, kind: "quick", label: "Sample Fleet" },
  ]);
  expect((await w.r.call(reader, "GET", "/hub/v1/pairings")).json.pairings).toEqual([]);
});
