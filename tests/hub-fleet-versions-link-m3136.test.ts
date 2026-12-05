/** One owned local TLS/WSS compatibility packet; no live Fleet, directory or vendor calls. */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { hubRig } from "./helpers/hub-rig.js";
import { z } from "zod";
import { HUB_OWNER_MANAGE_CAPABILITY } from "../src/hub/owner-manage-model.js";
import { HUB_FLEET_UPDATE_CAPABILITY, HUB_OPTIONAL_CAPABILITIES } from "../src/hub/protocol.js";
const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { for (const r of rigs.splice(0)) await r.close(); });
it.each([false, true])("sends version values only to a reporting Hub (offer=%s), before reconciliation", async supported => {
  const r = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, ...(supported ? ["fleet-info-v1"] : [])],
    clientCapabilities: [...HUB_OPTIONAL_CAPABILITIES, "room-ask-v1", "room-post-v1"],
    clientInfo: { version: "2.4.0-beta.4", runsAsService: true } });
  rigs.push(r); await r.pair(); const c = r.client(); await c.value.start();
  const reports = r.received.filter(f => f.type === "fleet.info");
  expect(reports).toHaveLength(supported ? 1 : 0);
  if (supported) {
    expect(reports[0]!.payload).toEqual({ version: "2.4.0-beta.4", runsAsService: true });
    expect(r.received[0]!.type).toBe("fleet.info");
  } else {
    await expect(c.state.link!.send({ v: 1, type: "fleet.info", requestId: randomUUID(), linkEpoch: c.state.link!.linkEpoch,
      payload: { version: "2.4.0", runsAsService: false } })).rejects.toMatchObject({ code: "incompatible" });
  }
  expect(c.state.link!.current()).toBe(true);
});

it.each([false, true])("sends the owner management hint only with the Hub receiver offer (offer=%s)", async offered => {
  const r = await hubRig({
    serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, "fleet-info-v1", HUB_FLEET_UPDATE_CAPABILITY,
      ...(offered ? [HUB_OWNER_MANAGE_CAPABILITY] : [])],
    serverOwner: async () => ({ result: { ok: false, code: "unavailable", retryable: true } }),
    clientCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY],
    clientInfo: { version: "2.4.0", runsAsService: true },
    clientOwnerManage: true,
  });
  rigs.push(r); await r.pair(); const c = r.client(); await c.value.start();
  const reports = r.received.filter(f => f.type === "fleet.info");
  expect(reports).toHaveLength(1);
  const report = reports[0]!.payload;
  const oldSchema = z.strictObject({
    version: z.string(), runsAsService: z.boolean(), recommendations: z.literal(true).optional(), updatesAllowed: z.boolean().optional(),
  });
  if (offered) expect(report).toHaveProperty("ownerManage", true);
  else {
    expect(oldSchema.safeParse(report).success).toBe(true);
    await expect(c.state.link!.send({ v: 1, type: "fleet.info", requestId: randomUUID(), linkEpoch: c.state.link!.linkEpoch,
      payload: { version: "2.4.0", runsAsService: true, ownerManage: true } })).rejects.toMatchObject({ code: "incompatible" });
  }
});

it("drops an owner-management report at the Hub when the link received no offer", async () => {
  const r = await hubRig({
    serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, "fleet-info-v1"],
    clientInfo: { version: "2.4.0", runsAsService: false },
  });
  rigs.push(r);
  const profile = await r.pair();
  await r.client().value.start();
  expect(r.received.filter(f => f.type === "fleet.info")).toHaveLength(1);

  // Enter the server dispatcher for the authenticated link because the client also refuses this payload.
  const connection = r.server["connections"].get(profile.fleetId)!;
  await r.server["receive"]({
    v: 1, type: "fleet.info", requestId: randomUUID(), linkEpoch: connection.context.linkEpoch,
    payload: { version: "2.4.0", runsAsService: false, ownerManage: true },
  }, connection, r.store.read().revocationVersion);
  expect(r.received.filter(f => f.type === "fleet.info")).toHaveLength(1);
  expect(connection.context.current()).toBe(true);
});
