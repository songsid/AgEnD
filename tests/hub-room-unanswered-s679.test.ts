/**
 * S-679 (M-5466 step 3): after two questions in a row without an answer, a group room keeps saying so, names the agent's owner as
 * the person to ask, and the asker's room is unread with one notice at most (user decision 12-24). A real Hub and its own page code.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { page, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { personKeyString } from "../src/hub/identity.js";
import { applyHubMigrations } from "../src/hub/db.js";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/schema.js";
import { createRoomStreamAuthority, installRoomStreamTriggers, sqliteRoomStreamVersion } from "../src/hub/http/stream-authority.js";
import { HUB_DIRECTORY_SETTINGS_MIGRATION } from "../src/hub/settings-directory-decision.js";
import { HUB_WEB_ADDRESS_MIGRATION } from "../src/hub/settings-web-address-decision.js";
import { HUB_MEMBER_ADDRESS_MIGRATION } from "../src/hub/settings-member-address-decision.js";
import type { HubExposure } from "../src/hub/types.js";
import { UNANSWERED_NOTICE_MS } from "../src/hub/rooms/unanswered-notice.js";
import { HUB_HEADER_FEATURES, HUB_ROOM_UNANSWERED_CAPABILITY, parseServerFrame } from "../src/hub/protocol.js";
import { unansweredAnywhere } from "../src/hub/rooms/unanswered.js";

const HOUR = 3_600_000, DAY = 24 * HOUR, caps = ["welcome-caps-v1", "room-ask-v1", "room-answer-status-v1", "room-cannot-answer-v1", "room-react-v1"];
let silent: any, notify: any, thread: any, composer: any, i18n: any, r: Awaited<ReturnType<typeof s3bRig>> | undefined, pg: AppPage | undefined;
const realNow = Date.now;
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19280/ui/hub" });
  silent = await import("/ui/js/hub-room-silent.js"); notify = await import("/ui/js/hub-room-notify.js"); thread = await import("/ui/js/hub-room-thread.js");
  composer = await import("/ui/js/hub-room-composer.js"); i18n = await import("/assets/app-i18n.js"); p.restore();
});
afterEach(async () => { Date.now = realNow; await pg?.unmount(); pg?.restore(); pg = undefined; i18n.setLang("en", { store: false }); thread.forgetHubRoomStores(); await r?.close(); r = undefined; });
const settle = () => new Promise(done => setTimeout(done, 60));

/** Two agents of the administrator's in one room with Alex and Sam; the clock is the test's own. */
async function world(historyForNew: "all" | "since-join" = "all", resumable = false) {
  let at = Date.UTC(2026, 11, 22, 1, 10);
  r = await s3bRig({ now: () => at, realAudit: true });
  if (resumable) {   // as a running Hub has it: streams on the fast path, and one can be taken up again where it broke off
    for (const migration of [HUB_DIRECTORY_SETTINGS_MIGRATION, HUB_WEB_ADDRESS_MIGRATION, HUB_MEMBER_ADDRESS_MIGRATION]) migration.up(r.db);
    const authority = createRoomStreamAuthority({ dataVersion: sqliteRoomStreamVersion(r.db), now: () => at, held: () => true, retired: () => {} });
    expect(installRoomStreamTriggers(r.db, authority)).toBe(true); r.httpDeps.roomStreamAuthority = () => authority; await r.restartHttp();
  }
  const hub = r, alex = personKeyString(hub.addPerson("alex", "Alex")), sam = personKeyString(hub.addPerson("sam", "Sam")), kim = personKeyString(hub.addPerson("kim", "Kim"));
  let admin = await hub.signIn("admin"); const fleetId = randomUUID(), link = hub.link(fleetId, hub.admin, 1, caps);
  const share = (displayName: string): HubExposure => ({ id: randomUUID(), fleetId, owner: hub.admin, displayName, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
  const notes = share("Notes"), helper = share("Helper");
  await hub.http.receive(hub.frame("exposure.snapshot", { revision: 1, exposures: [notes, helper] }, link) as never, link);
  const open = async (name: string) => {
    const path = `/hub/v1/rooms/${(await hub.call(admin, "POST", "/hub/v1/rooms", { name, people: [alex, sam] })).json.room.id}`;
    if (historyForNew !== "all") expect((await hub.call(admin, "PATCH", path, { historyForNew })).status).toBe(200);
    for (const a of [notes, helper]) expect((await hub.call(admin, "POST", `${path}/members`, { kind: "agent", id: a.id })).status).toBe(200);
    return path;
  };
  const room = await open("Weekly");
  const signed = async (login: string) => login === "admin" ? (admin = await hub.signIn("admin")) : hub.signIn(login);
  const w = {
    hub, room, open, notes, helper, people: { alex, sam, kim },
    async ask(who = "alex", to: HubExposure[] = [notes], path = room, more: Record<string, unknown> = {}) {
      const sent = await hub.call(await signed(who), "POST", `${path}/messages`, { text: `${to.map(a => `@${a.displayName}`).join(" ")} status?`, mentions: to.map(a => a.id), idempotencyKey: randomUUID(), ...more });
      expect(sent.status, JSON.stringify(sent.json)).toBe(200); await settle(); return (sent.json.message ?? sent.json).id as string;
    },
    wake: async () => { await hub.http.receive(hub.frame("agent.state", { exposureId: notes.id, state: "idle" }, link) as never, link); await settle(); },
    now: () => at, later: async (ms: number) => { at += ms; await w.wake(); },
    /** The open questions' time runs out now, with no day passing for the people signed in. */
    runOut: async () => { hub.db.prepare("UPDATE hub_room_deliveries SET expires_at=? WHERE state IN ('queued','sent')").run(at); await w.wake(); },
    frameOf: (question: string, agent = notes) => { const d = hub.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=? AND exposure_id=?").get(question, agent.id) as { id: string };
      return hub.sent.find(s => s.frame.type === "room.ask" && (s.frame as any).payload.messageId === d.id)!.frame as any; },
    /** The agent's Fleet answers (or says that no answer comes). */
    async answer(question: string, how: "text" | "finished-without-answer" | "cannot-answer" = "text", agent = notes) {
      const ask = w.frameOf(question, agent).payload;
      await hub.http.receive(hub.frame("room.answer", { messageId: ask.messageId, roomId: ask.roomId, exposureId: agent.id, answerId: randomUUID(), text: how === "text" ? "All good." : "", ...(how === "text" ? {} : { notAnswered: how }) }, link) as never, link); await settle();
    },
    detail: async (who = "sam", path = room) => (await hub.call(await signed(who), "GET", path)).json,
    of: async (who = "sam", agent = notes, path = room) => (await w.detail(who, path)).members.find((m: any) => m.id === agent.id).unanswered,
    unread: async (who: string, path = room) => { const list = (await hub.call(await signed(who), "GET", "/hub/v1/rooms?v=2")).json.rooms; return list.find((x: any) => path.endsWith(x.id)).unread as number; },
    read: async (who: string, path = room) => expect((await hub.call(await signed(who), "POST", `${path}/read`, {})).status).toBe(200),
    /** What a signed-in page of this person receives; `last`: where an earlier stream of theirs stopped. */
    async stream(session: any, last?: string) {
      const stop = new AbortController(), events: any[] = [], out = { events, last: "", close: () => stop.abort(), take: () => events.splice(0).filter(e => e.type !== "presence.changed") };
      const res = await fetch(`${hub.base}/hub/v1/rooms/events`, { headers: { Cookie: session.cookie, ...(last ? { "Last-Event-ID": last } : {}) }, signal: stop.signal }); expect(res.status).toBe(200);
      void (async () => { let text = ""; const words = new TextDecoder(); for await (const chunk of res.body as any) { text += words.decode(chunk, { stream: true });
        for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) { const line = (k: string) => text.slice(0, end).split("\n").find(l => l.startsWith(`${k}: `))?.slice(k.length + 2), id = line("id"), data = line("data");
          if (id) out.last = id; if (line("event") && data) events.push({ type: line("event"), ...JSON.parse(data) }); text = text.slice(end + 2); } } })().catch(() => {});
      await settle(); return out;
    },
  };
  return w;
}

describe("the count behind the line", () => {
  it("starts at the second question in a row that ran out, counts on, and is gone at the next answer", async () => {
    const w = await world(), first = Date.UTC(2026, 11, 22, 1, 10);
    await w.ask(); await w.later(DAY); expect(await w.of()).toBeUndefined();
    await w.ask("sam"); await w.later(DAY); expect(await w.of()).toEqual({ count: 2, since: first });
    await w.ask(); await w.later(DAY); expect(await w.of("alex")).toEqual({ count: 3, since: first }); expect(await w.of("admin")).toEqual({ count: 3, since: first });
    const next = await w.ask(); expect(await w.of()).toEqual({ count: 3, since: first });   // still true while it is asked again
    await w.answer(next); expect(await w.of()).toBeUndefined();
    await w.ask(); await w.later(DAY); expect(await w.of()).toBeUndefined();                // and it starts again from none
  });
  it("also counts an agent that finished without answering or can take no question, once each, and a late answer ends it", async () => {
    const w = await world(), a = await w.ask(); await w.answer(a, "finished-without-answer"); const b = await w.ask(); await w.answer(b, "cannot-answer");
    expect((await w.of()).count).toBe(2); await w.later(DAY); expect((await w.of()).count).toBe(2);   // `a` runs out as well: the same question
    const c = await w.ask(); await w.answer(c, "finished-without-answer"); expect((await w.of()).count).toBe(3); await w.answer(c); expect(await w.of()).toBeUndefined();
  });
  it("a reaction to a question ends it", async () => {
    const w = await world(); for (let i = 0; i < 2; i++) { await w.ask(); await w.later(DAY); }
    const id = await w.ask(), d = w.hub.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(id) as { id: string };
    const { settleDelivery } = await import("../src/hub/rooms/delivery-state.js"); settleDelivery(w.hub.db, d.id, { kind: "reaction", at: 1 }); expect(await w.of()).toBeUndefined();
  });
  it("withdrawn and deleted questions don't count, also one deleted after it ended", async () => {
    const w = await world(), alex = async (method: string, path: string) => expect((await w.hub.call(await w.hub.signIn("alex"), method, path)).status).toBe(200);
    await w.ask(); await w.later(DAY);
    await alex("POST", `${w.room}/messages/${await w.ask()}/withdraw`); await alex("DELETE", `${w.room}/messages/${await w.ask()}`); await w.later(DAY); expect(await w.of()).toBeUndefined();
    const ended = await w.ask(); await w.later(DAY); expect((await w.of()).count).toBe(2);
    await alex("DELETE", `${w.room}/messages/${ended}`); expect(await w.of()).toBeUndefined();
  });
  it("each room and each agent on its own", async () => {
    const w = await world(), other = await w.open("Other");
    for (let i = 0; i < 2; i++) await w.ask(); await w.ask("alex", [w.helper]); await w.ask("alex", [w.notes], other); await w.later(DAY);
    expect((await w.of()).count).toBe(2); expect(await w.of("sam", w.helper)).toBeUndefined(); expect(await w.of("sam", w.notes, other)).toBeUndefined();
    await w.answer(await w.ask("alex", [w.notes], other)); expect((await w.of()).count).toBe(2);
  });
  it("an older question that runs out after a newer one was answered is not 'in a row'", async () => {
    const w = await world(); await w.ask(); await w.ask(); await w.later(HOUR); await w.answer(await w.ask()); await w.later(DAY); expect(await w.of()).toBeUndefined();
  });
  it("a question ended by a change to the sharing is not the agent's silence; one agent mentioning another is not a question of a person's", async () => {
    const w = await world(), { settleDelivery } = await import("../src/hub/rooms/delivery-state.js");
    for (const reason of ["publication-changed", null, "publication-changed"]) { const d = w.hub.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(await w.ask()) as { id: string }; settleDelivery(w.hub.db, d.id, { kind: "retired", reason }); }
    expect(await w.of()).toBeUndefined(); expect(w.hub.db.prepare("SELECT COUNT(*) n FROM hub_room_unanswered").get()).toEqual({ n: 0 });
    for (let i = 0; i < 2; i++) { const q = await w.ask(); w.hub.db.prepare("UPDATE hub_room_deliveries SET source_exposure_id=? WHERE parent_id=?").run(w.helper.id, q);
      settleDelivery(w.hub.db, (w.hub.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(q) as { id: string }).id, { kind: "expired", reason: null }); }
    expect(await w.of()).toBeUndefined();
  });
  it("a member who may not see older messages counts only the questions they can see", async () => {
    const w = await world("since-join"); for (let i = 0; i < 2; i++) { await w.ask(); await w.later(DAY); }
    expect((await w.hub.call(await w.hub.signIn("admin"), "POST", `${w.room}/members`, { kind: "person", id: w.people.kim })).status).toBe(200);
    expect((await w.of("sam")).count).toBe(2); expect(await w.of("kim")).toBeUndefined();
    for (let i = 0; i < 2; i++) { await w.ask(); await w.later(DAY); }
    expect((await w.of("sam")).count).toBe(4); expect((await w.of("kim")).count).toBe(2);
  });
  it("an agent that leaves the room and is added again starts at none, and nothing of it is kept", async () => {
    const w = await world(); for (let i = 0; i < 2; i++) { await w.ask(); await w.later(DAY); }
    const admin = await w.hub.signIn("admin"); expect((await w.hub.call(admin, "DELETE", `${w.room}/members/${w.notes.id}`)).status).toBe(200);
    expect(w.hub.db.prepare("SELECT COUNT(*) n FROM hub_room_unanswered").get()).toEqual({ n: 0 });
    expect((await w.hub.call(admin, "POST", `${w.room}/members`, { kind: "agent", id: w.notes.id })).status).toBe(200); expect(await w.of()).toBeUndefined();
  });
  it("an upgrade counts the questions that already ended, and nothing before the last answer", async () => {
    const w = await world(); await w.ask(); await w.later(DAY); await w.answer(await w.ask()); await w.later(HOUR); const since = [] as number[];
    for (let i = 0; i < 3; i++) { const id = await w.ask(); since.push((w.hub.db.prepare("SELECT created_at n FROM hub_room_deliveries WHERE parent_id=?").get(id) as { n: number }).n); await w.later(DAY); }
    await w.ask("alex", [w.helper]); await w.later(DAY);
    const kept = w.hub.db.prepare("SELECT agent_member,asked_at,delivery_id,audience,asker_member,counted FROM hub_room_unanswered ORDER BY 1,2,3").all(), own = HUB_HTTP_MIGRATIONS.find(m => m.component === "s3-room-unanswered")!;
    w.hub.db.exec("DROP TABLE hub_room_unanswered; DROP TABLE hub_room_missed; DROP INDEX hub_room_deliveries_last_answer"); own.up(w.hub.db);
    expect(w.hub.db.prepare("SELECT agent_member,asked_at,delivery_id,audience,asker_member,counted FROM hub_room_unanswered ORDER BY 1,2,3").all()).toEqual(kept); expect(kept).toHaveLength(4);
    expect(await w.of()).toEqual({ count: 3, since: since[0] }); expect(await w.unread("alex")).toBe(1);   // the answer from before; nobody is told about old ended questions
    const db = new Database(":memory:"); try { applyHubMigrations(db, HUB_HTTP_MIGRATIONS); expect(() => applyHubMigrations(db, HUB_HTTP_MIGRATIONS.filter(m => m !== own))).toThrow(/s3-room-unanswered/); } finally { db.close(); }
  });
});

describe("the count for the agent's owner, over all rooms (S-699)", () => {
  const total = (w: Awaited<ReturnType<typeof world>>, agent = w.notes) => unansweredAnywhere(w.hub.db, agent.id);
  it("adds up the rooms, starts at two, and an answer in any of them ends it", async () => {
    const w = await world(), other = await w.open("Release");
    await w.ask(); await w.runOut(); expect(total(w)).toBeUndefined();
    await w.later(HOUR); await w.ask("sam", [w.notes], other); await w.runOut();
    expect(total(w)).toEqual({ count: 2, since: Date.UTC(2026, 11, 22, 1, 10) });
    expect(await w.of(), "one in each room is not a row in either").toBeUndefined();
    await w.later(HOUR); await w.ask("sam", [w.notes], other); await w.runOut(); expect(total(w)?.count).toBe(3);
    await w.later(HOUR); const heard = await w.ask(); await w.later(1000); await w.answer(heard);
    expect(total(w)).toBeUndefined();
    expect((await w.of("sam", w.notes, other))?.count, "the other room keeps its own line").toBe(2);
    await w.later(HOUR); await w.ask(); await w.runOut(); expect(total(w), "counted from that answer on").toBeUndefined();
  });
  it("is each agent's own, without withdrawn or deleted questions, and gone with the room it was in", async () => {
    const w = await world(), other = await w.open("Release");
    const id = await w.ask("alex", [w.notes, w.helper]); await w.runOut();
    await w.later(HOUR); await w.ask("alex", [w.notes], other); await w.runOut();
    expect([total(w)?.count, total(w, w.helper)]).toEqual([2, undefined]);
    expect((await w.hub.call(await w.hub.signIn("alex"), "DELETE", `${w.room}/messages/${id}`)).status).toBe(200); expect(total(w)).toBeUndefined();
    await w.later(HOUR); await w.ask("alex", [w.notes], other); await w.runOut(); expect(total(w)?.count).toBe(2);
    expect((await w.hub.call(await w.hub.signIn("admin"), "DELETE", `${other}/members/${w.notes.id}`)).status).toBe(200); expect(total(w)).toBeUndefined();
  });
  /** Asked and left without an answer, `n` times, an hour apart. */
  const miss = async (w: Awaited<ReturnType<typeof world>>, n: number, path = w.room) => { for (let i = 0; i < n; i++) { await w.later(HOUR); await w.ask("alex", [w.notes], path); await w.runOut(); } };
  it("an answer in one room still counts after the agent has left that room", async () => {
    const w = await world(), other = await w.open("Release"); await miss(w, 2); expect(total(w)?.count).toBe(2);
    await w.later(HOUR); const heard = await w.ask("sam", [w.notes], other); await w.later(1000); await w.answer(heard); expect(total(w)).toBeUndefined();
    expect((await w.hub.call(await w.hub.signIn("admin"), "DELETE", `${other}/members/${w.notes.id}`)).status).toBe(200);
    expect(total(w), "nothing from before that answer comes back").toBeUndefined(); expect((await w.of())?.count, "the first room keeps its own line").toBe(2);
    await miss(w, 1); expect(total(w), "counted from that answer on").toBeUndefined(); await miss(w, 1); expect(total(w)?.count).toBe(2); expect((await w.of())?.count).toBe(4);
  });
  it("an answer after a reaction to the same question is the later response, for the owner and in its room", async () => {
    const w = await world(), other = await w.open("Release"), { settleDelivery } = await import("../src/hub/rooms/delivery-state.js");
    const react = async (question: string) => { const d = w.hub.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(question) as { id: string }; settleDelivery(w.hub.db, d.id, { kind: "reaction", at: w.now() }); };
    await w.later(HOUR); const open = await w.ask("sam", [w.notes], other); await react(open);
    await miss(w, 2); expect(total(w)?.count, "both came after the reaction").toBe(2);
    await w.later(1000); await w.answer(open); expect(total(w)).toBeUndefined(); expect((await w.of())?.count, "the first room keeps its own line").toBe(2);
    // The same in one room: a question asked before the answer, and ended after it, is not in a row with later ones.
    await w.later(HOUR); const again = await w.ask("sam", [w.notes], other); await react(again); await w.later(1000); const between = await w.ask("alex", [w.notes], other);
    await w.later(1000); await w.answer(again); await w.answer(between, "finished-without-answer"); expect(await w.of("sam", w.notes, other)).toBeUndefined();
    await miss(w, 1, other); expect(await w.of("sam", w.notes, other), "one since that answer").toBeUndefined(); expect(total(w)).toBeUndefined();
  });
  it("an upgrade knows the answers there are", async () => {
    const w = await world(), other = await w.open("Release"); await miss(w, 2); await w.later(HOUR); await w.answer(await w.ask("sam", [w.notes], other)); await miss(w, 1); expect(total(w)).toBeUndefined();
    const kept = w.hub.db.prepare("SELECT * FROM hub_room_responses").all(), own = HUB_HTTP_MIGRATIONS.find(m => m.component === "s3-room-response")!; expect(kept).toHaveLength(1);
    w.hub.db.exec("DROP TABLE hub_room_responses"); own.up(w.hub.db); expect(w.hub.db.prepare("SELECT * FROM hub_room_responses").all()).toEqual(kept); expect(total(w)).toBeUndefined();
  });
  it("an upgrade takes an answer after a reaction at the answer's time, and a reaction alone at its own", async () => {
    const w = await world(), other = await w.open("Release"), { settleDelivery } = await import("../src/hub/rooms/delivery-state.js"), all = () => w.hub.db.prepare("SELECT * FROM hub_room_responses ORDER BY 1,2").all() as { room_id: string; at: number }[];
    const react = async (question: string) => { const d = w.hub.db.prepare("SELECT id FROM hub_room_deliveries WHERE parent_id=?").get(question) as { id: string }; settleDelivery(w.hub.db, d.id, { kind: "reaction", at: w.now() }); };
    const upgrade = () => { w.hub.db.exec("DROP TABLE hub_room_responses; DROP TABLE hub_room_unanswered; DROP TABLE hub_room_missed; DROP INDEX hub_room_deliveries_last_answer");
      for (const c of ["s3-room-unanswered", "s3-room-response"]) HUB_HTTP_MIGRATIONS.find(m => m.component === c)!.up(w.hub.db); };
    const open = await w.ask("sam", [w.notes], other); await react(open); const reacted = w.now(); await miss(w, 2);
    upgrade(); expect(all().map(x => x.at), "a reaction alone").toEqual([reacted]); expect(total(w)?.count).toBe(2);
    await w.later(1000); await w.answer(open); const live = all(); expect(live.map(x => x.at)).toEqual([w.now()]);
    upgrade(); expect(all()).toEqual(live); expect(total(w), "the owner stays clear").toBeUndefined(); expect((await w.of())?.count, "the first room keeps its own line").toBe(2);
    // In one room, S-679's step read the reaction's time too: two misses before the answer are not a row after it.
    await w.later(HOUR); const again = await w.ask("sam", [w.notes], other); await react(again); await miss(w, 2, other); expect((await w.of("sam", w.notes, other))?.count).toBe(2);
    await w.later(1000); await w.answer(again); upgrade(); expect(await w.of("sam", w.notes, other)).toBeUndefined(); expect(total(w)).toBeUndefined(); expect((await w.of())?.count).toBe(2);
    await miss(w, 2, other); expect(total(w)?.count, "and a new silence counts").toBe(2);
  });
});

describe("the owner's Fleet is told (S-699)", () => {
  const told = (w: Awaited<ReturnType<typeof world>>) => w.hub.sent.filter(s => s.frame.type === "room.unanswered");
  const lists = (w: Awaited<ReturnType<typeof world>>) => told(w).map(s => (parseServerFrame(JSON.stringify(s.frame)).payload as any).agents);
  const gathered = () => new Promise(done => setTimeout(done, UNANSWERED_NOTICE_MS + 150));
  const connect = async (w: Awaited<ReturnType<typeof world>>, features = [...caps, HUB_ROOM_UNANSWERED_CAPABILITY], owner = w.hub.admin, fleet = w.notes.fleetId!) => {
    w.hub.http.memberReady!(w.hub.link(fleet, owner, 1, features) as never); await settle(); };
  it("on connect, and when its agents fall silent or answer: the agent, how many and since when, and nothing else", async () => {
    const w = await world(); await connect(w); expect(lists(w), "nothing to say").toEqual([]);
    await w.ask(); await w.runOut(); await w.later(HOUR); await w.ask("sam"); await w.runOut(); await gathered();
    const since = Date.UTC(2026, 11, 22, 1, 10); expect(lists(w)).toEqual([[{ exposureId: w.notes.id, count: 2, since }]]);
    expect(JSON.stringify(told(w))).not.toMatch(/Weekly|Alex|Sam|status\?/);
    await gathered(); expect(told(w), "no change, no message").toHaveLength(1);
    const mine = async (who: string) => (await w.hub.call(await w.hub.signIn(who), "GET", "/hub/v1/exposures")).json.mine.map((e: any) => [e.displayName, e.unanswered]);
    expect(await mine("admin"), "and on the Hub, to the owner").toEqual([["Helper", undefined], ["Notes", { count: 2, since }]]); expect(await mine("sam")).toEqual([]);
    await connect(w); expect(lists(w), "again after a new connection").toHaveLength(2); expect(lists(w)[1]).toEqual(lists(w)[0]);
    await w.later(HOUR); const q = await w.ask(); await w.answer(q); await gathered(); expect(lists(w).at(-1)).toEqual([]);
  }, 30_000);
  it("only a Fleet that knows the message, and only its own agents to their owner", async () => {
    const w = await world(); await w.ask(); await w.runOut(); await w.later(HOUR); await w.ask(); await w.runOut();
    await connect(w, caps); await connect(w, undefined, w.hub.admin, randomUUID()); await connect(w, undefined, w.hub.addPerson("lee", "Lee"));
    expect(told(w)).toEqual([]); await connect(w); expect(told(w)).toHaveLength(1);
    expect(HUB_HEADER_FEATURES, "the hello is full: a name there would send every Fleet to the legacy offer").toContain(HUB_ROOM_UNANSWERED_CAPABILITY);
  });
});

describe("the asker is told", () => {
  it.each([false, true])("the asker's room is unread, nobody else's, until they read it (running Hub: %s)", async (running) => {
    const w = await world("all", running); await w.ask(); await w.read("alex"); await w.read("sam"); const a = await w.hub.signIn("alex"), alex = await w.stream(a), sam = await w.stream(await w.hub.signIn("sam"));
    try {
      expect([await w.unread("alex"), await w.unread("sam")]).toEqual([0, 0]); alex.take(); sam.take();
      await w.runOut(); expect([await w.unread("alex"), await w.unread("sam")]).toEqual([1, 0]);
      const counts = (s: typeof alex) => s.take().filter(e => e.type === "unread.changed").map(e => e.unread); expect(counts(alex)).toEqual([1]); expect(counts(sam)).toEqual([0]);
      await w.read("alex"); await settle(); expect(await w.unread("alex")).toBe(0); expect(counts(alex)).toEqual([0]);
    } finally { alex.close(); sam.close(); }
  });
  it("a late answer is one unread message, not two, and a deleted question none", async () => {
    const w = await world(), a = await w.ask(); await w.read("alex"); await w.answer(a, "finished-without-answer"); expect(await w.unread("alex")).toBe(1); await w.answer(a); expect(await w.unread("alex")).toBe(1); await w.read("alex");
    const b = await w.ask(); await w.later(DAY); expect(await w.unread("alex")).toBe(1); expect((await w.hub.call(await w.hub.signIn("alex"), "DELETE", `${w.room}/messages/${b}`)).status).toBe(200); expect(await w.unread("alex")).toBe(0);
  });
  it("a question that ended before a newer one was answered is not told again when its time runs out (Prism)", async () => {
    const w = await world(), me = (await w.detail("alex")).me, a = await w.ask(); await w.answer(a, "finished-without-answer"); expect(await w.unread("alex")).toBe(1); await w.read("alex");
    await w.answer(await w.ask()); await w.read("alex"); const s = await w.stream(await w.hub.signIn("alex"));
    try {
      await w.runOut(); await settle(); expect(w.hub.db.prepare("SELECT state FROM hub_room_deliveries WHERE parent_id=?").get(a)).toEqual({ state: "expired" });
      expect(await w.unread("alex")).toBe(0); expect(s.take().map(e => notify.notifyKind(e, me)).filter(Boolean)).toEqual([]);
      await w.ask(); await w.runOut(); expect(await w.unread("alex")).toBe(1); await settle(); expect(s.take().map(e => notify.notifyKind(e, me)).filter(Boolean)).toEqual(["unanswered"]);   // a new one is
    } finally { s.close(); }
  });
  it("reading up to a message leaves a question asked after it unread (Prism)", async () => {
    const w = await world(), first = await w.ask(); await w.ask("sam", []); const second = await w.ask(); await w.read("alex"); await w.runOut(); expect(await w.unread("alex")).toBe(2);
    const upTo = async (post: string) => expect((await w.hub.call(await w.hub.signIn("alex"), "POST", `${w.room}/read`, { upTo: post })).status).toBe(200);
    await upTo(first); expect(await w.unread("alex")).toBe(1); await upTo(first); expect(await w.unread("alex")).toBe(1); await upTo(second); expect(await w.unread("alex")).toBe(0);
  });
  it.each([false, true])("one notice per agent, room and asker until the agent answers; each asker gets their own (running Hub: %s)", async (running) => {
    const w = await world("all", running), me = (await w.detail("alex")).me, sam = (await w.detail("sam")).me, session = await w.hub.signIn("alex"); let s = await w.stream(session);
    const pings = async () => { await settle(); const got = s.take(); return [me, sam].map(who => got.map(e => notify.notifyKind(e, who)).filter(Boolean)); };
    try {
      const first = await w.ask(); await w.runOut(); expect(await pings()).toEqual([["unanswered"], []]);
      // Also with the first one deleted (a running Hub ends the streams of a room whose messages were deleted or answered; a page opens another).
      await w.hub.call(await w.hub.signIn("alex"), "DELETE", `${w.room}/messages/${first}`); s.close(); s = await w.stream(session); for (let i = 0; i < 2; i++) { await w.ask(); await w.runOut(); expect(await pings()).toEqual([[], []]); }
      await w.ask("sam"); await w.runOut(); expect(await pings()).toEqual([[], ["unanswered"]]);
      await w.answer(await w.ask()); s.close(); s = await w.stream(session); await w.answer(await w.ask(), "finished-without-answer"); expect(await pings()).toEqual([["unanswered"], []]);
      await w.runOut(); expect(await pings()).toEqual([[], []]);   // the same question runs out later
    } finally { s.close(); }
  });
  it("a page that was away for a moment gets the notice from the stream's replay", async () => {
    const w = await world("all", true), session = await w.hub.signIn("alex"), before = await w.stream(session); await w.ask(); await settle(); before.close(); expect(before.last).not.toBe("");
    await w.runOut(); const after = await w.stream(session, before.last);
    try { expect(after.events.find(e => e.type === "message.updated")).toMatchObject({ missNotice: true, message: { stage: "not-answered" } }); } finally { after.close(); }
  });
});

/** Sam's and the owner's own page, drawn from the Hub's answers; `live` hands it one stream event. */
async function show(w: Awaited<ReturnType<typeof world>>, who: string) {
  let detail = await w.detail(who), on: any = {}, reads = 0; const store: any = {};
  const messages = async () => (await w.hub.call(await w.hub.signIn(who), "GET", `${w.room}/messages`)).json.messages;
  pg = page({ url: "http://127.0.0.1:19280/ui/hub" }); thread.forgetHubRoomStores(); let rows = await messages(), marked = 0;
  let held: Promise<void> | null = null;
  const client = { room: async () => { reads++; const now = detail; if (held) await held; return { ok: true, ...now }; }, roomMessages: async () => ({ ok: true, messages: rows, more: false }), subscribeRooms: (x: any) => { on = { ...on, ...x }; return () => {}; }, markRoomRead: async () => { marked++; return { ok: true }; } };
  await pg.mount(h(thread.HubRoomPage, { roomId: detail.room.id, listed: detail.room, client, meId: detail.me.id, Thread: (p: any) => { store.s = p.store; return null; } }));
  const wait = async (ok: () => boolean) => { for (let i = 0; i < 160 && !ok(); i++) await new Promise(done => setTimeout(done, 5)); };
  await wait(() => store.s?.loaded() && !!pg!.root.querySelector("textarea")); await new Promise(done => setTimeout(done, 30));
  const line = () => { const el = pg!.root.querySelector('.hub-status[role="status"]') as any; return el ? [...el.querySelectorAll(".lbl, .hub-status-part")].map((x: any) => String(x.textContent)).join(" ") : null; };
  return { line, wait, store: () => store.s, reads: () => reads, marked: () => marked,
    /** The room's next reads answer only once released, each with what the Hub knew when it was asked. */
    hold() { let free!: () => void; held = new Promise<void>(done => { free = done; }); return () => { held = null; free(); }; },
    send: (message: any) => on["message.updated"]({ roomId: detail.room.id, message }),
    /** What the Hub knows now, and the event for one message. */
    async live(question: string) { detail = await w.detail(who); rows = await messages(); const m = rows.find((x: any) => x.answerTo === question) ?? rows.find((x: any) => x.id === question); on["message.updated"]({ roomId: detail.room.id, message: m }); } };
}

describe("the line in the room", () => {
  const day = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric" }), when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  it("names the owner to everyone else, and is about the reader for the owner; it updates in place and goes at the next answer", async () => {
    const w = await world(), since = Date.UTC(2026, 11, 22, 1, 10); await w.ask(); await w.later(DAY); await w.ask(); await w.later(DAY);
    const owner = await show(w, "admin"); expect(owner.line()).toBe(`Notes hasn't answered the last 2 questions You can check it. since ${day(since)}`); await pg!.unmount(); pg!.restore();
    const sam = await show(w, "sam"), want = (n: number) => `Notes hasn't answered the last ${n} questions since ${day(since)}`;
    expect(sam.line()).toBe(want(2));
    // Pressed, the whole sentence, with whom to ask; pressed again, the short one.
    const press = async () => { fire(pg!.root.querySelector(".hub-status-toggle") as never, "click"); await settle(); };
    await press(); expect(sam.line()).toBe(`Notes hasn't answered the last 2 questions here, since ${when(since)}. Its owner, Hub Admin, can check it.`); await press(); expect(sam.line()).toBe(want(2));
    const third = await w.ask(); await sam.live(third); const before = sam.reads(); await w.later(DAY); await sam.live(third); await sam.wait(() => sam.line() === want(3)); expect(sam.line()).toBe(want(3)); expect(sam.reads()).toBe(before + 1);
    expect(pg!.root.querySelectorAll(".hub-dock .work-bar")).toHaveLength(1);
    const fourth = await w.ask(); await sam.live(fourth); await w.answer(fourth); const reads = sam.reads(); await sam.live(fourth); await sam.wait(() => sam.line() === null); expect(sam.line()).toBeNull(); expect(sam.reads()).toBe(reads);
  });
  it("a read of the room from before a live answer doesn't bring the line back (Prism)", async () => {
    const w = await world(); await w.ask(); await w.later(DAY); const second = await w.ask(), third = await w.ask(), sam = await show(w, "sam"); expect(sam.line()).toBeNull();
    w.hub.db.prepare("UPDATE hub_room_deliveries SET expires_at=0 WHERE parent_id=?").run(second); await w.wake(); expect(await w.of()).toMatchObject({ count: 2 });
    const release = sam.hold(), reads = sam.reads(); await sam.live(second); await sam.wait(() => sam.reads() > reads); expect(sam.reads()).toBe(reads + 1);
    await w.answer(third); await sam.live(third); release(); await new Promise(done => setTimeout(done, 60)); expect(sam.line()).toBeNull(); expect(await w.of()).toBeUndefined();
    // The next two that end are said again.
    await w.later(HOUR); for (let i = 0; i < 2; i++) { const q = await w.ask(); await sam.live(q); await w.later(DAY); await sam.live(q); } await sam.wait(() => sam.line() !== null); expect(sam.line()).toContain("the last 2 questions");
  });
  it("nor does one from before a question was deleted: the room is read again", async () => {
    const w = await world(); await w.ask(); await w.later(DAY); const second = await w.ask(), sam = await show(w, "sam"); await w.later(DAY);
    const release = sam.hold(), reads = sam.reads(); await sam.live(second); await sam.wait(() => sam.reads() > reads);
    expect((await w.hub.call(await w.hub.signIn("alex"), "DELETE", `${w.room}/messages/${second}`)).status).toBe(200); const rows = (await w.hub.call(await w.hub.signIn("sam"), "GET", `${w.room}/messages`)).json.messages;
    await sam.live(second); sam.send(rows.find((x: any) => x.id === second)); release(); await sam.wait(() => sam.reads() > reads + 1); await new Promise(done => setTimeout(done, 30)); expect(sam.reads()).toBeGreaterThan(reads + 1); expect(sam.line()).toBeNull();
  });
  it("the asker's own open page reads the room when their question ends", async () => {
    const w = await world(), q = await w.ask(); await w.ask("sam", []);   // a newer message is the last one on the page
    const alex = await show(w, "alex"), before = alex.marked(); await w.later(DAY); await alex.live(q); await alex.wait(() => alex.marked() > before); expect(alex.marked()).toBe(before + 1);
  });
});

