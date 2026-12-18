import Database from "better-sqlite3";
import { HubCatalogService } from "../src/hub/catalog.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubMcpAuth, HUB_MCP_APP_IDLE } from "../src/hub/mcp/auth.js";
import { it, expect, vi } from "vitest";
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
    expect((await view({ ...asker, csrf: "x".repeat(64) })).status).toBe(403);
    const read = vi.spyOn(HubCore.prototype, "readDirectory");
    expect((await rig.call(asker,"POST",path,{person:{...target.person,realm:"wrong"}})).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ eligible:true, person:rig.people.get("other")!.person });
    expect((await view(asker)).status).toBe(404);
    read.mockRestore();
    const elsewhere = await rig.call(asker, "POST", path, { person:rig.people.get("other")!.person.key });
    expect(elsewhere.json.agents).toEqual([]);
    expect((await view(other)).json).toEqual({ name: "Example", login: "owner", department: "Design", email: "owner@example.test",
      accessRequest: { reason: null }, self: false, fleetConnected: true, appConnected: false, agents: [] });
    expect((await view(asker)).json.agents).toEqual([{ id: exposureId, name: "Atlas" }]);
    expect((await view(own)).json.self).toBe(true);
    const room = (await rig.call(await rig.signIn("admin"), "POST", "/hub/v1/rooms", { name: "Team", people: [personKeyString(owner.person.key), personKeyString(rig.people.get("asker")!.person.key)] })).json.room.id;
    const detail = (await rig.call(asker, "GET", "/hub/v1/rooms/" + room)).json;
    const member = detail.members.find((m: {name: string}) => m.name === "Example").id;
    expect((await rig.call(asker, "POST", path, { room, member })).json).toEqual((await view(asker)).json);
    expect((await rig.call(other, "POST", path, { room, member })).status).not.toBe(200);
    const request = { room, member, days: 7, need: "Check a draft" };
    expect((await rig.call(other, "POST", "/hub/v1/access-requests", request)).status).not.toBe(200);
    expect((await rig.call(asker, "POST", "/hub/v1/access-requests", request)).status).toBe(200);
    // Invalidate just the final projection, after successful lookup and catalog reads.
    const original = HubCatalogService.prototype.withVisible;
    for (const change of ["session", "membership"]) {
      const wrap = vi.spyOn(HubCatalogService.prototype, "withVisible");
      wrap.mockImplementationOnce(function (this: HubCatalogService, ctx, use, options) {
        return original.call(this,ctx,(rows,db) => {
          if (change === "session") ctx.isCurrent = () => false;
          else db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND id=?").run(room,member);
          return use(rows,db);
        },options);
      });
      const response = await rig.call(asker, "POST", path, { room, member });
      expect(response.status).not.toBe(200);
      expect(response.json).not.toHaveProperty("agents");
      wrap.mockRestore();
    }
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
  } finally { vi.restoreAllMocks(); await rig.close(); }
}, 30000);

it("counts only a current authorization for the exact person, resource and epoch", () => {
  const db = new Database(":memory:");
  const now = 2 * HUB_MCP_APP_IDLE;
  const auth = new HubMcpAuth({ deps:{config:{webOrigin:"https://hub.example.test"}}, directoryEpoch:2, now:() => now } as unknown as HubCore);
  try {
    db.exec("CREATE TABLE hub_mcp_apps(person,state,resource,directory_epoch,created_at,seen_at)");
    db.prepare("INSERT INTO hub_mcp_apps VALUES(?,?,?,?,?,?)").run("p","active",auth.resource,2,0,now);
    expect(auth.hasConnectedApp("p",db)).toBe(true);
    expect(auth.hasConnectedApp("q",db)).toBe(false);
    for (const [field,value] of Object.entries({state:"revoked",resource:"other",directory_epoch:1,seen_at:now-HUB_MCP_APP_IDLE,created_at:now+1})) {
      db.exec("BEGIN");
      db.prepare("UPDATE hub_mcp_apps SET "+field+"=?").run(value);
      expect(auth.hasConnectedApp("p",db),field).toBe(false);
      db.exec("ROLLBACK");
    }
  } finally { db.close(); }
});
