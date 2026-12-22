/**
 * #5720 (M-5051): the per-agent migration (#5669) picked an old conversation. Opening a WAL-mode conversation database
 * — even read-only — leaves a fresh 0-byte `<id>.db-wal` beside it, and the scan ranked conversations by
 * max(created, db mtime, -wal mtime): so the first agent's scan made every database look just used, and the next
 * agents got whichever was opened last (the issue's 3-run table, reproduced below). The fix: agy's own record
 * (`cache/last_conversations.json`) first; every file time taken before any open; a 0-byte `-wal` never counts; and a
 * subagent's conversation (it shares its parent's working directory) is never picked.
 */
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AGY_MIGRATION_MARKER, migrateLegacyAntigravityConversation } from "../src/backend/antigravity-home.js";

const dirs: string[] = [];
const scratch = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "agend-5720-"))); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

type PB = Array<[number, number | string | PB]>;
const varint = (n: number): number[] => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (fields: PB): Buffer => Buffer.from(fields.flatMap(([n, v]) => {
  if (typeof v === "number") return [...varint(n * 8), ...varint(v)];
  const body = typeof v === "string" ? Buffer.from(v) : pb(v);
  return [...varint(n * 8 + 2), ...varint(body.length), ...body];
}));
const ts = (ms: number): PB => [[1, Math.floor(ms / 1000)], [2, (ms % 1000) * 1e6]];

const DAY = 86_400_000;
const NOW = Date.now();
const CURRENT = "11111111-1111-4111-8111-111111111111";
const OLD_1 = "22222222-2222-4222-8222-222222222222";
const OLD_2 = "33333333-3333-4333-8333-333333333333";

/** A WAL-mode agy conversation database for `workspace`, last used at `usedMs` (its step time and its file time). */
function convDb(convDir: string, id: string, workspace: string, usedMs: number): string {
  mkdirSync(convDir, { recursive: true });
  const path = join(convDir, `${id}.db`);
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(`CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
           CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);`);
  db.prepare("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)").run(pb([[1, [[1, pathToFileURL(workspace).href]]], [2, ts(usedMs - DAY)]]));
  db.prepare("INSERT INTO steps VALUES (0, 14, ?, ?)").run(pb([[1, ts(usedMs)]]), Buffer.from(`payload-${id}`));
  db.close();   // a clean close checkpoints and removes the -wal: the state agy leaves a quiet conversation in
  const t = new Date(usedMs);
  utimesSync(path, t, t);
  return path;
}

function world() {
  const root = scratch(), acct = join(root, "account"), work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const conv = join(acct, "conversations");
  convDb(conv, CURRENT, work, NOW - 3_600_000);   // used an hour ago
  convDb(conv, OLD_1, work, NOW - 7 * DAY);       // a week ago
  convDb(conv, OLD_2, work, NOW - 8 * DAY);
  let n = 0;
  const migrate = (extra: { peers?: string[] } = {}) => {
    const instanceDir = join(root, `agent-${++n}`), agyHome = join(instanceDir, "agy-home");
    mkdirSync(agyHome, { recursive: true });
    return migrateLegacyAntigravityConversation({
      instanceDir, agyHome, sourceAccountFolder: acct, sourceProfile: null, workingDirectory: work,
      peerWorkingDirectories: () => extra.peers ?? [join(root, "elsewhere")],
    });
  };
  return { root, acct, conv, work, migrate };
}

describe("#5720: the migration's scan is not fooled by the -wal files opening leaves behind", () => {
  it("the issue's 3-run table: run 1 and the agents after it all get the current conversation", () => {
    const w = world();
    const run1 = w.migrate();
    expect(run1).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });
    // Run 1 opened every database: each now has a fresh 0-byte -wal (the old ones opened last, newest of all).
    for (const id of [CURRENT, OLD_1, OLD_2]) {
      const wal = join(w.conv, `${id}.db-wal`);
      expect(existsSync(wal), id).toBe(true);
      expect(statSync(wal).size, id).toBe(0);
    }
    const later = new Date(NOW + 60_000);
    utimesSync(join(w.conv, `${OLD_1}.db-wal`), later, later);
    utimesSync(join(w.conv, `${OLD_2}.db-wal`), later, later);
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });   // run 2
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });   // run 3
  });

  it("a -wal with writes in it still counts: the conversation agy is in the middle of wins", () => {
    const w = world();
    const live = new Database(join(w.conv, `${OLD_1}.db`));
    live.pragma("wal_autocheckpoint = 0");
    // Prism on #5722: the new step is older than CURRENT, so only the -wal's own time can make OLD_1 win.
    live.prepare("INSERT INTO steps VALUES (1, 15, ?, ?)").run(pb([[1, ts(NOW - 2 * DAY)]]), Buffer.from("live"));
    // Leave the -wal with data in it, as a running agy does (no checkpoint on this connection's close).
    const walSize = statSync(join(w.conv, `${OLD_1}.db-wal`)).size;
    expect(walSize).toBeGreaterThan(0);
    const t = new Date(NOW - 60_000);
    utimesSync(join(w.conv, `${OLD_1}.db-wal`), t, t);
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: OLD_1, source: "workspace" });
    live.close();
  });
});

