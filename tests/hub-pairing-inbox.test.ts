/** Real SQLite/local audit; inert negotiated links. No live member or native operations. */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubPairingNoticeInbox, HUB_PAIRING_INBOX_MIGRATION } from "../src/hub/member/pairing-notices.js";
import type { HubMemberLink } from "../src/hub/client.js";
import type { HubPairingNotice } from "../src/hub/types.js";

const dbs: Database.Database[] = [];
afterEach(() => { dbs.splice(0).forEach(db => db.close()); });
function setup(now = () => 100) {
  const db = new Database(":memory:"); dbs.push(db); HUB_PAIRING_INBOX_MIGRATION.up(db);
  let current = true;
  const audit = vi.fn(() => { if (!db.inTransaction) throw Error("audit outside transaction"); });
  const changed = vi.fn(() => { if (db.inTransaction) throw Error("notify before commit"); });
  const send = vi.fn(async () => { expect(db.inTransaction).toBe(false); expect(db.prepare("SELECT * FROM hub_pairing_notice_inbox").all()).toHaveLength(1); });
  const link: HubMemberLink = { current: () => current, features: new Set(["welcome-caps-v1", "pairing-notices-v1"]), linkEpoch: 1, revocationVersion: 1,
    profile: {} as HubMemberLink["profile"], endpoint: "https://hub.example.test:9443", exchange: async () => { throw Error("exchange not used"); }, send };
  const inbox = createHubPairingNoticeInbox({ db, current: () => current, now, audit: { appendInTransaction: audit }, changed });
  const notice: HubPairingNotice = { id: randomUUID(), fleetId: randomUUID(), generation: 1, label: "<script>text</script>", at: 100, source: "group", revoked: false };
  return { db, audit, changed, send, link, inbox, notice, fence: () => { current = false; } };
}
describe("member security notice retention before acknowledgement", () => {
  it("keeps every retained notice reachable after ACK, including older history beyond one hundred", async () => {
    const w=setup();w.send.mockImplementation(async()=>{});
    for(let i=0;i<101;i++) await w.inbox.receive({...w.notice,id:randomUUID(),label:`History ${i}`},w.link);
    expect(w.send).toHaveBeenCalledTimes(101);expect(w.inbox.list()).toHaveLength(101);
    expect(w.inbox.list().at(-1)?.label).toBe("History 0");
  });
  it("code provenance needs v3, retains before ACK, and a replay cannot substitute its code id", async () => {
    const w = setup(), notice = { ...w.notice, source: "code" as const, codeId: randomUUID() };
    const v2 = { ...w.link, features: new Set([...w.link.features, "pairing-notices-v2"]) };
    await expect(w.inbox.receive(notice, v2)).rejects.toThrow("incompatible"); expect(w.send).not.toHaveBeenCalled();
    const v3 = { ...v2, features: new Set([...v2.features, "pairing-notices-v3"]) };
    await w.inbox.receive(notice, v3); await w.inbox.receive(notice, v3); expect(w.audit).toHaveBeenCalledOnce(); expect(w.send).toHaveBeenCalledTimes(2);
    expect(w.inbox.list()).toEqual([notice]);
    await expect(w.inbox.receive({ ...notice, codeId: randomUUID() }, v3)).rejects.toThrow("conflict");
  });
  it("retains once before ACK, safely replays a lost ACK and persists across reader reconstruction", async () => {
    const w = setup(); await w.inbox.receive(w.notice, w.link); await w.inbox.receive(w.notice, w.link);
    expect(w.send).toHaveBeenCalledTimes(2); expect(w.audit).toHaveBeenCalledOnce(); expect(w.changed).toHaveBeenCalledTimes(2);
    const reopened = createHubPairingNoticeInbox({ db: w.db, current: () => true, now: () => 100, audit: { appendInTransaction: w.audit } });
    expect(reopened.list()).toEqual([w.notice]);
    expect(w.send.mock.calls[0]).toEqual([{ v: 1, type: "pairing.notice-ack", requestId: w.notice.id, linkEpoch: 1, payload: { id: w.notice.id } }]);
  });
  it("only permits monotonic revocation in a replay, never a different fleet, label or restored authority", async () => {
    const w = setup(); await w.inbox.receive(w.notice, w.link);
    await w.inbox.receive({ ...w.notice, revoked: true }, w.link);
    expect(w.inbox.list()).toEqual([{ ...w.notice, revoked: true }]); expect(w.audit).toHaveBeenCalledTimes(2);
    for (const changed of [{ ...w.notice }, { ...w.notice, revoked: true, label: "different" }, { ...w.notice, revoked: true, fleetId: randomUUID() }]) {
      await expect(w.inbox.receive(changed, w.link)).rejects.toThrow("conflict");
    }
    expect(w.send).toHaveBeenCalledTimes(2);
  });
  it("requires both negotiated capabilities and a live link before retaining or ACKing", async () => {
    const w = setup();
    for (const features of [new Set<string>(), new Set(["pairing-notices-v1"]), new Set(["welcome-caps-v1"])]) {
      await expect(w.inbox.receive(w.notice, { ...w.link, features })).rejects.toThrow("incompatible");
    }
    w.fence(); await expect(w.inbox.receive(w.notice, w.link)).rejects.toThrow();
    expect(w.send).not.toHaveBeenCalled(); expect(w.audit).not.toHaveBeenCalled();
  });
  it("rolls retention back and sends no ACK if required audit or the final binding fence fails", async () => {
    const a = setup(); a.audit.mockImplementationOnce(() => { throw Error("audit unavailable"); });
    await expect(a.inbox.receive(a.notice, a.link)).rejects.toThrow("audit unavailable"); expect(a.inbox.list()).toEqual([]); expect(a.send).not.toHaveBeenCalled();
    const b = setup(); b.audit.mockImplementationOnce(b.fence);
    await expect(b.inbox.receive(b.notice, b.link)).rejects.toThrow();
    expect(b.db.prepare("SELECT * FROM hub_pairing_notice_inbox").all()).toEqual([]); expect(b.send).not.toHaveBeenCalled();
  });
});

