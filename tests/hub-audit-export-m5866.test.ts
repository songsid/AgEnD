/** M-5866: the audit record as a file: one at a time, only for whoever may take it out right now, noted before it leaves, and gone in 15 minutes. */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUDIT_EXPORT_LIMITS, createHubAuditExport, sweepAuditExports } from "../src/hub/audit/export.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { projectChainRow } from "../src/hub/audit/recorder/projection.js";
import type { AuditEvent, RecorderFound } from "../src/hub/audit/recorder/protocol.js";
import { HubAuditRecord } from "../src/hub/audit/recorder/store.js";
import { HubAuditRecorderBusy } from "../src/hub/audit/recorder/supervisor.js";
import { checkRoleChange, heldRoleBundle } from "../src/hub/roles/delegation.js";
import { planRoleChange } from "../src/hub/roles/change.js";
import { evaluateRolePolicy } from "../src/hub/roles/evaluate.js";
import { BUILTIN_ROLE_IDS, builtinRoles, parseRolePolicy } from "../src/hub/roles/model.js";
import type { HubRequestContext } from "../src/hub/types.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { roleAuthorityWorld } from "./support/hub-role-authority-rig.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

const OFF = { read: () => ({ on: false, revision: 1, changedAt: null, deleting: false }), whenTurned: () => () => undefined };
const undo: (() => unknown)[] = [];
afterEach(async () => { for (const step of undo.splice(0).reverse()) await step(); });
const DAY = 86_400_000, T0 = Date.UTC(2027, 0, 1), GEN = "00000000-0000-4000-8000-0000000000aa", id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const anna = { realm: "corp", objectId: id(1) }, bob = { realm: "corp", objectId: id(2) };
const event = (sequence: number, over: Partial<AuditEvent> = {}): AuditEvent => ({ sequence, at: T0 + sequence, class: "admin", action: "grant.created", result: "completed", reason: null, actorKind: "local-host", actor: null,
  targetKind: null, target: null, room: null, fleet: null, operation: null, flow: null, affected: 1, last: null, network: null, ...over });
function world(rows = 120, limits: Partial<Record<keyof typeof AUDIT_EXPORT_LIMITS, number>> = {}) {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-export-")); undo.push(() => rmSync(home, { recursive: true, force: true })); mkdirSync(join(home, "hub"), { mode: 0o700 });
  const path = join(home, "record.sqlite"); new Database(path).close(); chmodSync(path, 0o600);
  const store = new HubAuditRecord(path, () => T0, { free: () => Number.MAX_SAFE_INTEGER }); undo.push(() => store.close());
  const people = new HubAuditPeople(new Database(":memory:")); undo.push(() => people.close());
  let n = 0;
  for (let from = 0; from < rows; from += 100) { const to = Math.min(rows, from + 100);
    expect(store.accept({ t: "batch", addresses: [], n: ++n, source: "chain", generation: GEN, fresh: from === 0, from, to, mark: null, whole: null, gaps: from ? [] : [{ reason: "restored", first: 1, last: 1, missing: 3 }],
      events: Array.from({ length: to - from }, (_, i) => event(from + i + 1, { actorKind: "person", actor: people.code(`corp/${id(1)}`) })) }).t).toBe("ack"); }
  const w = { now: T0 + 1_000, may: true, session: "s1", person: anna, notes: [] as unknown[][], noteFails: "", busy: false, running: true, behind: null as number | null, free: Number.MAX_SAFE_INTEGER, onFind: null as null | (() => void), hold: null as null | Promise<void>, checks: 0, signedOut: false, noDelete: false, stuck: [] as string[] };
  const files = () => { try { return readdirSync(join(home, "hub/audit/export")); } catch { return []; } };
  const remove = (path: string) => { if (w.noDelete) throw Object.assign(new Error("no"), { code: "EPERM" }); rmSync(path, { force: true }); };
  const exports = createHubAuditExport({ home, now: () => w.now, free: () => w.free, remove, stuck: code => w.stuck.push(code), limits: { watchMs: 15, tryMs: 1, ...limits },
    recorder: { people, addresses: OFF as never, status: () => ({ running: w.running, problem: null, recordedAt: w.now, waiting: w.behind === null ? {} : { chain: { rows: 1, oldestAt: w.behind } }, leftOut: ["refused"], dropped: {}, since: null, cleaningHeld: false, daysLeft: null, tight: [] }) as never,
      find: async (filter, high, after) => { await w.hold; w.onFind?.(); if (w.busy) throw new HubAuditRecorderBusy(); return store.find({ t: "find", n: ++n, filter, high, after, addresses: false }) as RecorderFound; } },
    administrator: async () => { throw new HubProtocolError("denied"); },
    require: async () => { w.checks++; if (w.signedOut) throw new HubProtocolError("unavailable"); if (!w.may) throw new HubProtocolError("denied"); const actor = { kind: "directory" as const, person: w.person, sessionId: w.session }, until = w.now + 5_000;
      const permit = { actor, assertCurrent: () => { if (w.signedOut || !w.may || w.now >= until || actor.sessionId !== w.session) throw new HubProtocolError("unavailable"); } }; return [permit, permit]; },
    note: (_ctx, person, step, result, reason) => { if (w.noteFails === step) throw new Error("the audit is full"); w.notes.push([person.objectId === anna.objectId ? "anna" : "bob", step, result, reason ?? null, files().length]); } });
  undo.push(() => exports.close());
  const ctx = { requestId: "r1", isCurrent: () => !w.signedOut, current: async () => ({ kind: "directory", person: w.person, sessionId: w.session }) } as unknown as HubRequestContext;
  const ask = { from: T0, to: T0 + DAY }, start = (over: Record<string, unknown> = {}) => exports.start(ctx, { ...ask, ...over });
  const settled = async () => { await vi.waitFor(async () => expect((await exports.status(ctx)).state).not.toBe("running"), { interval: 5, timeout: 5_000 }); return await exports.status(ctx) as { state: string; id: string; rows: number; bytes: number; reason: string }; };
  const read = async (key: string) => { const file = await exports.file(ctx, key), pieces: Buffer[] = []; for await (const piece of file.pieces()) pieces.push(Buffer.from(piece)); return Buffer.concat(pieces); };
  return { w, home, exports, ctx, start, settled, read, files, people };
}

