import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import type { SecretTarget } from "../src/hub/secret-transfer.js";

it("binds a confirmed system line to the original room exactly once across restart", async () => {
  const r = await s3bRig({ realAudit: true });
  let rooms = new HubGroupRooms(new HubCore(r.httpDeps, r.sql));
  try {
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
    const lines = async (id: string) => (await r.call(a, "GET", "/hub/v1/rooms/" + id + "/messages")).json.messages
      .filter((row: { system?: { kind: string } }) => row.system?.kind === "secret-sent");
    rooms.bindSecret(operation, target);
    rooms.confirmSecret(operation, target, { state: "unknown" }, () => true);
    rooms.confirmSecret(operation, target, stored, () => false);
    rooms.confirmSecret(operation, { ...target, conversation: other }, stored, () => true);
    rooms.confirmSecret(operation, { ...target, membership: 2 }, stored, () => true);
    const direct = randomUUID();
    rooms.bindSecret(direct, { ...target, source: "direct" });
    rooms.confirmSecret(direct, target, stored, () => true);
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
