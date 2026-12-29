/** #5914: share links up to 30 days: kept across a restart, ended at once by what costs the sharer the answer, and by nothing else. */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAGE, previewShareWorld } from "./helpers/hub-preview-share-world.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_PREVIEW_SHARE_LIMITS } from "../src/hub/preview-shares.js";

const DAY = 86_400_000;
let w: Awaited<ReturnType<typeof previewShareWorld>>;
beforeEach(async () => { w = await previewShareWorld(); }, 30_000);
afterEach(() => w?.rig.close());

const sql = (text: string, ...args: unknown[]) => w.rig.write(db => { expect(db.prepare(text).run(...args).changes).toBeGreaterThan(0); });
const stored = () => w.rig.write(db => ["hub_preview_shares", "hub_preview_share_pages"].map(table => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()));
const mine = async () => (await w.rig.call(await w.rig.signIn("asker"), "GET", "/hub/v1/preview-shares")).json.shares as { id: string; expiresAt: number }[];
const all = async () => (await w.rig.call(await w.rig.signIn("admin"), "GET", "/hub/v1/admin/preview-shares")).json.shares as { id: string }[];

describe("a link's time", () => {
  it("a 30-day link opens after the Hub restarts, with its expiry unchanged, and stops when that time comes", async () => {
    const link = await w.made(w.group, 43_200);
    expect(link.expiresAt - link.createdAt).toBe(30 * DAY);
    expect(await w.view(link.path)).toContain("Sample page");
    await w.rig.restart();
    expect(await w.view(link.path)).toContain("Sample page");
    expect(await mine()).toMatchObject([{ id: link.id, createdAt: link.createdAt, expiresAt: link.expiresAt, title: "Sample title", place: "Sample room", kind: "group" }]);
    expect(await all()).toMatchObject([{ id: link.id, sharer: "asker" }]);
    sql("UPDATE hub_preview_shares SET expires_at=?", Date.now() - 1);
    expect(await w.view(link.path)).toBe(404);
    expect([await mine(), await all()]).toEqual([[], []]);
    await w.rig.tidyPreviewShares();
    expect(stored()).toEqual([0, 0]);
  }, 30_000);

  it("with the preview address removed, a link's copy still goes when its time comes, and not before", async () => {
    const first = await w.made(w.group), second = await w.made(w.direct);
    delete w.rig.config.web;
    await w.rig.restart();
    sql("UPDATE hub_preview_shares SET expires_at=? WHERE id=?", Date.now() - 1, first.id);
    await w.rig.refreshEligibility();
    expect(stored()).toEqual([1, 1]);
    expect(w.rig.write(db => db.prepare("SELECT id FROM hub_preview_shares").pluck().all())).toEqual([second.id]);
  }, 30_000);

  it.each([15, 60, 480, 1440, 4320, 10_080, 43_200])("%i minutes is a choice", async minutes => {
    const link = await w.made(w.group, minutes);
    expect(link.expiresAt - link.createdAt).toBe(minutes * 60_000);
  });

  it("a link to a one-to-one answer ends with the sharer's own access at the latest", async () => {
    const until = w.rig.write(db => db.prepare("SELECT expires_at FROM hub_grants WHERE id=?").pluck().get(w.ids.grant));
    expect((await w.made(w.direct, 43_200)).expiresAt).toBe(until);
  });

  it("the administrator's limit refuses longer links and shortens the ones there are; raising it gives nothing back", async () => {
    const long = await w.made(w.group, 43_200), short = await w.made(w.group, 60);
    await w.save({ maxMinutes: 10_080 });
    expect((await mine()).map(share => [share.id, share.expiresAt])).toEqual([[short.id, short.expiresAt], [long.id, long.createdAt + 7 * DAY]]);
    const refused = await w.share(w.group, 43_200);
    expect([refused.status, refused.json.code]).toEqual([400, "duration"]);
    await w.save({ maxMinutes: 43_200 });
    expect((await mine()).at(-1)!.expiresAt).toBe(long.createdAt + 7 * DAY);
    await w.save({ maxMinutes: 15 });
    expect((await mine()).map(share => share.expiresAt).sort()).toEqual([long.createdAt + 15 * 60_000, short.createdAt + 15 * 60_000]);
  });
});

