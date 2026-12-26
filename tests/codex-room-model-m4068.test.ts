import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, renameSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { resetSharedRolloutIndexesForTests } from "../src/rollout-index.js";
import { CodexRolloutSource } from "../src/transcript-sources.js";
import { CodexBackend } from "../src/backend/codex.js";
import { Daemon } from "../src/daemon.js";
import { selectedCodexRolloutPath } from "../src/backend/codex-quota-history.js";

let root: string;
const id = "01a03758-0000-4000-8000-000000000001";
const settings = { type: "thread_settings_applied", thread_settings: { model: "claude-haiku-5-5", model_provider_id: "openai" } };
const refused = { type: "task_complete", last_agent_message: null, error: { message: "provider-specific wording", codex_error_info: "model_not_found" } };
function events(path: string, ...payloads: object[]) {
  for (const payload of payloads) appendFileSync(path, JSON.stringify({ type: "event_msg", payload }) + "\n");
}
/** M-5602: a file made after this is stamped later than now. The system stamps files from a clock that can be some milliseconds behind Date.now(),
 * and a rollout stamped no later than the moment the monitor attached counts as an old one, whose first records are history. */
async function untilNewFilesAreLater(): Promise<void> {
  const now = Date.now();
  for (let i = 0; Date.now() < now + 5_000; i++) {
    const probe = join(root, `clock-${i}`); writeFileSync(probe, "");
    if (statSync(probe).birthtimeMs > now) return;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  throw new Error("the file clock didn't pass this moment within 5 s");
}
beforeEach(() => { resetSharedRolloutIndexesForTests(0); root = mkdtempSync(join(tmpdir(), "agend-m4068-")); });
afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });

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
  // M-5602: the monitor's own 2 s timer stands still here. While a read of its runs, pollIncrement() returns false and reads nothing,
  // so on a busy machine a check could come before the lines written above it were read.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await daemon.startRoomModelMonitor();
  const monitor = daemon.roomModelMonitor;
  expect(vi.getTimerCount(), "the monitor reads by itself from here on").toBe(1);
  const read = async () => expect(await monitor.pollIncrement(), "this read is our own").toBe(true);
  try {
    await read();
    expect(daemon.codexModelIssue()).toBeNull();
    writeFileSync(decoy, meta("01a03758-0000-4000-8000-000000000002"));
    events(decoy, settings, refused);
    events(path, settings, { type: "task_started", turn_id: "a", turn_trigger: "user" }, { type: "item_completed", item: { type: "UserMessage" } });
    await read();
    expect(daemon.codexModelIssue()).toBeNull();
    events(path, { ...refused, error: { message: "model_not_found", codex_error_info: "other" } });
    await read();
    expect(daemon.codexModelIssue()).toBeNull();
    events(path, refused);
    await read();
    const issue = daemon.codexModelIssue();
    expect(issue).toMatchObject({ model: "claude-haiku-5-5", since: expect.any(Number) });
    events(decoy, { type: "task_complete", last_agent_message: "other CLI succeeded" });
    await read();
    expect(daemon.codexModelIssue()).toEqual(issue);
    events(path, { ...refused, turn_id: "b" });
    await read();
    expect(daemon.codexModelIssue()).toEqual(issue);
    const nextId = "01a03758-0000-4000-8000-000000000003";
    const next = join(day, `rollout-${nextId}.jsonl`);
    await untilNewFilesAreLater();
    writeFileSync(next, meta(nextId));
    events(next, { type: "task_started", turn_id: "c" }, { type: "task_complete", turn_id: "c", last_agent_message: "ok" });
    const pane = readFileSync(new URL("./fixtures/codex-pane-owner-2301/after-ready-100.pane.txt", import.meta.url), "utf8")
      .replace("01a1c81a-35be-7fc0-9a6d-f53f7d6c4c07", nextId);
    daemon.backend = Object.assign(Object.create(CodexBackend.prototype), { isolatedCodexHome: root,
      codexTranscriptLocation: daemon.backend.codexTranscriptLocation });
    const mode = vi.fn().mockResolvedValue(true);
    const capture = vi.fn(async () => pane);
    daemon.tmux = { paneInMode: mode, capturePane: capture };
    daemon.instanceStateMonitorActive = true;
    daemon.instanceStateMachine = {};
    daemon.observeInteractionPane = () => false;
    await daemon.captureAndEvaluateInstanceState("initial");
    expect((await monitor.reconciliationCheckpoint())?.path).toBe(path);
    mode.mockResolvedValue(false);
    capture.mockResolvedValueOnce(pane).mockResolvedValueOnce(pane.replace(nextId, id));
    await daemon.captureAndEvaluateInstanceState("initial");
    expect((await monitor.reconciliationCheckpoint())?.path).toBe(path);
    await daemon.captureAndEvaluateInstanceState("initial");
    expect((await monitor.reconciliationCheckpoint())?.path).toBe(next);
    await read();
    expect(daemon.codexModelIssue()).toBeNull();
    events(path, refused);
    events(decoy, refused);
    await read();
    expect(daemon.codexModelIssue()).toBeNull();
    const toolUse = vi.fn();
    monitor.on("tool_use", toolUse);
    appendFileSync(next, JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "example", arguments: "{}" } }) + "\n");
    events(next, settings, refused);
    await read();
    expect(daemon.codexModelIssue()?.model).toBe("claude-haiku-5-5");
    expect(toolUse).toHaveBeenCalledWith("example", {});
    // Codex may show the next thread in the pane before writing its first rollout.
    const delayedId = "01a03758-0000-4000-8000-000000000004";
    capture.mockResolvedValue(pane.replace(nextId, delayedId));
    await daemon.captureAndEvaluateInstanceState("initial");
    expect(monitor.pinnedCodexThread()).toBe(delayedId);
    expect(await monitor.reconciliationCheckpoint()).toBeNull();
    const delayed = join(day, `rollout-${delayedId}.jsonl`);
    await untilNewFilesAreLater();
    writeFileSync(delayed, meta(delayedId));
    events(delayed, { type: "task_complete", last_agent_message: "first answer" });
    await read();
    expect(monitor.currentPath()).toBe(delayed);
    expect(daemon.codexModelIssue()).toBeNull();
    daemon.spawnGeneration++;
    events(delayed, refused);
    await read();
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

it.each(["wrong cwd", "subagent", "replaced inode"])("rejects a selected rollout with %s", async problem => {
  const path = join(root, "selected.jsonl");
  const meta = JSON.stringify({ type: "session_meta", payload: {
    id, cwd: problem === "wrong cwd" ? tmpdir() : root, source: "cli", thread_source: problem === "subagent" ? "subagent" : "user",
  } }) + "\n";
  writeFileSync(path, meta);
  const source = new CodexRolloutSource(root, root, undefined, undefined, () => ({ sessionsDir: root, resumed: { id, path } }));
  if (problem === "replaced inode") {
    expect((await source.checkpoint())?.path).toBe(path);
    renameSync(path, path + ".old");
    writeFileSync(path, meta);
  }
  events(path, refused);
  expect(await source.checkpoint()).toBeNull();
  expect((await source.poll()).records ?? []).toEqual([]);
  expect(source.following()).toBe(false);
});
