/**
 * M-4143 (the user, 12-04): the Hub keeps each person's directory answer. Sign-in asks the directory; ordinary requests and
 * stream projections read the kept answer and never call the directory; a background refresh re-reads every known
 * eligible person each HUB_ELIGIBILITY_REFRESH_MS, a few at a time, and keeps the last answer when the directory cannot
 * answer; an administrator can ask the directory about one person now. A person the refresh or the administrator finds no
 * longer eligible is refused on their very next request, and their open stream ends at its next event.
 */
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_ELIGIBILITY_PER_TICK, HUB_ELIGIBILITY_REFRESH_MS, HUB_ELIGIBILITY_STALE_MS } from "../src/hub/eligibility-refresh.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | undefined;
afterEach(async () => { await r?.close(); r = undefined; });

async function world(opts: Parameters<typeof s3bRig>[0] = {}) {
  r = await s3bRig(opts);
  const alex = r.addPerson("alex", "Alex"), bob = r.addPerson("bob", "Bob");
  const [admin, a, b] = await Promise.all([r.signIn("admin"), r.signIn("alex"), r.signIn("bob")]);
  const created = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Weekly", people: [personKeyString(alex), personKeyString(bob)], teams: [], groups: [], agents: [], assistant: false });
  expect(created.status).toBe(200);
  const id = created.json.room.id as string;
  const post = (who: typeof a, text: string) => r!.call(who, "POST", `/hub/v1/rooms/${id}/messages`, { text, idempotencyKey: randomUUID() });
  /** Everything ordinary a member's page does. */
  const ordinary = async (who: typeof a) => [
    (await r!.call(who, "GET", "/hub/v1/rooms?v=2")).status,
    (await r!.call(who, "GET", `/hub/v1/rooms/${id}`)).status,
    (await r!.call(who, "GET", `/hub/v1/rooms/${id}/messages`)).status,
    (await post(who, `from ${randomUUID()}`)).status,
  ];
  /** Mark the kept answers as older than the refresh interval, so the next tick is due to read them. */
  const age = () => r!.db.prepare("UPDATE hub_people SET last_checked_at=?").run(Date.now() - HUB_ELIGIBILITY_REFRESH_MS - 1);
  return { admin, a, b, alex, bob, id, post, ordinary, age };
}

