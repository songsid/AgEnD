import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubRoomsService } from "../src/hub/rooms.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { HUB_ELIGIBILITY_STALE_MS } from "../src/hub/kept-age.js";
import { personKeyString } from "../src/hub/identity.js";
import { advanceHubSessionEpoch } from "../src/hub/session-epoch.js";
import { createRoomStreamAuthority, installRoomStreamTriggers, sqliteRoomStreamVersion } from "../src/hub/http/stream-authority.js";
import { HUB_DIRECTORY_SETTINGS_MIGRATION } from "../src/hub/settings-directory-decision.js";
import { HUB_WEB_ADDRESS_MIGRATION } from "../src/hub/settings-web-address-decision.js";
import { HUB_MEMBER_ADDRESS_MIGRATION } from "../src/hub/settings-member-address-decision.js";

let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { vi.restoreAllMocks(); await r?.close(); r = undefined; });
async function world(mounted = false, now = Date.now) {
  r = await s3bRig({ realAudit: mounted, now }); const owner = r.addPerson("owner", "Owner"), asker = r.addPerson("asker", "Asker");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  let held = true;
  if (mounted) {
    for (const migration of [HUB_DIRECTORY_SETTINGS_MIGRATION, HUB_WEB_ADDRESS_MIGRATION, HUB_MEMBER_ADDRESS_MIGRATION]) migration.up(r.db);
    r.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed" },
      state => { state.fleets.push({ id: fleetId, owner, generation: 1, status: "active", credentialHash: null }); });
    const authority = createRoomStreamAuthority({ dataVersion: sqliteRoomStreamVersion(r.db), now,
      held: () => held, retired: vi.fn() });
    expect(installRoomStreamTriggers(r.db, authority)).toBe(true);
    r.httpDeps.roomStreamAuthority = () => authority;
    await r.restartHttp();
  }
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Synthetic", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const granted = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
  const opened = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id }); expect(opened.status).toBe(200);
  const text = "protected direct event", asked = await r.call(a, "POST", `/hub/v1/rooms/${opened.json.room.id}/messages`, { text, idempotencyKey: randomUUID() }); expect(asked.status).toBe(200);
  const receipt = () => r!.http.receive(r!.frame("receipt", { messageId: asked.json.id, contentDigest: createHash("sha256").update(text).digest("hex"), stage: "delivered", sequence: 1, at: Date.now() }, link) as never, link);
  return { o, a, owner, asker, loseLease() { held = false; }, grantId: granted.json.grant.id, roomId: opened.json.room.id, messageId: asked.json.id, receipt, text };
}
async function openedStream(cookie: string) {
  const stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 3000);
  const response = await fetch(`${r!.base}/hub/v1/rooms/events`, { headers: { Cookie: cookie }, signal: stop.signal }); expect(response.status).toBe(200);
  const reader = response.body!.getReader(), first = await reader.read(); expect(first.done).toBe(false);
  return { reader, cleanup() { clearTimeout(deadline); stop.abort(); } };
}
it.each(["grant-revoked", "grant-expired", "room-held", "grant-inactive", "asker-disabled", "owner-disabled", "session-epoch"] as const)("a message event after %s emits no protected data and closes naturally", async change => {
  const w = await world(), stream = await openedStream(w.a.cookie);
  try {
    switch (change) {
      case "grant-revoked": expect((await r!.fixtureRevokeGrant(w.o, w.grantId, 1)).status).toBe(200); break;
      case "grant-expired": r!.db.prepare("UPDATE hub_grants SET expires_at=0 WHERE id=?").run(w.grantId); break;
      case "room-held": r!.db.prepare("UPDATE hub_rooms SET state='held' WHERE id=?").run(w.roomId); break;
      case "grant-inactive": r!.db.prepare("UPDATE hub_grants SET state='revoked' WHERE id=?").run(w.grantId); break;
      case "asker-disabled": r!.setEligible("asker", false); await r!.refreshPerson("asker"); break;
      case "owner-disabled": r!.setEligible("owner", false); await r!.refreshPerson("owner"); break;
      case "session-epoch": break; // Advance while the queued message projection awaits eligibility below.
    }
    // Durable peer receipt evidence must not revive a viewer's authority. It generates the actual message branch.
    if (change === "session-epoch") {
      let entered!: () => void, release!: () => void;
      const inside = new Promise<void>(resolve => { entered = resolve; }), blocked = new Promise<void>(resolve => { release = resolve; });
      r!.forgetEligibility("asker");                 // M-4143: no kept answer, so the projection reads the directory
      const eligibility = r!.directory.checkEligibility.bind(r!.directory); let once = false;
      r!.directory.checkEligibility = async key => { if (key.objectId === w.asker.objectId && !once) { once = true; entered(); await blocked; } return eligibility(key); };
      const receipt = w.receipt();
      try { await inside; r!.db.transaction(() => advanceHubSessionEpoch(r!.db, 0)).immediate(); }
      finally { release(); }
      await receipt;
    } else await w.receipt();
    let output = "", ended = false;
    while (true) { const chunk = await stream.reader.read(); if (chunk.done) { ended = true; break; } output += new TextDecoder().decode(chunk.value); }
    expect(ended).toBe(true); expect(output).not.toContain(w.text); expect(output).not.toMatch(/event: message\.(?:added|updated)/);
  } finally { stream.cleanup(); }
});
it.each([false, true])("the exact-message reader stays inside the existing bounded backpressure retry: %s", async persistent => {
  const w = await world(), stream = await openedStream(w.a.cookie);
  // M-3955: the stream reads its message outside the polling allowance (readStreamMessage); a directory read can still push back.
  const original = HubRoomsService.prototype.readStreamMessage; let calls = 0;
  vi.spyOn(HubRoomsService.prototype, "readStreamMessage").mockImplementation(async function (this: HubRoomsService, ...args: Parameters<typeof original>) {
    if (args[2] === w.messageId) { calls++; if (persistent || calls === 1) throw new HubProtocolError("backpressure"); }
    return original.apply(this, args);
  });
  try {
    await w.receipt(); let output = "", ended = false;
    while (!output.includes(w.text)) { const chunk = await stream.reader.read(); if (chunk.done) { ended = true; break; } output += new TextDecoder().decode(chunk.value); }
    if (persistent) { expect(ended).toBe(true); expect(calls).toBe(4); expect(output).not.toContain(w.text); }
    else { expect(ended).toBe(false); expect(calls).toBe(2); expect(output).toContain("event: message.updated"); }
  } finally { stream.cleanup(); }
});
it("keeps one canonical room proof for a message and a separate fresh view for unread", async () => {
  const w = await world(), stream = await openedStream(w.a.cookie);
  const original = HubRoomsService.prototype.view; let views = 0;
  vi.spyOn(HubRoomsService.prototype, "view").mockImplementation(function (this: HubRoomsService, ...args: Parameters<typeof original>) { views++; return original.apply(this, args); });
  try {
    await w.receipt(); let output = "";
    while (!output.includes("event: unread.changed")) { const chunk = await stream.reader.read(); expect(chunk.done).toBe(false); output += new TextDecoder().decode(chunk.value); }
    expect(output).toContain("event: message.updated"); expect(output).toContain(w.text);
    expect(views).toBe(1); // Only unread needs a fresh view. The message projects its authorized snapshot.
  } finally { stream.cleanup(); }
});

