/** #5914: a shared preview link opens only while the person who shared it could still open that answer. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { previewShareWorld } from "./helpers/hub-preview-share-world.js";
import { personKeyString } from "../src/hub/identity.js";

describe("who a shared link still opens for", () => {
  let w: Awaited<ReturnType<typeof previewShareWorld>>;
  beforeAll(async () => { w = await previewShareWorld(); }, 30_000);
  afterAll(() => w?.rig.close());

  it("opens a one-to-one answer and a room answer, also after the sharer signed out", async () => {
    expect((await w.rig.call(w.sample.asker, "DELETE", "/hub/v1/session")).status).toBe(200);
    expect(await w.rig.previewShareAccess(w.direct)).toBe("open");
    expect(await w.rig.previewShareAccess(w.group)).toBe("open");
  });

  it.each([
    ["the account is turned off", "direct", "UPDATE hub_people SET status='disabled' WHERE person=?", "UPDATE hub_people SET status='active' WHERE person=?", "sharer"],
    ["the account is turned off (room)", "group", "UPDATE hub_people SET status='disabled' WHERE person=?", "UPDATE hub_people SET status='active' WHERE person=?", "sharer"],
    ["the agent is no longer shared with them", "direct", "UPDATE hub_grants SET state='revoked' WHERE id=?", "UPDATE hub_grants SET state='active' WHERE id=?", "grant"],
    ["the agent is no longer shared at all", "direct", "UPDATE hub_exposures SET state='withdrawn' WHERE id=?", "UPDATE hub_exposures SET state='published' WHERE id=?", "exposure"],
    ["the agent is no longer shared at all (room)", "group", "UPDATE hub_exposures SET state='withdrawn' WHERE id=?", "UPDATE hub_exposures SET state='published' WHERE id=?", "exposure"],
    ["the chat is closed", "direct", "UPDATE hub_rooms SET state='closed' WHERE id=?", "UPDATE hub_rooms SET state='active' WHERE id=?", "direct"],
    ["the question is deleted", "direct", "UPDATE hub_messages SET deleted_at=1 WHERE id=?", "UPDATE hub_messages SET deleted_at=NULL WHERE id=?", "message"],
    ["the answer is deleted", "direct", "UPDATE hub_messages SET answer_deleted_at=1 WHERE id=?", "UPDATE hub_messages SET answer_deleted_at=NULL WHERE id=?", "message"],
    ["the question is deleted (room)", "group", "UPDATE hub_room_posts SET deleted_at=1 WHERE id=?", "UPDATE hub_room_posts SET deleted_at=NULL WHERE id=?", "ask"],
    ["the answer is deleted (room)", "group", "UPDATE hub_room_posts SET deleted_at=1 WHERE id=?", "UPDATE hub_room_posts SET deleted_at=NULL WHERE id=?", "reply"],
    ["they can no longer see that far back", "group", "UPDATE hub_room_members SET joined_sequence=2 WHERE id=?", "UPDATE hub_room_members SET joined_sequence=0 WHERE id=?", "member"],
    ["the room is archived", "group", "UPDATE hub_group_rooms SET archived=1 WHERE id=?", "UPDATE hub_group_rooms SET archived=0 WHERE id=?", "room"],
  ] as const)("ends when %s", async (_name, kind, sql, undo, id) => {
    expect(await w.during(sql, undo, w.ids[id], w[kind])).toBe("ended");
    expect(await w.rig.previewShareAccess(w[kind]), "put back").toBe("open");
  });

  it("ends when they leave the room", async () => {
    expect(await w.during("UPDATE hub_room_members SET subject=subject||'0' WHERE id=?",
      `UPDATE hub_room_members SET subject='${w.ids.sharer}' WHERE id=?`, w.ids.member, w.group)).toBe("ended");
  });

  it.each(["direct", "group"] as const)("a paused agent doesn't end it: the answer can still be read (%s)", async kind => {
    expect(await w.during("UPDATE hub_exposures SET sharing_paused=1, sharing_epoch=sharing_epoch+1 WHERE id=?",
      "UPDATE hub_exposures SET sharing_paused=0 WHERE id=?", w.ids.exposure, w[kind])).toBe("open");
  });

  it("ends when sharing is turned off, or limited to other people; naming the sharer keeps it", async () => {
    await w.save({ enabled: false });
    expect(await w.rig.previewShareAccess(w.direct)).toBe("ended");
    const other = personKeyString(w.rig.people.get("other")!.person.key);
    await w.save({ enabled: true, everyone: false, subjects: [{ kind: "person", id: other, name: "other" }] });
    expect(await w.rig.previewShareAccess(w.direct)).toBe("ended");
    await w.save({ subjects: [{ kind: "person", id: w.ids.sharer, name: "asker" }] });
    expect(await w.rig.previewShareAccess(w.direct)).toBe("open");
    await w.save({ everyone: true, subjects: [] });
  });

  it.each([["sharer", "direct"], ["sharer", "group"], ["owner", "direct"]] as const)("an unreachable directory means later, not the end: the %s has to be looked up again (%s)", async (who, kind) => {
    w.rig.directoryDown(true);
    try {
      expect(await w.during("UPDATE hub_people SET status='unknown' WHERE person=?", "DELETE FROM hub_people WHERE 0 AND person=?", w.ids[who], w[kind]).catch(e => e)).toBe("later");
    } finally { w.rig.directoryDown(false); }
    expect(await w.rig.previewShareAccess(w[kind]), "reachable again").toBe("open");
  });

  it("a Hub that is stopping ends nothing", async () => {
    w.rig.fence();
    expect(await w.rig.previewShareAccess(w.direct)).toBe("later");
  });
});
