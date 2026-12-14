import { randomUUID } from "node:crypto";
import * as catalog from "../src/hub/catalog.js";
import { expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import type { SecretTarget } from "../src/hub/secret-transfer.js";

async function setup(r: Awaited<ReturnType<typeof s3bRig>>) {
  const a = await r.signIn("admin");
  const link = r.link(randomUUID(), r.admin, 1, ["welcome-caps-v1", "room-ask-v1", "room-post-v1", "room-history-v1"]);
  const exposure = randomUUID();
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposure, fleetId: link.fleetId,
    owner: r.admin, displayName: "Guide", revision: 1, state: "published", dataViewId: "agent",
    allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const create = async (name: string) => (await r.call(a, "POST", "/hub/v1/rooms", { name, agents: [exposure] })).json.room.id;
  const conversation = await create("First"), other = await create("Second");
  const target: SecretTarget = { issuer: randomUUID(), realm: r.admin.realm, person: r.admin.objectId, membership: 1,
    fleet: link.fleetId, agent: "atlas", generation: randomUUID(), exposure, source: "room", conversation, authorization: 1, setting: 1 };
  const operation = randomUUID();
  const stored = { state: "stored", level: "top_secret", revision: randomUUID(), savedAt: Date.now() } as const;
  return { a, link, exposure, conversation, other, target, operation, stored };
}

it("binds a confirmed system line to the original room exactly once across restart", async () => {
  const r = await s3bRig({ realAudit: true });
  let rooms = new HubGroupRooms(new HubCore(r.httpDeps, r.sql));
  try {
    const { a, link, exposure, conversation, other, target, operation, stored } = await setup(r);
    const lines = async (id: string) => (await r.call(a, "GET", "/hub/v1/rooms/" + id + "/messages")).json.messages
      .filter((row: { system?: { kind: string } }) => row.system?.kind === "secret-sent");
    rooms.bindSecret(operation, target);
    rooms.confirmSecret(operation, target, { state: "unknown" }, () => true);
    rooms.confirmSecret(operation, target, stored, () => false);
    rooms.confirmSecret(operation, { ...target, conversation: other }, stored, () => true);
    rooms.confirmSecret(operation, { ...target, membership: 2 }, stored, () => true);
    rooms.confirmSecret(operation, { ...target, setting: 2 }, stored, () => true);
    const direct = randomUUID();
    rooms.bindSecret(direct, { ...target, source: "direct" });
    rooms.confirmSecret(direct, target, stored, () => true);
    rooms.confirmSecret(direct, { ...target, source: "direct" }, stored, () => true);
    expect(await lines(conversation)).toEqual([]);
    expect(await lines(other)).toEqual([]);
    rooms.close();
    await r.restartHttp();
    rooms = new HubGroupRooms(new HubCore(r.httpDeps, r.sql));
    const reconnected = { ...target, authorization: 2 };
    rooms.confirmSecret(operation, reconnected, stored, () => true);
    rooms.confirmSecret(operation, reconnected, stored, () => true);
    const history = await lines(conversation);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ author: { kind: "system" }, text: "Hub Admin sent a secret to Guide",
      system: { kind: "secret-sent", name: "Hub Admin", agent: "Guide" }, mentions: [] });
    expect(JSON.stringify(history)).not.toContain(operation);
    expect(history[0]).not.toHaveProperty("idempotencyKey");
    expect(history[0]).not.toHaveProperty("reference");

    // Human-visible only, including when an agent explicitly requests past messages.
    const path = "/hub/v1/rooms/" + conversation + "/messages";
    const post = (replyTo?: string) => r.call(a, "POST", path, { text: "ordinary", mentions: [], replyTo, idempotencyKey: randomUUID() });
    expect((await post()).status).toBe(200);
    const page = await rooms.agentHistory({ room: conversation, exposureId: exposure }, link);
    if (!page.ok) throw Error(page.code);
    expect(page.messages.map(m => m.text)).toContain("ordinary");
    expect(page.messages.map(m => m.id)).not.toContain(history[0].id);
    expect((await post(history[0].id)).status).toBe(404);

    // A late receipt must not create a notice after the recipient leaves.
    const late = randomUUID();
    rooms.bindSecret(late, target);
    expect(r.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?")
      .run(conversation, exposure).changes).toBe(1);
    rooms.confirmSecret(late, target, stored, () => true);
    expect(await lines(conversation)).toHaveLength(1);
  } finally { rooms.close(); await r.close(); }
}, 30_000);

it.each(["sender left", "room gone", "archived", "wrong fleet", "personal", "paused"])(
  "skips the notice without disrupting confirmation when %s", async reason => {
    const r = await s3bRig({ realAudit: true });
    const rooms = new HubGroupRooms(new HubCore(r.httpDeps, r.sql));
    try {
      const { target, operation, stored, exposure, conversation } = await setup(r);
      if (reason === "wrong fleet") target.fleet = randomUUID();
      if (reason === "room gone") target.conversation = randomUUID();
      rooms.bindSecret(operation, target);
      if (reason === "sender left") expect(r.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND kind='person'").run(conversation).changes).toBe(1);
      if (reason === "archived") r.db.prepare("UPDATE hub_group_rooms SET archived=1 WHERE id=?").run(conversation);
      if (reason === "paused") r.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(exposure);
      if (reason === "personal") {
        // Isolate the source-kind guard independently of the normal null fleet_id on personal rows.
        const row = catalog.readExposure(r.db, exposure)!;
        vi.spyOn(catalog, "readExposure").mockReturnValueOnce({ ...row, source_kind: "personal" });
      }
      expect(() => rooms.confirmSecret(operation, target, stored, () => true)).not.toThrow();
      expect(r.db.prepare("SELECT count(*) n FROM hub_room_secret_events").get()).toEqual({ n: 0 });
    } finally { vi.restoreAllMocks(); rooms.close(); await r.close(); }
  });

it("strips markup, control and bidi characters and caps both names at 48 code points", async () => {
  const r = await s3bRig({ realAudit: true });
  const rooms = new HubGroupRooms(new HubCore(r.httpDeps, r.sql));
  try {
    const { target, operation, stored, exposure, conversation, a } = await setup(r);
    const unsafe = (name: string) => "<" + name + ">\n\u202e@#" + "字".repeat(60);
    r.db.prepare("UPDATE hub_people SET display_name=?").run(unsafe("Alice"));
    r.db.prepare("UPDATE hub_room_people SET display_name=?").run(unsafe("Alice"));
    r.db.prepare("UPDATE hub_exposures SET display_name=? WHERE id=?").run(unsafe("Guide"), exposure);
    rooms.bindSecret(operation, target);
    rooms.confirmSecret(operation, target, stored, () => true);
    const page = await r.call(a, "GET", "/hub/v1/rooms/" + conversation + "/messages");
    expect(page.json.messages.at(-1).system).toEqual({ kind: "secret-sent", name: "Alice " + "字".repeat(42), agent: "Guide " + "字".repeat(42) });
  } finally { rooms.close(); await r.close(); }
});