it("uses the checked asker on submit and one proof for history plus its room projection", async () => {
  const view = vi.spyOn(HubRoomsService.prototype, "view");
  const w = await world();
  const path = "/hub/v1/rooms/" + w.roomId + "/messages";
  view.mockClear();
  const sent = await r!.call(w.a, "POST", path, { text: "Second", idempotencyKey: randomUUID() });
  expect(sent.status).toBe(200);
  expect(view).not.toHaveBeenCalled();
  const page = await r!.call(w.a, "GET", path);
  expect(page.status).toBe(200);
  expect(page.json.room.id).toBe(w.roomId);
  expect(page.json.messages.some((m: { text: string }) => m.text === w.text)).toBe(true);
  expect(view).not.toHaveBeenCalled();
});

it("closes without a frame at the owner's eligibility deadline even after renewal", async () => {
  let now = Date.now();
  const w = await world(true, () => now), hub = r!;
  const cutoff = now + 1000;
  hub.db.prepare("UPDATE hub_people SET last_checked_at=? WHERE person=?")
    .run(cutoff - HUB_ELIGIBILITY_STALE_MS, personKeyString(w.owner));
  const enroll = vi.spyOn(hub.httpDeps.roomStreamAuthority!()!, "enroll");
  const stream = await openedStream(w.a.cookie);
  try {
    const index = enroll.mock.calls.findIndex(([, proof]) => proof.direct?.room === w.roomId);
    expect(index).toBeGreaterThanOrEqual(0);
    const result = enroll.mock.results[index]!;
    if (result.type !== "return" || !result.value) throw Error("Expected a direct proof");
    const direct = result.value;
    const session = enroll.mock.calls.find(([, proof]) => !proof.direct)![1];
    expect(session.deadline).toBeGreaterThan(cutoff);
    now = cutoff - 1;
    expect(direct.current()).toBe(true);
    direct.renew(session.deadline);
    now = cutoff;
    await w.receipt();
    expect((await stream.reader.read()).done).toBe(true);
    expect((await hub.call(w.a, "GET", "/hub/v1/session")).status).toBe(200);
  } finally { stream.cleanup(); }
});

