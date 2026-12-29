/** M-5863: a sign-in that ends by itself is recorded once, by the read that notices it or by the sweep, and ends either way. */
import { afterEach, describe, expect, it } from "vitest";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { hubAcceptsOrigin } from "../src/hub/web-aliases.js";
import { personKeyString } from "../src/hub/identity.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const HOUR = 3_600_000;
let r: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await r?.close(); r = undefined; });
async function world() {
  let t = Date.parse("2026-12-30T01:00:00Z");
  const rig = r = await s3bRig({ now: () => t }), anna = rig.addPerson("anna"), b = await rig.signIn("anna");
  const core = new HubCore(rig.httpDeps, rig.sql), sessions = new HubSessions(core), token = /=([0-9a-f]{64})/.exec(b.cookie)![1]!;
  const events = () => rig.db.prepare("SELECT action, reason, channel, actor_kind, actor_id, at, target_id, target_person, affected FROM hub_audit_pending ORDER BY sequence").all();
  const states = () => rig.db.prepare("SELECT state FROM hub_sessions").pluck().all();
  const event = (reason: string) => ({ action: "session.expired", reason, channel: "web", actor_kind: "system", actor_id: null, at: t, target_id: null, target_person: personKeyString(anna), affected: 1 });
  return { rig, b, core, sessions, token, events, states, event, wait: (ms: number) => { t += ms; }, open: () => rig.call(b, "GET", "/hub/v1/rooms"),
    from: (origin: string) => rig.db.prepare("INSERT INTO hub_session_origins(session_id, origin) SELECT id, ? FROM hub_sessions").run(origin) };
}

describe("the read that notices it", () => {
  it.each([["idle-limit", 1], ["absolute-limit", 9]] as const)("%s: ended and recorded once, however often the old cookie comes back", async (reason, hours) => {
    const w = await world(); w.wait(hours * HOUR + 1);
    for (let i = 0; i < 3; i++) expect((await w.open()).status).toBe(401);
    expect(w.states()).toEqual(["ended"]); expect(w.events()).toEqual([w.event(reason)]);
  });
  it("an address that is no longer listed: over for good, also when the address comes back", async () => {
    const w = await world(); w.from("https://old.hub.test");
    expect((await w.open()).status).toBe(401); expect(w.events()).toEqual([w.event("address-removed")]);
    Object.assign(w.rig.httpDeps, { config: { ...w.rig.httpDeps.config, webAliases: ["https://old.hub.test"] } });
    expect(hubAcceptsOrigin("https://old.hub.test", w.rig.httpDeps.config)).toBe(true);
    expect((await w.open()).status).toBe(401); expect(w.events()).toHaveLength(1);
  });
  it("ends also when the event can't be written; a gap says so", async () => {
    const w = await world(); w.wait(2 * HOUR);
    w.rig.db.exec("CREATE TRIGGER no_event BEFORE INSERT ON hub_audit_pending BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect((await w.open()).status).toBe(401);
    expect(w.states()).toEqual(["ended"]); expect(w.events()).toEqual([]);
    expect(w.rig.db.prepare("SELECT action, missing FROM hub_audit_gaps").all()).toEqual([{ action: "session.expired", missing: 1 }]);
  });
  it("inside a larger change that is undone, the ending and its event go together; the next read does both once", async () => {
    const w = await world(); w.wait(2 * HOUR);
    expect(() => w.core.atomic(() => { expect(w.sessions.session(w.token)).toBeNull(); throw new Error("undone"); })).toThrow("undone");
    expect(w.states()).toEqual(["active"]); expect(w.events()).toEqual([]);
    expect(w.sessions.session(w.token)).toBeNull(); expect(w.sessions.session(w.token)).toBeNull();
    expect(w.states()).toEqual(["ended"]); expect(w.events()).toEqual([w.event("idle-limit")]);
  });
  it("no event for a session that was ended otherwise: signed out, disabled, unknown cookie", async () => {
    const w = await world();
    expect((await w.rig.call(w.b, "DELETE", "/hub/v1/session")).status).toBe(200);
    w.wait(9 * HOUR); await w.open(); expect(w.sessions.session("0".repeat(64))).toBeNull(); w.sessions.sweep();
    expect(w.events()).toEqual([]);
  });
  it("a session that is still good stays, without an event", async () => {
    const w = await world(); w.wait(HOUR - 1); expect((await w.open()).status).toBe(200); expect(w.sessions.sweep()).toBe(0);
    expect(w.states()).toEqual(["active"]); expect(w.events()).toEqual([]);
  });
});

describe("the sweep", () => {
  it("ends what nobody came back to, each once, in small steps; a read afterwards adds nothing", async () => {
    const w = await world(); for (const login of ["ben", "cleo", "dan", "eve"]) { w.rig.addPerson(login); await w.rig.signIn(login); }
    w.wait(2 * HOUR); await w.rig.signIn("ben");
    expect(w.sessions.sweep(2)).toBe(5); expect(w.sessions.sweep(2)).toBe(0);
    expect(w.states().filter(s => s === "active")).toHaveLength(1);
    await w.open(); expect(w.events()).toHaveLength(5);
  });
  it("runs with the Hub's background refresh, at most once an hour", async () => {
    const w = await world(); await w.rig.http.refreshEligibility!();
    w.wait(HOUR + 1); await w.rig.http.refreshEligibility!();
    expect(w.events()).toEqual([w.event("idle-limit")]);
    await w.rig.signIn("anna"); w.rig.db.prepare("UPDATE hub_sessions SET seen_at=0 WHERE state='active'").run();
    w.wait(HOUR / 2); await w.rig.http.refreshEligibility!(); expect(w.events()).toHaveLength(1);
    w.wait(HOUR / 2); await w.rig.http.refreshEligibility!(); expect(w.events()).toHaveLength(2);
  });
});