describe("the words", () => {
  const agent = (id: string, more = {}) => ({ kind: "agent", id, name: id, presence: "idle", owner: { name: "Alex" }, unanswered: { count: 8, since: Date.UTC(2026, 11, 22, 1, 10) }, ...more });
  const at = (lang: string) => { i18n.setLang(lang, { store: false }); return silent.silentLine([agent("A")]).match(/since (.+?)\. Its|從 (.+?) 起/).slice(1).find(Boolean); };
  it("one agent", () => {
    const en = at("en"); expect(silent.silentLine([agent("A")])).toBe(`A hasn't answered the last 8 questions here, since ${en}. Its owner, Alex, can check it.`);
    expect(silent.silentLine([agent("A", { owner: {} })])).toBe(`A hasn't answered the last 8 questions here, since ${en}. Its owner can check it.`);
    expect(silent.silentLine([agent("A", { unanswered: { count: 120, since: 0 } })])).toContain("the last 99+ questions"); expect(silent.silentLine([agent("A", { unanswered: undefined })])).toBeNull(); expect(silent.silentLine(undefined)).toBeNull(); expect(silent.silentLine([agent("A", { unanswered: { count: 1, since: 0 } })])).toBeNull();
    const zh = at("zh-TW"); expect(silent.silentLine([agent("A")])).toBe(`A 從 ${zh} 起，最近 8 個問題都沒有回答。可以請擁有者 Alex 檢查。`); expect(silent.silentLine([agent("A", { owner: { name: "Alex", mine: true } })])).toBe(`A 從 ${zh} 起，最近 8 個問題都沒有回答。你可以檢查一下。`);
  });
  it("several agents: all of them, or the one that the draft names", () => {
    const all = ["A", "B", "C", "D"].map(id => agent(id));
    expect(silent.silentLine(all.slice(0, 2))).toBe("2 agents haven't answered recent questions here: A, B. Their owners can check them.");
    expect(silent.silentLine(all)).toBe("4 agents haven't answered recent questions here: A, B, C and 1 more. Their owners can check them.");
    expect(silent.silentLine(all, ["B"])).toMatch(/^B hasn't answered the last 8 questions here/); expect(silent.silentLine(all, ["A", "B"])).toMatch(/^4 agents/);
    i18n.setLang("zh-TW", { store: false }); expect(silent.silentLine(all)).toBe("4 個 Agent 最近的問題都沒有回答：A、B、C 等。可以請擁有者檢查。");
  });
  it("the @ menu says it at that agent, before its owner", () => {
    const detail = { room: { kind: "group" }, me: { id: "me" }, members: [agent("A", { intro: "Keeps the notes" }), agent("B", { unanswered: undefined, intro: "Helps" })] }, hint = (id: string) => composer.mentionOptions(detail, id).find((o: any) => o.key === id).hint;
    expect(hint("A")).toBe("Hasn't answered the last 8 questions here · Alex"); expect(hint("B")).toBe("Helps · Alex");
    i18n.setLang("zh-TW", { store: false }); expect(hint("A")).toBe("最近 8 個問題都沒有回答 · Alex");
  });
  it("what a live message means for the count", () => {
    const members = [agent("A")], m = (stage: string, more = {}) => ({ author: { kind: "agent", id: "A" }, stage, ...more });
    expect(silent.silentChange(m("answered"), m("working"), members)).toBe("answered"); expect(silent.silentChange(m("answered"), m("answered"), members)).toBeNull(); expect(silent.silentChange(m("answered"), undefined, members)).toBe("read");
    expect(silent.silentChange(m("not-answered"), m("working"), [])).toBe("read"); expect(silent.silentChange(m("not-answered"), m("not-answered"), members)).toBeNull(); expect(silent.silentChange(m("working"), m("queued"), members)).toBeNull();
    expect(silent.silentChange({ removed: "author", author: { kind: "person", id: "x" } }, undefined, members)).toBe("read"); expect(silent.silentChange({ removed: "author", author: { kind: "person", id: "x" } }, undefined, [])).toBeNull();
    // While the room is being read, a count that isn't shown yet can still arrive with that read.
    expect(silent.silentChange(m("answered"), m("working"), [])).toBeNull(); expect(silent.silentChange(m("answered"), m("working"), [], true)).toBe("answered"); expect(silent.silentChange(m("answered"), undefined, [], true)).toBe("read");
    expect(silent.silentChange({ removed: "author", author: { kind: "person", id: "x" } }, undefined, [], true)).toBe("read");
  });
});
