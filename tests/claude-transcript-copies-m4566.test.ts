import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { takeSnapshot, SNAPSHOT_DIR } from "../src/update-snapshot.js";
import { restoreHome } from "../src/update-restore.js";
import { classify, preserveOnRestore } from "../src/update-snapshot-scope.js";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { holdAfterResume } from "../src/claude-resume-hold.js";
import { emptyRecord, writeConversationRecord } from "../src/claude-conversation.js";
import { recordClaudeProfile } from "../src/claude-profile-history.js";
import { emptyLedger } from "../src/cache-ledger.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { carryClaudeConversation } from "../src/backend/claude-carry.js";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { ClaudeTranscriptCopies } from "../src/backend/claude-transcript-copies.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { CacheService } from "../src/cache-service.js";
import { reviveLedger } from "../src/cache-ledger.js";

const session = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
const week = 7 * 86_400_000;
const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });

async function setup() {
  const home = mkdtempSync(join(tmpdir(), "agend-copies-"));
  homes.push(home);
  const cwd = join(home, "work"), project = claudeProjectKey(cwd);
  const profile = (p: string) => credentialProfileHome(home, "claude-code", p);
  const path = (p: string) => join(profile(p), "projects", project, session + ".jsonl");
  let now = Date.now(), active: string | null = profile("new");
  const clock = () => now;
  const make = () => new ClaudeTranscriptCopies(home, (name, key, old) =>
    name === "agent" && key === project && profile(old) !== active ? active : null, clock);
  const store = make();
  mkdirSync(join(profile("original"), "projects", project), { recursive: true });
  const content = JSON.stringify({ type: "assistant", timestamp: new Date(now - 60000).toISOString(),
    message: { id: "before", model: "claude-opus-4-5", usage: { input_tokens: 100, output_tokens: 11 } } }) + "\n";
  writeFileSync(path("original"), content);
  const carry = (from: string, to: string) => carryClaudeConversation({ sessionId: session, workingDirectory: cwd,
    fromConfigDir: profile(from), toConfigDir: profile(to), now: clock, freeBytes: async () => 1e12,
    recordSource: from === "original" ? undefined : (source, key, sid, before) =>
      store.remember("agent", from, key, sid, source, before) });
  expect((await carry("original", "old")).carried).toBe(true);
  now += 2000;
  expect((await carry("old", "new")).carried).toBe(true);
  const list = () => store.run({ action: "list" }, () => true);
  const data = await list();
  expect(data?.rows).toHaveLength(1);
  const id = data!.rows[0]!.id;
  const action = (action: "clean" | "restore", current = () => true) => store.run({ action, id }, current);
  const receipt = join(home, "claude-transcript-copies", id + ".json");
  const held = join(home, "claude-transcript-copies", id + ".held");
  return { home, path, profile, cwd, carry, store, make, action, id, content, receipt, held, list, clock,
    tick: (ms: number) => { now += ms; }, set: (dir: string | null) => { active = dir; } };
}

it("lists only the recorded old source, holds on request and restores after restart", async () => {
  const f = await setup();
  const bytes = Buffer.byteLength(f.content);
  expect(await f.list()).toEqual({ total: bytes, rows: [{ agent: "agent", profile: "old", bytes, modified: expect.any(Number), id: f.id, until: null }] });
  f.tick(week);
  await f.store.expire();
  expect(existsSync(f.path("old"))).toBe(true);
  expect(await f.action("clean")).toMatchObject({ total: 0, rows: [{ until: f.clock() + week }] });
  expect(existsSync(f.path("old"))).toBe(false);
  f.tick(week - 1);
  expect(await f.make().run({ action: "restore", id: f.id }, () => true)).toMatchObject({ total: bytes });
  expect(readFileSync(f.path("old"), "utf8")).toBe(f.content);
  expect(readFileSync(f.path("original"), "utf8")).toBe(f.content);
});

it("allows work on the destination, then rejects the old source after switching back and writing a turn", async () => {
  const f = await setup();
  const turn = JSON.stringify({ type: "user", message: "new turn" }) + "\n";
  appendFileSync(f.path("new"), turn);
  utimesSync(f.path("new"), f.clock() / 1000, f.clock() / 1000);
  expect((await f.list())?.rows.map(r => r.id)).toEqual([f.id]);
  f.tick(2000);
  expect((await f.carry("new", "old")).carried).toBe(true);
  f.set(f.profile("old"));
  appendFileSync(f.path("old"), turn);
  expect((await f.list())?.rows.map(r => r.id)).not.toContain(f.id);
  expect(await f.action("clean")).toBeNull();
  // Even a matching newer transcript elsewhere cannot reactivate the previous receipt.
  f.set(f.profile("new"));
  writeFileSync(f.path("new"), readFileSync(f.path("old")));
  utimesSync(f.path("new"), 2e9, 2e9);
  expect((await f.list())?.rows).toEqual([]);
  expect(await f.action("clean")).toBeNull();
});

