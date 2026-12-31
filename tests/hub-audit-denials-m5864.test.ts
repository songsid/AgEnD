/** M-5864: refused attempts by strangers become bounded summaries, and what they cause never takes the room of administrators' events. */
import Database from "better-sqlite3";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHubMigrations } from "../src/hub/db.js";
import { HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { HUB_AUDIT_PENDING_MIGRATION } from "../src/hub/audit/pending.js";
import { DENIAL_CHANNELS, DENIAL_LIMITS, DENIAL_REASONS, HubDenials, type HubDenial } from "../src/hub/audit/denials.js";
import { auditNetworkOf } from "../src/hub/audit/network.js";
import { HubAuditHandover, type HandoverBatch } from "../src/hub/audit/recorder/handover.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { auditCodeOf } from "../src/hub/audit/recorder/projection.js";
import { AUDIT_NETWORKS, isAuditEvent, type AuditEvent, type RecorderBatch } from "../src/hub/audit/recorder/protocol.js";
import { HubAuditRecord, RECORDER_ROOM, type RecorderRoom } from "../src/hub/audit/recorder/store.js";
import { HubCore } from "../src/hub/http/core.js";
import { HubSessions } from "../src/hub/sessions.js";
import { hubDevices } from "../src/hub/device-gate/devices.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const undo: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const step of undo.splice(0).reverse()) await step(); });
const person = (n: number) => ({ realm: "corp", objectId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
const wrong = (over: Partial<HubDenial<"sign-in">> = {}): HubDenial<"sign-in"> => ({ channel: "sign-in", reason: "credentials", network: "public", ...over });
function counter(at = 1_000) {
  vi.useFakeTimers();
  const clock = { now: at }, ready = vi.fn(), denials = new HubDenials(ready, () => clock.now);
  undo.push(() => denials.close());
  return { clock, ready, denials, tenSeconds: () => vi.advanceTimersByTime(DENIAL_LIMITS.bucketMs) };
}
function file(): string {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-denials-")); undo.push(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
  return path;
}
function record(options: { room?: RecorderRoom; free?: () => number; now?: () => number; path?: string } = {}) {
  const path = options.path ?? file(), store = new HubAuditRecord(path, options.now ?? (() => 9_000), { free: () => Number.MAX_SAFE_INTEGER, ...options }); undo.push(() => store.close());
  const look = new Database(path); undo.push(() => look.close());
  return { path, store, look, count: (kind: string) => look.prepare("SELECT COUNT(*) FROM audit_events WHERE class=?").pluck().get(kind),
    gaps: () => look.prepare("SELECT reason, class, first_sequence AS first, last_sequence AS last, missing, from_at AS since, until_at AS until, open FROM audit_gaps ORDER BY id").all() };
}
function handover(denials: HubDenials) {
  const db = new Database(":memory:"); undo.push(() => db.close()); applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
  const people = new HubAuditPeople(new Database(":memory:"));
  return { people, of: new HubAuditHandover(db, people, auditCodeOf(Buffer.alloc(32, 7)), undefined, denials) };
}
let n = 0;
const frame = ({ full: _full, ...batch }: HandoverBatch): RecorderBatch => ({ ...batch, n: ++n });

describe("ten seconds of refused attempts", () => {
  it("become one row for each kind, with the first and last time and how many", () => {
    const c = counter();
    for (let i = 0; i < 5_000; i++) { c.clock.now = 1_000 + i; c.denials.note(wrong()); }
    c.denials.note(wrong({ network: "office" })); c.denials.note(wrong({ person: person(1) }));
    expect(c.denials.rows(0, 128)).toEqual([]); expect(c.ready).not.toHaveBeenCalled();
    c.tenSeconds();
    expect(c.ready).toHaveBeenCalledOnce();
    expect(c.denials.rows(0, 128)).toMatchObject([{ sequence: 1, at: 1_000, last: 5_999, count: 5_000, person: null, network: "public" }, { sequence: 2, count: 1, network: "office" }, { sequence: 3, count: 1, person: `corp/${person(1).objectId}` }]);
    c.tenSeconds(); expect(c.ready).toHaveBeenCalledOnce();   // nothing happened: no timer, no row
    expect(vi.getTimerCount()).toBe(0);
  });
  it("stay few however many accounts are tried, and one channel's flood takes no room of another", () => {
    const c = counter();
    for (let i = 0; i < 20_000; i++) c.denials.note(wrong({ person: person(i) }));
    for (let i = 0; i < 20_000; i++) c.denials.note({ channel: "device-code", reason: "no-address", network: "public", person: person(i) });
    for (const channel of DENIAL_CHANNELS) for (const reason of DENIAL_REASONS[channel]) for (const network of AUDIT_NETWORKS) if (channel !== "sign-in" && channel !== "device-code") c.denials.note({ channel, reason, network } as HubDenial);
    c.tenSeconds();
    const rows = c.denials.rows(0, 5_000), of = (channel: string) => rows.filter(row => row.channel === channel);
    expect(rows.length).toBeLessThanOrEqual(1_024);
    expect(of("sign-in")).toHaveLength(513); expect(of("sign-in").at(-1)).toMatchObject({ reason: "overflow", person: null, count: 20_000 - 512 });
    expect(of("device-code").reduce((sum, row) => sum + row.count, 0)).toBe(20_000);
    for (const channel of DENIAL_CHANNELS) if (channel !== "sign-in" && channel !== "device-code") expect(of(channel), channel).toHaveLength(DENIAL_REASONS[channel].length * AUDIT_NETWORKS.length);
    expect(rows.filter(row => row.reason === "overflow").map(row => row.channel).sort()).toEqual(["device-code", "sign-in"]);
  });
  it("take only listed words", () => {
    const c = counter();
    for (const bad of [{ reason: "Anna typed this" }, { channel: "constructor" }, { channel: "Anna" }]) c.denials.note({ ...wrong(), ...bad } as never);
    c.denials.note({ ...wrong(), network: "203.0.113.9" } as never); c.tenSeconds();
    expect(c.denials.rows(0, 9)).toMatchObject([{ reason: "credentials", network: "unknown" }]);
  });
  it("go by the kind of network only", () => {
    const from = (remoteAddress?: string, headers = {}) => auditNetworkOf({ headers, socket: { remoteAddress } });
    expect(["127.0.0.1", "::1", "::ffff:127.0.0.1", "192.168.1.9", "::ffff:10.0.0.1", "203.0.113.9", "2001:db8::1", "100.64.0.1", undefined].map(a => from(a)))
      .toEqual(["this-computer", "this-computer", "this-computer", "office", "office", "public", "public", "unknown", "unknown"]);
    expect(from("127.0.0.1", { "cf-connecting-ip": "203.0.113.9" })).toBe("cloudflare");
    expect(from("203.0.113.9", { "cf-connecting-ip": "10.0.0.1" })).toBe("public");
  });
  it("wait in bounded memory while the recorder is stopped, and what is left out shows as missing", () => {
    const c = counter(), r = record(), h = handover(c.denials);
    h.of.attach([]);
    for (let i = 0; i < 12; i++) { for (let p = 0; p < 512; p++) c.denials.note(wrong({ person: person(p) })); c.tenSeconds(); }
    expect(c.denials.waiting()).toEqual({ rows: DENIAL_LIMITS.queue, oldestAt: 1_000 });
    const drain = () => { for (let batch = h.of.next("denials"); batch; batch = h.of.next("denials")) { expect(r.store.accept(frame(batch)).t).toBe("ack"); h.of.delivered(batch); } };
    c.clock.now = 50_000; expect(c.denials.wholeUntil(DENIAL_LIMITS.queue)).toBe(1_000);   // recorded or not, what was left out isn't told yet
    drain(); expect(c.denials.waiting()).toEqual({ rows: 0, oldestAt: null });
    // Told at once, without another attempt after it.
    const gap = { reason: "shed", first: 4_097, last: 6_144, missing: 2_048 };
    expect(r.count("refused")).toBe(DENIAL_LIMITS.queue); expect(r.gaps()).toMatchObject([gap]); expect(h.of.whole()).toBe(50_000);
    expect(h.of.next("denials")).toBeNull();
    c.denials.note(wrong()); c.tenSeconds(); drain();
    expect(r.count("refused")).toBe(DENIAL_LIMITS.queue + 1); expect(r.gaps()).toMatchObject([gap]);
    expect(r.look.prepare("SELECT MAX(sequence) FROM audit_events").pluck().get()).toBe(6_145);
  });
  it("leave as codes: the account's, never its name", () => {
    const c = counter(), h = handover(c.denials); h.of.attach([]);
    c.denials.note(wrong({ person: person(1) })); c.denials.note(wrong()); c.tenSeconds();
    const events = h.of.next("denials")!.events;
    expect(events.every(isAuditEvent)).toBe(true);
    expect(events).toMatchObject([{ class: "refused", action: "refused.sign-in", result: "denied", reason: "credentials", actorKind: "unknown", actor: null, targetKind: "person", target: h.people.code(`corp/${person(1).objectId}`), network: "public" }, { target: null }]);
    expect(JSON.stringify(events)).not.toContain(person(1).objectId);
  });
});

describe("a Hub that starts again", () => {
  it("records from when to when refused attempts may be missing, once, and a recorder that starts again records none", () => {
    const first = counter(), r = record({ now: () => 20_000 }), one = handover(first.denials);
    one.of.attach([]); const hello = one.of.next("denials")!;
    expect(hello).toMatchObject({ fresh: true, from: 0, to: 0, events: [] });
    expect(r.store.accept(frame(hello)).t).toBe("ack"); one.of.delivered(hello); expect(one.of.next("denials")).toBeNull();
    expect(r.gaps()).toEqual([]);   // the very first Hub: nothing before it
    first.denials.note(wrong()); first.tenSeconds();
    r.store.beat(1, one.of.whole()); r.store.close(); first.clock.now = 50_000;
    const again = record({ path: r.path, now: () => 50_000 });
    one.of.attach(again.store.cursors()); const more = one.of.next("denials")!;
    expect(more).toMatchObject({ fresh: false, from: 0, to: 1 }); again.store.accept(frame(more));
    expect(again.gaps()).toEqual([]); again.store.close();
    const later = record({ path: r.path, now: () => 90_000 }), two = handover(counter().denials);
    two.of.attach(later.store.cursors()); expect(later.store.accept(frame(two.of.next("denials")!)).t).toBe("ack");
    expect(later.gaps()).toMatchObject([{ reason: "restarted", since: 50_000, until: 90_000 }]);
  });
  it("counts from the first attempt that was still in memory, whatever was stored after it", () => {
    const first = counter(10_000), r = record({ now: () => first.clock.now }), one = handover(first.denials);
    one.of.attach([]); expect(one.of.whole()).toBeNull();   // before the Hub is known: the gap before it isn't told yet
    const send = () => { const batch = one.of.next("denials")!; expect(r.store.accept(frame(batch)).t).toBe("ack"); one.of.delivered(batch); return batch; };
    send(); first.clock.now = 30_000; expect(one.of.whole()).toBe(30_000);
    first.denials.note(wrong()); first.clock.now = 35_000;
    r.store.accept({ ...mixed(0, 4), whole: one.of.whole() }); first.clock.now = 38_000; expect(r.store.beat(1, one.of.whole()).t).toBe("ack");
    const stops = (at: number) => { const copy = file(); rmSync(copy); r.look.prepare("VACUUM INTO ?").run(copy); chmodSync(copy, 0o600);
      const next = record({ path: copy, now: () => at }), two = handover(new HubDenials(() => {}, () => at)); two.of.attach(next.store.cursors()); next.store.accept(frame(two.of.next("denials")!)); return next.gaps(); };
    expect(stops(40_000)).toMatchObject([{ reason: "restarted", since: 30_000, until: 40_000 }]);
    // The ten seconds are over but the row isn't sent: still from there. Sent: from then on.
    first.tenSeconds(); r.store.beat(2, one.of.whole()); expect(stops(41_000)).toMatchObject([{ since: 30_000 }]);
    first.clock.now = 42_000; expect(send()).toMatchObject({ to: 1, whole: 42_000 }); expect(stops(43_000)).toMatchObject([{ since: 42_000, until: 43_000 }]);
  });
  it("without a word about it, attempts may be missing since the record began", () => {
    const r = record({ now: () => 5_000 }); r.store.accept(mixed(0, 4)); r.store.close();
    const next = record({ path: r.path, now: () => 9_000 }), two = handover(counter(9_000).denials); two.of.attach(next.store.cursors()); next.store.accept(frame(two.of.next("denials")!));
    expect(next.gaps()).toMatchObject([{ reason: "restarted", since: 5_000, until: 9_000 }]);
  });
  it("a batch whose answer got lost isn't waiting any more once the recorder says where it is", () => {
    const c = counter(), r = record(), h = handover(c.denials); h.of.attach([]); c.denials.note(wrong()); c.tenSeconds();
    expect(r.store.accept(frame(h.of.next("denials")!)).t).toBe("ack"); expect(c.denials.waiting().rows).toBe(1);   // no `delivered`
    h.of.attach(r.store.cursors()); expect(h.of.waiting().denials).toEqual({ rows: 0, oldestAt: null }); expect(h.of.next("denials")).toBeNull(); expect(r.count("refused")).toBe(1);
  });
});

const GEN = "00000000-0000-4000-8000-0000000000aa";
const event = (sequence: number, kind: AuditEvent["class"]): AuditEvent => ({ sequence, at: sequence, class: kind, action: "a.b", result: "completed", reason: null, actorKind: "local-host", actor: null, targetKind: null, target: null, room: null, fleet: null, operation: null, flow: null, affected: 1, last: null, network: null });
const mixed = (from: number, to: number): RecorderBatch => ({ t: "batch", addresses: [], n: ++n, source: "chain", generation: GEN, fresh: from === 0, from, to, mark: null, gaps: [], whole: null,
  events: Array.from({ length: to - from }, (_, i) => event(from + i + 1, (["admin", "access", "activity", "refused"] as const)[i % 4]!)) });
describe("room", () => {
  it("each kind has its own: a full one is left out, as one gap for as long as it lasts, and administrators' events always go in", () => {
    const r = record({ room: { ...RECORDER_ROOM, rows: { refused: 910, activity: 20, access: 1_000 } } });
    let answer = r.store.accept(mixed(0, 40)); expect(answer).toMatchObject({ t: "ack", out: ["refused"] });
    answer = r.store.accept(mixed(40, 100)); expect(answer).toMatchObject({ t: "ack", out: ["activity", "refused"] });
    r.store.accept(mixed(100, 128));
    expect([r.count("admin"), r.count("access"), r.count("activity"), r.count("refused")]).toEqual([32, 32, 20, 10]);
    expect(r.gaps()).toEqual([{ reason: "shed", class: "activity", first: 83, last: 127, missing: 12, since: 83, until: 127, open: 1 }, { reason: "shed", class: "refused", first: 44, last: 128, missing: 22, since: 44, until: 128, open: 1 }]);
    expect(r.store.cursors()).toMatchObject([{ sequence: 128 }]);
    // Another generation of the same source (a Hub that started again, a backup put back): those two are over.
    const other = mixed(0, 4); r.store.accept({ ...other, generation: "00000000-0000-4000-8000-0000000000bb", events: other.events.map(e => ({ ...e, at: e.at + 1_000 })) });
    expect(r.gaps().map(gap => (gap as { open: number; missing: number })).map(gap => [gap.missing, gap.open])).toEqual([[12, 0], [22, 0], [1, 1], [1, 1]]);
  });
  it("is given up in order as the disk fills, and at the end nothing is written at all: the events stay in the Hub", () => {
    let free = Number.MAX_SAFE_INTEGER, at = 0; const r = record({ free: () => free }), step = () => { const answer = r.store.accept(mixed(at, at + 4)); if (answer.t === "ack") at += 4; return answer; };
    expect(step()).toMatchObject({ out: [] });
    free = RECORDER_ROOM.free.refused - 1; expect(step()).toMatchObject({ out: ["refused"] });
    free = RECORDER_ROOM.free.activity - 1; expect(step()).toMatchObject({ out: ["activity", "refused"] });
    free = RECORDER_ROOM.free.access - 1; expect(step()).toMatchObject({ out: ["access", "activity", "refused"] });
    expect(r.count("admin")).toBe(4);
    free = RECORDER_ROOM.keepFree - 1; expect(step()).toMatchObject({ t: "no", reason: "full" });
    expect(r.store.cursors()).toMatchObject([{ sequence: 16 }]);
    // Not even that nothing happened.
    const signs = () => r.look.prepare("SELECT at FROM audit_beat").pluck().all(); expect(r.store.beat(1, 77)).toEqual({ t: "no", n: 1, reason: "full" }); expect(signs()).toEqual([]);
    free = RECORDER_ROOM.keepFree; expect(r.store.beat(2, 77).t).toBe("ack"); expect(signs()).toEqual([77]);
    free = Number.MAX_SAFE_INTEGER; expect(step()).toMatchObject({ out: [] });
    expect(r.gaps()).toMatchObject([{ class: "refused", missing: 3, open: 0 }, { class: "activity", missing: 2, open: 0 }, { class: "access", missing: 1, open: 0 }]);
  });
  it("a flood uses up its own day at most, and the next day has as much again", () => {
    const clock = { now: 100 * 86_400_000 }, r = record({ now: () => clock.now, room: { ...RECORDER_ROOM, rows: { ...RECORDER_ROOM.rows, refused: 910 } } });
    const flood = (from: number, to: number): RecorderBatch => ({ ...mixed(from, to), events: Array.from({ length: to - from }, (_, i) => event(from + i + 1, "refused")) });
    expect(r.store.accept(flood(0, 9))).toMatchObject({ out: [] }); expect(r.store.accept(flood(9, 100))).toMatchObject({ out: ["refused"] });
    expect(r.count("refused")).toBe(10);
    clock.now += 86_400_000; expect(r.store.accept(flood(100, 105))).toMatchObject({ out: [] });
    expect(r.count("refused")).toBe(15); expect(r.gaps()).toMatchObject([{ class: "refused", missing: 90, open: 0 }]);
  });
  it("a record of the first version keeps its events and counts them", () => {
    const path = file(), old = new Database(path);
    old.exec(`CREATE TABLE audit_sources (id INTEGER PRIMARY KEY, source TEXT NOT NULL, generation TEXT NOT NULL, sequence INTEGER NOT NULL, mark TEXT, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(source, generation));
      CREATE TABLE audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL REFERENCES audit_sources(id), sequence INTEGER NOT NULL, recorded_at INTEGER NOT NULL, at INTEGER NOT NULL, class TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL,
        reason TEXT, actor_kind TEXT NOT NULL, actor TEXT, target_kind TEXT, target TEXT, room TEXT, fleet TEXT, operation TEXT, flow TEXT, affected INTEGER NOT NULL, UNIQUE(source_id, sequence));
      CREATE INDEX audit_events_recorded ON audit_events(recorded_at);
      CREATE TABLE audit_gaps (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL REFERENCES audit_sources(id), reason TEXT NOT NULL, first_sequence INTEGER NOT NULL, last_sequence INTEGER NOT NULL, missing INTEGER NOT NULL, recorded_at INTEGER NOT NULL);
      CREATE TABLE audit_beat (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), at INTEGER NOT NULL);
      INSERT INTO audit_sources VALUES(1,'chain','${GEN}',1,NULL,1,1); INSERT INTO audit_events VALUES(1,1,1,1,1,'activity','a.b','completed',NULL,'local-host',NULL,NULL,NULL,NULL,NULL,NULL,NULL,1); PRAGMA user_version = 1;`);
    old.close();
    const r = record({ path });
    expect(r.store.accept(mixed(1, 5)).t).toBe("ack");
    expect(r.look.prepare("SELECT class, rows FROM audit_room ORDER BY class").all()).toEqual([{ class: "access", rows: 1 }, { class: "activity", rows: 2 }, { class: "admin", rows: 1 }, { class: "refused", rows: 1 }]);
  });
});

describe("where strangers are refused", () => {
  const OUT = "https://hub.example.org";
  it("a sign-in tells its reason, and the account only when the directory chose it", async () => {
    const clock = { now: Date.now(), tick: 0 }, r = await s3bRig({ now: () => clock.now }); undo.push(() => r.close());
    r.httpDeps.signInClock = () => clock.tick;
    const anna = r.addPerson("anna"), ben = r.addPerson("ben");
    const sessions = new HubSessions(new HubCore({ ...r.httpDeps, config: { ...r.httpDeps.config, webAliases: [OUT], deviceGates: [OUT] } }, r.sql));
    vi.spyOn(r.directory, "signIn").mockImplementation(async (login, password, before) => {
      const p = r.people.get(login); if (!p) return { ok: false, reason: "invalid-credentials" };
      if (before && !before(p.key)) return { ok: false, reason: "backpressure" };
      return password === p.password ? { ok: true, person: { key: p.key, login: p.login, dn: "x", groups: [] } } : { ok: false, reason: "invalid-credentials" };
    });
    const { pass } = hubDevices.add(r.db, { person: anna, login: "anna", origin: OUT, browser: "Chrome on Windows" }, clock.now);
    const told: unknown[] = [], attempt = (login: string, password: string, origin = r.httpDeps.config.webOrigin, own?: string) => sessions.signIn(login, password, origin, own, (reason, who) => { told.push([reason, who]); }).catch(() => undefined);
    await attempt("anna", "pw-anna"); expect(told.splice(0)).toEqual([]);
    await attempt("anna", "wrong"); await attempt("nobody", "wrong"); expect(told.splice(0)).toEqual([["credentials", anna], ["credentials", undefined]]);
    await attempt("anna", "pw-anna", OUT); await attempt("ben", "pw-ben", OUT, pass); expect(told.splice(0)).toEqual([["no-device", undefined], ["other-account", ben]]);
    for (let i = 0; i < 8; i++) await attempt("ben", "wrong");
    expect(told).toContainEqual(["limited", undefined]);
    vi.spyOn(r.directory, "signIn").mockResolvedValue({ ok: false, reason: "unavailable" }); told.length = 0;
    await attempt("carl", "x"); expect(told).toEqual([]);   // the directory's failure is nobody's attempt
    // A counter that fails never changes the answer.
    await expect(sessions.signIn("nobody2", "x", r.httpDeps.config.webOrigin, undefined, () => { throw new Error("counter"); })).rejects.toMatchObject({ code: "unavailable" });
  });
  it("the web tells the channel, reason and kind of network, and nothing of a page that is only signed out", async () => {
    const r = await s3bRig({}); undo.push(() => r.close());
    r.addPerson("anna"); const denied = vi.fn(); r.httpDeps.denied = denied; await r.restartHttp();
    const nobody = await r.signIn("anna"); denied.mockClear();
    await r.call({ ...nobody, cookie: "" } as never, "GET", "/hub/v1/session"); await r.call({ ...nobody, cookie: "" } as never, "GET", "/hub/v1/rooms");
    expect(denied).not.toHaveBeenCalled();
    await r.call({ ...nobody, cookie: "" } as never, "POST", "/hub/v1/session", { login: "anna", password: "SECRET-wrong" });
    expect(denied.mock.calls.flat()).toEqual([expect.objectContaining({ channel: "sign-in", reason: "credentials" })]);
    expect(JSON.stringify(denied.mock.calls)).not.toMatch(/SECRET|"anna"|127\.0\.0\.1/);
  });
  it("sits at every place that is reachable without a sign-in", async () => {
    const { readFileSync } = await import("node:fs"), source = (name: string) => readFileSync(join(import.meta.dirname, "..", "src", "hub", name), "utf8");
    expect(source("server.ts").match(/this\.denied\(req, "(?:join|pairing|member-link)"/g)).toHaveLength(6);
    expect(source("device-gate/gate.ts").match(/this\.denied\(req, "(?:address|device-code)"/g)!.length).toBeGreaterThanOrEqual(12);
    expect(source("join/http.ts")).toContain('channel: "join"'); expect(source("mcp/http.ts").match(/this\.denied\(req\)/g)).toHaveLength(3);
  });
});