/** Whether this process still holds a file of that name open, also a deleted one (Linux; elsewhere it can't be asked: null). */
const held = (name: string): boolean | null => { try { return readdirSync("/proc/self/fd").some(fd => { try { return readlinkSync(`/proc/self/fd/${fd}`).includes(name); } catch { return false; } }); } catch { return null; } };

describe("a file of the record", () => {
  it("has every event once, says what is missing and closes with its own check sum; codes, never names", async () => {
    const x = world(); expect(await x.start()).toMatchObject({ state: "running", rows: 0 });
    const done = await x.settled(); expect(done).toMatchObject({ state: "ready", rows: 120 });
    const bytes = await x.read(done.id), lines = bytes.toString().trimEnd().split("\n"), rows = lines.map(line => JSON.parse(line)); expect(bytes.length).toBe(done.bytes);
    expect(rows[0]).toMatchObject({ record: "agend-hub-audit", version: 1, from: "2027-01-01T00:00:00.000Z", filters: "all" });
    expect(rows.slice(1, -1).map(row => row.id)).toEqual(Array.from({ length: 120 }, (_, i) => 120 - i)); expect(rows[1].at).toBe(new Date(T0 + 120).toISOString());
    const last = lines.at(-1)!, before = bytes.subarray(0, bytes.length - Buffer.byteLength(last) - 1);
    expect(rows.at(-1)).toMatchObject({ end: true, rows: 120, gaps: [{ reason: "restored", missing: 3 }], moreGaps: false, leftOut: ["refused"], sha256: createHash("sha256").update(before).digest("hex") });
    expect(bytes.toString()).not.toMatch(/corp|0000-000000000001/);
    expect(statSync(join(x.home, "hub/audit/export", `${done.id}.jsonl`)).mode & 0o777).toBe(0o600);
  });
  it("is noted at each step before anything leaves, and doesn't leave when that fails", async () => {
    const x = world(3); await x.start({ class: "admin", person: "corp/nobody" }); const done = await x.settled(); await x.read(done.id);
    expect(x.w.notes).toEqual([["anna", "requested", "allowed", "class-person", 0], ["anna", "completed", "completed", null, 1], ["anna", "downloaded", "completed", null, 1]]);
    x.w.noteFails = "downloaded"; await expect(x.exports.file(x.ctx, done.id)).rejects.toThrow();
    x.w.noteFails = ""; expect((await x.read(done.id)).length).toBe(done.bytes);   // and can be tried again
    const y = world(3), look = vi.spyOn(y.people, "codeOf"); y.w.noteFails = "requested"; await expect(y.start()).rejects.toThrow("the audit is full");
    // Nobody asked about is looked up before it is noted.
    await expect(y.start({ person: `corp/${bob.objectId}` })).rejects.toThrow("the audit is full"); expect(look).not.toHaveBeenCalled(); expect(y.files()).toEqual([]); expect(await y.exports.status(y.ctx)).toEqual({ state: "none" });
    y.w.noteFails = "completed"; await y.start(); expect(await y.settled()).toMatchObject({ state: "failed", reason: "server" }); expect(y.files()).toEqual([]);
  });
  it("each of its notes keeps its reason in the record", () => {
    const lost: string[] = [], codes = { person: () => "a".repeat(32), of: () => "b".repeat(32) };
    const reason = (action: string, reason_code: string) => projectChainRow({ sequence: 1, id: id(1), at: 1, request_id: id(2), actor: '{"kind":"local-host"}', action, result: "completed", message_id: null, room_id: null, fleet_id: null, exposure_id: null, owner_at_event: null, grant_id: null, reason_code }, codes, field => lost.push(field)).reason;
    expect(reason("audit.export-requested", "class-person")).toBe("class-person");
    for (const word of ["manual", "revoked", "expired", "too-large", "record-behind", "unavailable", "server"]) expect(reason("audit.export-cancelled", word)).toBe(word);
    expect(lost).toEqual([]);
  });
});