it("deletes only the unchanged held file at seven days", async () => {
  const f = await setup();
  await f.action("clean");
  f.tick(week - 1);
  await f.store.expire();
  expect(existsSync(f.held)).toBe(true);
  f.tick(1);
  expect(await f.action("restore")).toBeNull();
  await f.make().expire();
  expect(existsSync(f.held)).toBe(false);
  expect(existsSync(f.receipt)).toBe(false);
  expect(readFileSync(f.path("new"), "utf8")).toBe(f.content);
});

it.each(["changed", "same-size", "current", "in use", "different history", "older", "outside", "symlink", "hardlink", "replaced", "hash"])("excludes and rechecks %s", async kind => {
  const f = await setup(), old = f.path("old"), active = f.path("new");
  const outside = join(f.home, "outside");
  if (kind === "changed") appendFileSync(old, "x");
  if (kind === "same-size") writeFileSync(old, "x".repeat(f.content.length));
  if (kind === "current") f.set(f.profile("old"));
  if (kind === "in use") f.set(null);
  if (kind === "different history") writeFileSync(active, "y".repeat(f.content.length));
  if (kind === "older") utimesSync(active, 1, 1);
  if (kind === "hardlink") linkSync(old, outside);
  if (kind === "replaced") { renameSync(old, outside); writeFileSync(old, f.content); }
  if (kind === "symlink") { renameSync(old, outside); symlinkSync(outside, old); }
  if (kind === "outside" || kind === "hash") {
    const data = JSON.parse(readFileSync(f.receipt, "utf8"));
    if (kind === "outside") { writeFileSync(outside, f.content); data.path = outside; }
    else data.hash = "0".repeat(64);
    writeFileSync(f.receipt, JSON.stringify(data));
  }
  expect(await f.list()).toEqual({ rows: [], total: 0 });
  expect(await f.action("clean")).toBeNull();
  expect(existsSync(old)).toBe(true);
  expect(existsSync(f.held)).toBe(false);
});

it("rechecks the person, never overwrites a recreated transcript and keeps changed held data", async () => {
  const f = await setup();
  expect(await f.action("clean", () => false)).toBeNull();
  expect(existsSync(f.path("old"))).toBe(true);
  await f.action("clean");
  writeFileSync(f.path("old"), "replacement");
  expect(await f.action("restore")).toBeNull();
  expect(readFileSync(f.path("old"), "utf8")).toBe("replacement");
  appendFileSync(f.held, "new");
  f.tick(week);
  await f.store.expire();
  expect(existsSync(f.held)).toBe(true);
});

it("preserves counted usage through cleanup and a fresh CacheService pass", async () => {
  const f = await setup();
  const ledgerPath = join(f.home, "cache-ledger.json");
  let profile = "old";
  const cache = () => new CacheService({
    instances: () => [{ name: "agent", workingDirectory: f.cwd, backend: "claude-code", ledgerPath, profile, claudeConfigDir: f.profile(profile) }],
    claudeProjectsDir: () => join(f.home, "projects"), claudeKey: claudeProjectKey,
    codexSessionsDir: () => join(f.home, "codex"), listRollouts: () => [],
    metaPath: join(f.home, "meta.json"), now: f.clock, zone: () => "UTC",
  });
  const before = cache();
  try {
    await before.pass();
    const inst = { name: "agent", workingDirectory: f.cwd, backend: "claude-code", ledgerPath, profile, claudeConfigDir: f.profile(profile) };
    profile = "new";
    await before.withClaudeProfileSwitch(inst, session, onTranscriptPlaced => carryClaudeConversation({
      sessionId: session, workingDirectory: f.cwd, fromConfigDir: f.profile("old"), toConfigDir: f.profile("new"),
      now: f.clock, onTranscriptPlaced, freeBytes: async () => 1e12,
    }));
    await before.pass();
  } finally { await before.stop(); }
  const totals = () => reviveLedger(JSON.parse(readFileSync(ledgerPath, "utf8"))).hours;
  const counted = totals();
  expect(Object.keys(counted)).toHaveLength(1);
  expect(await f.action("clean")).not.toBeNull();
  expect(existsSync(f.path("old"))).toBe(false);
  const after = cache();
  try { await after.pass(); } finally { await after.stop(); }
  expect(totals()).toEqual(counted);
});