describe("#5720: agy's own record of the directory's last conversation comes first", () => {
  const record = (acct: string, table: Record<string, string>) => {
    mkdirSync(join(acct, "cache"), { recursive: true });
    writeFileSync(join(acct, "cache", "last_conversations.json"), JSON.stringify(table));
  };

  it("cache/last_conversations.json's conversation for the working directory wins over a newer one", () => {
    const w = world();
    record(w.acct, { [w.work]: OLD_1 });
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: OLD_1, source: "agy-record" });
    expect(readFileSync(join(w.root, "agent-1", "session-id"), "utf8").trim()).toBe(OLD_1);
    expect(JSON.parse(readFileSync(join(w.root, "agent-1", "agy-home", AGY_MIGRATION_MARKER), "utf8"))).toMatchObject({ migrated: true, source: "agy-record", conversationId: OLD_1 });
  });

  it("a record naming a missing conversation, one for another directory, or a non-id falls back to the scan", () => {
    for (const id of ["44444444-4444-4444-8444-444444444444", "not-an-id"]) {
      const w = world();
      record(w.acct, { [w.work]: id });
      expect(w.migrate(), id).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });
    }
    const w = world();
    const other = join(w.root, "other");
    mkdirSync(other);
    convDb(w.conv, "55555555-5555-4555-8555-555555555555", other, NOW);
    record(w.acct, { [w.work]: "55555555-5555-4555-8555-555555555555" });
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });
  });

  it("a working directory shared with another Antigravity agent is still never resolved (agy's record names whoever used it last)", () => {
    const w = world();
    record(w.acct, { [w.work]: OLD_1 });
    expect(w.migrate({ peers: [w.work] })).toMatchObject({ status: "fresh", reason: "shared_workspace" });
  });
});

describe("#5720: a subagent's conversation is never picked", () => {
  it("the newest conversation in the directory is a subagent's (agy's invoke_subagent message): its parent is picked", () => {
    const w = world();
    const SUB = "66666666-6666-4666-8666-666666666666";
    convDb(w.conv, SUB, w.work, NOW - 60_000);
    const msgs = join(w.acct, "brain", SUB, ".system_generated", "messages");
    mkdirSync(msgs, { recursive: true });
    writeFileSync(join(msgs, "m1.json"), JSON.stringify({
      sender: CURRENT, recipient: SUB, renderDetails: { messageTitle: "Message from Parent Agent" },
      sourceMetadata: { tool: { conversationId: CURRENT, toolCall: { name: "invoke_subagent" } } },
    }));
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });
  });

  it("agy's record naming a subagent's conversation is not taken: the scan picks its parent (Prism on #5722)", () => {
    const w = world();
    const SUB = "66666666-6666-4666-8666-666666666666";
    convDb(w.conv, SUB, w.work, NOW - 60_000);
    const msgs = join(w.acct, "brain", SUB, ".system_generated", "messages");
    mkdirSync(msgs, { recursive: true });
    writeFileSync(join(msgs, "m1.json"), JSON.stringify({
      sender: CURRENT, recipient: SUB, sourceMetadata: { tool: { conversationId: CURRENT, toolCall: { name: "invoke_subagent" } } },
    }));
    mkdirSync(join(w.acct, "cache"), { recursive: true });
    writeFileSync(join(w.acct, "cache", "last_conversations.json"), JSON.stringify({ [w.work]: SUB }));
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });
  });

  it("messages a conversation received from peers (send_message) or its own tasks do not make it a subagent", () => {
    const w = world();
    const msgs = join(w.acct, "brain", CURRENT, ".system_generated", "messages");
    mkdirSync(msgs, { recursive: true });
    writeFileSync(join(msgs, "m1.json"), JSON.stringify({ sender: OLD_2, recipient: CURRENT, sourceMetadata: { tool: { conversationId: OLD_2, toolCall: { name: "send_message" } } } }));
    writeFileSync(join(msgs, "m2.json"), JSON.stringify({ sender: `${CURRENT}/task-1`, recipient: CURRENT, sourceMetadata: { tool: { conversationId: CURRENT, toolCall: { name: "run_command" } } } }));
    expect(w.migrate()).toEqual({ status: "migrated", conversationId: CURRENT, source: "workspace" });
  });
});