it("projects the receipt and unread update through the enrolled viewer on open and reconnect", async () => {
  const w = await world(true);
  const first = await openedStream(w.a.cookie);
  first.cleanup();
  const stream = await openedStream(w.a.cookie);
  const direct = vi.spyOn(HubRoomsService.prototype, "streamDirect");
  const fallback = vi.spyOn(HubRoomsService.prototype, "readStreamMessage");
  try {
    await w.receipt();
    let wire = "";
    while (!wire.includes("event: unread.changed")) {
      const chunk = await stream.reader.read();
      expect(chunk.done).toBe(false);
      wire += new TextDecoder().decode(chunk.value);
    }
    expect(wire).toContain("event: message.updated");
    expect(wire).toContain(w.text);
    expect(direct.mock.calls.some(args => args[3] === w.messageId)).toBe(true);
    expect(fallback).not.toHaveBeenCalled();
  } finally { stream.cleanup(); }
});

it.each(["grant", "lease", "fleet", "version", "viewer", "session", "owner", "room", "exposure"] as const)(
  "does not write projected bytes after losing %s immediately before delivery", async change => {
    const w = await world(true), stream = await openedStream(w.a.cookie);
    const hub = r!, original = HubRoomsService.prototype.streamDirect;
    let narrowed = false;
    vi.spyOn(HubRoomsService.prototype, "streamDirect").mockImplementation(function (this: HubRoomsService, ctx, binding, current, id, deliver) {
      return original.call(this, ctx, binding, current, id, (room, entries, check) => {
        if (id === w.messageId) {
          switch (change) {
            case "grant": hub.db.prepare("UPDATE hub_grants SET state='revoked' WHERE id=?").run(w.grantId); break;
            case "lease": w.loseLease(); break;
            case "fleet": hub.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed" },
              state => { state.fleets[0]!.generation++; }); break;
            case "version": hub.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed" },
              state => { state.revocationVersion++; }); break;
            case "viewer": hub.db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(binding.room.asker); break;
            case "session": hub.db.exec("UPDATE hub_sessions SET state='ended'"); break;
            case "owner": hub.db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(binding.ownerId); break;
            case "room": hub.db.prepare("UPDATE hub_rooms SET state='held' WHERE id=?").run(w.roomId); break;
            case "exposure": hub.db.prepare("UPDATE hub_exposures SET sharing_paused=1 WHERE id=?").run(binding.room.exposure_id); break;
          }
          narrowed = true;
        }
        deliver(room, entries, check);
      });
    });
    try {
      await w.receipt();
      let wire = "";
      for (;;) {
        const chunk = await stream.reader.read();
        if (chunk.done) break;
        wire += new TextDecoder().decode(chunk.value);
      }
      expect(narrowed).toBe(true);
      expect(wire).not.toContain(w.text);
      expect(wire).not.toContain("event: message.updated");
    } finally { stream.cleanup(); }
  });

