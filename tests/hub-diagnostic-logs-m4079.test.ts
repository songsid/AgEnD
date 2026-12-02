/**
 * M-4079: the Hub's diagnostic lines in daemon.log — refusals, grant/revoke/stop outcomes, member link held/connected — carry
 * ids, routes, codes, durations, a Fleet's label, its owner's login and person tags, and never content, passwords, cookies,
 * CSRF tokens, display names or person keys. Repeats are folded.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { causeOf, createLogLimiter, personTag, routePattern, targetPreview } from "../src/hub/log-lines.js";
import { personKeyString } from "../src/hub/identity.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

type Line = [level: string, message: string, meta: Record<string, any>];
async function world() {
  const logged: Line[] = [];
  r = await s3bRig({ log: (level, message, meta) => { logged.push([level, message, meta as Record<string, any>]); } });
  const carolKey = r.addPerson("carol", "Carol Secret-Name"), daveKey = r.addPerson("dave", "Dave Secret-Name");
  const carol = await r.signIn("carol"), dave = await r.signIn("dave");
  const link = r.link(randomUUID(), carolKey);
  r.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.fleets", result: "completed" }, state => {
    state.fleets.push({ id: link.fleetId, owner: carolKey, status: "active", generation: 1, credentialHash: "a".repeat(64) });
  });
  const exposure = { id: randomUUID(), fleetId: link.fleetId, owner: carolKey, displayName: "Private Helper Name", revision: 1, state: "published" as const,
    dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  logged.length = 0;
  return { logged, carol, dave, carolKey, daveKey, exposure, link };
}
const lines = (logged: Line[], message: string) => logged.filter(([, m]) => m === message);
/** Nothing an admin must not read: names, passwords, cookies, CSRF tokens, raw person keys. */
function expectNoSecrets(logged: Line[], w: Awaited<ReturnType<typeof world>>) {
  const text = JSON.stringify(logged);
  for (const secret of ["Carol Secret-Name", "Dave Secret-Name", "Private Helper Name", "pw-carol", "pw-dave", w.carol.cookie.split("=")[1]!, w.carol.csrf,
    w.dave.cookie.split("=")[1]!, w.dave.csrf, w.carolKey.objectId, w.daveKey.objectId, personKeyString(w.carolKey), personKeyString(w.daveKey)]) {
    expect(text).not.toContain(secret);
  }
}

it("logs a refused /hub/v1 request once with method, route pattern, status, cause and the asker's tag — repeats folded", async () => {
  const w = await world(), missing = randomUUID();
  for (let i = 0; i < 3; i++) {
    const res = await r!.call(w.carol, "POST", "/hub/v1/grants", { exposureId: missing, exposureRevision: 1, login: "dave", days: 7 });
    expect(res.status).toBeGreaterThanOrEqual(400);
  }
  const refused = lines(w.logged, "Hub HTTP refused");
  expect(refused).toHaveLength(1);
  expect(refused[0]![0]).toBe("info");
  expect(refused[0]![2]).toMatchObject({ method: "POST", route: "/hub/v1/grants", person: personTag(w.carolKey) });
  expect(refused[0]![2].status).toBeGreaterThanOrEqual(400);
  expect(typeof refused[0]![2].cause).toBe("string");
  // A signed-out request: same route shape, no person.
  const out = await r!.call(null, "GET", `/hub/v1/grants/${randomUUID()}/x`);
  expect(out.status).toBeGreaterThanOrEqual(400);
  const anon = lines(w.logged, "Hub HTTP refused").at(-1)![2];
  expect(anon.route).toBe("/hub/v1/grants/:id/x");
  expect(anon).not.toHaveProperty("person");
  expectNoSecrets(w.logged, w);
});