it.each([[false, false], [true, false], [false, true], [true, true]])("recovers an interrupted move (unlinked=%s, retained=%s)", async (unlinked, retained) => {
  const f = await setup();
  const original = f.path("old");
  const receipt = JSON.parse(readFileSync(f.receipt, "utf8"));
  linkSync(original, f.held);
  const { lstatSync, unlinkSync } = await import("node:fs");
  const st = lstatSync(f.held, { bigint: true });
  receipt.identity = [st.dev, st.ino, st.ctimeNs, st.size].join(":");
  receipt.movingUntil = retained ? "retained" : f.clock() + week;
  writeFileSync(f.receipt, JSON.stringify(receipt));
  if (unlinked) unlinkSync(original);
  const result = await f.make().run({ action: "list" }, () => true);
  expect(result?.rows[0]?.until).toBe(unlinked ? receipt.movingUntil : null);
  if (unlinked) expect(await f.action("restore")).not.toBeNull();
  expect(readFileSync(original, "utf8")).toBe(f.content);
});

it("skips the receipt when the stopped source changes during the copy, without failing the switch", async () => {
  const f = await setup();
  const result = await carryClaudeConversation({
    sessionId: session, workingDirectory: f.cwd, fromConfigDir: f.profile("old"), toConfigDir: f.profile("third"),
    now: f.clock, freeBytes: async () => 1e12,
    // Same bytes and inode, different change time. Neither the previous nor a new receipt may qualify.
    onTranscriptPlaced: () => utimesSync(f.path("old"), 1, 1),
    recordSource: (path, key, sid, before) => f.store.remember("agent", "old", key, sid, path, before),
  });
  expect(result.carried).toBe(true);
  f.set(f.profile("third"));
  expect((await f.list())?.rows).toEqual([]);
  expect(await f.action("clean")).toBeNull();
  expect(readFileSync(f.path("old"), "utf8")).toBe(f.content);
});

async function resumed(account: string | null = "new") {
  const f = await setup();
  const old = f.path("old"), project = claudeProjectKey(f.cwd);
  const config = account === null ? join(f.home, "default-config") : f.profile(account);
  if (account === null) {
    renameSync(f.profile("new"), config);
    f.set(config);
    vi.stubEnv("CLAUDE_CONFIG_DIR", config);
  }
  const target = join(config, "projects", project, session + ".jsonl");
  const { ino, size } = statSync(target);
  const pending = { id: f.id, agent: "agent", project, session, profile: "old", target: account, placed: { path: target, ino, size } };
  const ledger = emptyLedger();
  for (const path of [old, target]) ledger.files[path] = { kind: "claude", ino: statSync(path).ino, offset: size, profileSwitchAt: f.clock() };
  const checkpoint = () => writeFileSync(join(f.home, "cache-ledger.json"), JSON.stringify(ledger));
  checkpoint();
  const own = { id: session, account, folder: project };
  const launch = { ...own, launch: randomUUID(), began: false };
  const record = { ...emptyRecord(), launch, own, next: "resume" as const };
  writeConversationRecord(f.home, record);
  const status = join(f.home, "statusline.json");
  writeFileSync(status, JSON.stringify({ _agendLaunchId: launch.launch, session_id: session }));
  expect(recordClaudeProfile(f.home, record, launch)).toBe(true);
  const hold = (active = () => true) => holdAfterResume(f.home, f.home, pending, f.store, active);
  return { ...f, pending, old, target, ledger, checkpoint, record, status, hold };
}

it("holds only after a confirmed checkpoint, keeps the active file and restores even after expiry sweeps", async () => {
  const f = await resumed();
  appendFileSync(f.target, "later\n");
  expect(await f.hold()).toBe("held");
  expect(existsSync(f.old)).toBe(false);
  expect(readFileSync(f.target, "utf8")).toBe(f.content + "later\n");
  f.tick(100 * week);
  await f.make().expire();
  expect(await f.list()).toMatchObject({ total: 0, rows: [{ until: "retained" }] });
  writeFileSync(join(f.home, "disable-claude-transcript-holds"), "");
  expect(await f.action("restore")).not.toBeNull();
  expect(readFileSync(f.old, "utf8")).toBe(f.content);
});

it("holds and restores only the named source after a confirmed resume on the default account", async () => {
  try {
    const f = await resumed(null);
    appendFileSync(f.target, "later\n");
    const active = statSync(f.target);
    expect(await f.hold()).toBe("held");
    expect(existsSync(f.old)).toBe(false);
    expect(readFileSync(f.held, "utf8")).toBe(f.content);
    expect(await f.action("restore")).not.toBeNull();
    expect(readFileSync(f.old, "utf8")).toBe(f.content);
    expect(statSync(f.target).ino).toBe(active.ino);
    expect(readFileSync(f.target, "utf8")).toBe(f.content + "later\n");
  } finally { vi.unstubAllEnvs(); }
});