describe("whoever asks", () => {
  it("needs the right at every page: without it the file is gone", async () => {
    const x = world(); x.w.onFind = () => { x.w.may = false; }; await x.start();
    await vi.waitFor(() => expect(x.w.notes.at(-1)).toEqual(["anna", "cancelled", "completed", "revoked", 0]), { timeout: 5_000 });
    expect(x.files()).toEqual([]); await expect(x.exports.status(x.ctx)).rejects.toMatchObject({ code: "denied" });
  });
  it("needs it while the file waits, and on each piece of a download", async () => {
    const x = world(120, { piece: 1_000 }); await x.start(); const done = await x.settled(), file = await x.exports.file(x.ctx, done.id), pieces = file.pieces();
    expect((await pieces.next()).value).toHaveLength(1_000);
    x.w.may = false; await expect((async () => { for (;;) if ((await pieces.next()).done) return; })()).rejects.toThrow();
    await vi.waitFor(() => expect(x.files()).toEqual([]), { timeout: 5_000 }); expect(x.w.notes.at(-1)).toEqual(["anna", "cancelled", "completed", "revoked", 0]);
  });
  it("a sign-out ends it as an access that is over, not as a Hub that can't", async () => {
    const x = world(3); await x.start(); await x.settled(); const before = x.w.checks; x.w.signedOut = true;
    await vi.waitFor(() => expect(x.w.notes.at(-1)).toEqual(["anna", "cancelled", "completed", "revoked", 0]), { timeout: 5_000 }); expect(x.w.checks - before).toBe(1); expect(x.files()).toEqual([]);
  });
  it("gets a new permit when the short one is over, and goes on", async () => {
    const x = world(); x.w.onFind = () => { x.w.now += 6_000; }; await x.start(); expect(await x.settled()).toMatchObject({ state: "ready", rows: 120 }); expect(x.w.checks).toBeGreaterThan(3);
  });
  it("sees only their own, from the sign-in that asked; for everybody else it isn't there", async () => {
    const x = world(3); await x.start(); const done = await x.settled();
    x.w.person = bob; x.w.session = "s2"; const other = await x.exports.status(x.ctx).catch(() => null); if (other) expect(other).toEqual({ state: "none" });
    await expect(x.exports.file(x.ctx, done.id)).rejects.toMatchObject({ code: "expired" });
    const y = world(3); await y.start(); const mine = await y.settled(); y.w.session = "s9"; await expect(y.exports.file(y.ctx, mine.id)).rejects.toMatchObject({ code: "expired" });
    await expect(y.exports.file(y.ctx, id(77))).rejects.toMatchObject({ code: "expired" });
  });
  it("without the right is refused, and that is noted once a minute", async () => {
    const x = world(3); x.w.may = false; for (let i = 0; i < 3; i++) await expect(x.start()).rejects.toMatchObject({ code: "denied" });
    expect(x.w.notes).toEqual([["anna", "requested", "denied", "all", 0]]); x.w.now += 61_000; await expect(x.start()).rejects.toMatchObject({ code: "denied" }); expect(x.w.notes).toHaveLength(2);
    expect(await x.exports.may(x.ctx)).toBe(false); expect(x.w.notes).toHaveLength(2); x.w.may = true; expect(await x.exports.may(x.ctx)).toBe(true);
  });
});

