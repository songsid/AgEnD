/** Real local TLS/WSS and production member inbox; no native/model execution. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { hubRig } from "./helpers/hub-rig.js";
import { HubSocket } from "../src/hub/socket.js";
import { hubWelcomeCapabilities } from "../src/hub/server.js";
import { createHubPairingNoticeInbox, HUB_PAIRING_INBOX_MIGRATION } from "../src/hub/member/pairing-notices.js";
import { HUB_OPTIONAL_CAPABILITIES, HUB_PAIRING_NOTICE_REVIEW_CAPABILITY } from "../src/hub/protocol.js";
import type { HubPairingNotice } from "../src/hub/types.js";

const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });
const notice = (): HubPairingNotice & { source: "group" } => ({ id: randomUUID(), fleetId: randomUUID(), generation: 1, label: "My laptop", at: Date.now(), source: "group", revoked: false });
describe("pairing notices negotiate before any new wire frame", () => {
  it("new/new retains a real delivered notice before the matching ACK travels back", async () => {
    const r = await hubRig(); rigs.push(r); const profile = await r.pair(); HUB_PAIRING_INBOX_MIGRATION.up(r.db);
    const inbox = createHubPairingNoticeInbox({ db: r.db, current: () => true, now: Date.now,
      audit: { appendInTransaction: () => { expect(r.db.inTransaction).toBe(true); } } });
    const c = r.client(async (frame, link) => { if (frame.type === "pairing.notice") await inbox.receive(frame.payload, link); });
    await c.value.start(); const n = notice();
    await r.server.send(profile.fleetId, { v: 1, type: "pairing.notice", requestId: n.id, linkEpoch: c.state.link!.linkEpoch, payload: n });
    await vi.waitFor(() => expect(r.received.some(f => f.type === "pairing.notice-ack" && f.payload.id === n.id)).toBe(true));
    expect(inbox.list()).toEqual([n]); expect(c.state.link!.features.has("pairing-notices-v1")).toBe(true);
  });
  it("manual notices use v2 and stay off a v1-only member's strict wire", async () => {
    const r = await hubRig(); rigs.push(r); const profile = await r.pair(); HUB_PAIRING_INBOX_MIGRATION.up(r.db);
    const inbox = createHubPairingNoticeInbox({ db: r.db, current: () => true, now: Date.now, audit: { appendInTransaction: () => {} } });
    const older = r.client(undefined, undefined, ["welcome-caps-v1", "pairing-notices-v1"]); await older.value.start();
    const n: HubPairingNotice = { ...notice(), source: "manual" };
    await expect(r.server.send(profile.fleetId, { v: 1, type: "pairing.notice-v2", requestId: n.id, linkEpoch: older.state.link!.linkEpoch, payload: n })).rejects.toThrow("incompatible");
    await older.value.close();
    const fresh = r.client(async (frame, link) => { if (frame.type === "pairing.notice-v2") await inbox.receive(frame.payload, link); }); await fresh.value.start();
    await r.server.send(profile.fleetId, { v: 1, type: "pairing.notice-v2", requestId: n.id, linkEpoch: fresh.state.link!.linkEpoch, payload: n });
    await vi.waitFor(() => expect(inbox.list()).toEqual([n]));
    expect(fresh.state.link!.features.has("pairing-notices-v2")).toBe(true);
  });
  it.each(["old-member", "old-hub"] as const)("%s stays usable, with no notice or ACK on the wire", async version => {
    const sent: unknown[] = [], original = HubSocket.prototype.send;
    vi.spyOn(HubSocket.prototype, "send").mockImplementation(function(this: HubSocket<any, any>, frame: unknown) { sent.push(frame); return original.call(this, frame); });
    const r = await hubRig(version === "old-hub" ? { serverCapabilities: [] } : {}); rigs.push(r);
    const profile = await r.pair(), c = r.client(undefined, undefined, version === "old-member" ? [] : undefined); await c.value.start();
    const n = notice();
    await expect(r.server.send(profile.fleetId, { v: 1, type: "pairing.notice", requestId: n.id, linkEpoch: c.state.link!.linkEpoch, payload: n })).rejects.toThrow("incompatible");
    expect(c.state.link!.features.has("pairing-notices-v1")).toBe(false);
    const operationId = randomUUID();
    await expect(c.value.authorize({ messageId: randomUUID(), operationId, exposureRevision: 1, phase: "begin" })).resolves.toMatchObject({ operationId });
    expect(sent.filter((f: any) => f.type === "pairing.notice" || f.type === "pairing.notice-ack")).toEqual([]);
  });
});

it("keeps notice review out of a legacy welcome even when the Hub offers it", () => {
  const review = HUB_PAIRING_NOTICE_REVIEW_CAPABILITY;
  const legacy = ["welcome-caps-v1", "pairing-notices-v1"];
  const configured = [...legacy, review];
  expect(hubWelcomeCapabilities(configured, legacy)).toEqual(legacy);
  expect(hubWelcomeCapabilities(configured, [legacy[0]!, review])).toEqual(legacy);
  expect(hubWelcomeCapabilities(configured, [...legacy, review])).toEqual(configured);
});

it("delivers a review over a negotiated TLS link and acks it only after inbox persistence", async () => {
  const caps = [...HUB_OPTIONAL_CAPABILITIES, HUB_PAIRING_NOTICE_REVIEW_CAPABILITY];
  const r = await hubRig({ serverCapabilities: caps }); rigs.push(r);
  const profile = await r.pair();
  HUB_PAIRING_INBOX_MIGRATION.up(r.db);
  const inbox = createHubPairingNoticeInbox({ db: r.db, current: () => true, now: Date.now, audit: { appendInTransaction: () => {} } });
  const old = r.client(undefined, undefined, HUB_OPTIONAL_CAPABILITIES);
  await old.value.start();
  const n = notice();
  const reviewFrame = (epoch: number) => ({ v: 1 as const, type: "pairing.notice-reviewed" as const, requestId: n.id, linkEpoch: epoch, payload: { id: n.id } });
  await expect(r.server.send(profile.fleetId, reviewFrame(old.state.link!.linkEpoch))).rejects.toThrow("incompatible");
  await old.value.close();
  const fresh = r.client(async (frame, link) => {
    if (frame.type === "pairing.notice") await inbox.receive(frame.payload, link);
    if (frame.type === "pairing.notice-reviewed") await inbox.receiveReview(frame.payload.id, link);
  }, undefined, caps);
  await fresh.value.start();
  const link = fresh.state.link!;
  const missing = randomUUID();
  await r.server.send(profile.fleetId, {
    ...reviewFrame(link.linkEpoch), requestId: missing, payload: { id: missing },
  });
  await vi.waitFor(() => expect(r.received).toContainEqual(expect.objectContaining({
    type: "pairing.notice-review-ack", linkEpoch: link.linkEpoch, payload: { id: missing },
  })));
  expect(inbox.list()).toEqual([]);
  const operationId = randomUUID();
  await expect(fresh.value.authorize({ messageId: randomUUID(), operationId, exposureRevision: 1, phase: "begin" }))
    .resolves.toMatchObject({ operationId });
  expect(fresh.state.link).toBe(link);
  expect(link.current()).toBe(true);
  await r.server.send(profile.fleetId, { v: 1, type: "pairing.notice", requestId: n.id, linkEpoch: link.linkEpoch, payload: n });
  await vi.waitFor(() => expect(inbox.list()).toEqual([n]));
  await r.server.send(profile.fleetId, reviewFrame(link.linkEpoch));
  await vi.waitFor(() => expect(r.received).toContainEqual(expect.objectContaining({ type: "pairing.notice-review-ack", payload: { id: n.id } })));
  expect(inbox.list()).toEqual([{ ...n, reviewed: true }]);
});
