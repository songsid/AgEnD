/**
 * M-4849 W2-6: GET /hub/v1/bootstrap read-only startup snapshot tests.
 * Covers exact parity with individual endpoints, strict validation, headers, unauthenticated isolation,
 * per-section error isolation, mid-flight session & room revocation, response-size shedding,
 * zero write side effects, and stall-work accounting.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { HubGroupAuthorizationError } from "../src/hub/group-policy/authorization.js";
import { countHubRequest, watchHubWork } from "../src/hub-stall-work.js";
import { ROOM_READ_BURST } from "../src/hub/room-read-pacer.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });

async function publishExposure(r: Awaited<ReturnType<typeof s3bRig>>, fleetId: string, exposureId: string, name = "Agent One") {
  const link = r.link(fleetId, r.admin, 1, ["room-ask-v1", "room-post-v1"]);
  r.store.mutate({ requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture", result: "completed", at: Date.now() }, state => {
    state.fleets.push({ id: fleetId, owner: link.owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  await r.http.receive(r.frame("exposure.snapshot", {
    revision: 1,
    exposures: [{ id: exposureId, fleetId, owner: r.admin, displayName: name, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "a".repeat(64) }],
  }, link) as never, link);
  return link;
}

async function answerDirectQuestion(r: Awaited<ReturnType<typeof s3bRig>>, link: any, messageId: string, text: string) {
  const answerId = randomUUID();
  const contentDigest = createHash("sha256").update(text).digest("hex");
  const auth = await r.http.receive(r.frame("authorize.request", {
    messageId, operationId: randomUUID(), exposureRevision: 1, phase: "release-answer", answer: { answerId, contentDigest },
  }, link) as never, link) as any;
  expect(auth.payload).toMatchObject({ ok: true });
  await r.http.receive(r.frame("answer", {
    messageId, answerId, text, contentDigest, releaseLease: auth.payload.lease,
  }, link) as never, link);
}

describe("GET /hub/v1/bootstrap (M-4849 W2-6)", () => {
  it("unauthenticated requests return 200 signedIn:false with private, no-store + Vary: Cookie and zero room leaks", async () => {
    rig = await s3bRig();
    const admin = await rig.signIn("admin");
    const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Secret Room", agents: [] });
    const roomId = made.json.room.id as string;

    for (const path of ["/hub/v1/bootstrap", `/hub/v1/bootstrap?room=${roomId}&limit=10`]) {
      const res = await rig.call(null, "GET", path);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("vary")).toBe("Cookie");
      expect(res.json).toEqual({ session: { signedIn: false, hub: { name: "Team Hub" } } });
      expect(Object.keys(res.json)).toEqual(["session"]);
    }
  });

  it("enforces method and strict query validation with private, no-store + Vary: Cookie on errors", async () => {
    rig = await s3bRig();
    const admin = await rig.signIn("admin");
    const validRoom = randomUUID();

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await rig.call(admin, method, "/hub/v1/bootstrap", {});
      expect(res.status, method).toBe(405);
      expect(res.json).toEqual({ code: "method" });
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("vary")).toBe("Cookie");
    }

    const badQueries = [
      "/hub/v1/bootstrap?extra=1",
      "/hub/v1/bootstrap?limit=10",
      "/hub/v1/bootstrap?room=not-a-uuid",
      `/hub/v1/bootstrap?room=${validRoom}&room=${validRoom}`,
      `/hub/v1/bootstrap?room=${validRoom}&limit=0`,
      `/hub/v1/bootstrap?room=${validRoom}&limit=51`,
      `/hub/v1/bootstrap?room=${validRoom}&limit=-5`,
      `/hub/v1/bootstrap?room=${validRoom}&limit=abc`,
      `/hub/v1/bootstrap?room=${validRoom}&limit=10&limit=20`,
      `/hub/v1/bootstrap?room=${validRoom}&unknown=1`,
    ];
    for (const path of badQueries) {
      const res = await rig.call(admin, "GET", path);
      expect(res.status, path).toBe(400);
      expect(res.json).toEqual({ code: "invalid" });
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("vary")).toBe("Cookie");
    }
  });

  it("matches individual routes without ?room, omits teams when unmounted, and includes teams when mounted", async () => {
    rig = await s3bRig();
    const admin = await rig.signIn("admin");
    const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "General", agents: [] });
    const roomId = made.json.room.id as string;
    expect((await rig.call(admin, "PUT", "/hub/v1/me/prefs", { favorites: [roomId] })).status).toBe(200);

    const [session, prefs, rooms, boot] = await Promise.all([
      rig.call(admin, "GET", "/hub/v1/session"),
      rig.call(admin, "GET", "/hub/v1/me/prefs"),
      rig.call(admin, "GET", "/hub/v1/rooms?v=2&ownerRequests=1"),
      rig.call(admin, "GET", "/hub/v1/bootstrap"),
    ]);
    expect(boot.status).toBe(200);
    expect(boot.headers.get("cache-control")).toBe("private, no-store");
    expect(boot.headers.get("vary")).toBe("Cookie");
    expect(session.json.features).toContain("bootstrap-v1");
    expect(boot.json).toEqual({
      session: session.json,
      prefs: { ok: true, ...prefs.json },
      rooms: { ok: true, ...rooms.json },
    });
    expect("teams" in boot.json).toBe(false);
    expect("teamSettings" in boot.json).toBe(false);
    expect("selectedRoom" in boot.json).toBe(false);

    // Mount teams and verify parity + independent teamSettings error isolation.
    let failSettings = false;
    (rig.httpDeps as any).teams = () => ({
      candidates: async () => [],
      list: async () => [{ id: "t1", name: "Platform", members: 3 }],
      settings: async () => {
        if (failSettings) throw new HubProtocolError("backpressure");
        return { everyone: true, groups: [] };
      },
      saveSettings: async () => ({ everyone: true, groups: [] }),
      suggestions: async () => [],
      create: async () => ({}),
      get: async () => ({}),
      update: async () => ({}),
      remove: async () => {},
    });
    await rig.restartHttp();

    const [tList, tSettings, bootWithTeams] = await Promise.all([
      rig.call(admin, "GET", "/hub/v1/teams"),
      rig.call(admin, "GET", "/hub/v1/teams/settings"),
      rig.call(admin, "GET", "/hub/v1/bootstrap"),
    ]);
    expect(bootWithTeams.status).toBe(200);
    expect(bootWithTeams.json.teams).toEqual({ ok: true, ...tList.json });
    expect(bootWithTeams.json.teamSettings).toEqual({ ok: true, ...tSettings.json });

    failSettings = true;
    const bootPartial = await rig.call(admin, "GET", "/hub/v1/bootstrap");
    expect(bootPartial.status).toBe(200);
    expect(bootPartial.json.teams).toEqual({ ok: true, teams: [{ id: "t1", name: "Platform", members: 3 }] });
    expect(bootPartial.json.teamSettings).toEqual({ ok: false, status: 429, code: "backpressure" });
  });

  it("matches individual routes byte-for-byte (JSON.stringify) for a non-manager member in a group room with teams and groups policy active", async () => {
    rig = await s3bRig();
    const alexKey = rig.addPerson("alex", "Alex");
    (rig.httpDeps as any).groups = {
      async asker() { return { source: "group", assertCurrent() {} }; },
      async check() { return { source: "group", assertCurrent() {} }; },
    };
    (rig.httpDeps as any).teams = () => ({
      candidates: async () => [],
      list: async () => [{ id: "t1", name: "Platform", members: 3 }],
      settings: async () => ({ everyone: true, groups: [] }),
      saveSettings: async () => ({ everyone: true, groups: [] }),
      suggestions: async () => [],
      create: async () => ({}),
      get: async () => ({}),
      update: async () => ({}),
      remove: async () => {},
    });
    await rig.restartHttp();

    const admin = await rig.signIn("admin");
    const alex = await rig.signIn("alex");
    const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Member Room", agents: [] });
    const roomId = made.json.room.id as string;
    const added = await rig.call(admin, "POST", `/hub/v1/rooms/${roomId}/members`, { kind: "person", id: personKeyString(alexKey) });
    expect(added.status).toBe(200);
    const posted = await rig.call(admin, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: "hello member", idempotencyKey: randomUUID(), mentions: [] });
    expect(posted.status).toBe(200);
    expect((await rig.call(alex, "PUT", `/hub/v1/rooms/${roomId}/pins/${posted.json.id}`)).status).toBe(200);

    const [session, prefs, rooms, tList, tSettings, detail, messages, pins, boot] = await Promise.all([
      rig.call(alex, "GET", "/hub/v1/session"),
      rig.call(alex, "GET", "/hub/v1/me/prefs"),
      rig.call(alex, "GET", "/hub/v1/rooms?v=2&ownerRequests=1"),
      rig.call(alex, "GET", "/hub/v1/teams"),
      rig.call(alex, "GET", "/hub/v1/teams/settings"),
      rig.call(alex, "GET", `/hub/v1/rooms/${roomId}`),
      rig.call(alex, "GET", `/hub/v1/rooms/${roomId}/messages?limit=50`),
      rig.call(alex, "GET", `/hub/v1/rooms/${roomId}/pins`),
      rig.call(alex, "GET", `/hub/v1/bootstrap?room=${roomId}&limit=50`),
    ]);
    const expected = {
      session: session.json,
      prefs: { ok: true, ...prefs.json },
      rooms: { ok: true, ...rooms.json },
      teams: { ok: true, ...tList.json },
      teamSettings: { ok: true, ...tSettings.json },
      selectedRoom: {
        roomId,
        detail: { ok: true, ...detail.json },
        messages: { ok: true, ...messages.json },
        pins: { ok: true, ...pins.json },
      },
    };
    expect(boot.status).toBe(200);
    expect(boot.json).toEqual(expected);
    expect(JSON.stringify(boot.json)).toBe(JSON.stringify(expected));
  });

  it("matches individual direct-room endpoints and leaves unread counts and prefs untouched (read-only)", async () => {
    rig = await s3bRig();
    rig.addPerson("alex", "Alex");
    const admin = await rig.signIn("admin");
    const alex = await rig.signIn("alex");
    const fleetId = randomUUID(), exposureId = randomUUID();
    const link = await publishExposure(rig, fleetId, exposureId, "Helper Bot");
    const grant = (await rig.fixtureGrant(admin, { exposureId, exposureRevision: 1, login: "alex", days: 7 })).json.grant;
    const opened = await rig.call(alex, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.id });
    expect(opened.status).toBe(200);
    const roomId = opened.json.room.id as string;

    const asked = await rig.call(alex, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: "What is status?", idempotencyKey: randomUUID() });
    expect(asked.status).toBe(200);
    const msgId = asked.json.id as string;
    await answerDirectQuestion(rig, link, msgId, "All green!");
    expect((await rig.call(alex, "PUT", `/hub/v1/rooms/${roomId}/pins/${msgId}`)).status).toBe(200);

    const prefsBefore = rig.db.prepare("SELECT COUNT(*) AS n FROM hub_person_prefs").get() as { n: number };
    const readsBefore = rig.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_reads").get() as { n: number };

    const [detail, messages, pins, boot] = await Promise.all([
      rig.call(alex, "GET", `/hub/v1/rooms/${roomId}`),
      rig.call(alex, "GET", `/hub/v1/rooms/${roomId}/messages?limit=10`),
      rig.call(alex, "GET", `/hub/v1/rooms/${roomId}/pins`),
      rig.call(alex, "GET", `/hub/v1/bootstrap?room=${roomId}&limit=10`),
    ]);
    expect(boot.status).toBe(200);
    expect(boot.json.selectedRoom).toEqual({
      roomId,
      detail: { ok: true, ...detail.json },
      messages: { ok: true, ...messages.json },
      pins: { ok: true, ...pins.json },
    });
    expect(boot.json.selectedRoom.detail.room.unread).toBe(1);
    expect(boot.json.selectedRoom.pins.pins).toHaveLength(1);

    // Strictly read-only: no prefs row created, no direct read cursor written, unread stays 1.
    expect((rig.db.prepare("SELECT COUNT(*) AS n FROM hub_person_prefs").get() as { n: number }).n).toBe(prefsBefore.n);
    expect((rig.db.prepare("SELECT COUNT(*) AS n FROM hub_direct_room_reads").get() as { n: number }).n).toBe(readsBefore.n);
    const afterDetail = await rig.call(alex, "GET", `/hub/v1/rooms/${roomId}`);
    expect(afterDetail.json.room.unread).toBe(1);

    // Revoke grant -> closed direct room: detail stays ok (closed), messages returns 403 revoked, pins omitted.
    await rig.fixtureRevokeGrant(admin, grant.id, grant.revision);
    const closedBoot = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${roomId}&limit=10`);
    expect(closedBoot.status).toBe(200);
    expect(closedBoot.json.selectedRoom.detail.ok).toBe(true);
    expect(closedBoot.json.selectedRoom.detail.room.state).toBe("closed");
    expect(closedBoot.json.selectedRoom.messages).toEqual({ ok: false, status: 403, code: "revoked" });
    expect("pins" in closedBoot.json.selectedRoom).toBe(false);
  });

  it("refuses non-member and unknown rooms without querying messages or pins", async () => {
    rig = await s3bRig();
    rig.addPerson("alex", "Alex");
    const admin = await rig.signIn("admin");
    const alex = await rig.signIn("alex");
    const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Private Room", agents: [] });
    const privateRoomId = made.json.room.id as string;
    await rig.call(admin, "POST", `/hub/v1/rooms/${privateRoomId}/messages`, { text: "top secret text", idempotencyKey: randomUUID(), mentions: [] });

    const nonMember = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${privateRoomId}`);
    expect(nonMember.status).toBe(200);
    expect(nonMember.json.selectedRoom.roomId).toBe(privateRoomId);
    expect(nonMember.json.selectedRoom.detail.ok).toBe(false);
    expect([403, 404]).toContain(nonMember.json.selectedRoom.detail.status);
    expect("messages" in nonMember.json.selectedRoom).toBe(false);
    expect("pins" in nonMember.json.selectedRoom).toBe(false);
    expect(nonMember.text).not.toContain("top secret text");

    const missingId = randomUUID();
    const missing = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${missingId}`);
    expect(missing.status).toBe(200);
    expect(missing.json.selectedRoom).toEqual({
      roomId: missingId,
      detail: { ok: false, status: 404, code: "not-found" },
    });
  });

  it("isolates group-policy denial on rooms while preserving denial audits and returning session + prefs", async () => {
    rig = await s3bRig();
    const alexKey = rig.addPerson("alex", "Alex");
    const alex = await rig.signIn("alex");

    let deniedChecks = 0;
    (rig.httpDeps as any).groups = {
      async asker(person: unknown) {
        if (personKeyString(person as any) === personKeyString(alexKey)) {
          deniedChecks++;
          throw new HubGroupAuthorizationError("denied");
        }
        return { source: "group", assertCurrent() {} };
      },
      async check() {
        return { source: "group", assertCurrent() {} };
      },
    };
    await rig.restartHttp();

    const boot = await rig.call(alex, "GET", "/hub/v1/bootstrap");
    expect(boot.status).toBe(200);
    expect(boot.json.session.signedIn).toBe(true);
    expect(boot.json.prefs).toEqual({ ok: true, favorites: [], initialized: false, revision: 0 });
    expect(boot.json.rooms).toEqual({ ok: false, status: 403, code: "denied" });
    expect(deniedChecks).toBeGreaterThanOrEqual(1);
  });

  it("aborts the entire bootstrap with 401 when the session ends or person is disabled mid-flight", async () => {
    rig = await s3bRig();
    const alexKey = rig.addPerson("alex", "Alex");
    const alex = await rig.signIn("alex");

    let mode: "none" | "signout" | "disable" = "none";
    (rig.httpDeps as any).teams = () => ({
      candidates: async () => [],
      list: async () => {
        if (mode === "signout") {
          rig!.db.prepare("UPDATE hub_sessions SET state='ended' WHERE person=?").run(personKeyString(alexKey));
        } else if (mode === "disable") {
          rig!.db.prepare("UPDATE hub_people SET status='disabled' WHERE person=?").run(personKeyString(alexKey));
        }
        return [];
      },
      settings: async () => ({ everyone: true, groups: [] }),
      saveSettings: async () => ({ everyone: true, groups: [] }),
      suggestions: async () => [],
      create: async () => ({}),
      get: async () => ({}),
      update: async () => ({}),
      remove: async () => {},
    });
    await rig.restartHttp();

    mode = "signout";
    const resOut = await rig.call(alex, "GET", "/hub/v1/bootstrap");
    expect(resOut.status).toBe(401);
    expect(resOut.json).toEqual({ code: "signed-out" });
    expect(resOut.headers.get("cache-control")).toBe("private, no-store");
    expect(resOut.headers.get("vary")).toBe("Cookie");

    const alex2 = await rig.signIn("alex");
    mode = "disable";
    const resDis = await rig.call(alex2, "GET", "/hub/v1/bootstrap");
    expect(resDis.status).toBe(401);
    expect(resDis.json).toEqual({ code: "signed-out" });
  });

  it("enforces final pre-emission revalidation when group membership or direct grant is revoked mid-flight", async () => {
    rig = await s3bRig();
    const alexKey = rig.addPerson("alex", "Alex");
    const admin = await rig.signIn("admin");
    const alex = await rig.signIn("alex");

    // 1. Group room membership removed after detail/messages/pins via hook on teams.settings? Wait:
    // selectedRoom runs AFTER teams, so hook groupRooms removal via direct DB update? Even better:
    // hook roleAdmin/teams vs pins: we can test direct-room & group-room revalidation by removing membership
    // during pins read via a spy on content.get!
    const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Revoke Race Room", agents: [] });
    const groupRoomId = made.json.room.id as string;
    const addedMember = await rig.call(admin, "POST", `/hub/v1/rooms/${groupRoomId}/members`, { kind: "person", id: personKeyString(alexKey) });
    expect(addedMember.status).toBe(200);
    const posted = await rig.call(admin, "POST", `/hub/v1/rooms/${groupRoomId}/messages`, { text: "race-secret-group-msg", idempotencyKey: randomUUID(), mentions: [] });
    expect(posted.status).toBe(200);
    const gMsgId = (posted.json.id ?? posted.json.message?.id) as string;
    expect((await rig.call(alex, "PUT", `/hub/v1/rooms/${groupRoomId}/pins/${gMsgId}`)).status).toBe(200);

    const origGet = rig.httpDeps.content.get.bind(rig.httpDeps.content);
    let removeGroupMemberOnNextGet = false;
    let groupRaceTriggered = false;
    let revokeDirectGrantOnNextGet = false;
    let directRaceTriggered = false;
    let directGrantId = "";
    let getHits = 0;
    rig.httpDeps.content.get = (ref: string) => {
      const value = origGet(ref);
      getHits++;
      // Trigger on the 2nd content read (during pins projection, after messages succeeded).
      if (removeGroupMemberOnNextGet && getHits >= 2) {
        removeGroupMemberOnNextGet = false;
        groupRaceTriggered = true;
        queueMicrotask(() => {
          rig!.db.prepare("DELETE FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").run(groupRoomId, personKeyString(alexKey));
        });
      }
      if (revokeDirectGrantOnNextGet && getHits >= 2) {
        revokeDirectGrantOnNextGet = false;
        directRaceTriggered = true;
        // Run outside readAtomic's query_only=ON snapshot, right before final pre-emission revalidation.
        queueMicrotask(() => {
          rig!.db.prepare("UPDATE hub_grants SET state='revoked' WHERE id=?").run(directGrantId);
        });
      }
      return value;
    };

    getHits = 0;
    removeGroupMemberOnNextGet = true;
    const gRace = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${groupRoomId}`);
    expect(groupRaceTriggered).toBe(true);
    expect(gRace.status).toBe(200);
    expect(gRace.json.selectedRoom).toEqual({
      roomId: groupRoomId,
      detail: { ok: false, status: 403, code: "not-member" },
    });
    expect(gRace.text).not.toContain("race-secret-group-msg");

    // 2. Direct room grant revoked mid-flight between messages and emission.
    const fleetId = randomUUID(), exposureId = randomUUID();
    const link = await publishExposure(rig, fleetId, exposureId, "Race Bot");
    const grant = (await rig.fixtureGrant(admin, { exposureId, exposureRevision: 1, login: "alex", days: 7 })).json.grant;
    directGrantId = grant.id;
    const opened = await rig.call(alex, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.id });
    const directRoomId = opened.json.room.id as string;
    const asked = await rig.call(alex, "POST", `/hub/v1/rooms/${directRoomId}/messages`, { text: "race-direct-secret", idempotencyKey: randomUUID() });
    await answerDirectQuestion(rig, link, asked.json.id, "race-direct-answer");
    expect((await rig.call(alex, "PUT", `/hub/v1/rooms/${directRoomId}/pins/${asked.json.id}`)).status).toBe(200);

    getHits = 0;
    revokeDirectGrantOnNextGet = true;
    const dRace = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${directRoomId}`);
    expect(directRaceTriggered).toBe(true);
    expect(dRace.status).toBe(200);
    expect(dRace.json.selectedRoom.detail.ok).toBe(true);
    expect(dRace.json.selectedRoom.messages).toEqual({ ok: false, status: 403, code: "revoked" });
    expect("pins" in dRace.json.selectedRoom).toBe(false);
    expect(dRace.text).not.toContain("race-direct-secret");
  });

  it("caps response size at 1 MiB by shedding optional sections with 413 size-limit", async () => {
    rig = await s3bRig();
    const admin = await rig.signIn("admin");
    const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Huge Room", agents: [] });
    const roomId = made.json.room.id as string;

    // 32 messages × 40 KiB = ~1.28 MiB > 1 MiB cap.
    const chunk = "x".repeat(40_000);
    let lastMsgId = "";
    for (let i = 0; i < 32; i++) {
      const p = await rig.call(admin, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: `${i}:${chunk}`, idempotencyKey: randomUUID(), mentions: [] });
      expect(p.status).toBe(200);
      lastMsgId = (p.json.id ?? p.json.message?.id) as string;
    }
    await rig.call(admin, "PUT", `/hub/v1/rooms/${roomId}/pins/${lastMsgId}`);

    const boot = await rig.call(admin, "GET", `/hub/v1/bootstrap?room=${roomId}&limit=50`);
    expect(boot.status).toBe(200);
    expect(Buffer.byteLength(boot.text, "utf8")).toBeLessThanOrEqual(1_048_576);
    expect(boot.json.session.signedIn).toBe(true);
    expect(boot.json.prefs.ok).toBe(true);
    expect(boot.json.rooms.ok).toBe(true);
    expect(boot.json.selectedRoom.detail.ok).toBe(true);
    expect(boot.json.selectedRoom.messages).toEqual({ ok: false, status: 413, code: "size-limit" });
  });

  it("preserves RoomReadPacer limits on direct-room bootstrap reads", async () => {
    const fixedNow = 1_700_000_000_000;
    rig = await s3bRig({ now: () => fixedNow });
    rig.addPerson("alex", "Alex");
    const admin = await rig.signIn("admin");
    const alex = await rig.signIn("alex");
    const fleetId = randomUUID(), exposureId = randomUUID();
    await publishExposure(rig, fleetId, exposureId, "Paced Bot");
    const grant = (await rig.fixtureGrant(admin, { exposureId, exposureRevision: 1, login: "alex", days: 7 })).json.grant;
    const opened = await rig.call(alex, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.id });
    const directRoomId = opened.json.room.id as string;

    for (let i = 0; i < ROOM_READ_BURST; i++) {
      const res = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${directRoomId}`);
      expect(res.status).toBe(200);
      expect(res.json.selectedRoom.messages.ok, `call ${i}`).toBe(true);
    }
    const paced = await rig.call(alex, "GET", `/hub/v1/bootstrap?room=${directRoomId}`);
    expect(paced.status).toBe(200);
    expect(paced.json.selectedRoom.detail.ok).toBe(true);
    expect(paced.json.selectedRoom.messages).toEqual({ ok: false, status: 429, code: "backpressure" });
    expect("pins" in paced.json.selectedRoom).toBe(false);
  });

  it("counts /hub/v1/bootstrap under GET bootstrap in hub-stall-work", () => {
    const watch = watchHubWork();
    try {
      countHubRequest("/hub/v1/bootstrap", "GET", false);
      const summary = watch.finishWindow(false);
      expect(summary.hubRequests["GET bootstrap"]).toBe(1);
    } finally {
      watch.stop();
    }
  });
});