describe("its limits", () => {
  it("one in the whole Hub; one's own finished one makes room", async () => {
    let go!: () => void; const x = world(3); x.w.hold = new Promise(done => { go = done; }); await x.start(); await expect(x.start()).rejects.toMatchObject({ code: "conflict" });
    go(); const first = await x.settled(); await x.start(); const second = await x.settled(); expect(second.id).not.toBe(first.id); expect(x.files()).toEqual([`${second.id}.jsonl`]);
  });
  it("its own finished one makes no room while it is being downloaded: the download gets all of it", async () => {
    const x = world(120, { piece: 1_000 }); await x.start(); const first = await x.settled(), file = await x.exports.file(x.ctx, first.id);
    await expect(x.start()).rejects.toMatchObject({ code: "conflict" });   // from the first moment on
    const pieces = file.pieces(), got = [Buffer.from((await pieces.next()).value!)], notes = x.w.notes.length;
    await expect(x.start()).rejects.toMatchObject({ code: "conflict" }); expect(x.w.notes).toHaveLength(notes); expect(await x.exports.status(x.ctx)).toMatchObject({ state: "ready", id: first.id });
    for await (const piece of pieces) got.push(Buffer.from(piece)); expect(Buffer.concat(got)).toHaveLength(first.bytes);
    await x.start(); expect((await x.settled()).id).not.toBe(first.id);
    // A download that was broken off doesn't stand in the way either.
    const second = await x.settled(), broken = (await x.exports.file(x.ctx, second.id)).pieces(); await broken.next(); await broken.return(undefined); await x.start();
  });
  it("a download that stands still ends with the file: deleted, or its time is up", async () => {
    for (const end of ["cancel", "time"]) {
      const x = world(120, { piece: 1_000, ...(end === "time" ? { lifeMs: 600 } : {}) }); await x.start(); const done = await x.settled(), file = await x.exports.file(x.ctx, done.id), pieces = file.pieces();
      await pieces.next(); expect(file.over.aborted).toBe(false); expect(held(done.id)).not.toBe(false);
      if (end === "cancel") await x.exports.cancel(x.ctx, done.id);
      await vi.waitFor(() => { expect(file.over.aborted, end).toBe(true); expect(held(done.id), end).not.toBe(true); }, { timeout: 5_000 });
      expect(x.files()).toEqual([]); await expect(pieces.next()).rejects.toThrow();
    }
  });
  it("too large is no file, not a shorter one", async () => {
    const x = world(120, { bytes: 16 * 1024 + 4_000 }); await x.start(); expect(await x.settled()).toMatchObject({ state: "failed", reason: "too-large" }); expect(x.files()).toEqual([]);
    expect(x.w.notes.at(-1)).toEqual(["anna", "cancelled", "completed", "too-large", 0]);
  });
  it("gone 15 minutes after it was asked for, also when it isn't finished", async () => {
    const x = world(3); await x.start(); const done = await x.settled(); x.w.now += AUDIT_EXPORT_LIMITS.lifeMs; await expect(x.exports.file(x.ctx, done.id)).rejects.toMatchObject({ code: "expired" });
    await vi.waitFor(() => expect(x.files()).toEqual([]), { timeout: 5_000 }); expect(x.w.notes.map(note => note[1])).toEqual(["requested", "completed"]);   // its normal end is no news
    const y = world(); y.w.onFind = () => { y.w.now += AUDIT_EXPORT_LIMITS.lifeMs; }; await y.start(); expect(await y.settled()).toMatchObject({ state: "failed", reason: "expired" }); expect(y.files()).toEqual([]);
  });
  it("gone after that time also when the clock is set back", async () => {
    const x = world(3, { lifeMs: 400 }); await x.start(); const done = await x.settled(); expect(done).toMatchObject({ state: "ready" }); expect(x.files()).toHaveLength(1); x.w.now -= 3_600_000;
    await vi.waitFor(() => expect(x.files()).toEqual([]), { timeout: 5_000 }); await expect(x.exports.file(x.ctx, done.id)).rejects.toMatchObject({ code: "expired" });
    expect(x.w.notes.map(note => note[1])).toEqual(["requested", "completed"]);
  });
  it("says how far the record was when it started: what arrives meanwhile isn't in it", async () => {
    const x = world(); x.w.behind = T0 + 400; x.w.onFind = () => { x.w.behind = null; x.w.now += 1_000; };
    await x.start(); const done = await x.settled(); expect(done).toMatchObject({ state: "ready", rows: 120 });
    expect(JSON.parse((await x.read(done.id)).toString().trimEnd().split("\n").at(-1)!)).toMatchObject({ end: true, completeUntil: new Date(T0 + 400).toISOString(), waiting: 1 });
  });
  it("stops when the recorder is behind, gone or can't answer, or the disk runs low", async () => {
    for (const [set, reason] of [[{ running: false }, "record-behind"], [{ behind: T0 - AUDIT_EXPORT_LIMITS.behindMs }, "record-behind"], [{ busy: true }, "unavailable"]] as const) {
      const x = world(3); Object.assign(x.w, set); await x.start(); expect(await x.settled()).toMatchObject({ state: "failed", reason }); expect(x.files()).toEqual([]);
    }
    const x = world(3); x.w.free = AUDIT_EXPORT_LIMITS.keepFree; await expect(x.start()).rejects.toMatchObject({ code: "unavailable" }); expect(x.w.notes).toEqual([]);
    const y = world(); y.w.onFind = () => { y.w.free = 0; }; await y.start(); expect(await y.settled()).toMatchObject({ reason: "unavailable" });
  });
  it("ten an hour", async () => {
    const x = world(1, { each: 2 }); for (let i = 0; i < 2; i++) { await x.start(); await x.settled(); } await expect(x.start()).rejects.toMatchObject({ code: "backpressure" }); x.w.now += 3_600_001; await x.start();
  });
  it("stopping, and the end of the Hub, take the file along; a start takes what a killed Hub left, and nothing else", async () => {
    const x = world(3); await x.start(); const done = await x.settled(); expect(await x.exports.cancel(x.ctx, done.id)).toEqual({ state: "none" }); expect(x.files()).toEqual([]); expect(x.w.notes.at(-1)).toEqual(["anna", "cancelled", "completed", "manual", 0]);
    const y = world(3); await y.start(); await y.settled(); y.exports.close(); expect(y.files()).toEqual([]); await expect(y.start()).rejects.toMatchObject({ code: "unavailable" });
    const folder = join(y.home, "hub/audit/export"); writeFileSync(join(folder, `${id(5)}.jsonl`), "x"); writeFileSync(join(folder, "notes.txt"), "x"); sweepAuditExports(y.home); expect(readdirSync(folder)).toEqual(["notes.txt"]);
    sweepAuditExports(join(y.home, "nowhere"));
  });
  it("a file that can't be deleted is tried until it is gone; meanwhile there is no other, and the Hub starts all the same", async () => {
    const x = world(3); await x.start(); const done = await x.settled(); x.w.noDelete = true; expect(await x.exports.cancel(x.ctx, done.id)).toEqual({ state: "none" });
    expect(x.files()).toEqual([`${done.id}.jsonl`]); await expect(x.exports.file(x.ctx, done.id)).rejects.toMatchObject({ code: "expired" });
    const notes = x.w.notes.length; await expect(x.start()).rejects.toMatchObject({ code: "unavailable" }); expect(x.w.notes).toHaveLength(notes);
    await new Promise(done => setTimeout(done, 80)); expect(x.w.stuck).toEqual(["EPERM"]);   // said once, tried often
    const no = () => { throw new Error("no"); }; expect(sweepAuditExports(x.home, null, no)).toBe(1); expect(sweepAuditExports(x.home, done.id, no)).toBe(0);
    x.w.noDelete = false; await vi.waitFor(() => expect(x.files()).toEqual([]), { timeout: 5_000 }); await x.start(); expect(await x.settled()).toMatchObject({ state: "ready" });
  });
  it("a finished file that can't be deleted isn't replaced: never two files", async () => {
    const x = world(3); await x.start(); const done = await x.settled(), notes = x.w.notes.length; x.w.noDelete = true;
    await expect(x.start()).rejects.toMatchObject({ code: "unavailable" }); expect(x.files()).toEqual([`${done.id}.jsonl`]);
    expect(x.w.notes.slice(notes).map(note => note.slice(1, 4))).toEqual([["requested", "allowed", "all"], ["cancelled", "completed", "manual"], ["cancelled", "completed", "unavailable"]]);
    for (let i = 0; i < 3; i++) await expect(x.start()).rejects.toMatchObject({ code: "unavailable" }); expect(x.w.notes).toHaveLength(notes + 3); expect(x.files()).toHaveLength(1);
    await expect(x.exports.file(x.ctx, done.id)).rejects.toMatchObject({ code: "expired" });
    x.w.noDelete = false; await vi.waitFor(() => expect(x.files()).toEqual([]), { timeout: 5_000 }); await x.start(); expect(await x.settled()).toMatchObject({ state: "ready" }); expect(x.files()).toHaveLength(1);
  });
  it("takes a search's question and nothing else", async () => {
    const x = world(1); for (const bad of [{ to: T0 + 32 * DAY }, { cursor: "a".repeat(32) }, { text: "x" }, { class: "all" }]) await expect(x.start(bad)).rejects.toMatchObject({ code: "invalid" }); expect(x.w.notes).toEqual([]);
  });
});