describe("what ends a link", () => {
  // Erased in the same transaction, before anyone opens it.
  it.each([
    ["the answer is deleted", "direct", "UPDATE hub_messages SET answer_deleted_at=1 WHERE id=?", "message"],
    ["the question is deleted", "direct", "UPDATE hub_messages SET deleted_at=1, deleted_answer=1 WHERE id=?", "message"],
    ["the answer is deleted (room)", "group", "UPDATE hub_room_posts SET deleted_at=1 WHERE id=?", "reply"],
    ["the question is deleted (room)", "group", "UPDATE hub_room_posts SET deleted_at=1 WHERE id=?", "ask"],
    ["the sharer leaves the room", "group", "DELETE FROM hub_room_members WHERE id=?", "member"],
    ["the sharer's account is turned off", "direct", "UPDATE hub_people SET status='disabled' WHERE person=?", "sharer"],
    ["the sharer's account is turned off (room)", "group", "UPDATE hub_people SET status='disabled' WHERE person=?", "sharer"],
  ] as const)("%s: its copy of the page goes at once", async (_name, kind, change, id) => {
    const link = await w.made(w[kind], 1440), frame = (await w.read(link.path)).text.match(/\/p\/f\/[\w-]{43}/)![0];
    sql(change, w.ids[id]);
    expect(stored()).toEqual([0, 0]);
    expect([(await w.read(frame, true)).status, await w.view(link.path)]).toEqual([404, 404]);
  });

  // Marked, so the lists follow without an open; an open asks by itself.
  it.each([
    ["the agent is no longer shared with them", "direct", "UPDATE hub_grants SET state='revoked' WHERE id=?", "UPDATE hub_grants SET state='active' WHERE id=?", "grant"],
    ["the agent is no longer shared at all", "direct", "UPDATE hub_exposures SET state='withdrawn' WHERE id=?", "UPDATE hub_exposures SET state='published' WHERE id=?", "exposure"],
    ["the agent is no longer shared at all (room)", "group", "UPDATE hub_exposures SET state='withdrawn' WHERE id=?", "UPDATE hub_exposures SET state='published' WHERE id=?", "exposure"],
    ["the chat is closed", "direct", "UPDATE hub_rooms SET state='closed' WHERE id=?", "UPDATE hub_rooms SET state='active' WHERE id=?", "direct"],
    ["the room is archived", "group", "UPDATE hub_group_rooms SET archived=1 WHERE id=?", "UPDATE hub_group_rooms SET archived=0 WHERE id=?", "room"],
    ["they can no longer see that far back", "group", "UPDATE hub_room_members SET joined_sequence=2 WHERE id=?", "UPDATE hub_room_members SET joined_sequence=0 WHERE id=?", "member"],
  ] as const)("%s: it doesn't open, and stays ended when that is undone", async (_name, kind, change, undo, id) => {
    const opened = await w.made(w[kind], 1440), frame = (await w.read(opened.path)).text.match(/\/p\/f\/[\w-]{43}/)![0];
    sql(change, w.ids[id]);
    expect([(await w.read(frame, true)).status, await w.view(opened.path)]).toEqual([404, 404]);
    expect(stored()).toEqual([0, 0]);
    sql(undo, w.ids[id]);
    expect(await w.view(opened.path)).toBe(404);
    await w.made(w[kind], 1440);
    sql(change, w.ids[id]);
    await w.rig.tidyPreviewShares();
    expect(stored(), "nobody opened it").toEqual([0, 0]);
  });

  it("turning sharing off ends every link; limiting who may share ends only the links of those who no longer may", async () => {
    const other = personKeyString(w.rig.people.get("other")!.person.key), ask = randomUUID(), reply = randomUUID(), member = randomUUID();
    w.rig.write((db, put) => {
      db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'member',0)").run(member, w.ids.room, other);
      const post = db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,
        digest,mentions,created_at,answer_to,stage) VALUES (?,?,?,?,?,?,?,?,'digest','[]',?,?,?)`);
      post.run(ask, w.ids.room, 3, "person", member, other, "other", put({ question: "A page?" }), Date.now(), null, null);
      post.run(reply, w.ids.room, 4, "agent", w.ids.exposure, w.ids.owner, "Atlas", put({ question: "```html\n<p>Their page</p>\n```" }), Date.now(), ask, "answered");
    });
    const ours = await w.made(w.group), theirs = await w.made({ ...w.group, answer: reply }, 60, w.sample.other);
    await w.save({ everyone: false, subjects: [{ kind: "person", id: other, name: "other" }] });
    expect((await all()).map(share => share.id)).toEqual([theirs.id]);
    expect([await w.view(ours.path), await w.view(theirs.path)]).toEqual([404, expect.stringContaining("Their page")]);
    await w.save({ enabled: false });
    expect(stored()).toEqual([0, 0]);
    await w.save({ enabled: true, everyone: true, subjects: [] });
    expect([await w.view(ours.path), await w.view(theirs.path)]).toEqual([404, 404]);
  });

  it("turning sharing off ends a link even while the directory doesn't answer", async () => {
    const link = await w.made(w.group);
    sql("UPDATE hub_people SET status='unknown' WHERE person=?", w.ids.sharer);
    w.rig.directoryDown(true);
    await w.save({ enabled: false });
    expect(stored()).toEqual([0, 0]);
    w.rig.directoryDown(false);
    await w.save({ enabled: true });
    expect(await w.view(link.path)).toBe(404);
  });

  it("a link stopped while the Hub is still asking about its sharer shows nothing", async () => {
    const link = await w.made(w.group), links = w.rig.previewShares() as { access: (source: Parameters<typeof w.rig.previewShareAccess>[0]) => Promise<string> }, ask = links.access;
    links.access = async source => { const answer = await ask(source); sql("DELETE FROM hub_preview_shares WHERE id=?", link.id); return answer; };
    expect((await w.read(link.path)).status).toBe(404);
  });

  it("M-5863: a shared page is stopped also when that can't be recorded", async () => {
    const link = await w.made(w.group);
    w.rig.write(db => { db.exec("CREATE TRIGGER no_stop BEFORE INSERT ON hub_audit WHEN NEW.action='preview-share.stopped' BEGIN SELECT RAISE(ABORT, 'refused'); END"); });
    expect((await w.rig.call(w.admin, "DELETE", `/hub/v1/admin/preview-shares/${link.id}`)).status).toBe(200);
    expect(await w.view(link.path)).toBe(404);
  });
  it("the sharer and an administrator can each stop it; nobody else can", async () => {
    const first = await w.made(w.group), second = await w.made(w.direct);
    expect((await w.rig.call(w.sample.other, "DELETE", `/hub/v1/preview-shares/${first.id}`)).status).toBe(404);
    const frame = (await w.read(first.path)).text.match(/\/p\/f\/[\w-]{43}/)![0];
    expect((await w.rig.call(w.sample.asker, "DELETE", `/hub/v1/preview-shares/${first.id}`)).status).toBe(200);
    expect((await w.read(frame, true)).status, "a page about to be shown").toBe(404);
    expect((await w.rig.call(w.admin, "DELETE", `/hub/v1/admin/preview-shares/${second.id}`)).status).toBe(200);
    expect([await w.view(first.path), await w.view(second.path), ...stored()]).toEqual([404, 404, 0, 0]);
    expect((await w.rig.call(w.admin, "DELETE", `/hub/v1/admin/preview-shares/${second.id}`)).status).toBe(404);
  });
});

describe("what doesn't end a link", () => {
  it.each(["direct", "group"] as const)("the Hub's retention time removing the reply, also after a restart (%s)", async kind => {
    const link = await w.made(w[kind], 1440);
    w.rig.write(db => { db.exec("DELETE FROM hub_audit_content"); });
    expect((await w.share(w[kind])).status, "a new link needs the reply").toBe(404);
    expect(await w.view(link.path)).toContain("Sample page");
    await w.rig.restart();
    await w.rig.tidyPreviewShares(true);
    expect(await w.view(link.path)).toContain("Sample page");
  });

  it("the sharer signing out, or the agent being paused", async () => {
    const link = await w.made(w.direct);
    expect((await w.rig.call(w.sample.asker, "DELETE", "/hub/v1/session")).status).toBe(200);
    sql("UPDATE hub_exposures SET sharing_paused=1, sharing_epoch=sharing_epoch+1 WHERE id=?", w.ids.exposure);
    await w.rig.tidyPreviewShares(true);
    expect(await w.view(link.path)).toContain("Sample page");
  });

  it("a directory that doesn't answer: the reader is told to try later", async () => {
    const link = await w.made(w.group);
    sql("UPDATE hub_people SET status='unknown' WHERE person=?", w.ids.sharer);
    w.rig.directoryDown(true);
    const now = await w.read(link.path);
    expect([now.status, now.headers["retry-after"]]).toEqual([503, "60"]);
    expect(now.text).toContain("can't be opened right now");
    expect(now.text).not.toContain("Sample");
    await w.rig.tidyPreviewShares(true);
    w.rig.directoryDown(false);
    expect((await w.read(link.path)).status, "not asked again within the minute").toBe(503);
    await w.rig.tidyPreviewShares(true);
    expect(await w.view(link.path)).toContain("Sample page");
  });

  it("group permissions switched off for the whole Hub: nothing is shown, nothing ends, and readers don't fill the audit", async () => {
    await w.rig.close();
    const group = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", ctx = { requestId: randomUUID(), current: () => true };
    w = await previewShareWorld({ groups: [group] });
    const administrator = w.rig.people.get("admin")!.person.key;
    const policy = (state: "enabled" | "suspended", allow = ["ask_agents", "publish_agents", "pair_fleet"]) => { const store = w.rig.groupPolicy() as unknown as { read(): object; replace(next: object, by: object, ctx: object): void };
      store.replace({ ...store.read(), state, groups: [{ group: { realm: "corp", objectId: group }, dn: "CN=Everyone,DC=example,DC=test", allow, maxFleets: 5 }] }, administrator, ctx); };
    const checks = (result: string) => w.rig.write(db => db.prepare("SELECT COUNT(*) FROM hub_audit WHERE action LIKE 'group-policy.%' AND result=?").pluck().get(result)) as number;
    policy("enabled");
    // What switching permissions on records for an agent that was already shared.
    const resource = { kind: "exposure", id: w.ids.exposure, revision: 1, owner: w.rig.people.get("owner")!.person.key };
    sql("INSERT INTO hub_group_resources(resource_key,body,source,state,revision) VALUES(?,?,'manual','active',1)", JSON.stringify(["exposure", resource.id, 1]), JSON.stringify(resource));
    const link = await w.made(w.direct), allowed = checks("allowed");
    for (let n = 0; n < 5; n++) expect(await w.view(link.path)).toContain("Sample page");
    expect(checks("allowed"), "five opens").toBe(allowed);
    policy("suspended");
    const refused = checks("denied");
    for (let n = 0; n < 5; n++) expect((await w.read(link.path)).status).toBe(503);
    expect(checks("denied") - refused, "five tries, asked about once").toBeLessThanOrEqual(1);
    await w.rig.tidyPreviewShares(true);
    expect(await mine()).toMatchObject([{ id: link.id }]);
    policy("enabled");
    await w.rig.tidyPreviewShares(true);
    expect(await w.view(link.path)).toContain("Sample page");
    policy("enabled", ["publish_agents", "pair_fleet"]);
    expect(await w.view(link.path), "a decision about this person does end it").toBe(404);
  }, 60_000);
});

describe("what the Hub stores", () => {
  it("no address, title, name or page in the clear, and a copy opens only as the link it was made for", async () => {
    const link = await w.made(w.group), other = await w.made(w.direct), token = link.path.slice(3);
    const rows = w.rig.write(db => [db.prepare("SELECT * FROM hub_preview_shares").all(), db.prepare("SELECT * FROM hub_preview_share_pages").all()].flat() as Record<string, unknown>[]);
    expect(rows).toHaveLength(4);
    for (const value of rows.flatMap(row => Object.values(row))) {
      const text = Buffer.isBuffer(value) ? value.toString("latin1") : String(value);
      for (const secret of [token, "Sample title", "Sample page", "Sample room", "asker"]) expect(text).not.toContain(secret);
    }
    w.rig.write(db => {
      const [a, b] = [link.id, other.id].map(id => db.prepare("SELECT nonce, body FROM hub_preview_share_pages WHERE share=?").get(id) as { nonce: Buffer; body: Buffer });
      db.prepare("UPDATE hub_preview_share_pages SET nonce=?, body=? WHERE share=?").run(b!.nonce, b!.body, link.id);
      expect(a!.body.equals(b!.body)).toBe(false);
    });
    expect(await w.view(link.path)).toBe(503);
    expect(await w.view(other.path)).toBe(PAGE);
  });

  it("holds 20 links for one person, 200 in all and 512 MB of pages", async () => {
    expect(HUB_PREVIEW_SHARE_LIMITS).toEqual({ perPerson: 20, perHub: 200, pageBytes: 8 * 1024 * 1024, totalBytes: 512 * 1024 * 1024 });
    const fill = (count: number, owner: (n: number) => string, bytes = 1) => w.rig.write(db => {
      db.exec("DELETE FROM hub_preview_shares");
      const add = db.prepare(`INSERT INTO hub_preview_shares(id,token_hash,owner,kind,room,question,answer,exposure,created_at,expires_at,bytes,info_nonce,info)
        VALUES(?,?,?,'group','r','q','a','e',?,?,?,x'00',x'00')`);
      for (let n = 0; n < count; n++) add.run(`x${n}`, `t${n}`, owner(n), Date.now(), Date.now() + DAY, bytes);
    });
    const code = async () => { const r = await w.share(w.group); return r.status === 201 ? "made" : r.json.code; };
    fill(19, () => w.ids.sharer); expect([await code(), await code()]).toEqual(["made", "too_many"]);
    fill(199, n => `p${n}`); expect([await code(), await code()]).toEqual(["made", "full"]);
    fill(64, n => `p${n}`, 8 * 1024 * 1024); expect(await code()).toBe("full");
    sql("UPDATE hub_preview_shares SET expires_at=1"); expect(await code(), "ended links hold no room").toBe("made");
  });
});