it("retains local and Hub reviews across reloads and independent notice retries", async () => {
  const w = setup();
  w.db.pragma("foreign_keys = ON");
  const reviewLink = { ...w.link, features: new Set([...w.link.features, "pairing-notice-review-v1"]) };
  expect(() => w.inbox.markReviewed(w.notice.id, () => true)).toThrow("not-found");
  w.send.mockImplementationOnce(async () => {
    expect(w.db.inTransaction).toBe(false);
    expect(w.inbox.list()).toEqual([]);
  });
  await w.inbox.receiveReview(w.notice.id, reviewLink);
  expect(w.inbox.list()).toEqual([]);
  expect(w.db.prepare("SELECT * FROM hub_pairing_notice_reviewed").all()).toEqual([]);
  expect(w.audit).not.toHaveBeenCalled();
  expect(w.changed).not.toHaveBeenCalled();
  expect(w.send).toHaveBeenCalledExactlyOnceWith({ v: 1, type: "pairing.notice-review-ack", requestId: w.notice.id, linkEpoch: 1, payload: { id: w.notice.id } });
  await w.inbox.receive(w.notice, w.link);
  await expect(w.inbox.receiveReview(w.notice.id, w.link)).rejects.toThrow("incompatible");
  expect(() => w.inbox.markReviewed(w.notice.id, () => false)).toThrow("stale");
  expect(w.inbox.list()).toEqual([w.notice]);
  w.inbox.markReviewed(w.notice.id, () => true);
  await w.inbox.receiveReview(w.notice.id, reviewLink);
  await w.inbox.receiveReview(w.notice.id, reviewLink);
  await w.inbox.receive({ ...w.notice, revoked: true }, w.link);
  const opened = createHubPairingNoticeInbox({ db: w.db, current: () => true, now: () => w.notice.at + 1, audit: { appendInTransaction: w.audit } });
  expect(opened.list()).toEqual([{ ...w.notice, revoked: true, reviewed: true }]);
  expect(w.send).toHaveBeenCalledTimes(5);
  expect(w.send).toHaveBeenCalledWith({ v: 1, type: "pairing.notice-review-ack", requestId: w.notice.id, linkEpoch: 1, payload: { id: w.notice.id } });
});

it("refuses to ACK a review whose retained notice does not match its id", async () => {
  const w = setup();
  const link = { ...w.link, features: new Set([...w.link.features, "pairing-notice-review-v1"]) };
  w.db.prepare("INSERT INTO hub_pairing_notice_inbox VALUES (?, ?)").run(
    w.notice.id, JSON.stringify({ ...w.notice, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
  );
  await expect(w.inbox.receiveReview(w.notice.id, link)).rejects.toThrow("uncertain");
  expect(w.send).not.toHaveBeenCalled();
  expect(w.audit).not.toHaveBeenCalled();
});

it("expires by join time only after review, including a late review from the Hub", async () => {
  let now = 100;
  const w = setup(() => now);
  w.send.mockImplementation(async () => {});
  await w.inbox.receive(w.notice, w.link);
  const second = { ...w.notice, id: randomUUID() };
  await w.inbox.receive(second, w.link);
  now += 30 * 86_400_000;
  w.inbox.markReviewed(second.id, w.link.current);
  expect(w.inbox.list()).toEqual([{ ...second, reviewed: true }, w.notice]);
  now++;
  expect(w.inbox.list()).toEqual([w.notice]);
  const link = { ...w.link, features: new Set([...w.link.features, "pairing-notice-review-v1"]) };
  await w.inbox.receiveReview(w.notice.id, link);
  await w.inbox.receiveReview(w.notice.id, link);
  expect(w.send).toHaveBeenCalledTimes(4);
  expect(w.db.prepare("SELECT * FROM hub_pairing_notice_reviewed").all()).toEqual([]);
  expect(w.db.prepare("SELECT * FROM hub_pairing_notice_inbox").all()).toEqual([]);
});

it("accepts a new notice above 1,024 retained rows only after review, without hiding older unread rows", async () => {
  const w = setup();
  w.send.mockImplementation(async () => {});
  await w.inbox.receive(w.notice, w.link);
  const insert = w.db.prepare("INSERT INTO hub_pairing_notice_inbox VALUES(?,?)");
  const review = randomUUID();
  for (let i = 1; i < 1024; i++) {
    const id = i === 1 ? review : randomUUID();
    insert.run(id, JSON.stringify({ ...w.notice, id }));
  }
  const next = { ...w.notice, id: randomUUID() };
  await expect(w.inbox.receive(next, w.link)).rejects.toThrow("backpressure");
  expect(w.send).toHaveBeenCalledOnce();
  w.inbox.markReviewed(review, w.link.current);
  await w.inbox.receive(next, w.link);
  await w.inbox.receive(next, w.link);
  const list = w.inbox.list();
  expect(list).toHaveLength(1024);
  expect(list[0]).toEqual(next);
  expect(list.at(-1)).toEqual(w.notice);
  expect(w.db.prepare("SELECT id FROM hub_pairing_notice_inbox").all()).toHaveLength(1025);
});