describe("the permission", () => {
  it("belongs to no built-in role and to nobody by default, the first administrator included", async () => {
    for (const role of builtinRoles()) expect(role.permissions).not.toContain("audit.export");
    const w = await roleAuthorityWorld(), root = (await w.browser(w.root)).ctx;
    await expect(w.authority.require(root, "audit.view")).resolves.toBeTruthy(); await expect(w.authority.require(root, "audit.export")).rejects.toMatchObject({ code: "denied" });
    w.policy.roles.push({ id: "exporters", name: "Exporters", kind: "custom", permissions: ["audit.view", "audit.export"], defaultMaxFleets: 0 }); w.policy.assignments[0]!.roleId = "exporters"; w.save(w.policy);
    await expect(w.authority.require(w.ctx.ctx, "audit.export")).resolves.toBeTruthy(); await expect(w.authority.require(root, "audit.export")).rejects.toMatchObject({ code: "denied" });
    const facts = { subject: { kind: "eligible" as const, person: w.root, observedAt: 1 } };
    const off = parseRolePolicy({ ...w.policy, rolesActive: false, assignments: [{ ...w.policy.assignments[0]!, subject: { kind: "person", person: w.root }, startsAt: 0, expiresAt: null }] });
    expect(evaluateRolePolicy(off, w.root, "audit.export", null, facts, 1, w.root).outcome).toBe("deny"); expect(evaluateRolePolicy({ ...off, rolesActive: true }, w.root, "audit.export", null, facts, 1, w.root).outcome).toBe("allow");
  });
  it("only a Hub administrator gives it, not somebody who may assign roles and has it", async () => {
    const w = await roleAuthorityWorld(), P = (n: number) => ({ realm: w.root.realm, objectId: id(n) }), at = 1_000;
    const give = (key: string, roleId: string, person: { realm: string; objectId: string }) => ({ id: key, roleId, subject: { kind: "person" as const, person }, scope: { kind: "hub" as const }, maxFleets: null, startsAt: 0, expiresAt: null, assignedBy: w.root, assignedAt: 0 });
    const before = parseRolePolicy({ ...w.policy, rolesActive: true, state: "enabled", everEnabled: true, roles: [...builtinRoles(), { id: "exporters", name: "Exporters", kind: "custom", permissions: ["audit.view", "audit.export"], defaultMaxFleets: 0 },
      { id: "helpers", name: "Helpers", kind: "custom", permissions: ["roles.assign", "audit.view", "audit.export"], defaultMaxFleets: 0 }, { id: "viewers", name: "Viewers", kind: "custom", permissions: ["audit.view"], defaultMaxFleets: 0 }],
      assignments: [give("a", "helpers", P(1)), give("b", BUILTIN_ROLE_IDS.admin, P(2))] });
    const answer = (who: number, role: string) => checkRoleChange(planRoleChange(before, { ...before, assignments: [...before.assignments, give("c", role, P(3))] }, P(who), at), heldRoleBundle(before, P(who), { kind: "eligible", person: P(who), observedAt: at }, at, w.root));
    expect(answer(1, "viewers")).toBe("allow"); expect(answer(1, "exporters")).toBe("denied"); expect(answer(2, "exporters")).toBe("allow");
  });
});