it("logs grant created and revoked with ids, the subject kind and person tags — never names, cookies or keys", async () => {
  const w = await world();
  const grant = await r!.call(w.carol, "POST", "/hub/v1/grants", { exposureId: w.exposure.id, exposureRevision: 1, login: "dave", days: 7 });
  expect(grant.status).toBe(200);
  const created = lines(w.logged, "Hub grant created");
  expect(created).toEqual([["info", "Hub grant created", { grantId: grant.json.grant.id, exposureId: w.exposure.id, subject: "person",
    asker: personTag(w.daveKey), expiresAt: new Date(grant.json.grant.expiresAt).toISOString(), by: personTag(w.carolKey) }]]);
  expect((await r!.call(w.carol, "DELETE", `/hub/v1/grants/${grant.json.grant.id}?revision=1`)).status).toBe(200);
  expect(lines(w.logged, "Hub grant revoked")).toEqual([["info", "Hub grant revoked", { grantId: grant.json.grant.id, by: personTag(w.carolKey) }]]);
  expect((await r!.call(w.carol, "POST", `/hub/v1/exposures/${w.exposure.id}/freeze`, { revision: 1 })).status).toBe(200);
  expect(lines(w.logged, "Hub sharing stopped")).toEqual([["info", "Hub sharing stopped", { exposureId: w.exposure.id, role: "owner", by: personTag(w.carolKey) }]]);
  expectNoSecrets(w.logged, w);
});

describe("log-lines helpers", () => {
  it("personTag is a stable 12-hex hash, distinct per person, and absent for no person", () => {
    const a = { realm: "corp", objectId: randomUUID() }, b = { realm: "corp", objectId: randomUUID() };
    expect(personTag(a)).toMatch(/^[0-9a-f]{12}$/);
    expect(personTag({ ...a })).toBe(personTag(a));
    expect(personTag(b)).not.toBe(personTag(a));
    expect(personTag(undefined)).toBeUndefined();
  });
  it("routePattern replaces ids, keeps route words, and is capped", () => {
    expect(routePattern(`/hub/v1/grants/${randomUUID()}`)).toBe("/hub/v1/grants/:id");
    expect(routePattern("/hub/v1/rooms/12345/messages")).toBe("/hub/v1/rooms/:id/messages");
    expect(routePattern(`/hub/v1/x/${"a1".repeat(13)}`)).toBe("/hub/v1/x/:id");
    expect(routePattern("/hub/v1/me/agent-sharing")).toBe("/hub/v1/me/agent-sharing");
    expect(routePattern("/hub/v1/" + "word/".repeat(60)).length).toBe(120);
  });
  it("targetPreview keeps the first 80 characters and replaces control characters", () => {
    expect(targetPreview("/a\r\nb\u0000c\u007f")).toBe("/a??b?c?");
    expect(targetPreview("x".repeat(200))).toHaveLength(80);
    expect(targetPreview(undefined)).toBe("");
    expect(targetPreview("/hub/v1/people?q=Carol%20Secret")).toBe("/hub/v1/people");
    expect(targetPreview("//a:b?x")).toBe("//a:b");
  });
  it("causeOf names the class and code, never the message", () => {
    const e = Object.assign(new Error("password=hunter2"), { code: "EPIPE" });
    expect(causeOf(e)).toBe("Error:EPIPE");
    class HttpError extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }
    expect(causeOf(new HttpError(404, "not-found"))).toBe("HttpError:not-found");
    expect(causeOf(new TypeError("token abc"))).toBe("TypeError");
    expect(causeOf("text")).toBe("string");
  });
});