/** An open rooms stream: `next(marker)` reads until the marker, or reports that the stream ended first. */
async function stream(cookie: string, signal: AbortSignal) {
  const response = await fetch(`${r!.base}/hub/v1/rooms/events?postUnread=1`, { headers: { Cookie: cookie }, signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let wire = "";
  return async (marker: string): Promise<{ ended: boolean; wire: string }> => {
    while (!wire.includes(marker)) {
      const chunk = await reader.read();
      if (chunk.done) return { ended: true, wire };
      wire += decoder.decode(chunk.value, { stream: true });
    }
    return { ended: false, wire };
  };
}

it("an eligible person's ordinary requests and stream projections never call the directory", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  try {
    const bobStream = await stream(w.b.cookie, stop.signal), alexStream = await stream(w.a.cookie, stop.signal);
    const before = r!.directoryCalls;
    expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
    expect(await w.ordinary(w.b)).toEqual([200, 200, 200, 200]);
    expect((await w.post(w.admin, "projected to both")).status).toBe(200);
    expect((await bobStream("projected to both")).ended).toBe(false);
    expect((await alexStream("projected to both")).ended).toBe(false);
    expect(r!.directoryCalls - before).toBe(0);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("sign-in still asks the directory, and a person it refuses is not signed in", async () => {
  r = await s3bRig(); r.addPerson("dana", "Dana");
  const real = r.directory.signIn.bind(r.directory); let asked = 0;
  r.directory.signIn = async (login, password) => { asked++; return real(login, password); };
  await r.signIn("dana");
  expect(asked).toBe(1);
  r.setEligible("dana", false);
  const refused = await fetch(`${r.base}/hub/v1/session`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://hub.example.test" }, body: JSON.stringify({ login: "dana", password: "pw-dana" }) });
  expect(refused.status).not.toBe(200);
});

it("the refresh: a person no longer eligible is refused on the very next request, and their open stream ends at its next event", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  try {
    const bobStream = await stream(w.b.cookie, stop.signal), alexStream = await stream(w.a.cookie, stop.signal);
    r!.setEligible("bob", false);
    expect(await w.ordinary(w.b)).toEqual([200, 200, 200, 200]);       // not due yet: the kept answer stands
    w.age();
    expect(await r!.http.refreshEligibility!()).toBeGreaterThan(0);
    expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
    expect((await w.post(w.b, "after refresh")).status).toBe(401);
    expect((await w.post(w.admin, "after bob left")).status).toBe(200);
    const bobs = await bobStream("after bob left");
    expect(bobs.ended).toBe(true); expect(bobs.wire).not.toContain("after bob left");
    expect((await alexStream("after bob left")).ended).toBe(false);   // nobody else is touched
    expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
    // Eligible again in the directory: a fresh sign-in works.
    r!.setEligible("bob", true);
    const again = await r!.signIn("bob");
    expect((await r!.call(again, "GET", "/hub/v1/rooms?v=2")).status).toBe(200);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("the refresh reads only people whose answer is due, at most a few per tick, oldest first, and each again only after the interval", async () => {
  r = await s3bRig();
  const logins = Array.from({ length: 10 }, (_, i) => `p${i}`);
  for (const login of logins) { r.addPerson(login); await r.signIn(login); }
  const old = Date.now() - HUB_ELIGIBILITY_REFRESH_MS - 1;
  r.db.prepare("UPDATE hub_people SET last_checked_at=?").run(Date.now());                 // everyone fresh …
  for (const [i, login] of logins.slice(0, 6).entries())                                     // … but six, oldest p0
    r.db.prepare("UPDATE hub_people SET last_checked_at=? WHERE login_label=?").run(old - 1000 + i, login);
  const checked = () => (r!.db.prepare("SELECT login_label FROM hub_people WHERE last_checked_at>=? ORDER BY login_label").all(Date.now() - 60_000) as { login_label: string }[]).map((x) => x.login_label);
  const before = r.directoryCalls;
  expect(await r.http.refreshEligibility!()).toBe(HUB_ELIGIBILITY_PER_TICK);
  expect(r.directoryCalls - before).toBe(HUB_ELIGIBILITY_PER_TICK);
  expect(logins.slice(0, 4).every((x) => checked().includes(x))).toBe(true);
  expect(await r.http.refreshEligibility!()).toBe(2);
  expect(await r.http.refreshEligibility!()).toBe(0);                                        // nobody else is due
  expect(r.directoryCalls - before).toBe(6);
});

it("a directory that cannot answer changes nothing: the last answer stands, nobody is signed out, a warning without names", async () => {
  const logs: { level: string; message: string; meta?: Record<string, unknown> }[] = [];
  const w = await world({ log: (level, message, meta) => logs.push({ level, message, meta }) });
  const real = r!.directory.checkEligibility.bind(r!.directory); let failed = 0;
  r!.directory.checkEligibility = async () => { failed++; return { eligible: false, reason: "unavailable" } as never; };
  w.age();
  expect(await r!.http.refreshEligibility!()).toBe(3);             // the admin, alex and bob: each tried once
  expect(failed).toBe(3);
  expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
  expect(await w.ordinary(w.b)).toEqual([200, 200, 200, 200]);
  expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_people WHERE status<>'active'").get() as { n: number }).n).toBe(0);
  expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_sessions WHERE state<>'active'").get() as { n: number }).n).toBe(0);
  const warned = logs.filter((l) => l.message === "Hub eligibility refresh deferred");
  expect(warned).toHaveLength(1);                                   // rate-limited: one line for the burst
  expect(warned[0]).toMatchObject({ level: "warn", meta: { cause: "unavailable" } });
  const text = JSON.stringify(logs);
  for (const s of ["alex", "Alex", "bob", "Bob", personKeyString(w.alex), personKeyString(w.bob)]) expect(text).not.toContain(s);
  // Those people are not tried again at once; the directory answering again changes nothing until then.
  r!.directory.checkEligibility = real;
  const calls = r!.directoryCalls;
  await r!.http.refreshEligibility!();
  expect(r!.directoryCalls).toBe(calls);
});

it("an administrator's check: no longer eligible → sessions end, refused at once, the open stream ends; audited; admins only", async () => {
  const w = await world(), stop = new AbortController(), deadline = setTimeout(() => stop.abort(), 5000);
  try {
    const bobStream = await stream(w.b.cookie, stop.signal);
    const check = (who: typeof w.a, person: string) => r!.call(who, "POST", "/hub/v1/admin/people/check", { person });
    expect((await check(w.a, personKeyString(w.bob))).status).toBe(403);                      // not an administrator
    expect((await check(w.admin, personKeyString(w.alex))).json).toEqual({ eligible: true, sessionsEnded: 0 });
    r!.setEligible("bob", false);
    expect((await check(w.admin, personKeyString(w.bob))).json).toEqual({ eligible: false, sessionsEnded: 1 });
    expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
    expect((await w.post(w.admin, "after the check")).status).toBe(200);
    expect((await bobStream("after the check")).ended).toBe(true);
    expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
    const audits = r!.audits.filter((x) => x.action === "person.directory-checked").map((x) => x.reasonCode);
    expect(audits).toEqual([`eligible:${personKeyString(w.alex)}`, `not-eligible:${personKeyString(w.bob)}`]);
    for (const body of [{}, { person: "nobody" }, { person: personKeyString(w.bob), extra: 1 }])
      expect((await r!.call(w.admin, "POST", "/hub/v1/admin/people/check", body)).status).toBe(400);
  } finally { clearTimeout(deadline); stop.abort(); }
});

it("Hub-side changes stay immediate: removed from a room → refused at once, with no directory call", async () => {
  const w = await world();
  const detail = (await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}`)).json;
  const before = r!.directoryCalls;
  expect((await r!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.id}/members/${detail.me.id}`)).status).toBe(200);
  expect((await r!.call(w.b, "GET", `/hub/v1/rooms/${w.id}/messages`)).status).toBe(403);
  expect((await w.post(w.b, "after removal")).status).toBe(403);
  expect((await r!.call(w.b, "DELETE", "/hub/v1/session")).status).toBeLessThan(300);
  expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
  expect(r!.directoryCalls - before).toBe(0);
});

it("the refresh re-reads disabled people too: re-enabled in the directory → eligible again; each change is audited (the person named, admin-only)", async () => {
  const w = await world();
  r!.setEligible("bob", false); w.age();
  await r!.http.refreshEligibility!();
  const status = () => (r!.db.prepare("SELECT status FROM hub_people WHERE login_label='bob'").get() as { status: string }).status;
  expect(status()).toBe("disabled");
  r!.setEligible("bob", true); w.age();
  await r!.http.refreshEligibility!();
  expect(status()).toBe("active");                                     // without signing in
  const changes = r!.audits.filter((x) => x.action === "person.eligibility-changed");
  expect(changes.map((x) => [x.requestId, x.actor, x.reasonCode])).toEqual([
    ["eligibility-refresh", { kind: "local-host" }, `active-to-disabled:${personKeyString(w.bob)}`],
    ["eligibility-refresh", { kind: "local-host" }, `disabled-to-active:${personKeyString(w.bob)}`],
  ]);
  // Re-reading an unchanged answer is not audited again.
  w.age(); await r!.http.refreshEligibility!(); await r!.http.refreshEligibility!();
  expect(r!.audits.filter((x) => x.action === "person.eligibility-changed")).toHaveLength(2);
  // A fresh sign-in works again.
  expect((await r!.call(await r!.signIn("bob"), "GET", "/hub/v1/rooms?v=2")).status).toBe(200);
});

it("another Hub path's definitive 'not eligible' is recorded as the person's answer: sessions end, refused at once, audited; never throws", async () => {
  const w = await world();
  r!.http.recordIneligible!(w.bob);
  expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
  expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
  expect(r!.audits.filter((x) => x.action === "person.eligibility-changed").map((x) => [x.requestId, x.reasonCode]))
    .toEqual([["directory-answer", `active-to-disabled:${personKeyString(w.bob)}`]]);
  expect(() => r!.http.recordIneligible!({ realm: "corp", objectId: "not-a-key" })).not.toThrow();
  expect(() => r!.http.recordIneligible!({ realm: "corp", objectId: "00000000-1111-4111-8111-111111111111" })).not.toThrow(); // no row: nothing created
  expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_people WHERE object_id='00000000-1111-4111-8111-111111111111'").get() as { n: number }).n).toBe(0);
});

it("M-5863: a person the directory disabled is out also when that can't be recorded; letting them back in still needs its record", async () => {
  const w = await world(), status = () => (r!.db.prepare("SELECT status FROM hub_people WHERE login_label='bob'").get() as { status: string }).status;
  r!.setAuditFails(true, "person.eligibility-changed");
  r!.http.recordIneligible!(w.bob);
  expect(status()).toBe("disabled"); expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
  w.age(); await r!.http.refreshEligibility!();                         // the directory says bob is fine
  expect(status()).toBe("disabled");
  r!.setAuditFails(false);
  expect((await r!.call(w.admin, "POST", "/hub/v1/admin/people/check", { person: personKeyString(w.bob) })).json).toMatchObject({ eligible: true });
  expect(status()).toBe("active");
});

it("M-5863: the administrator's check ends the sessions of somebody who isn't eligible, also without its record", async () => {
  const w = await world();
  r!.setEligible("bob", false); r!.setAuditFails(true, "person.directory-checked");
  expect((await r!.call(w.admin, "POST", "/hub/v1/admin/people/check", { person: personKeyString(w.bob) })).json).toEqual({ eligible: false, sessionsEnded: 1 });
  expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
});

it("the administrator's check is audited once (as the check), not again as a background change", async () => {
  const w = await world();
  r!.setEligible("bob", false);
  expect((await r!.call(w.admin, "POST", "/hub/v1/admin/people/check", { person: personKeyString(w.bob) })).json).toEqual({ eligible: false, sessionsEnded: 1 });
  expect(r!.audits.filter((x) => x.action === "person.eligibility-changed")).toEqual([]);
  expect(r!.audits.filter((x) => x.action === "person.directory-checked")).toHaveLength(1);
});

it("choosing who a grant goes to by login still asks the directory now, not the kept login (a rename never redirects it, #3112)", async () => {
  const w = await world();
  const fleetId = randomUUID(), link = r!.link(fleetId, r!.admin, 1, []);
  const e = { id: randomUUID(), fleetId, owner: r!.admin, displayName: "Desk", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r!.http.receive(r!.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  r!.rename("bob", "robert");                                        // the directory now says this person is "robert" …
  // … while a stale login index (and the Hub's kept row) still say "bob" belongs to them.
  (r!.directory as any).lookupForGrant = async (login: string) => login.toLowerCase() === "bob"
    ? { ok: true, person: { key: w.bob, login: "bob", dn: "private", displayName: "Bob", groups: [] } } : { ok: false, reason: "not-found" };
  const before = r!.directoryCalls;
  await expect(r!.fixtureGrant(w.admin, { exposureId: e.id, exposureRevision: 1, login: "bob", days: 1 })).rejects.toMatchObject({ code: "not-found" });
  expect(r!.directoryCalls - before).toBe(1);                         // the live recheck of that person
  expect(r!.db.prepare("SELECT COUNT(*) n FROM hub_grants").get()).toEqual({ n: 0 });
});

// Fable R1 (#4797): a kept answer counts only for the directory settings it was recorded under. After an administrator
// saves narrower directory settings (the epoch advances; the Hub remounts), an agent owner now outside them is refused at
// the asker's next ask, with no refresh tick: owner-side checks are not tied to the owner's own session.
it("a directory-settings save drops every kept answer: an owner outside the new scope is refused at the next ask", async () => {
  r = await s3bRig(); const owner = r.addPerson("owner", "Owner"); r.addPerson("asker", "Asker");
  const fleetId = randomUUID(), exposureId = randomUUID(), link = r.link(fleetId, owner);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Synthetic", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  const o = await r.signIn("owner"), a = await r.signIn("asker");
  const granted = await r.fixtureGrant(o, { exposureId, exposureRevision: 1, login: "asker", days: 7 });
  const roomId = (await r.call(a, "POST", `/hub/v1/rooms`, { exposureId, grantId: granted.json.grant.id })).json.room.id;
  const ask = (who: { cookie: string; csrf: string }) => r!.call(who, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: "Example question", idempotencyKey: randomUUID() });
  expect((await ask(a)).status).toBe(200);
  // The administrator narrows the directory settings: the owner is outside them now. The save advances the epoch.
  r.setEligible("owner", false);
  const { advanceHubSessionEpoch, readHubSessionEpoch } = await import("../src/hub/session-epoch.js");
  r.db.transaction(() => advanceHubSessionEpoch(r!.db, readHubSessionEpoch(r!.db))).immediate();
  await r.restartHttp();
  expect((r.db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(owner)) as { status: string }).status).toBe("unknown");
  const again = await r.signIn("asker");
  const refused = await ask(again);
  expect(refused.status).not.toBe(200);
  expect((r.db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(owner)) as { status: string }).status).toBe("disabled");
});

// Fable R2 (#4797): the refresh is a pace, not a bound. A kept answer older than HUB_ELIGIBILITY_STALE_MS (the refresh
// interval plus an hour: after an upgrade, or with more people than the pace covers) is read on its next use.
const stale = () => r!.db.prepare("UPDATE hub_people SET last_checked_at=?").run(Date.now() - HUB_ELIGIBILITY_STALE_MS - 1);
it("an answer the refresh has not reached in time is read on its next use: no longer eligible → refused at once", async () => {
  const w = await world(); stale();
  r!.setEligible("bob", false);
  const before = r!.directoryCalls;
  expect((await r!.call(w.b, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);
  expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
  expect(r!.directoryCalls - before).toBe(2);                       // bob once, alex once; then alex's answer is fresh
  const row = r!.db.prepare("SELECT status, last_checked_at FROM hub_people WHERE person=?").get(personKeyString(w.alex)) as { status: string; last_checked_at: number };
  expect(row.status).toBe("active"); expect(row.last_checked_at).toBeGreaterThan(Date.now() - 60_000);
});

it("an old answer read while the directory cannot answer stands: nobody is refused or signed out", async () => {
  const w = await world(); stale();
  r!.directory.checkEligibility = async () => ({ eligible: false, reason: "unavailable" }) as never;
  expect(await w.ordinary(w.a)).toEqual([200, 200, 200, 200]);
  expect(await w.ordinary(w.b)).toEqual([200, 200, 200, 200]);
  expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_people WHERE status<>'active'").get() as { n: number }).n).toBe(0);
  expect((r!.db.prepare("SELECT COUNT(*) n FROM hub_sessions WHERE state<>'active'").get() as { n: number }).n).toBe(0);
});

it("a refresh that has fallen behind says so, with a count and no names", async () => {
  const logs: { level: string; message: string; meta?: Record<string, unknown> }[] = [];
  const w = await world({ log: (level, message, meta) => logs.push({ level, message, meta }) }); stale();
  await r!.http.refreshEligibility!();
  const behind = logs.filter((l) => l.message === "Hub eligibility refresh is behind");
  expect(behind).toEqual([{ level: "warn", message: "Hub eligibility refresh is behind", meta: { overdue: 3 } }]);
  const text = JSON.stringify(logs);
  for (const x of ["alex", "Alex", "bob", "Bob", personKeyString(w.alex), personKeyString(w.bob)]) expect(text).not.toContain(x);
});

it("an answer just past the refresh interval is still kept on use: the refresh's own pace has an hour to reach it", async () => {
  const w = await world();
  r!.db.prepare("UPDATE hub_people SET last_checked_at=?").run(Date.now() - HUB_ELIGIBILITY_REFRESH_MS - 30 * 60_000);
  r!.setEligible("bob", false);
  const before = r!.directoryCalls;
  expect(await w.ordinary(w.b)).toEqual([200, 200, 200, 200]);
  expect(r!.directoryCalls - before).toBe(0);
});