it("over the Hub's own door: both rights, the sign-in and its own page only", async () => {
  const r = await s3bRig({ now: () => T0 }); undo.push(() => r.close());
  const x = world(3), rights = new Set(["audit.view"]);
  r.httpDeps.auditRecord = { recorder: { people: x.people, addresses: OFF, status: () => ({ running: true, waiting: {}, leftOut: [], recordedAt: T0, since: null }), find: async () => ({ high: 0, rows: [], after: null, since: null, gaps: [], moreGaps: false, addresses: null }), notices: { open: () => [], seen: () => undefined } } as never, home: x.home };
  r.httpDeps.management = { require: async (ctx: HubRequestContext, right: string) => { const actor = await ctx.current(); if (!rights.has(right)) throw new HubProtocolError("denied"); return { actor, assertCurrent() { if (!rights.has(right)) throw new HubProtocolError("denied"); } }; } } as never;
  await r.restartHttp(); r.addPerson("anna"); const b = await r.signIn("anna"), PATH = "/hub/v1/audit/record", ask = { from: T0, to: T0 + 1 };
  expect((await r.call(b, "GET", PATH)).json).toMatchObject({ on: true, export: false }); expect((await r.call(b, "POST", `${PATH}/export`, ask)).status).toBe(403);
  expect(r.audits.filter((row: any) => row.action.startsWith("audit.export")).map((row: any) => [row.action, row.result])).toEqual([["audit.export-requested", "denied"]]);
  rights.add("audit.export"); expect((await r.call(b, "GET", PATH)).json).toMatchObject({ export: true });
  expect((await r.call(b, "POST", `${PATH}/export`, ask, { Origin: "https://elsewhere.example" })).status).toBe(403); expect((await r.call({ ...b, csrf: "no" }, "POST", `${PATH}/export`, ask)).status).toBe(403);
  expect((await r.call(null, "POST", `${PATH}/export`, ask)).status).toBe(401); expect((await r.call(b, "POST", `${PATH}/export`, ask)).json).toMatchObject({ state: "running" });
  let job!: { state: string; id: string }; await vi.waitFor(async () => { job = (await r.call(b, "GET", `${PATH}/export`)).json; expect(job.state).toBe("ready"); }, { timeout: 5_000 });
  const FILE = `${PATH}/export/${job.id}/file`, file = await r.call(b, "GET", FILE); expect(file.status).toBe(200);
  expect(file.headers.get("content-disposition")).toBe('attachment; filename="agend-hub-audit-2027-01-01.jsonl"'); expect(file.headers.get("cache-control")).toBe("no-store"); expect(file.text.trimEnd().split("\n")).toHaveLength(2);
  expect((await r.call(null, "GET", FILE)).status).toBe(401); expect((await r.call(b, "GET", `${FILE}?token=x`)).status).toBe(400); expect((await r.call(b, "GET", `${PATH}/export/${job.id}/cancel`)).status).toBe(405);
  // The same person signed in again is not the sign-in that asked.
  expect((await r.call(await r.signIn("anna"), "GET", FILE)).status).not.toBe(200);
  rights.delete("audit.view"); expect((await r.call(b, "GET", FILE)).status).toBe(403);
  await r.http.close(); expect(existsSync(join(x.home, "hub/audit/export", `${job.id}.jsonl`))).toBe(false);
});

