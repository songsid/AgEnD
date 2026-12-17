import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { claudeProjectKey, newestClaudeSession } from "../src/backend/claude-code.js";
import { checkResumeId } from "../src/backend/codex-session-lookup.js";
import { checkRestoreSpace, exportRestore, importRestore } from "../src/restore-archive.js";
import { planRestore } from "../src/restore-plan.js";
import { kasBucket } from "../src/backend/kiro-kas-store.js";
import { resolveKiroV3Resume } from "../src/backend/kiro-v3-identity.js";
import { resolveKiroIdentity } from "../src/backend/kiro-identity.js";
import { exportConfig } from "../src/export-import.js";

const id = "01900aaa-1111-4444-9999-aabbccddeeff";
const old = id.replace("1111", "2222");
const refusal = "Restore stopped: this file isn't a complete AgEnD restore backup, or it was changed after export. No existing file was replaced.\nDetail: ";
const magic = Buffer.from("AgEnD-restore-v1\n");
let root: string, home: string, data: string, archive: string;
function put(rel: string, text = "fixture") {
  const path = join(home, rel);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, text);
  return path;
}
function sql(rel: string, schema: string) {
  const db = new Database(put(rel, ""));
  db.exec(schema);
  return db;
}
function manifest() {
  const bytes = gunzipSync(readFileSync(archive).subarray(magic.length));
  return JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString());
}
function clean() {
  renameSync(home, join(root, "original"));
  mkdirSync(home, { mode: 0o700 });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "restore-test-"));
  home = join(root, "home");
  data = join(home, ".agend");
  archive = join(root, "backup.agend");
  put(".agend/fleet.yaml", "instances: {}\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("stopped Fleet private restore", () => {
  it("round trips current sessions, prunes shared indexes and reports unresolved agents by name", async () => {
    const cwd = join(root, "project");
    mkdirSync(cwd);
    const agents = ["claude-code", "codex", "kiro-cli", "muse", "grok", "antigravity", "opencode", "opencode2"];
    const instances: Record<string, unknown> = {};
    for (const backend of agents) {
      instances[backend] = { backend, working_directory: cwd, backend_options: { "claude-code": { credential_profile: "sample" } } };
      put(".agend/instances/" + backend + "/session-id", backend.startsWith("opencode") ? "ses_" + backend.padEnd(26, "x") : id);
    }
    instances["無紀錄"] = { backend: "claude-code", working_directory: cwd };
    instances.gone = { backend: "opencode2", working_directory: cwd };
    put(".agend/instances/gone/session-id", "ses_unavailable".padEnd(30, "x"));
    put(".agend/fleet.yaml", JSON.stringify({ instances }));
    const profile = ".agend/credential-profiles/claude-code/sample";
    const project = profile + "/projects/" + claudeProjectKey(cwd);
    put(project + "/" + id + ".jsonl", '{"type":"user","message":{"content":"fixture"}}\n');
    put(project + "/" + id + "/subagents/agent-a.jsonl");
    utimesSync(put(project + "/" + old + ".jsonl"), 1, 1);
    const rollout = put(".codex/sessions/2026/12/01/rollout-2026-12-01T12-00-00-" + id + ".jsonl",
      JSON.stringify({ type: "session_meta", payload: { id, cwd, source: "cli" } }) + '\n{"type":"event_msg","payload":{"type":"user_message"}}\n');
    const codex = sql(".codex/state_5.sqlite", "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,source TEXT,archived INTEGER,has_user_event INTEGER,first_user_message TEXT,rollout_path TEXT,recency_at_ms INTEGER,updated_at_ms INTEGER)");
    for (const [i, key] of [old, id].entries()) codex.prepare("INSERT INTO threads VALUES(?,?,'cli',0,1,'test',?,?,?)").run(key, cwd, rollout, i, i);
    codex.close();
    const oc = sql(".local/share/opencode/opencode.db", "CREATE TABLE session(id TEXT,directory TEXT);CREATE TABLE message(session_id TEXT);CREATE TABLE part(session_id TEXT)");
    for (const key of ["ses_opencode".padEnd(30, "x"), "ses_opencode2".padEnd(30, "x"), "ses_old"]) {
      oc.prepare("INSERT INTO session VALUES(?,?)").run(key, cwd);
      for (const table of ["message", "part"]) oc.prepare("INSERT INTO " + table + " VALUES(?)").run(key);
    }
    oc.close();
    const agy = ".gemini/antigravity-cli/";
    put(agy + "cache/last_conversations.json", JSON.stringify({ [cwd]: id, unrelated: old }));
    sql(agy + "conversations/" + id + ".db", "CREATE TABLE messages(id)").close();
    const files = [
      ".kiro/sessions/cli/" + id + ".json", ".kiro/sessions/cli/" + id + ".jsonl", ".local/share/muse/sessions/2026/12/01/" + id + "/session.jsonl",
      ".grok/sessions/" + encodeURIComponent(cwd) + "/" + id + "/events.jsonl",
      ".agend/credential-profiles/claude-code-usage/sample/.credentials.json",
      profile + "/.credentials.json", ".codex/auth.json", ".agend/agent-secrets/a", ".agend/secret-keys/key",
      ".agend/connectors/a/config.json", ".agend/hub-member/member.json", ".agend/web-sessions.json", ".agend/credential-vault/vault.json",
    ];
    for (const file of files) put(file);
    put(".agend/.env", "");
    put(".agend/workspaces/foo/logs/a");
    put(".agend/connectors/a/node_modules/ignored");
    put(".local/share/muse/sessions/2026/12/01/" + old + "/session.jsonl");
    const state = sql(".agend/events.db", "PRAGMA journal_mode=WAL; CREATE TABLE events(id); INSERT INTO events VALUES(42)");
    try { await exportRestore(data, archive, home); } finally { state.close(); }
    expect(statSync(archive).mode & 0o777).toBe(0o600);
    const header = manifest();
    expect(header.missing).toBe(2);
    expect(header.agents.filter((a: any) => a.status === "conversation not included").map((a: any) => a.name)).toEqual(["無紀錄", "gone"]);
    expect(JSON.stringify(header)).not.toMatch(/node_modules|workspaces|2222|wal|shm/);
    clean();
    expect(await importRestore(data, archive, home)).toBe(true);
    expect(planRestore(data, home).agents).toEqual(header.agents);
    for (const file of files) {
      expect(readFileSync(join(home, file), "utf8")).toBe("fixture");
      expect(statSync(join(home, file)).mode & 0o777).toBe(0o600);
    }
    expect(statSync(join(data, ".env")).size).toBe(0);
    expect(newestClaudeSession(join(home, project))).toBe(id);
    expect(checkResumeId(join(home, ".codex/sessions"), cwd, id).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(home, agy, "cache/last_conversations.json"), "utf8"))).toEqual({ [cwd]: id });
    for (const [rel, table, count] of [[".agend/events.db", "events", 1], [".codex/state_5.sqlite", "threads", 1],
      ...["session", "message", "part"].map(t => [".local/share/opencode/opencode.db", t, 2] as const)] as const) {
      const db = new Database(join(home, rel), { readonly: true });
      try { expect(db.prepare("SELECT * FROM " + table).all()).toHaveLength(count); } finally { db.close(); }
    }
  });
  it("preserves claimed Kiro legacy and v3 identities while pruning old classic rows", async () => {
    const cwd = join(root, "project");
    mkdirSync(cwd);
    const launch = (ui: string) => ({ workingDirectory: cwd, credentialProfile: null, firstSeen: "", history: [],
      lastLaunch: { at: "", kiroVersion: null, agendVersion: "fixture", ui, flags: [] } });
    const agent = { backend: "kiro-cli", working_directory: cwd };
    put(".agend/fleet.yaml", JSON.stringify({ instances: { classic: agent, modern: agent } }));
    put(".agend/kiro-engine-ledger.json", JSON.stringify({ classic: launch("legacy"), modern: launch("v3") }));
    const classic = () => resolveKiroIdentity({ instance: "classic", engine: "v1", workingDirectory: cwd, credentialProfile: null,
      agendHome: data, launchedBefore: () => true, readStore: () => ({ kind: "ok", sessions: [{ id, updatedAt: 2 }], createdAt: () => 1 }) });
    expect(classic()).toMatchObject({ mode: "resume", id });
    const database = ".local/share/kiro-cli/data.sqlite3";
    const db = sql(database, "CREATE TABLE conversations_v2(key TEXT,conversation_id TEXT); CREATE TABLE settings(value TEXT); INSERT INTO settings VALUES('keep')");
    for (const key of [id, old]) db.prepare("INSERT INTO conversations_v2 VALUES(?,?)").run(cwd, key);
    db.close();
    const modern = () => resolveKiroV3Resume("modern", cwd, null, { agendHome: data,
      env: { KIRO_HOME: join(home, ".kiro") }, now: new Date("2026-01-01T00:00:00Z") });
    expect(modern()).toBeNull();
    const prefix = ".kiro/sessions/" + kasBucket(cwd) + "/sess_mine/";
    put(prefix + "session.json", JSON.stringify({ createdAt: "2026-01-02T00:00:00Z", lastModifiedAt: "2026-01-02T00:00:00Z" }));
    put(prefix + "messages.jsonl");
    expect(modern()).toBe("sess_mine");
    await exportRestore(data, archive, home);
    expect(manifest().missing).toBe(0);
    clean();
    await importRestore(data, archive, home);
    expect(classic()).toMatchObject({ mode: "resume", id });
    expect(modern()).toBe("sess_mine");
    const restored = new Database(join(home, database), { readonly: true });
    try {
      expect(restored.prepare("SELECT conversation_id FROM conversations_v2").pluck().all()).toEqual([id]);
      expect(restored.prepare("SELECT value FROM settings").pluck().get()).toBe("keep");
    } finally { restored.close(); }
  });

  it("normalizes lexical parent segments and trailing slashes before checking for links", async () => {
    const spelling = home + "/unused/../.agend/";
    await exportRestore(spelling, archive, home);
    clean();
    await importRestore(spelling, archive, home);
    expect(readFileSync(join(data, "fleet.yaml"), "utf8")).toBe("instances: {}\n");
  });

  it("requires a stop and enough space before writing", async () => {
    expect(() => checkRestoreSpace(root, 1000, 10)).toThrow(/need [0-9.]+ MB, have 10/);
    await expect(exportConfig(data, archive, true, true)).rejects.toThrow(/either/);
    put(".agend/instances/test/daemon.pid", String(process.pid));
    await expect(exportRestore(data, archive, home)).rejects.toThrow(/Stop the Fleet/);
    put(".agend/fleet.lock");
    await expect(exportRestore(data, archive, home)).rejects.toThrow(/Stop the Fleet/);
    expect(existsSync(archive)).toBe(false);
  });
  it("never overwrites or follows a destination link", async () => {
    put(".codex/auth.json");
    await exportRestore(data, archive, home);
    await expect(exportRestore(data, archive, home)).rejects.toThrow(/EEXIST/);
    await expect(importRestore(data, archive, home)).rejects.toThrow(/clean/);
    clean();
    const file = put(".codex/auth.json", "keep");
    await expect(importRestore(data, archive, home)).rejects.toThrow(/overwrite/);
    expect(readFileSync(file, "utf8")).toBe("keep");
    rmSync(dirname(file), { recursive: true });
    symlinkSync(root, dirname(file));
    await expect(importRestore(data, archive, home)).rejects.toThrow("Restore refuses a folder reached through a link. Use the folder's real path.");
    expect(existsSync(join(root, "auth.json"))).toBe(false);
    expect(existsSync(join(data, "fleet.yaml"))).toBe(false);
  });
  it("rejects corrupt streams before publishing any file and distinguishes legacy input", async () => {
    await exportRestore(data, archive, home);
    clean();
    writeFileSync(archive, readFileSync(archive).subarray(0, -4));
    await expect(importRestore(data, archive, home)).rejects.toThrow(refusal + "Incomplete restore archive");
    expect(existsSync(join(data, "fleet.yaml"))).toBe(false);
    writeFileSync(archive, Buffer.concat([magic, gzipSync("private-sample-invalid\n")]));
    await expect(importRestore(data, archive, home)).rejects.toMatchObject({ message: refusal + "Invalid restore manifest" });
    writeFileSync(archive, "legacy");
    expect(await importRestore(data, archive, home)).toBe(false);
  });
  it.each(["symlink", "hard link", "linked parent"])("refuses a %s at a login input before creating an archive", async kind => {
    const other = put("unrelated/auth.json", "unrelated");
    const dir = join(home, ".codex");
    if (kind === "linked parent") symlinkSync(dirname(other), dir);
    else {
      mkdirSync(dir);
      if (kind === "symlink") symlinkSync(other, join(dir, "auth.json"));
      else linkSync(other, join(dir, "auth.json"));
    }
    await expect(exportRestore(data, archive, home)).rejects.toThrow(/without links/);
    expect(existsSync(archive)).toBe(false);
    expect(readFileSync(other, "utf8")).toBe("unrelated");
  });
  it("rejects extra payload after the final declared file", async () => {
    clean();
    const header = { files: [{ name: "fleet/fleet.yaml", bytes: 1 }], agents: [], missing: 0 };
    writeFileSync(archive, Buffer.concat([magic, gzipSync(JSON.stringify(header) + "\nxy")]));
    await expect(importRestore(data, archive, home)).rejects.toThrow(refusal + "Unexpected restore data");
    expect(existsSync(join(data, "fleet.yaml"))).toBe(false);
  });
  it("refuses an otherwise safe path outside the Fleet allowlist", async () => {
    clean();
    const header = { files: [{ name: "fleet/fleet.yaml", bytes: 0 }, { name: "fleet/plugins/x.js", bytes: 0 }], agents: [], missing: 0 };
    writeFileSync(archive, Buffer.concat([magic, gzipSync(JSON.stringify(header) + "\n")]));
    await expect(importRestore(data, archive, home)).rejects.toThrow(refusal + "Unsupported restore entry");
    expect(existsSync(join(data, "plugins"))).toBe(false);
    expect(existsSync(join(data, "fleet.yaml"))).toBe(false);
  });
  it.each(["user/../escape", "user/.ssh/config", "fleet/instances/../session-id", "fleet/fleet.yaml"])("rejects foreign or duplicate path %s", async name => {
    clean();
    const header = { files: [{ name: "fleet/fleet.yaml", bytes: 0 }, { name, bytes: 0 }], agents: [], missing: 0 };
    writeFileSync(archive, Buffer.concat([magic, gzipSync(JSON.stringify(header) + "\n")]));
    await expect(importRestore(data, archive, home)).rejects.toThrow();
    expect(existsSync(join(data, "fleet.yaml"))).toBe(false);
  });
});