it("falls back to the exact reader when a direct binding cannot be established", async () => {
  const w = await world(true);
  r!.forgetEligibility("owner");
  const stream = await openedStream(w.a.cookie);
  const direct = vi.spyOn(HubRoomsService.prototype, "streamDirect");
  const fallback = vi.spyOn(HubRoomsService.prototype, "readStreamMessage");
  try {
    await w.receipt();
    let wire = "";
    while (!wire.includes(w.text)) {
      const chunk = await stream.reader.read();
      expect(chunk.done).toBe(false);
      wire += new TextDecoder().decode(chunk.value);
    }
    expect(fallback).toHaveBeenCalled();
    expect(direct).not.toHaveBeenCalled();
  } finally { stream.cleanup(); }
});

it("rechecks the provider's role decision at the write even with a current Fleet and grant", async () => {
  const w = await world(true), hub = r!;
  let permitted = true, refused = false;
  const decide = async () => ({ source: "group", assertCurrent() {
    if (!permitted) { refused = true; throw new HubProtocolError("revoked"); }
  } });
  hub.httpDeps.groups = { asker: decide, check: decide } as unknown as typeof hub.httpDeps.groups;
  await hub.restartHttp();
  const stream = await openedStream(w.a.cookie);
  const original = HubRoomsService.prototype.streamDirect;
  vi.spyOn(HubRoomsService.prototype, "streamDirect").mockImplementation(function (this: HubRoomsService, ctx, binding, current, id, deliver) {
    return original.call(this, ctx, binding, current, id, (room, entries, check) => {
      if (id === w.messageId) permitted = false;
      deliver(room, entries, check);
    });
  });
  try {
    await w.receipt();
    let wire = "";
    for (;;) {
      const chunk = await stream.reader.read();
      if (chunk.done) break;
      wire += new TextDecoder().decode(chunk.value);
    }
    expect(refused).toBe(true);
    expect(wire).not.toContain(w.text);
  } finally { stream.cleanup(); }
});

it("uses independent direct encodings and checks each binding before writing", async () => {
  const w = await world(true);
  const tabs = [await openedStream(w.a.cookie), await openedStream(w.a.cookie)];
  const direct = vi.spyOn(HubRoomsService.prototype, "streamDirect");
  const stringify = vi.spyOn(JSON, "stringify");
  try {
    await w.receipt();
    const frames = await Promise.all(tabs.map(async tab => {
      let wire = "";
      while (!wire.includes("event: unread.changed")) {
        const chunk = await tab.reader.read();
        if (chunk.done) throw Error("receipt missing");
        wire += new TextDecoder().decode(chunk.value);
      }
      return wire;
    }));
    expect(frames[0]).toContain(w.text);
    expect(frames[0]).not.toBe(frames[1]);
    const payloads = frames.map(frame => frame.replace(/^id: [a-f0-9-]{36}\n\n/gm, ""));
    expect(payloads[0]).toBe(payloads[1]);
    expect(direct.mock.calls.filter(a => a[3] === w.messageId)).toHaveLength(2);
    expect(stringify.mock.calls.filter(([v]) => v?.message?.id === w.messageId)).toHaveLength(2);
  } finally { for (const tab of tabs) tab.cleanup(); }
});