describe("createLogLimiter", () => {
  it("writes the first line, folds repeats in the window, and reports the count on the next line after it", () => {
    let t = 0; const out: unknown[][] = [];
    const log = createLogLimiter((...a) => { out.push(a); }, { windowMs: 1000, now: () => t });
    for (let i = 0; i < 5; i++) log("warn", "Hub member link held", { code: "unavailable" }, "f1");
    log("warn", "Hub member link held", { code: "unavailable" }, "f2");
    expect(out).toEqual([["warn", "Hub member link held", { code: "unavailable" }], ["warn", "Hub member link held", { code: "unavailable" }]]);
    t = 999; log("warn", "Hub member link held", { code: "unavailable" }, "f1"); expect(out).toHaveLength(2);
    t = 1000; log("warn", "Hub member link held", { code: "unavailable" }, "f1");
    expect(out.at(-1)).toEqual(["warn", "Hub member link held", { code: "unavailable", repeated: 5 }]);
    t = 2500; log("warn", "Hub member link held", { code: "unavailable" }, "f1");
    expect(out.at(-1)).toEqual(["warn", "Hub member link held", { code: "unavailable" }]);
  });
  it("caps its keys by dropping the oldest and never throws when the log does", () => {
    let t = 0; const out: unknown[][] = [];
    const log = createLogLimiter((...a) => { out.push(a); }, { windowMs: 1000, maxKeys: 2, now: () => t });
    log("info", "m", {}, "a"); log("info", "m", {}, "b"); log("info", "m", {}, "c");
    log("info", "m", {}, "a"); // "a" was dropped, so it is written again
    expect(out).toHaveLength(4);
    const throwing = createLogLimiter(() => { throw new Error("disk full"); }, { now: () => t });
    expect(() => throwing("warn", "m", {}, "k")).not.toThrow();
    vi.restoreAllMocks();
  });
});

it("logs a sharing request sent and its result as ids and counts, an administrator stop and a Fleet removal — nothing else", async () => {
  const logged: Line[] = [];
  r = await s3bRig({ log: (level, message, meta) => { logged.push([level, message, meta as Record<string, any>]); } });
  const owner = r.addPerson("owner", "Owner Secret-Name"), fleetId = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active" });
  });
  const link = r.link(fleetId, owner, 1, ["welcome-caps-v1", "room-ask-v1", "agent-catalog-v1", "exposure-request-v1"]);
  r.http.memberConnected!(link);
  const exposureId = randomUUID(), revision = "1".padStart(64, "0");
  await r.http.receive(r.frame("agent.catalog", { enabled: true, requests: true, revision, agents: [{ instance: "Docs", displayName: "Private Helper Name",
    description: "Secret description", avatar: null, kind: "agent", general: false, shareable: true, exposure: null }] }, link) as never, link);
  const browser = await r.signIn("owner"), admin = await r.signIn("admin");
  const input = { idempotencyKey: randomUUID(), fleetId, catalogRevision: revision, share: ["Docs"], stop: [] };
  expect((await r.call(browser, "POST", "/hub/v1/me/agent-sharing", input)).status).toBe(200);
  const results = [{ instance: "Docs", ok: true, before: null, after: { id: exposureId, revision: 1, state: "published" } }];
  const now = Date.now();
  await r.http.receive({ ...r.frame("exposure.request-result", { noticeAt: now, undoUntil: now + 86_400_000, results }, link), requestId: input.idempotencyKey } as never, link);
  const exposure = { id: exposureId, fleetId, owner, displayName: "Private Helper Name", revision: 1, state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  expect((await r.call(admin, "POST", `/hub/v1/admin/exposures/${exposureId}/freeze`, { revision: 1 })).status).toBe(200);
  expect((await r.call(admin, "POST", `/hub/v1/admin/fleets/${fleetId}/revoke`, {})).status).toBe(200);
  const outcomes = logged.filter(([, m]) => ["Hub sharing request sent", "Hub sharing request result", "Hub sharing stopped", "Hub Fleet removed"].includes(m));
  expect(outcomes).toEqual([
    ["info", "Hub sharing request sent", { requestId: input.idempotencyKey, fleetId, state: "queued", by: personTag(owner) }],
    ["info", "Hub sharing request result", { requestId: input.idempotencyKey, fleetId, ok: 1, failed: 0 }],
    ["info", "Hub sharing stopped", { exposureId, role: "administrator", by: personTag(r.admin) }],
    ["info", "Hub Fleet removed", { fleetId, by: personTag(r.admin) }],
  ]);
  const text = JSON.stringify(logged);
  for (const secret of ["Owner Secret-Name", "Private Helper Name", "Secret description", "pw-owner", browser.csrf, admin.csrf, owner.objectId, r.admin.objectId]) expect(text).not.toContain(secret);
});