it("over the door: deleting the file cuts a download that the browser has stopped taking", async () => {
  const r = await s3bRig({ now: () => T0 }); undo.push(() => r.close());
  const x = world(1), long = "x".repeat(20_000), rows = Array.from({ length: 1_500 }, (_, i) => ({ ...event(i + 1), id: i + 1, action: long }));   // 30 MB: more than the sockets take in between
  r.httpDeps.auditRecord = { recorder: { people: x.people, addresses: OFF, status: () => ({ running: true, waiting: {}, leftOut: [], recordedAt: T0, since: null }), find: async () => ({ high: 1_500, rows, after: null, since: null, gaps: [], moreGaps: false }), notices: { open: () => [], seen: () => undefined } } as never, home: x.home };
  r.httpDeps.management = { require: async (ctx: HubRequestContext) => ({ actor: await ctx.current(), assertCurrent() {} }) } as never;
  await r.restartHttp(); r.addPerson("anna"); const b = await r.signIn("anna"), PATH = "/hub/v1/audit/record/export", ask = { from: T0, to: T0 + 1 };
  await r.call(b, "POST", PATH, ask); let job!: { state: string; id: string; bytes: number }; await vi.waitFor(async () => { job = (await r.call(b, "GET", PATH)).json; expect(job.state).toBe("ready"); }, { timeout: 10_000 });
  let taken = 0, ended = "";
  const request = get(`${r.base}${PATH}/${job.id}/file`, { headers: { Cookie: b.cookie } }, answer => {
    expect(answer.statusCode).toBe(200); answer.on("error", () => { ended ||= "cut"; }).on("end", () => { ended ||= "whole"; }).on("close", () => { ended ||= "cut"; });
    answer.once("data", (piece: Buffer) => { taken = piece.length; answer.pause(); });
  });
  request.on("error", () => { ended ||= "cut"; }); undo.push(() => request.destroy());
  await vi.waitFor(() => expect(taken).toBeGreaterThan(0), { timeout: 5_000 }); await new Promise(done => setTimeout(done, 300));
  expect(held(job.id)).not.toBe(false); expect((await r.call(b, "POST", PATH, ask)).status).toBe(409);   // still on its way
  let open = 0; const count = () => new Promise<number>(done => r.server.getConnections((_error, n) => done(n))); open = await count();
  expect((await r.call(b, "POST", `${PATH}/${job.id}/cancel`, {})).json).toEqual({ state: "none" });
  await vi.waitFor(async () => { expect(held(job.id)).not.toBe(true); expect(await count()).toBeLessThan(open); }, { timeout: 5_000 });
  // What it had been given already is less than the file, and the browser sees that it was cut.
  request.destroy(); await vi.waitFor(() => expect(ended).toBe("cut"), { timeout: 5_000 });
}, 30_000);