it("requires the same usage checkpoint and exact default directory before holding", async () => {
  try {
    const f = await resumed(null);
    f.ledger.files[f.old].offset--;
    f.checkpoint();
    expect(await f.hold()).toBe("skip");
    f.ledger.files[f.old].offset++;
    f.checkpoint();
    vi.stubEnv("CLAUDE_CONFIG_DIR", f.profile("old"));
    expect(await f.hold()).toBe("skip");
    expect(readFileSync(f.old, "utf8")).toBe(f.content);
    expect(existsSync(f.held)).toBe(false);
  } finally { vi.unstubAllEnvs(); }
});

it("does not overwrite a session recreated on switch back", async () => {
  const f = await resumed();
  expect(await f.hold()).toBe("held");
  appendFileSync(f.target, "newer\n");
  expect((await f.carry("new", "old")).carried).toBe(true);
  f.set(f.profile("old"));
  expect(await f.action("restore")).toBeNull();
  expect(readFileSync(f.old, "utf8")).toBe(f.content + "newer\n");
  expect(readFileSync(f.held, "utf8")).toBe(f.content);
});

it.each(["off", "stale", "failed", "fresh", "missing", "short", "changed", "in use", "shared", "default", "different inode"])(
  "leaves the source in projects when proof is absent or unsafe (%s)", async why => {
    const f = await resumed();
    if (why === "off") writeFileSync(join(f.home, "disable-claude-transcript-holds"), "");
    if (why === "stale") writeFileSync(f.status, JSON.stringify({ _agendLaunchId: randomUUID(), session_id: session }));
    if (why === "failed") writeConversationRecord(f.home, { ...f.record, next: "new" });
    if (why === "fresh") writeConversationRecord(f.home, { ...f.record, launch: { ...f.record.launch, began: true } });
    if (why === "missing") delete f.ledger.files[f.target];
    if (why === "short") f.ledger.files[f.old].offset--;
    if (why === "changed") appendFileSync(f.old, "changed");
    if (why === "in use") f.set(f.profile("old"));
    if (why === "default") f.pending.target = "default";
    if (why === "different inode") f.ledger.files[f.old].ino++;
    f.checkpoint();
    let calls = 0;
    expect(await f.hold(() => why !== "shared" || ++calls === 1)).not.toBe("held");
    expect(existsSync(f.old)).toBe(true);
    expect(existsSync(f.held)).toBe(false);
  });

it("also excludes receipts, history and the opt-out from restores of older manifests", () => {
  for (const path of ["claude-transcript-copies", "claude-transcript-copies/a.held", "claude-transcript-copies/a.json",
    "instances/a/claude-profile-history", "instances/a/claude-profile-history/s.json", "disable-claude-transcript-holds"]) {
    expect(classify(path)).toMatchObject({ included: false, kind: "user-state" });
    expect(preserveOnRestore(path)).toBe(true);
    expect(preserveOnRestore(path.split("/").map(part => part + "-other").join("/"))).toBe(false);
  }
});

it.each([true, false])("Go back preserves receipt identity and later transitions (held before snapshot=%s)", async before => {
  const f = await resumed();
  const root = mkdtempSync(join(tmpdir(), "claude-go-back-"));
  homes.push(root);
  const snapshot = join(root, "snapshot-source"), rollback = join(root, "rollback");
  const dir = join(f.home, "instances", "agent"), marker = join(f.home, "disable-claude-transcript-holds");
  for (const path of [snapshot, rollback, dir]) mkdirSync(path, { recursive: true });
  const gone = { proveWritersGone: () => ({ ok: true as const }) };
  const history = join("instances", "agent", "claude-profile-history", session + ".json");
  expect(recordClaudeProfile(dir, f.record, f.record.launch, 1)).toBe(true);
  if (before) expect(await f.hold()).toBe("held");
  expect(takeSnapshot(f.home, snapshot, gone)).toMatchObject({ ok: true });
  expect(existsSync(join(snapshot, SNAPSHOT_DIR, "claude-transcript-copies"))).toBe(false);
  expect(existsSync(join(snapshot, SNAPSHOT_DIR, history))).toBe(false);
  if (!before) expect(await f.hold()).toBe("held");
  const own = { ...f.record.own, account: "third" };
  const launch = { ...own, launch: randomUUID(), began: false };
  expect(recordClaudeProfile(dir, { ...f.record, own, launch }, launch, 2)).toBe(true);
  writeFileSync(marker, "");
  const saved = readFileSync(join(f.home, history), "utf8");
  expect(restoreHome(f.home, rollback, gone, { snapshotFrom: snapshot })).toEqual({ ok: true });
  expect(readFileSync(join(f.home, history), "utf8")).toBe(saved);
  expect(existsSync(marker)).toBe(true);
  const store = f.make();
  expect(await store.run({ action: "list" }, () => true)).toMatchObject({ rows: [{ id: f.id, until: "retained" }] });
  expect(await store.run({ action: "restore", id: f.id }, () => true)).not.toBeNull();
  expect(readFileSync(f.old, "utf8")).toBe(f.content);
});
