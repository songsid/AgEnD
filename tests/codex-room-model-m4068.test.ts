import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { resetSharedRolloutIndexesForTests } from "../src/rollout-index.js";
import { CodexRolloutSource } from "../src/transcript-sources.js";
import { Daemon } from "../src/daemon.js";
import { selectedCodexRolloutPath } from "../src/backend/codex-quota-history.js";

let root: string;
const id = "01a03758-0000-4000-8000-000000000001";
const settings = { type: "thread_settings_applied", thread_settings: { model: "claude-haiku-5-5", model_provider_id: "openai" } };
const refused = { type: "task_complete", last_agent_message: null, error: { message: "provider-specific wording", codex_error_info: "model_not_found" } };
function events(path: string, ...payloads: object[]) {
  for (const payload of payloads) appendFileSync(path, JSON.stringify({ type: "event_msg", payload }) + "\n");
}
beforeEach(() => { resetSharedRolloutIndexesForTests(0); root = mkdtempSync(join(tmpdir(), "agend-m4068-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it("observes new model failures on the exact resumed thread outside the ClassicBot's isolated home", async () => {
  const isolated = join(root, "sessions");
  const day = join(isolated, "2026", "12", "02");
  mkdirSync(day, { recursive: true });
  const path = join(root, "old-home.jsonl");
  const decoy = join(day, "rollout-decoy.jsonl");
  const meta = (thread: string) => JSON.stringify({ type: "session_meta", payload: { id: thread, cwd: root, source: "cli", thread_source: "user" } }) + "\n";
  writeFileSync(path, meta(id));
  events(path, settings, refused);
  const dbPath = join(root, "state_5.sqlite");
  const db = new Database(dbPath);
  db.exec("CREATE TABLE threads (id TEXT, cwd TEXT, source TEXT, archived INTEGER, rollout_path TEXT)");
  db.prepare("INSERT INTO threads VALUES (?, ?, 'cli', 0, ?)").run(id, root, path);
  db.close();
  expect(selectedCodexRolloutPath(dbPath, root, id)).toBe(path);
  expect(selectedCodexRolloutPath(dbPath, day, id)).toBeNull();
  const daemon = Object.assign(Object.create(Daemon.prototype), {
    config: { lightweight: true, backend: "codex", working_directory: root }, instanceDir: root,
    logger: { debug: vi.fn() }, spawnGeneration: 1,
    backend: { codexTranscriptLocation: () => ({ sessionsDir: isolated, resumed: { path, id } }) },
  });
  await daemon.startRoomModelMonitor();
  const monitor = daemon.roomModelMonitor;
  try {
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toBeNull();
    writeFileSync(decoy, meta("01a03758-0000-4000-8000-000000000002"));
    events(decoy, settings, refused);
    events(path, settings, { type: "task_started", turn_id: "a", turn_trigger: "user" }, { type: "item_completed", item: { type: "UserMessage" } });
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toBeNull();
    events(path, { ...refused, error: { message: "model_not_found", codex_error_info: "other" } });
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toBeNull();
    events(path, refused);
    await monitor.pollIncrement();
    const issue = daemon.codexModelIssue();
    expect(issue).toMatchObject({ model: "claude-haiku-5-5", since: expect.any(Number) });
    events(decoy, { type: "task_complete", last_agent_message: "other CLI succeeded" });
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toEqual(issue);
    events(path, { ...refused, turn_id: "b" });
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toEqual(issue);
    events(path, { type: "task_complete", last_agent_message: "ok" });
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toBeNull();
    daemon.spawnGeneration++;
    events(path, refused);
    await monitor.pollIncrement();
    expect(daemon.codexModelIssue()).toBeNull();
  } finally { monitor.stop(); }
});

it("requires the selected ID in session_meta even when the index supplies the path", async () => {
  const other = "01a03758-0000-4000-8000-000000000003";
  const path = join(root, `rollout-${id}.jsonl`);
  const otherPath = join(root, `rollout-${other}.jsonl`);
  const session = (thread: string) => JSON.stringify({ type: "session_meta", payload: { id: thread, cwd: root, source: "cli" } }) + "\n";
  writeFileSync(path, session(other));
  writeFileSync(otherPath, session(other));
  let selected = id;
  const source = new CodexRolloutSource(root, root, undefined, undefined,
    () => ({ sessionsDir: root, resumed: { id: selected, path: null } }));
  events(path, refused);
  events(otherPath, refused);
  expect(await source.checkpoint()).toBeNull();
  await source.poll();
  expect(source.following()).toBe(false);

  // A new launch supplies affirmative evidence for a switch.
  selected = other;
  source.reset();
  expect((await source.checkpoint())?.path).toBe(otherPath);
  events(path, refused);
  events(otherPath, settings, refused);
  expect((await source.poll()).records).toContainEqual(["codex_model_status", "unavailable", "claude-haiku-5-5"]);
});
