import { it, expect } from "vitest";
import { hubPreviewRig } from "./helpers/hub-preview-rig.js";
import { personKeyString } from "../src/hub/identity.js";

it("person pages project only actionable agents and resolve room IDs for current members", async () => {
  const rig = await hubPreviewRig();
  try {
    const owner = rig.people.get("owner")!;
    Object.assign(owner.person, { displayName: "Example", department: "Design", email: "owner@example.test" });
    const { owner: own, asker, other, exposureId, grant } = await rig.htmlWorld("<p>demo</p>");
    const path = "/hub/v1/person", target = { person: owner.person.key };
    const view = (browser: typeof own) => rig.call(browser, "POST", path, target);
    expect((await rig.call(null, "POST", path, target)).status).toBe(401);
    expect((await view(other)).json).toEqual({ name: "Example", login: "owner", department: "Design", email: "owner@example.test",
      accessRequest: { owner: owner.person.key, reason: null }, self: false, fleetConnected: true, appConnected: false, agents: [] });
    expect((await view(asker)).json.agents).toEqual([{ id: exposureId, name: "Atlas" }]);
    expect((await view(own)).json.self).toBe(true);
    const room = (await rig.call(await rig.signIn("admin"), "POST", "/hub/v1/rooms", { name: "Team", people: [personKeyString(owner.person.key), personKeyString(rig.people.get("asker")!.person.key)] })).json.room.id;
    const detail = (await rig.call(asker, "GET", "/hub/v1/rooms/" + room)).json;
    const member = detail.members.find((m: {name: string}) => m.name === "Example").id;
    expect((await rig.call(asker, "POST", path, { room, member })).json).toEqual((await view(asker)).json);
    expect((await rig.call(other, "POST", path, { room, member })).status).not.toBe(200);
    expect((await rig.call(own, "POST", path, { self: true })).json).toEqual((await view(own)).json);
    const share = (paused: boolean, sharingEpoch: number) => rig.call(own, "POST", `/hub/v1/exposures/${exposureId}/sharing`, { revision: 1, sharingEpoch, paused });
    expect((await share(true, 0)).status).toBe(200);
    expect((await view(asker)).json.agents).toEqual([]);
    expect((await share(false, 1)).status).toBe(200);
    expect((await view(asker)).json.agents).toHaveLength(1);
    const mine = (await rig.call(own, "GET", "/hub/v1/exposures")).json.mine;
    const current = mine.find((e: { id: string }) => e.id === exposureId).grants.find((g: { id: string }) => g.id === grant.id);
    expect((await rig.call(own, "DELETE", `/hub/v1/grants/${grant.id}?revision=${current.revision}`)).status).toBe(200);
    expect((await view(asker)).json.agents).toEqual([]);
    owner.eligible = false;
    expect((await view(asker)).status).not.toBe(200);
  } finally { await rig.close(); }
}, 30000);
