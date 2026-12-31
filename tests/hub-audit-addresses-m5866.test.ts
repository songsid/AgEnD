/** M-5866: full IP addresses: off by default, a file for each time they are on, gone when they are turned off, seen by Hub administrators only. */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHubMigrations } from "../src/hub/db.js";
import { addressFile, auditAddressOf, HubAuditAddresses, sweepAuditAddresses } from "../src/hub/audit/addresses.js";
import { HubDenials, type HubDenial } from "../src/hub/audit/denials.js";
import { createHubAuditExport } from "../src/hub/audit/export.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { HUB_AUDIT_PENDING_MIGRATION } from "../src/hub/audit/pending.js";
import { ADDRESS_ROOM, RecorderAddresses, type StoredEvent } from "../src/hub/audit/recorder/addresses.js";
import { startHubAuditRecorder } from "../src/hub/audit/recorder/index.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { isRecorderBatch, type AuditEvent, type EventAddress, type RecorderBatch, type RecorderFound } from "../src/hub/audit/recorder/protocol.js";
import { RecorderSession } from "../src/hub/audit/recorder/session.js";
import { auditFromOf, createHubAuditSearch } from "../src/hub/audit/search.js";
import { HubProtocolError } from "../src/hub/validation.js";
import * as atomic from "../src/atomic-write.js";
import { settleAddressSwitch } from "../src/hub/audit/address-switch.js";
import { takeHubOwnerLease } from "../src/hub/owner-lease.js";
import { restoreHome } from "../src/update-restore.js";
import { takeSnapshot } from "../src/update-snapshot.js";