it("a direct receipt cannot deliver to a sibling tab after its grant is revoked", async () => {
  const w = await world(true), hub = r!;
  const tabs = [await openedStream(w.a.cookie), await openedStream(w.a.cookie)];
  const original = HubRoomsService.prototype.streamDirect;
  let projected = 0;
  vi.spyOn(HubRoomsService.prototype, "streamDirect").mockImplementation(function (this: HubRoomsService, ctx, binding, current, id, deliver) {
    return original.call(this, ctx, binding, current, id, (room, entries, check) => {
      if (id === w.messageId && ++projected === 2) {
        hub.db.prepare("UPDATE hub_grants SET state='revoked' WHERE id=?").run(w.grantId);
      }
      deliver(room, entries, check);
    });
  });
  try {
    await w.receipt();
    const visible = await Promise.all(tabs.map(async tab => {
      let wire = "";
      while (!wire.includes(w.text)) {
        const chunk = await tab.reader.read();
        if (chunk.done) return false;
        wire += new TextDecoder().decode(chunk.value);
      }
      return true;
    }));
    expect(projected).toBe(2);
    expect(visible.filter(Boolean)).toHaveLength(1);
  } finally { for (const tab of tabs) tab.cleanup(); }
});

it("reprojects a disconnected direct receipt and refuses the old cursor after grant loss", async () => {
  const w = await world(true);
  const open = async (last?: string) => {
    const stop = new AbortController();
    const response = await fetch(r!.base + "/hub/v1/rooms/events", {
      headers: { Cookie: w.a.cookie, ...(last ? { "Last-Event-ID": last } : {}) },
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
    });
    const reader = response.body!.getReader();
    let wire = "";
    try {
      while (!wire.includes("id: ")) {
        const chunk = await reader.read();
        if (chunk.done) throw Error("early close");
        wire += new TextDecoder().decode(chunk.value);
      }
      return wire;
    } finally { stop.abort(); }
  };
  const cursor = (await open()).match(/^id: (.+)$/m)![1];
  await w.receipt();
  const wire = await open(cursor);
  expect(wire).toContain(w.text);
  expect(wire).toContain('event: room.resume\ndata: {"complete":true}');
  expect((await r!.fixtureRevokeGrant(w.o, w.grantId, 1)).status).toBe(200);
  const denied = await open(cursor);
  expect(denied).toContain('{"complete":false}');
  expect(denied).not.toContain(w.text);
});

it("fences a direct grant revoked between reconnect enrollment and replay", async () => {
  const w = await world(true);
  const path = r!.base + "/hub/v1/rooms/events";
  const first = new AbortController();
  const headers = { Cookie: w.a.cookie };
  const response = await fetch(path, { headers, signal: AbortSignal.any([first.signal, AbortSignal.timeout(5000)]) });
  const firstChunk = await response.body!.getReader().read();
  const cursor = new TextDecoder().decode(firstChunk.value).match(/^id: (.+)$/m)![1];
  first.abort();
  await w.receipt();
  const subscribe = HubGroupRooms.prototype.subscribe;
  let revoked = 0;
  vi.spyOn(HubGroupRooms.prototype, "subscribe").mockImplementationOnce(function (this: HubGroupRooms, person, listener) {
    const off = subscribe.call(this, person, listener);
    revoked = r!.db.prepare("UPDATE hub_grants SET state='revoked' WHERE id=?").run(w.grantId).changes;
    return off;
  });
  const reconnect = await fetch(path, { headers: { ...headers, "Last-Event-ID": cursor }, signal: AbortSignal.timeout(5000) });
  expect(reconnect.status).toBe(200);
  const wire = await reconnect.text();
  expect(revoked).toBe(1);
  expect(wire).not.toContain(w.text);
  expect(wire).not.toContain("event: message.updated");
  expect(wire).not.toContain('{"complete":true}');
});