it("over the door: an export that goes on by itself doesn't keep the sign-in from going idle", async () => {
  let clock = T0, go!: () => void; const hold = new Promise<void>(done => { go = done; }), r = await s3bRig({ now: () => clock }); undo.push(() => r.close()); const x = world(1);
  r.httpDeps.auditRecord = { recorder: { people: x.people, addresses: OFF, status: () => ({ running: true, waiting: {}, leftOut: [], recordedAt: clock, since: null }), find: async () => { await hold; return { high: 0, rows: [], after: null, since: null, gaps: [], moreGaps: false }; }, notices: { open: () => [], seen: () => undefined } } as never, home: x.home };
  let asked = 0; r.httpDeps.management = { require: async (ctx: HubRequestContext) => { asked++; const actor = await ctx.current(), until = clock + 5_000; return { actor, assertCurrent() { if (clock >= until || ctx.isCurrent?.() !== true) throw new HubProtocolError("unavailable"); } }; } } as never;
  await r.restartHttp(); r.addPerson("anna"); const b = await r.signIn("anna"), PATH = "/hub/v1/audit/record/export", seen = () => r.db.prepare("SELECT seen_at FROM hub_sessions WHERE state='active'").pluck().all();
  expect((await r.call(b, "POST", PATH, { from: T0, to: T0 + 1 })).json).toMatchObject({ state: "running" }); const before = seen(), first = asked; expect(before).toHaveLength(1);
  clock += 300_000; go(); await vi.waitFor(() => expect(r.audits.some((row: any) => row.action === "audit.export-completed")).toBe(true), { timeout: 5_000 });
  expect(asked).toBeGreaterThan(first); expect(seen()).toEqual(before);
  expect((await r.call(b, "GET", PATH)).json).toMatchObject({ state: "ready" }); expect(seen()).toEqual([clock]);   // somebody who asks does count
});