const DAY = 86_400_000, T0 = Date.UTC(2027, 0, 1), GEN = "00000000-0000-4000-8000-0000000000aa", E1 = "00000000-0000-4000-8000-0000000000e1", E2 = "00000000-0000-4000-8000-0000000000e2";
const undo: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const step of undo.splice(0).reverse()) await step(); });
function folder(): string {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-addresses-"));
  chmodSync(home, 0o700); undo.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
const files = (home: string) => existsSync(join(home, "hub/audit")) ? readdirSync(join(home, "hub/audit")).filter(name => name.startsWith("addresses-")) : [];
const req = (remoteAddress: string | undefined, cf?: unknown) => ({ headers: cf === undefined ? {} : { "cf-connecting-ip": cf }, socket: { remoteAddress } });
const event = (sequence: number, over: Partial<AuditEvent> = {}): AuditEvent => ({ sequence, at: T0, class: "refused", action: "refused.sign-in", result: "denied", reason: "credentials", actorKind: "unknown", actor: null,
  targetKind: null, target: null, room: null, fleet: null, operation: null, flow: null, affected: 1, last: T0, network: "public", ...over });
const from = (sequence: number, seen: string | null, told: string | null = null, count = 1): EventAddress => ({ sequence, seen, told, count });

describe("which address", () => {
  it("is the connection's; what a tunnel says is kept beside it, only as one plain address and only from nearby", () => {
    expect(auditAddressOf(req("203.0.113.9"))).toEqual({ seen: "203.0.113.9", told: null });
    expect(auditAddressOf(req("::ffff:192.168.1.7", "203.0.113.9"))).toEqual({ seen: "192.168.1.7", told: "203.0.113.9" });
    expect(auditAddressOf(req("127.0.0.1", "2001:DB8:0:0::1"))).toEqual({ seen: "127.0.0.1", told: "2001:db8::1" });
    expect(auditAddressOf(req("203.0.113.9", "198.51.100.1"))).toEqual({ seen: "203.0.113.9", told: null });   // from the internet nobody may say that
    for (const bad of ["203.0.113.9, 198.51.100.1", ["203.0.113.9"], "anna", "", "203.0.113.9 ", "<b>", 7]) expect(auditAddressOf(req("127.0.0.1", bad))).toEqual({ seen: "127.0.0.1", told: null });
    expect(auditAddressOf(req(undefined, "203.0.113.9"))).toBeNull();
    expect(auditAddressOf({ headers: { "x-forwarded-for": "203.0.113.9" }, socket: { remoteAddress: "10.0.0.1" } })).toEqual({ seen: "10.0.0.1", told: null });
  });
});

describe("refused attempts", () => {
  const wrong = (address: string, told?: string): HubDenial => ({ channel: "sign-in", reason: "credentials", network: "public", address: () => auditAddressOf(req(address, told)) });
  it("never look an address up while the switch is off", () => {
    vi.useFakeTimers(); const d = new HubDenials(() => {}, () => T0), look = vi.fn(() => ({ seen: "203.0.113.9", told: null }));
    d.note({ ...wrong("x"), address: look }); vi.advanceTimersByTime(10_000); expect(look).not.toHaveBeenCalled(); expect(d.rows(0, 9)).toMatchObject([{ count: 1, addresses: [] }]);
  });
  it("make the same rows with the switch on: up to four addresses beside each, then how many more", () => {
    vi.useFakeTimers(); const rows = (on: boolean) => { const d = new HubDenials(() => {}, () => T0); d.keepAddresses(on); for (let i = 0; i < 500; i++) d.note(wrong(`203.0.113.${i % 250}`)); vi.advanceTimersByTime(10_000); return d.rows(0, 99); };
    const [off, on] = [rows(false), rows(true)]; expect(on.map(({ addresses: _a, ...row }) => row)).toEqual(off.map(({ addresses: _a, ...row }) => row));
    expect(on).toHaveLength(1); expect(on[0]!.addresses).toEqual([0, 1, 2, 3].map(i => ({ seen: `203.0.113.${i}`, told: null, count: 2 })).concat([{ seen: null, told: null, count: 492 }] as never));
  });
  it("count an IPv6 address as its /64, and name the office computer behind every made-up tunnel address", () => {
    vi.useFakeTimers(); const d = new HubDenials(() => {}, () => T0); d.keepAddresses(true);
    d.note(wrong("2001:db8:1:2::1")); d.note(wrong("2001:db8:1:2:ffff::9")); for (let i = 0; i < 9; i++) d.note(wrong("192.168.1.7", `198.51.100.${i}`)); vi.advanceTimersByTime(10_000);
    const [row] = d.rows(0, 9); expect(row!.addresses[0]).toEqual({ seen: "2001:db8:1:2::/64", told: null, count: 2 });
    expect(row!.addresses.slice(1, 4).every(a => a.seen === "192.168.1.7")).toBe(true); expect(row!.addresses.at(-1)).toEqual({ seen: null, told: null, count: 6 });
    d.keepAddresses(false); expect(d.rows(0, 9)[0]).toMatchObject({ count: 11, addresses: [] });   // what waits loses them at once
  });
});

describe("in the recorder", () => {
  function session(epoch: string | null = E1, home = folder()) {
    const w = { now: T0 + 1_000 }, s = new RecorderSession(() => w.now); undo.push(() => s.close()); let n = 0, to = 0;
    expect(s.handle({ t: "open", v: 1, home, file: "hub/audit/record.sqlite", addresses: epoch })).toMatchObject({ t: "ready" });
    const put = (events: AuditEvent[], addresses: EventAddress[], fresh = to === 0) => { const batch: RecorderBatch = { t: "batch", n: ++n, source: "denials", generation: GEN, fresh, from: to, to: events.at(-1)!.sequence, mark: null, whole: null, gaps: [], events, addresses };
      expect(isRecorderBatch(batch)).toBe(true); to = batch.to; return s.handle(batch); };
    const find = (addresses = true) => s.handle({ t: "find", n: ++n, filter: { from: T0 - DAY, to: T0 + DAY, class: null, action: null, result: null, person: null, target: null, fleet: null, operation: null }, high: null, after: null, addresses }) as RecorderFound;
    return { s, w, home, put, find, keep: () => s.handle({ t: "keep", n: ++n, days: 90 }), turn: (next: string | null) => s.handle({ t: "addresses", n: ++n, epoch: next }) };
  }
  it("they are in a private file of their own, never in the record, and only shown when asked for", () => {
    const x = session(); expect(x.put([event(1), event(2)], [from(1, "203.0.113.9", null, 3), from(1, null, null, 4), from(2, "192.168.1.7", "2001:db8::1")])).toMatchObject({ t: "ack" });
    expect(x.find(false).addresses).toBeNull(); expect(x.find().addresses).toEqual([{ id: 2, seen: "192.168.1.7", told: "2001:db8::1", count: 1, why: null }, { id: 1, seen: "203.0.113.9", told: null, count: 3, why: null }, { id: 1, seen: null, told: null, count: 4, why: "more" }]);
    expect(files(x.home)).toEqual([`addresses-${E1}.sqlite`]); expect(statSync(join(x.home, addressFile(E1))).mode & 0o777).toBe(0o600);
    for (const name of readdirSync(join(x.home, "hub/audit"))) expect(readFileSync(join(x.home, "hub/audit", name)).includes("203.0.113.9"), name).toBe(name === `addresses-${E1}.sqlite`);
  });
  it("a switch in between empties the file and lets go of it; what comes later goes to the new one or nowhere", () => {
    const x = session(); x.put([event(1)], [from(1, "203.0.113.9")]); expect(x.turn(null)).toMatchObject({ t: "ack" });
    expect(readFileSync(join(x.home, addressFile(E1))).includes("203.0.113.9")).toBe(false); expect(x.find()).toMatchObject({ addresses: null, rows: [{ id: 1 }] });
    x.put([event(2)], [from(2, "203.0.113.10")]); expect(x.find().addresses).toBeNull(); x.turn(E2); x.put([event(3)], [from(3, "203.0.113.11")]); expect(x.find().addresses).toMatchObject([{ id: 3 }]);
    expect(x.turn("../../etc" as never)).toBeNull();
  });
  it("go on the day their event goes, before it, and leave nothing behind in the file", () => {
    const x = session(); x.put([event(1)], [from(1, "203.0.113.9")]); x.w.now += DAY; x.put([event(2)], [from(2, "203.0.113.10")]);
    const until = T0 + 91 * DAY + 2_000; for (x.w.now = T0 + DAY + 2_000; x.w.now <= until; x.w.now += DAY / 2) while ((x.keep() as { more?: boolean }).more) { /* on */ }
    const bytes = readFileSync(join(x.home, addressFile(E1))); expect(bytes.includes("203.0.113.9\u0000") || bytes.includes("203.0.113.9")).toBe(false); expect(bytes.includes("203.0.113.10")).toBe(true);
    expect(x.find()).toMatchObject({ rows: [{ id: 2 }], addresses: [{ id: 2 }] });
  });
  it("a cleaning up that fails is said each time, holds up no event, and what is left goes once it works again (#6201 review)", () => {
    const x = session(), path = join(x.home, addressFile(E1)); x.put([event(1)], [from(1, "203.0.113.9")]);
    // Every half day as in life, so that no jump of the clock holds it up. All that was said about addresses in that time.
    const days = (n: number) => { const said = new Set<boolean>(); for (const until = x.w.now + n * DAY; x.w.now < until;) { x.w.now += DAY / 2; let kept; do { kept = x.keep() as { more: boolean; stuck: boolean }; said.add(kept.stuck); } while (kept.more); } return [...said]; };
    expect(days(89)).toEqual([false]);
    const other = new Database(path); other.exec("CREATE TRIGGER stays BEFORE DELETE ON addresses BEGIN SELECT RAISE(ABORT, 'no'); END"); other.close();
    days(4); expect(x.find()).toMatchObject({ rows: [] }); expect(days(1)).toEqual([true]);
    const whole = readFileSync(path); expect(whole.includes("203.0.113.9")).toBe(true); writeFileSync(path, "not a database at all, but long enough to be looked at"); expect(days(2)).toEqual([true]);
    writeFileSync(path, whole); const back = new Database(path); back.exec("DROP TRIGGER stays"); back.close();
    expect(days(1)).toEqual([false]); expect(readFileSync(path).includes("203.0.113.9")).toBe(false);
  });
  it("a file that can't be used never costs an event, and is counted", () => {
    const home = folder(); mkdirSync(join(home, "hub/audit"), { recursive: true, mode: 0o700 }); chmodSync(join(home, "hub"), 0o700); writeFileSync(join(home, addressFile(E1)), "not a database at all, but long enough to be looked at", { mode: 0o600 });
    const x = session(E1, home); expect(x.put([event(1)], [from(1, "203.0.113.9")])).toMatchObject({ t: "ack" }); expect(x.find()).toMatchObject({ rows: [{ id: 1 }], addresses: null });
    expect(x.keep()).toMatchObject({ t: "kept", lost: 1 }); expect(x.keep()).toMatchObject({ lost: 0 });
  });
  it("takes nothing but plain addresses of events in the batch", () => {
    const batch = (addresses: unknown): unknown => ({ t: "batch", n: 1, source: "denials", generation: GEN, fresh: true, from: 0, to: 1, mark: null, whole: null, gaps: [], events: [event(1)], addresses });
    expect(isRecorderBatch(batch([from(1, "2001:db8:1:2::/64")]))).toBe(true);
    for (const bad of [[from(2, "203.0.113.9")], [from(1, "anna")], [from(1, "203.0.113.9/24")], [from(1, null, "203.0.113.9")], [from(1, "fe80::1%eth0")], [{ ...from(1, "203.0.113.9"), name: "x" }], [from(1, "203.0.113.9", null, 0)], Array(6).fill(from(1, "203.0.113.9")), null])
      expect(isRecorderBatch(batch(bad)), JSON.stringify(bad)).toBe(false);
  });
});

describe("how many are stored", () => {
  const stored = (id: number, over: Partial<StoredEvent> = {}): StoredEvent => ({ sequence: id, id, at: T0, class: "refused", known: false, ...over });
  function store(newest = () => Number.MAX_SAFE_INTEGER, home = folder()) { const w = { now: T0 }, a = new RecorderAddresses(home, E1, newest, () => w.now); undo.push(() => a.close()); return { a, w, home }; }
  const flood = (a: RecorderAddresses, first: number, rows: number, over: Partial<StoredEvent> = {}) => { for (let i = first; i < first + rows; i += 100) { const some = Array.from({ length: Math.min(100, first + rows - i) }, (_, k) => stored(i + k, over)); a.add(some, some.map(e => from(e.sequence, "203.0.113.9")), true); } };
  it("a flood uses up a burst, then a few a minute; a dropped one is marked; known accounts and sign-ins have their own", () => {
    const { a, w } = store(); flood(a, 1, ADDRESS_ROOM.burst + 200);
    expect(a.of([stored(ADDRESS_ROOM.burst)])).toMatchObject([{ seen: "203.0.113.9" }]); expect(a.of([stored(ADDRESS_ROOM.burst + 1)])).toEqual([{ id: ADDRESS_ROOM.burst + 1, seen: null, told: null, count: 1, why: "limit" }]);
    flood(a, 5_000, 1, { known: true }); flood(a, 5_001, 1, { class: "access" }); expect(a.of([stored(5_000), stored(5_001)])).toMatchObject([{ why: null }, { why: null }]);
    w.now += 10 * 60_000; flood(a, 6_000, 100); expect(a.of(Array.from({ length: 100 }, (_, i) => stored(6_000 + i)))!.filter(f => f.why === null)).toHaveLength(Math.floor(ADDRESS_ROOM.strangers / 144));
    w.now -= 5 * DAY; flood(a, 7_000, 1); expect(a.of([stored(7_000)])).toMatchObject([{ why: "limit" }]);   // a clock that steps back gives nothing
    expect(a.lost()).toBe(0);
  });
  it("without room on the disk none is stored, and a record put back from a backup gets nobody else's", () => {
    const { a, home } = store(); a.add([stored(1)], [from(1, "203.0.113.9")], false); expect(a.of([stored(1)])).toMatchObject([{ why: "limit" }]);
    a.add([stored(7), stored(9)], [from(7, "203.0.113.7"), from(9, "203.0.113.9")], true); expect(a.of([{ id: 7, at: T0 + 1 }])).toEqual([]); a.close();
    const back = store(() => 8, home).a; expect(back.of([stored(7), stored(9)])).toMatchObject([{ id: 7 }]);
  });
});

describe("the switch", () => {
  it("only deletes plain files with exactly its names", () => {
    const home = folder(), at = join(home, "hub/audit"); mkdirSync(at, { recursive: true }); const other = join(home, "other"); writeFileSync(other, "x");
    for (const name of [`addresses-${E1}.sqlite`, `addresses-${E1}.sqlite-journal`, `addresses-${E2}.sqlite`, "record.sqlite", `addresses-${E1}.sqlite.bak`, "addresses-x.sqlite"]) writeFileSync(join(at, name), "x");
    const link = `addresses-${randomUUID()}.sqlite`; symlinkSync(other, join(at, link));
    expect(sweepAuditAddresses(home, E2)).toBe(true); expect(readdirSync(at).sort()).toEqual([`addresses-${E1}.sqlite.bak`, `addresses-${E2}.sqlite`, "addresses-x.sqlite", "record.sqlite", link].sort()); expect(existsSync(other)).toBe(true);
    expect(sweepAuditAddresses(join(home, "nowhere"), null)).toBe(true); expect(() => addressFile("../x")).toThrow();
  });
  it("is off until turned on, and keeps in memory who signed in only while it is on", () => {
    const db = new Database(":memory:"); undo.push(() => db.close()); const a = new HubAuditAddresses(db, () => T0), look = vi.fn(() => ({ seen: "203.0.113.9", told: null }));
    expect(a.view()).toEqual({ on: false, revision: 1, changedAt: null }); a.signedIn("r1", look); expect(look).not.toHaveBeenCalled(); expect(a.signIn("r1")).toBeNull();
    a.set(true); a.signedIn("r1", look); expect(a.signIn("r1")).toEqual({ seen: "203.0.113.9", told: null }); const one = a.epoch; a.set(false, "{}"); expect(a.signIn("r1")).toBeNull(); a.set(true); expect(a.epoch).not.toBe(one); expect(new HubAuditAddresses(db).epoch).toBe(a.epoch);
  });
  it("on, a real recorder stores a sign-in's address; off, it is deleted before the answer, noted by whom, and the event stays", { timeout: 60_000 }, async () => {
    const home = folder(), db = new Database(":memory:"); undo.push(() => db.close()); applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
    const KEY = Buffer.alloc(32, 7), audit = createHubAudit({ db, contentKey: KEY, now: () => T0 }), notes: unknown[] = [], logs: string[] = [], w = { fails: false };
    const append = (over: Record<string, unknown>) => db.transaction(() => audit.appendInTransaction({ id: randomUUID(), sequence: 0, at: Date.now(), requestId: randomUUID(), actor: { kind: "person", person: { realm: "corp", objectId: E1 } }, action: "session.signed-in", result: "completed", policyVersion: 0, ...over } as never, db)).immediate();
    const start = () => { const r = startHubAuditRecorder({ home, db, contentKey: KEY, days: () => 90, timing: { flushMs: 5, pauseMs: 1, beatMs: 50 }, log: (_l, m, meta) => { logs.push(m + JSON.stringify(meta ?? {})); }, noteAddresses: (on, actor) => { if (w.fails) throw new Error("full"); notes.push([on, actor]); } })!; undo.push(() => r.close()); return r; };
    let r = start(); const host = null, look = () => r.find({ from: Date.now() - DAY, to: Date.now() + 1_000, class: "access", action: null, result: null, person: null, target: null, fleet: null, operation: null }, null, null, true);
    expect(r.addresses.read()).toMatchObject({ on: false, deleting: false }); await expect(r.addresses.turn(true, 1, host, () => { throw new Error("unavailable"); })).rejects.toThrow("unavailable"); expect(r.addresses.read()).toMatchObject({ on: false, revision: 1 }); expect(notes).toEqual([]);
    expect(await r.addresses.turn(true, 1, host)).toMatchObject({ on: true, revision: 2, deleting: false }); await expect(r.addresses.turn(false, 1, host)).rejects.toThrow("conflict");
    const request = randomUUID(); append({ requestId: request }); r.signedIn(request, () => ({ seen: "203.0.113.9", told: null }));
    await vi.waitFor(async () => expect(await look()).toMatchObject({ rows: [{ action: "session.signed-in" }], addresses: [{ seen: "203.0.113.9" }] }), { timeout: 20_000, interval: 50 });
    await r.close(); r = start(); await vi.waitFor(async () => expect((await look()).addresses).toHaveLength(1), { timeout: 20_000, interval: 50 }); expect(files(home)).toHaveLength(1);
    const going = r.addresses.turn(false, 2, host); await Promise.resolve(); await Promise.resolve(); expect((await look().catch(() => ({ addresses: null }))).addresses).toBeNull();
    expect(await going).toMatchObject({ on: false, revision: 3, deleting: false }); expect(files(home)).toEqual([]); expect(await look()).toMatchObject({ rows: [{ action: "session.signed-in" }], addresses: null });
    expect(notes).toEqual([[true, { kind: "local-host" }], [false, { kind: "local-host" }]]); expect(logs.join()).not.toContain("203.0.113");
    // Off doesn't wait for the audit; the audit gets it later. On does.
    await r.addresses.turn(true, 3, host); w.fails = true; expect(await r.addresses.turn(false, 4, host)).toMatchObject({ on: false }); await expect(r.addresses.turn(true, 5, host)).rejects.toThrow("unavailable"); expect(r.addresses.read().on).toBe(false);
    w.fails = false; await r.close(); expect(notes).toHaveLength(3); r = start(); expect(notes).toHaveLength(4);
    // A file from a Hub that ended in between goes at the next start.
    await r.close(); writeFileSync(join(home, addressFile(E2)), "x", { mode: 0o600 }); r = start(); expect(files(home)).toEqual([]);
  });
});

describe("the switch, after AgEnD went back to an earlier version (#6201 review)", () => {
  const LINE = "Couldn't save that full IP addresses are off, for a later Go back; trying again in 10 minutes.";
  const FILE = "hub/audit/address-switch.json", gone = { proveWritersGone: () => ({ ok: true as const }) };
  /** The home of a Hub without a recorder process; `run` starts it, does something, and ends it. */
  function world() {
    const root = folder(), home = join(root, "home"), attempt = join(root, "attempt"); mkdirSync(home, { mode: 0o700 }); mkdirSync(attempt);
    const w = { now: T0 }, notes: unknown[] = [], logs: string[] = [];
    const run = async <T>(work: (r: NonNullable<ReturnType<typeof startHubAuditRecorder>>) => T | Promise<T>): Promise<T> => {
      const db = new Database(":memory:"); applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
      const r = startHubAuditRecorder({ home, db, contentKey: Buffer.alloc(32, 7), now: () => w.now, days: () => 90, start: () => { throw new Error("no process"); }, log: (_l, m) => { logs.push(m); },
        noteAddresses: (on, actor, at) => { notes.push([on, actor, at]); } })!;
      try { return await work(r); } finally { await r.close(); db.close(); }
    };
    const turn = (on: boolean, who: { who: string } | null = null) => run(r => r.addresses.turn(on, r.addresses.read().revision, who));
    // Going back leaves the switch's database alone (S-1539). `putBack`: somebody puts an older copy of the disk back, too.
    const people = join(home, "hub", "audit", "people.sqlite"); let copy: Buffer | null = null;
    const update = () => { copy = existsSync(people) ? readFileSync(people) : null; const s = takeSnapshot(home, attempt, gone); if (!s.ok) throw new Error(s.reason); };
    const goBack = () => expect(restoreHome(home, attempt, gone)).toEqual({ ok: true }), putBack = () => { for (const end of ["", "-wal", "-shm"]) rmSync(people + end, { force: true }); if (copy) writeFileSync(people, copy, { mode: 0o600 }); };
    return { home, w, notes, logs, run, turn, read: () => run(r => r.addresses.read()), update, goBack, putBack, back: () => { goBack(); putBack(); } };
  }
  it("going back keeps the last choice, whichever it was, and no stored address (S-1539)", async () => {
    const off = world(); await off.turn(true); off.update(); await off.turn(false, { who: "phone" }); const said = await off.read(); off.notes.length = 0; off.goBack(); expect(await off.read()).toEqual(said); expect(said).toMatchObject({ on: false, revision: 3 }); expect(off.notes).toEqual([]);
    const on = world(); await on.turn(true); await on.turn(false); on.update(); await on.turn(true); writeFileSync(join(on.home, "hub/audit/addresses-00000000-0000-4000-8000-0000000000e1.sqlite"), "203.0.113.9"); on.goBack(); expect(files(on.home)).toEqual([]); expect(await on.read()).toMatchObject({ on: true, revision: 4 });
  });
  it("turned off after the update: it stays off, and the audit gets to know again who did it and when", async () => {
    const x = world(); await x.turn(true); x.update(); const OFF_AT = x.w.now += 5_000; await x.turn(false, { who: "phone" });
    x.notes.length = 0; x.w.now += DAY; x.back();
    expect(await x.read()).toEqual({ on: false, revision: 4, changedAt: OFF_AT, deleting: false }); expect(files(x.home)).toEqual([]);
    expect(x.notes).toEqual([[false, { kind: "local-host", via: "link", who: "phone" }, OFF_AT]]);
    expect(await x.read(), "and the next time").toMatchObject({ on: false, revision: 4 }); expect(x.notes).toHaveLength(1);
    expect(await x.turn(true), "it can be turned on again").toMatchObject({ on: true, revision: 5 }); expect(await x.read()).toMatchObject({ on: true, revision: 5 });
    expect(x.logs.filter(m => m === LINE)).toEqual([]);
  });
  it("in every other order it is as it was at the update", async () => {
    const on = world(); await on.turn(true); on.update(); on.back(); expect(await on.read()).toMatchObject({ on: true });
    const again = world(); await again.turn(true); again.update(); await again.turn(false); await again.turn(true); again.back(); expect(await again.read()).toMatchObject({ on: true });
    const later = world(); await later.turn(true); await later.turn(false); later.update(); await later.turn(true); later.back(); expect(await later.read()).toMatchObject({ on: false });
    const never = world(); await never.read(); never.update(); await never.turn(true); never.back(); expect(await never.read()).toMatchObject({ on: false, changedAt: null });
  });
  it("without a file that says on, it is off: gone, not readable, a link, a folder, or a number that can't be", async () => {
    const x = world(), path = join(x.home, FILE), other = join(x.home, "other"); let revision = 2;
    await x.turn(true); expect(statSync(path).mode & 0o777).toBe(0o600); const says = JSON.parse(readFileSync(path, "utf8")) as { on: boolean; revision: number }; expect(says).toMatchObject({ on: true, revision: 2 });
    for (const break_ of [() => undefined, () => writeFileSync(path, "{"), () => writeFileSync(path, ""), () => { writeFileSync(other, JSON.stringify({ ...says, revision: 99 })); symlinkSync(other, path); }, () => mkdirSync(path),
      () => writeFileSync(path, JSON.stringify({ ...says, revision: Number.MAX_SAFE_INTEGER }))]) {
      rmSync(path, { recursive: true }); break_();
      expect(await x.read(), String(break_)).toMatchObject({ on: false, revision: ++revision }); expect(files(x.home)).toEqual([]);
      rmSync(path, { recursive: true, force: true }); expect(await x.turn(true)).toMatchObject({ on: true, revision: ++revision });
    }
    expect(JSON.parse(readFileSync(other, "utf8")), "what a link points to stays as it is").toMatchObject({ revision: 99 });
  });
  it("whoever the file names gets into the audit only as the audit takes it", async () => {
    const x = world(); await x.turn(true); x.update(); await x.turn(false, { who: "phone" }); const path = join(x.home, FILE), says = JSON.parse(readFileSync(path, "utf8")) as object;
    writeFileSync(path, JSON.stringify({ ...says, actor: JSON.stringify({ kind: "local-host", who: "x".repeat(500), more: 1 }) })); x.notes.length = 0; x.back(); await x.read();
    const [note] = x.notes as [[boolean, { who?: string; more?: unknown }, number]]; expect(note[0]).toBe(false); expect(note[1].who?.length ?? 0).toBeLessThanOrEqual(128); expect(note[1]).not.toHaveProperty("more");
  });
  it.runIf(process.getuid?.() !== 0)("turned off when no new file can be written, and gone back at once: off, before any later try", async () => {
    const x = world(), folder = join(x.home, "hub", "audit"); await x.turn(true); x.update();
    // As on a full disk: the new file can't be made, the old one can go.
    const blocked = vi.spyOn(atomic, "atomicWriteFileSync").mockImplementation(() => { throw new Error("ENOSPC"); });
    try { await x.run(async r => { expect(await r.addresses.turn(false, 2, null)).toMatchObject({ on: false }); expect(existsSync(join(x.home, FILE))).toBe(false); }); } finally { blocked.mockRestore(); }
    x.back(); expect(await x.read()).toMatchObject({ on: false }); expect(x.logs.filter(m => m === LINE)).toEqual([]);
    // Nor can the old one be deleted: it is emptied.
    await x.run(async r => { await r.addresses.turn(true, r.addresses.read().revision, null); }); rmSync(join(x.home, "..", "attempt"), { recursive: true }); mkdirSync(join(x.home, "..", "attempt")); x.update();
    await x.run(async r => {
      chmodSync(folder, 0o500);
      try { await r.addresses.turn(false, r.addresses.read().revision, null).catch(() => undefined); expect(readFileSync(join(x.home, FILE), "utf8")).toBe(""); } finally { chmodSync(folder, 0o700); }
    });
    x.back(); expect(await x.read()).toMatchObject({ on: false });
  });
  it.runIf(process.getuid?.() !== 0)("a file that is a link, or has another name, is never emptied: what it leads to stays as it is", async () => {
    for (const lead of [symlinkSync, linkSync]) {
      const x = world(), path = join(x.home, FILE), folder = join(x.home, "hub", "audit"), other = join(x.home, "other"); await x.turn(true); const on = readFileSync(path, "utf8");
      await x.run(async r => {
        rmSync(path); writeFileSync(other, on); lead(other, path); chmodSync(folder, 0o500);
        try { await r.addresses.turn(false, 2, null).catch(() => undefined); expect(readFileSync(other, "utf8")).toBe(on); } finally { chmodSync(folder, 0o700); }
      });
      expect(readFileSync(other, "utf8")).toBe(on);
    }
  });
  it("on needs its file: when that can't be written, it stays off", async () => {
    const x = world(); await x.run(async r => {
      const blocked = vi.spyOn(atomic, "atomicWriteFileSync").mockImplementation(() => { throw new Error("ENOSPC"); });
      try { await expect(r.addresses.turn(true, 1, null)).rejects.toThrow("unavailable"); } finally { blocked.mockRestore(); }
      expect(r.addresses.read()).toMatchObject({ on: false, revision: 1 });
    });
    expect(x.notes).toEqual([]); expect(await x.read()).toMatchObject({ on: false });
  });
  it("a file that still says on is said in the log and tried again", async () => {
    vi.useFakeTimers({ now: T0 }); const x = world(), path = join(x.home, FILE); await x.turn(true);
    await x.run(async r => {
      rmSync(path); mkdirSync(path);
      expect(await r.addresses.turn(false, 2, null)).toMatchObject({ on: false, revision: 3 }); expect(x.logs.filter(m => m === LINE)).toHaveLength(1);
      rmSync(path, { recursive: true }); await vi.advanceTimersByTimeAsync(600_000); expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ on: false, revision: 3 });
    });
  });
  it.runIf(process.getuid?.() !== 0)("turned off, but its file could be changed in no way: going back puts it right first, or stops and changes nothing", async () => {
    const x = world(), path = join(x.home, FILE), folder = join(x.home, "hub", "audit"), attempt = join(x.home, "..", "attempt"), deps = { ...gone, takeHubRestoreLease: takeHubOwnerLease, settleHub: settleAddressSwitch };
    await x.turn(true); writeFileSync(join(x.home, "hub", "hub.sqlite"), "hub"); const on = readFileSync(path, "utf8"); x.update(); await x.turn(false, { who: "phone" }); x.notes.length = 0;
    writeFileSync(path, on); writeFileSync(join(x.home, "fleet.yaml"), "newer"); chmodSync(path, 0o400); chmodSync(folder, 0o500);
    try {
      expect(restoreHome(x.home, attempt, deps)).toEqual({ ok: false, manual: false, reason: "hub/audit/address-switch.json can't be updated to keep full IP addresses off. Remove that file by hand." });
      expect(existsSync(join(x.home, "fleet.yaml"))).toBe(true); expect(existsSync(join(attempt, "restore.log"))).toBe(false);
    } finally { chmodSync(folder, 0o700); }
    expect(restoreHome(x.home, attempt, deps)).toEqual({ ok: true }); x.putBack(); expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ on: false, revision: 3 }); expect(await x.read()).toMatchObject({ on: false }); expect(x.notes).toHaveLength(1);
    // It says on again, and can't be read just now: that isn't the same as no file. The restore waits for it.
    const z = world(), says = join(z.home, FILE), audit = join(z.home, "hub", "audit"), tries = join(z.home, "..", "attempt");
    await z.turn(true); writeFileSync(join(z.home, "hub", "hub.sqlite"), "hub"); const stale = readFileSync(says, "utf8"); z.update(); await z.turn(false);
    writeFileSync(says, stale); chmodSync(says, 0o000); chmodSync(audit, 0o500);
    try { expect(restoreHome(z.home, tries, deps)).toMatchObject({ ok: false, manual: false, reason: expect.stringMatching(/^hub\/audit\/address-switch\.json can't be updated/) }); expect(existsSync(join(tries, "restore.log"))).toBe(false); }
    finally { chmodSync(audit, 0o700); }
    chmodSync(says, 0o600); expect(readFileSync(says, "utf8"), "it did say on").toBe(stale); chmodSync(says, 0o000);
    expect(restoreHome(z.home, tries, deps)).toEqual({ ok: true }); z.putBack(); expect(JSON.parse(readFileSync(says, "utf8"))).toMatchObject({ on: false, revision: 3 }); expect(await z.read()).toMatchObject({ on: false });
    // On, and the file can't be read just now: it stays as it is.
    const w = world(), kept = join(w.home, FILE); await w.turn(true); chmodSync(kept, 0o000); expect(settleAddressSwitch(w.home)).toBeNull(); chmodSync(kept, 0o600); expect(await w.read()).toMatchObject({ on: true, revision: 2 });
    // The switch's own database is damaged: nobody knows, so it is off. And on stays on.
    const y = world(); await y.turn(true); expect(settleAddressSwitch(y.home)).toBeNull(); expect(await y.read()).toMatchObject({ on: true });
    writeFileSync(join(y.home, "hub/audit/people.sqlite"), "not a database"); expect(settleAddressSwitch(y.home)).toBeNull(); expect(JSON.parse(readFileSync(join(y.home, FILE), "utf8"))).toMatchObject({ on: false });
  });
  it("a Hub that still runs keeps its lease: going back touches nothing of an open file, and completes once the Hub has ended", async () => {
    const x = world(); await x.turn(true); writeFileSync(join(x.home, "hub", "hub.sqlite"), "hub"); x.update();
    const epoch = "00000000-0000-4000-8000-0000000000e1", path = join(x.home, `hub/audit/addresses-${epoch}.sqlite`), attempt = join(x.home, "..", "attempt"), lease = takeHubOwnerLease(x.home);
    const db = new Database(path); db.exec("CREATE TABLE addresses (seen TEXT); INSERT INTO addresses VALUES ('203.0.113.9')");
    expect(restoreHome(x.home, attempt, { ...gone, takeHubRestoreLease: takeHubOwnerLease })).toMatchObject({ ok: false, manual: false, reason: expect.stringContaining("already in use") });
    db.exec("INSERT INTO addresses VALUES ('203.0.113.10')"); expect(db.prepare("SELECT count(*) FROM addresses").pluck().get()).toBe(2); expect(files(x.home)).toHaveLength(1);
    const reader = new Database(path, { readonly: true }); expect(reader.prepare("SELECT count(*) FROM addresses").pluck().get(), "it is still the file in the folder").toBe(2); reader.close();
    db.close(); lease.release();
    expect(restoreHome(x.home, attempt, { ...gone, takeHubRestoreLease: takeHubOwnerLease })).toEqual({ ok: true }); expect(files(x.home)).toEqual([]);
  });
});

describe("the switch, when something fails (#6201 review)", () => {
  function hub() {
    vi.useFakeTimers({ now: T0 });
    const home = folder(), db = new Database(":memory:"); undo.push(() => db.close()); applyHubMigrations(db, [HUB_AUDIT_MIGRATION, HUB_AUDIT_PENDING_MIGRATION]);
    const w = { now: T0, fails: false }, notes: unknown[] = [], logs: string[] = [];
    // No recorder process at all: what the Hub does by itself.
    const r = startHubAuditRecorder({ home, db, contentKey: Buffer.alloc(32, 7), now: () => w.now, days: () => 90, start: () => { throw new Error("no process"); }, log: (_l, m) => { logs.push(m); },
      noteAddresses: (on, actor, at) => { if (w.fails) throw new Error("full"); notes.push([on, actor, at]); } })!;
    const people = new Database(join(home, "hub/audit/people.sqlite")); undo.push(() => { people.close(); return r.close(); });
    return { r, w, home, notes, logs, people, epoch: () => people.prepare("SELECT epoch FROM audit_addresses").pluck().get() as string };
  }
  it("too old, and a new file can't be started: the Hub goes on, keeps the one it has, and does it the next time", async () => {
    const x = hub(); await x.r.addresses.turn(true, 1, null); const first = x.epoch(); writeFileSync(join(x.home, addressFile(first)), "203.0.113.9", { mode: 0o600 });
    x.people.exec("CREATE TRIGGER stays BEFORE UPDATE OF epoch ON audit_addresses BEGIN SELECT RAISE(ABORT, 'no'); END");
    x.w.now += 91 * DAY; await vi.advanceTimersByTimeAsync(DAY + 1_200_000);
    expect(x.epoch()).toBe(first); expect(files(x.home)).toHaveLength(1); expect(x.r.addresses.read()).toMatchObject({ on: true, revision: 2 }); expect(x.logs.filter(m => /too old could not be deleted/.test(m)).length).toBeGreaterThan(0);
    x.people.exec("DROP TRIGGER stays"); await vi.advanceTimersByTimeAsync(600_000);
    expect(x.epoch()).not.toBe(first); expect(files(x.home)).toEqual([]); expect(x.r.addresses.read()).toMatchObject({ on: true, revision: 2, deleting: false });
  });
  it("who turned it off, and when, is noted before it can be turned on again", async () => {
    const x = hub(), OFF_AT = T0 + 5_000, told: boolean[] = []; await x.r.addresses.turn(true, 1, null);
    x.r.addresses.whenTurned(() => { throw new Error("no"); }); const quiet = x.r.addresses.whenTurned(() => { told.push(x.r.addresses.read().on); });
    x.w.now = OFF_AT; x.w.fails = true; expect(await x.r.addresses.turn(false, 2, { who: "phone" })).toMatchObject({ on: false, revision: 3 });
    x.w.now += 5_000; await expect(x.r.addresses.turn(true, 3, null)).rejects.toThrow("unavailable"); expect(x.r.addresses.read()).toMatchObject({ on: false, revision: 3 });
    expect(told).toEqual([false]); quiet();
    x.w.fails = false; expect(await x.r.addresses.turn(true, 3, null)).toMatchObject({ on: true, revision: 4 }); expect(told).toEqual([false]);
    expect(x.notes).toEqual([[true, { kind: "local-host" }, T0], [false, { kind: "local-host", via: "link", who: "phone" }, OFF_AT], [true, { kind: "local-host" }, OFF_AT + 5_000]]);
  });
});

describe("who sees them", () => {
  it("only an address that is stored counts as one: a number of dropped ones says nothing to who isn't a Hub administrator (#6201 review)", () => {
    const row = (id: number, seen: string | null, why: "limit" | "more" | null) => ({ id, seen, told: null, count: 2, why }), found = { addresses: [row(1, null, "limit"), row(2, null, "limit"), row(2, "203.0.113.9", null)] };
    expect([1, 2, 3].map(id => auditFromOf(found, id, false))).toEqual([null, "hidden", null]);
    expect([1, 2, 3].map(id => auditFromOf(found, id, true))).toEqual([{ list: [], more: 0, dropped: 2 }, { list: [{ seen: "203.0.113.9", told: null, count: 2 }], more: 0, dropped: 2 }, null]);
  });
  const anna = { realm: "corp", objectId: "00000001-0000-4000-8000-000000000000" };
  function world(watchMs = 5) {
    const people = new HubAuditPeople(new Database(":memory:")); undo.push(() => people.close());
    const w = { on: true, admin: true, revision: 2, unreadable: false, notes: [] as unknown[][], onFind: null as null | (() => void), turned: new Set<() => void>() };
    const { sequence: _s, ...rest } = event(1), permit = (ok: () => boolean) => ({ actor: { kind: "directory" as const, person: anna, sessionId: "s1" }, assertCurrent: () => { if (!ok()) throw new HubProtocolError("denied"); } });
    const recorder = { people, status: () => ({ running: true, problem: null, recordedAt: T0, waiting: {}, leftOut: [], since: null }), addresses: { read: () => ({ on: w.on, revision: w.revision, changedAt: T0, deleting: false }), whenTurned: (listener: () => void) => { w.turned.add(listener); return () => { w.turned.delete(listener); }; } },
      find: async (_f: unknown, _h: unknown, _a: unknown, addresses: boolean) => { w.onFind?.(); return { t: "found", n: 1, high: 2, rows: [{ ...rest, id: 2 }, { ...rest, id: 1 }], after: null, since: null, gaps: [], moreGaps: false,
        addresses: addresses && w.on && !w.unreadable ? [{ id: 2, seen: "203.0.113.9", told: null, count: 3, why: null }, { id: 2, seen: null, told: null, count: 5, why: "more" }] : null }; } } as never;
    const administrator = async () => { if (!w.admin) throw new HubProtocolError("denied"); return permit(() => w.admin); }, ctx = { requestId: "r", current: async () => permit(() => true).actor } as never, home = folder();
    const search = createHubAuditSearch({ recorder, now: () => T0, name: () => null, administrator, require: async () => permit(() => true), note: () => undefined });
    const exports = createHubAuditExport({ recorder, home, now: () => T0, free: () => Number.MAX_SAFE_INTEGER, limits: { tryMs: 1, watchMs }, administrator, require: async () => [permit(() => true)], note: (_c, _p, step, result, reason) => { w.notes.push([step, result, reason ?? null]); } });
    undo.push(() => exports.close());
    const ask = { from: T0, to: T0 + 1 }, made = async () => { await exports.start(ctx, ask); await vi.waitFor(async () => expect((await exports.status(ctx)).state).not.toBe("running"), { interval: 3 }); return await exports.status(ctx) as { state: string; id: string; reason?: string }; };
    const read = async (id: string) => { const pieces: Buffer[] = []; for await (const piece of (await exports.file(ctx, id)).pieces()) pieces.push(Buffer.from(piece)); return Buffer.concat(pieces).toString(); };
    return { w, ctx, home, exports, search: () => search.search(ctx, ask), made, read };
  }
  it("a search shows them to a Hub administrator; everybody else sees that one is stored", async () => {
    const x = world(); expect(await x.search()).toMatchObject({ addresses: "shown", rows: [{ id: 2, from: { list: [{ seen: "203.0.113.9", told: null, count: 3 }], more: 5, dropped: 0 } }, { id: 1, from: null }] });
    x.w.admin = false; const other = await x.search(); expect(other).toMatchObject({ addresses: "hidden", rows: [{ from: "hidden" }, { from: null }] }); expect(JSON.stringify(other)).not.toContain("203.0.113");
    x.w.admin = true; x.w.onFind = () => { x.w.admin = false; }; expect(JSON.stringify(await x.search())).not.toContain("203.0.113"); x.w.onFind = null; x.w.admin = true;
    x.w.unreadable = true; expect(await x.search()).toMatchObject({ addresses: "unreadable" }); x.w.unreadable = false; x.w.on = false; expect(await x.search()).toMatchObject({ addresses: "off", rows: [{ from: null }, { from: null }] });
  });
  it("an export has them only when a Hub administrator made it, and the audit says so", async () => {
    const x = world(), one = await x.made(); expect(one.state).toBe("ready"); const text = await x.read(one.id); expect(text).toContain("203.0.113.9"); expect(JSON.parse(text.split("\n")[0]!)).toMatchObject({ addresses: "shown" });
    expect(x.w.notes).toEqual([["requested", "allowed", "all"], ["completed", "completed", "with-addresses"], ["downloaded", "completed", "with-addresses"]]);
    x.w.admin = false; await vi.waitFor(async () => expect(await x.exports.status(x.ctx)).toMatchObject({ state: "failed", reason: "revoked" }));   // no administrator any more: the file goes
    x.w.notes = []; const two = await x.made(), plain = await x.read(two.id); expect(plain).not.toContain("203.0.113"); expect(plain).toContain('"from":"hidden"'); expect(x.w.notes[1]).toEqual(["completed", "completed", null]);
  });
  it("an export ends when the switch is turned, and never passes unreadable addresses off as none", async () => {
    const x = world(); await x.made(); x.w.on = false; x.w.revision = 3; await vi.waitFor(async () => expect(await x.exports.status(x.ctx)).toMatchObject({ state: "failed", reason: "addresses-changed" }));
    x.w.on = true; x.w.unreadable = true; expect(await x.made()).toMatchObject({ state: "failed", reason: "unavailable" });
  });
  it("a finished export with addresses is gone as soon as the switch is turned, one without stays (#6201 review)", async () => {
    const x = world(60_000), made = () => readdirSync(join(x.home, "hub/audit/export")), turn = () => { x.w.revision++; for (const tell of x.w.turned) tell(); };
    expect((await x.made()).state).toBe("ready"); expect(made()).toHaveLength(1); x.w.on = false; turn(); expect(made()).toEqual([]); expect(await x.exports.status(x.ctx)).toMatchObject({ state: "failed", reason: "addresses-changed" });
    expect((await x.made()).state).toBe("ready"); x.w.on = true; turn(); expect(made()).toHaveLength(1); expect(await x.exports.status(x.ctx)).toMatchObject({ state: "ready" });
    x.exports.close(); expect(x.w.turned.size).toBe(0);
  });
});
