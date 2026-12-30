import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSafeguardTrimNote,
  checkSafeguardUndoAvailable,
  clearSafeguardRestartStores,
  cutSafeguardTrim,
  hasSafeguardOwedWork,
  inspectSafeguardTrim,
  isAllowedSafeguardExitRecord,
  isAllowedUndoTrailingLines,
  promptDigest,
  readLastSafeguardTrim,
  SAFEGUARD_BACKUP_MAX_AGE_MS,
  SAFEGUARD_OWED_WORK_FILES,
  SAFEGUARD_STALE_RESTART_FILES,
  SAFEGUARD_UNDO_MAX_AGE_MS,
  SafeguardRefusalError,
  statSafeguardTranscript,
  sweepAllSafeguardBackups,
  sweepSafeguardBackups,
  undoSafeguardTrim,
  type SafeguardUndoCheckCache,
} from "../src/claude-safeguard-recovery.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { personalNotice } from "/assets/needs-read.js";
import { EventEmitter } from "node:events";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { handleWebRequest } from "../src/web-api.js";
import { csrfTokenFor, tokenEpoch, WebSessionStore } from "../src/web-session.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTempDir(prefix = "m5948-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const FIXTURE_DIR = join(import.meta.dirname, "fixtures/claude-safeguard-trim-m5948");
const readFixture = (name: string) => readFileSync(join(FIXTURE_DIR, name), "utf8");

function parseFixtureRows(name: string) {
  return readFixture(name).trim().split("\n").map(l => JSON.parse(l));
}

describe("M-5948 inspectSafeguardTrim & cutSafeguardTrim on recorded 2.1.358 fixtures", () => {
  it("cuts the recorded interactive 2.1.358 session at turn_duration, tolerates real exit appends, clears stale stores, and writes filename-only last-trim.json", async () => {
    const root = makeTempDir("m5948-proj-");
    const instanceDir = makeTempDir("m5948-inst-");
    const raw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    expect(flagRow).toBeTruthy();
    const sessionId = flagRow.sessionId;
    const switchId = `${sessionId}:notice:${flagRow.uuid}`;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, raw);

    // Seed all 5 stale restart-time stores plus an owed-work file check (absent before cut).
    for (const f of SAFEGUARD_STALE_RESTART_FILES) {
      writeFileSync(join(instanceDir, f), f === "background-work-ended.json"
        ? JSON.stringify({ at: Date.now(), reason: "stop", idle: { bootId: "b", configuration: "c", sessionId, workOrigin: "open" } })
        : JSON.stringify({ stale: true }));
    }

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId,
      configuredModel: "claude-sonnet-5-6",
    });
    expect(plan.cutMode).toBe("turn_duration");
    expect(plan.removeTurns).toBe(2);
    expect(plan.laterTurns).toBe(1);
    expect(plan.originalModel).toBe("claude-sonnet-5-6");
    expect(plan.servedModel).toBe("claude-sonnet-5");
    expect(Number.isFinite(plan.flaggedAt)).toBe(true);

    // Simulate real Claude Code 2.1.358 SIGTERM exit appends observed in START #1e:
    const exitAppends = [
      JSON.stringify({ type: "cost-state", sessionId, totalDuration: 999, totalCostUSD: 0.001 }),
      JSON.stringify({ type: "last-prompt", lastPrompt: "SYNTHETIC_TURN_3_AFTER_FALLBACK", leafUuid: "260272b7-8021-4f96-907a-d9f575332c61", sessionId }),
      JSON.stringify({ type: "api-request-route", provider: "customEndpoint", credential: "key", sessionId }),
      JSON.stringify({ type: "mode", mode: "normal", sessionId }),
      JSON.stringify({ type: "permission-mode", permissionMode: "auto", sessionId }),
      JSON.stringify({ type: "atis-latch", atis: "", sessionId }),
    ].join("\n") + "\n";
    appendFileSync(transcriptPath, exitAppends);

    const noteText = buildSafeguardTrimNote(plan.flaggedAt, plan.removeTurns, plan.originalModel);
    const { backupName, undoId, lastTrim } = await cutSafeguardTrim(instanceDir, plan, {
      profile: "Han",
      noteHash: promptDigest(noteText),
      checkAlive: () => {},
    });

    // Backup is 0600 inside safeguard-backups/ and preserves full pre-cut + exit appends
    const backupPath = join(instanceDir, "safeguard-backups", backupName);
    expect(statSync(backupPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(backupPath, "utf8")).toBe(raw + exitAppends);

    // Live transcript is cut cleanly at Turn 1's turn_duration
    const cutText = readFileSync(transcriptPath, "utf8");
    const cutLines = cutText.trim().split("\n").map(l => JSON.parse(l));
    expect(cutLines.at(-1)).toMatchObject({ type: "system", subtype: "turn_duration" });
    expect(cutText).not.toContain("SYNTHETIC_TURN_2_FLAGGED");
    expect(cutText).not.toContain("model_refusal_fallback");
    expect(cutText).toContain("SYNTHETIC_REPLY_1");

    // Stale restart-time stores cleared; transcript-offset deleted (not 0)
    expect(existsSync(join(instanceDir, "claude-model-observation.json"))).toBe(false);
    expect(existsSync(join(instanceDir, "rotation-state.json"))).toBe(false);
    expect(existsSync(join(instanceDir, "transcript-offset"))).toBe(false);
    expect(existsSync(join(instanceDir, "crash-state.json"))).toBe(false);
    const bgMarker = JSON.parse(readFileSync(join(instanceDir, "background-work-ended.json"), "utf8"));
    expect(bgMarker.idle).toBeUndefined();

    // last-trim.json lives inside safeguard-backups/ and stores checked filename only (no paths)
    const lastTrimRaw = readFileSync(join(instanceDir, "safeguard-backups", "last-trim.json"), "utf8");
    expect(existsSync(join(instanceDir, "last-trim.json"))).toBe(false);
    expect(lastTrimRaw).not.toContain(root);
    expect(lastTrimRaw).not.toContain(instanceDir);
    expect(readLastSafeguardTrim(instanceDir)).toEqual(lastTrim);
    expect(lastTrim.undoId).toBe(undoId);
    expect(lastTrim.backupName).toBe(backupName);
  });

  it("uses pre_queue_fallback on the recorded -p 2.1.358 fixture with no turn_duration and drops queue-operation enqueue", async () => {
    const root = makeTempDir("m5948-p-");
    const raw = readFixture("2.1.358-print-pre-queue.jsonl");
    const rows = parseFixtureRows("2.1.358-print-pre-queue.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, raw);

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    expect(plan.cutMode).toBe("pre_queue_fallback");
    const kept = raw.slice(0, plan.boundary);
    expect(kept).toContain("SYNTHETIC_REPLY_1");
    expect(kept).not.toContain("SYNTHETIC_TURN_2_FLAGGED");
  });

  it("undoes cleanly after the real recorded interactive post-restart note turn + exit (Condition #8), then refuses reuse", async () => {
    const root = makeTempDir("m5948-undo-proj-");
    const instanceDir = makeTempDir("m5948-undo-inst-");
    const beforeRaw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const afterNoteRaw = readFixture("2.1.358-interactive-after-note.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, beforeRaw);

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    // Exact note text recorded in 2.1.358-interactive-after-note.jsonl
    const noteRow = parseFixtureRows("2.1.358-interactive-after-note.jsonl").find(
      r => r.type === "user" && typeof r.message?.content === "string" && r.message.content.startsWith("[system:safeguard-trim]"),
    );
    expect(noteRow).toBeTruthy();

    const { backupName, undoId } = await cutSafeguardTrim(instanceDir, plan, {
      profile: null,
      noteHash: promptDigest(noteRow.message.content),
      checkAlive: () => {},
    });

    // Replace live transcript with the real recorded post-note interactive transcript (prefix matches cut!)
    const cutPrefix = readFileSync(transcriptPath, "utf8");
    expect(afterNoteRaw.startsWith(cutPrefix)).toBe(true);
    writeFileSync(transcriptPath, afterNoteRaw);

    // Seed stale stores to prove Undo clears the same 5 stores too
    writeFileSync(join(instanceDir, "claude-model-observation.json"), "{}");
    writeFileSync(join(instanceDir, "transcript-offset"), JSON.stringify({ offset: 99999, path: transcriptPath }));

    const st = statSafeguardTranscript(root, transcriptPath, sessionId);
    const undone = await undoSafeguardTrim(instanceDir, root, transcriptPath, {
      undoId,
      sessionId,
      profile: null,
      beforeDev: st.dev,
      beforeIno: st.ino,
      checkAlive: () => {},
    });

    expect(undone.restoredBackupName).toBe(backupName);
    expect(readFileSync(transcriptPath, "utf8")).toBe(beforeRaw);
    expect(readFileSync(join(instanceDir, "safeguard-backups", undone.postCutBackupName), "utf8")).toBe(afterNoteRaw);
    expect(existsSync(join(instanceDir, "claude-model-observation.json"))).toBe(false);
    expect(existsSync(join(instanceDir, "transcript-offset"))).toBe(false);
    expect(readLastSafeguardTrim(instanceDir)).toBeNull();

    // Single-use: second undo fails with stale_plan
    const st2 = statSafeguardTranscript(root, transcriptPath, sessionId);
    await expect(undoSafeguardTrim(instanceDir, root, transcriptPath, {
      undoId,
      sessionId,
      profile: null,
      beforeDev: st2.dev,
      beforeIno: st2.ino,
      checkAlive: () => {},
    })).rejects.toMatchObject({ code: "stale_plan" });
  });

  it("refuses Undo when a new user message or tool_use occurred after the cut", async () => {
    const root = makeTempDir("m5948-undo-refuse-");
    const instanceDir = makeTempDir("m5948-undo-refuse-inst-");
    const beforeRaw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, beforeRaw);

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    const noteText = buildSafeguardTrimNote(plan.flaggedAt, plan.removeTurns, plan.originalModel);
    const { undoId } = await cutSafeguardTrim(instanceDir, plan, {
      profile: null,
      noteHash: promptDigest(noteText),
      checkAlive: () => {},
    });

    // Case 1: agent ran a tool_use in reply to the note
    const cutText = readFileSync(transcriptPath, "utf8");
    const withToolUse = cutText
      + JSON.stringify({ type: "user", isSidechain: false, uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", sessionId, message: { role: "user", content: noteText } }) + "\n"
      + JSON.stringify({ type: "assistant", isSidechain: false, uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", sessionId, message: { role: "assistant", model: "claude-sonnet-5-6", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] } }) + "\n";
    writeFileSync(transcriptPath, withToolUse);
    let st = statSafeguardTranscript(root, transcriptPath, sessionId);
    await expect(undoSafeguardTrim(instanceDir, root, transcriptPath, {
      undoId, sessionId, profile: null, beforeDev: st.dev, beforeIno: st.ino, checkAlive: () => {},
    })).rejects.toMatchObject({ code: "undo_changed" });
    expect(readFileSync(transcriptPath, "utf8")).toBe(withToolUse);

    // Case 2: another real user prompt arrived
    const withNewUser = cutText
      + JSON.stringify({ type: "user", isSidechain: false, uuid: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", sessionId, message: { role: "user", content: "New real work" } }) + "\n";
    writeFileSync(transcriptPath, withNewUser);
    st = statSafeguardTranscript(root, transcriptPath, sessionId);
    await expect(undoSafeguardTrim(instanceDir, root, transcriptPath, {
      undoId, sessionId, profile: null, beforeDev: st.dev, beforeIno: st.ino, checkAlive: () => {},
    })).rejects.toMatchObject({ code: "undo_changed" });
  });
});

describe("M-5948 safety invariants & Fable conditions", () => {
  const sid = "11111111-1111-4111-8111-111111111111";
  const u1 = "22222222-2222-4222-8222-222222222221";
  const a1 = "33333333-3333-4333-8333-333333333331";
  const td1 = "44444444-4444-4444-8444-444444444441";
  const u2 = "22222222-2222-4222-8222-222222222222";
  const sw1 = "55555555-5555-4555-8555-555555555551";
  const sw2 = "55555555-5555-4555-8555-555555555552";
  const a2 = "33333333-3333-4333-8333-333333333332";
  const u3 = "22222222-2222-4222-8222-222222222223";

  const makeRow = (obj: Record<string, unknown>) => JSON.stringify({
    isSidechain: false,
    isMeta: false,
    sessionId: sid,
    timestamp: "2026-12-30T15:00:00.000Z",
    ...obj,
  });

  function writeLines(root: string, lines: string[]) {
    const p = join(root, `${sid}.jsonl`);
    writeFileSync(p, lines.join("\n") + "\n");
    return p;
  }

  it("refuses unmatched queue-operation enqueue in kept prefix (Condition #2)", async () => {
    const root = makeTempDir();
    const p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "assistant", uuid: a1, message: { role: "assistant", id: "msg_1", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Ok" }] } }),
      JSON.stringify({ type: "queue-operation", operation: "enqueue", sessionId: sid, content: "Queued during turn 1" }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1, parentUuid: a1, durationMs: 100 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Flagged" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u2 }),
    ]);
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toMatchObject({ code: "missing_boundary" });
  });

  it("refuses first-turn flag (no_prior_turn), compaction after flag (compacted_after_flag), turn-scoped switch, and double-switch chain", async () => {
    const root = makeTempDir();
    // 1) Turn 1 flagged
    let p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "First turn" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u1 }),
    ]);
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toMatchObject({ code: "no_prior_turn" });

    // 2) Compaction after flag
    p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "assistant", uuid: a1, message: { role: "assistant", id: "msg_1", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Ok" }] } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1, parentUuid: a1, durationMs: 100 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Flagged" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u2 }),
      makeRow({ type: "system", subtype: "compact_boundary", uuid: "66666666-6666-4666-8666-666666666661" }),
    ]);
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toMatchObject({ code: "compacted_after_flag" });

    // 3) Turn-scoped switch (Condition #4: only parser scope === "session")
    p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Flagged" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "turn", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u2 }),
    ]);
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toMatchObject({ code: "missing_boundary" });

    // 4) Chained double-switch with no intervening configured-model reply -> refused in v1
    p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "assistant", uuid: a1, message: { role: "assistant", id: "msg_1", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Ok" }] } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Flagged 1" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u2 }),
      makeRow({ type: "assistant", uuid: a2, message: { role: "assistant", id: "msg_2", model: "claude-sonnet-5", stop_reason: "end_turn", content: [{ type: "text", text: "Fallback" }] } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: "44444444-4444-4444-8444-444444444442" }),
      makeRow({ type: "user", uuid: u3, message: { role: "user", content: "Flagged 2" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw2, scope: "session", originalModel: "claude-sonnet-5", fallbackModel: "claude-haiku-4-5", refusedUserMessageUuid: u3 }),
    ]);
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw2}`, configuredModel: "claude-sonnet-5-6" }))
      .rejects.toMatchObject({ code: "missing_boundary" });

    // 5) Earlier switch WAS recovered by configured model -> cuts ONLY at named switch sw2 (Point #3)
    p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Earlier flag" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u2 }),
      makeRow({ type: "assistant", uuid: a2, message: { role: "assistant", id: "msg_rec", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Recovered" }] } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: "44444444-4444-4444-8444-444444444442" }),
      makeRow({ type: "user", uuid: u3, message: { role: "user", content: "New flag" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw2, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u3 }),
    ]);
    const plan = await inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw2}`, configuredModel: "claude-sonnet-5-6" });
    expect(plan.keepLines).toBe(6); // Cuts right after Turn 2's turn_duration, NOT Turn 1
    expect(plan.removeTurns).toBe(1);
  });

  it("handles mid-turn refusedUserMessageUuid (tool_result) by cutting before the turn's opening user prompt", async () => {
    const root = makeTempDir();
    const trUuid = "77777777-7777-4777-8777-777777777771";
    const p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "assistant", uuid: a1, message: { role: "assistant", id: "msg_1", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Ok" }] } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Turn 2 start" } }),
      makeRow({ type: "user", uuid: trUuid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "flagged output" }] } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: trUuid }),
    ]);
    const plan = await inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` });
    expect(plan.cutMode).toBe("turn_duration");
    expect(plan.keepLines).toBe(3);
  });

  it("does not treat a user record carrying both tool_result and text as a new turn start (Fable Note #4)", async () => {
    const root = makeTempDir();
    const trWithTextUuid = "77777777-7777-4777-8777-777777777772";
    const p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "assistant", uuid: a1, message: { role: "assistant", id: "msg_1", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Ok" }] } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Turn 2 start" } }),
      makeRow({ type: "user", uuid: trWithTextUuid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "out" }, { type: "text", text: "extra note" }] } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: trWithTextUuid }),
    ]);
    const plan = await inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` });
    expect(plan.removeTurns).toBe(1);
    expect(plan.laterTurns).toBe(0);
    expect(plan.keepLines).toBe(3);
  });

  it("leaves transcript untouched when last-trim.json cannot be written (EISDIR probe, Fable S-1435 blocker)", async () => {
    const root = makeTempDir("m5948-eisdir-proj-");
    const inst = makeTempDir("m5948-eisdir-inst-");
    const raw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, raw);
    writeFileSync(join(inst, "transcript-offset"), JSON.stringify({ offset: 123, path: transcriptPath }));

    // Make safeguard-backups/last-trim.json a non-empty directory (exact Fable probe!)
    const badLastTrimDir = join(inst, "safeguard-backups", "last-trim.json");
    mkdirSync(badLastTrimDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(badLastTrimDir, "blocker"), "x");

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    await expect(cutSafeguardTrim(inst, plan, {
      profile: null,
      noteHash: promptDigest("n"),
      checkAlive: () => {},
    })).rejects.toThrow();

    // Live transcript and transcript-offset must be completely untouched, and no orphan backup left behind!
    expect(readFileSync(transcriptPath, "utf8")).toBe(raw);
    expect(existsSync(join(inst, "transcript-offset"))).toBe(true);
    const remaining = statSync(join(inst, "safeguard-backups")).isDirectory()
      ? (await import("node:fs")).readdirSync(join(inst, "safeguard-backups")).filter(f => f.endsWith(".jsonl"))
      : [];
    expect(remaining).toEqual([]);
  });

  it("works when the instance folder itself is reached through a symlinked Fleet home (Fable Note #1)", async () => {
    const root = makeTempDir("m5948-symhome-proj-");
    const realHome = makeTempDir("m5948-symhome-real-");
    const linkParent = makeTempDir("m5948-symhome-link-");
    const linkedInst = join(linkParent, "inst-link");
    symlinkSync(realHome, linkedInst);

    const raw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, raw);

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    const { backupName, undoId } = await cutSafeguardTrim(linkedInst, plan, {
      profile: null,
      noteHash: promptDigest("n"),
      checkAlive: () => {},
    });
    expect(readLastSafeguardTrim(linkedInst)?.undoId).toBe(undoId);
    expect(existsSync(join(linkedInst, "safeguard-backups", backupName))).toBe(true);
  });

  it("rejects symlinks, hardlinks, wrong project root, unexpected exit appends, and aborts cleanly on checkAlive failure", async () => {
    const root = makeTempDir();
    const inst = makeTempDir();
    const p = writeLines(root, [
      makeRow({ type: "user", uuid: u1, message: { role: "user", content: "Turn 1" } }),
      makeRow({ type: "system", subtype: "turn_duration", uuid: td1 }),
      makeRow({ type: "user", uuid: u2, message: { role: "user", content: "Flagged" } }),
      makeRow({ type: "system", subtype: "model_refusal_fallback", uuid: sw1, scope: "session", originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5", refusedUserMessageUuid: u2 }),
    ]);
    const original = readFileSync(p, "utf8");

    // Wrong project root
    await expect(inspectSafeguardTrim(join(root, "other"), p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toBeInstanceOf(SafeguardRefusalError);

    // Valid plan, then unexpected user record appended before stopped()
    const plan = await inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` });
    appendFileSync(p, makeRow({ type: "user", uuid: u3, message: { role: "user", content: "Sneaky turn" } }) + "\n");
    await expect(cutSafeguardTrim(inst, plan, { profile: null, noteHash: promptDigest("n"), checkAlive: () => {} }))
      .rejects.toMatchObject({ code: "transcript_changed" });
    expect(readFileSync(p, "utf8")).not.toBe(original); // Left untouched with the sneaky turn still intact

    // Restore original and fail checkAlive mid-cut -> leaves original untouched and cleans temp files
    writeFileSync(p, original);
    const plan2 = await inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` });
    await expect(cutSafeguardTrim(inst, plan2, {
      profile: null,
      noteHash: promptDigest("n"),
      checkAlive: () => { throw new SafeguardRefusalError("transcript_changed", "profile switched"); },
    })).rejects.toMatchObject({ code: "transcript_changed" });
    expect(readFileSync(p, "utf8")).toBe(original);

    // Hardlink (nlink > 1)
    linkSync(p, join(root, "hardlink.jsonl"));
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toBeInstanceOf(SafeguardRefusalError);
    rmSync(join(root, "hardlink.jsonl"));

    // Symlink
    const target = join(root, "real-copy.jsonl");
    writeFileSync(target, original);
    rmSync(p);
    symlinkSync(target, p);
    await expect(inspectSafeguardTrim(root, p, { sessionId: sid, switchId: `${sid}:notice:${sw1}` }))
      .rejects.toBeInstanceOf(SafeguardRefusalError);
  });

  it("enforces 7-day backup age limit even for the newest backup, exempting only <24h undo target (Condition #3)", () => {
    const instancesRoot = makeTempDir("m5948-sweep-");
    const instA = join(instancesRoot, "agent-a");
    const backupDir = join(instA, "safeguard-backups");
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });

    const now = Date.now();
    const oldNewest = `${sid}-11111111-1111-4111-8111-111111111111.jsonl`;
    const activeUndo = `${sid}-22222222-2222-4222-8222-222222222222.jsonl`;
    writeFileSync(join(backupDir, oldNewest), "old\n", { mode: 0o600 });
    writeFileSync(join(backupDir, activeUndo), "undo\n", { mode: 0o600 });

    // Age both files past 7 days
    const eightDaysAgo = new Date(now - SAFEGUARD_BACKUP_MAX_AGE_MS - 3600_000);
    utimesSync(join(backupDir, oldNewest), eightDaysAgo, eightDaysAgo);
    utimesSync(join(backupDir, activeUndo), eightDaysAgo, eightDaysAgo);

    // Register activeUndo in last-trim.json (< 24h old)
    writeFileSync(join(backupDir, "last-trim.json"), JSON.stringify({
      v: 1, undoId: "99999999-9999-4999-8999-999999999999", sessionId: sid, profile: null,
      switchId: `${sid}:notice:${sw1}`, originalModel: "claude-sonnet-5-6", servedModel: "claude-sonnet-5",
      backupName: activeUndo, backupSize: 5, backupSha256: "a".repeat(64),
      cutSize: 5, cutSha256: "b".repeat(64), noteHash: "c".repeat(64), createdAt: now - 1000,
    }), { mode: 0o600 });

    const r1 = sweepAllSafeguardBackups(instancesRoot, now);
    expect(r1.removed).toBe(1);
    expect(existsSync(join(backupDir, oldNewest))).toBe(false); // Even newest non-undo >7d is removed!
    expect(existsSync(join(backupDir, activeUndo))).toBe(true); // Active <24h undo target exempt!

    // Advance time past 24h -> last-trim.json expires and activeUndo is now swept too!
    const after25h = now + SAFEGUARD_UNDO_MAX_AGE_MS + 3600_000;
    const r2 = sweepSafeguardBackups(instA, { now: after25h });
    expect(r2.removed).toBe(1);
    expect(existsSync(join(backupDir, "last-trim.json"))).toBe(false);
    expect(existsSync(join(backupDir, activeUndo))).toBe(false);
  });

  it("refuses non-empty owed-work stores before stop and never clears them (Condition #6)", () => {
    const dir = makeTempDir("m5948-owed-");
    expect(hasSafeguardOwedWork(dir)).toBe(false);
    for (const f of SAFEGUARD_OWED_WORK_FILES) {
      writeFileSync(join(dir, f), JSON.stringify({ owed: true }));
      expect(hasSafeguardOwedWork(dir)).toBe(true);
      clearSafeguardRestartStores(dir);
      expect(existsSync(join(dir, f))).toBe(true); // Never cleared!
      rmSync(join(dir, f));
    }
    expect(hasSafeguardOwedWork(dir)).toBe(false);
  });

  it("deletes transcript-offset and does not re-announce kept records with real file times on TranscriptMonitor (Condition #7)", async () => {
    const root = makeTempDir("m5948-tm-proj-");
    const instDir = makeTempDir("m5948-tm-inst-");
    const raw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, raw);

    // Seed stale transcript-offset past cut EOF
    writeFileSync(join(instDir, "transcript-offset"), JSON.stringify({ offset: Buffer.byteLength(raw), path: transcriptPath }));

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    await cutSafeguardTrim(instDir, plan, { profile: null, noteHash: promptDigest("n"), checkAlive: () => {} });
    expect(existsSync(join(instDir, "transcript-offset"))).toBe(false);

    // Wait a few ms so TranscriptMonitor.attachBoundary is strictly after the renamed file's birthtimeMs (as in real restart)
    await new Promise(r => setTimeout(r, 10));

    const launch = { id: "launch-post-cut", startedAt: Date.now() };
    writeFileSync(join(instDir, "statusline.json"), JSON.stringify({
      _agendLaunchId: launch.id,
      session_id: sessionId,
      transcript_path: transcriptPath,
    }));

    const announced: unknown[] = [];
    const monitor = new TranscriptMonitor(instDir, { debug() {}, info() {}, warn() {}, error() {} } as any, null, () => launch);
    monitor.on("assistant_text", txt => announced.push({ kind: "assistant_text", txt }));
    monitor.on("tool_use", name => announced.push({ kind: "tool_use", name }));
    monitor.on("claude_safeguard_stop", e => announced.push({ kind: "safeguard", e }));

    await monitor.pollIncrement();
    // Second poll with no new lines appended must also announce nothing
    await monitor.pollIncrement();
    expect(announced).toEqual([]);
  });

  it("validates exit and undo trailing record allowlists strictly", () => {
    expect(isAllowedSafeguardExitRecord({ type: "cost-state", sessionId: sid, totalDuration: 10 }, sid)).toBe(true);
    expect(isAllowedSafeguardExitRecord({ type: "last-prompt", sessionId: sid, lastPrompt: "hi" }, sid)).toBe(true);
    expect(isAllowedSafeguardExitRecord({ type: "user", sessionId: sid, message: { role: "user", content: "hi" } }, sid)).toBe(false);
    expect(isAllowedSafeguardExitRecord({ type: "cost-state", sessionId: "other", totalDuration: 10 }, sid)).toBe(false);

    const noteHash = promptDigest("note");
    const noteUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    expect(isAllowedUndoTrailingLines([
      JSON.stringify({ type: "mode", mode: "normal", sessionId: sid }),
      JSON.stringify({ type: "file-history-snapshot", messageId: noteUuid, snapshot: {} }),
      JSON.stringify({ type: "user", isSidechain: false, uuid: noteUuid, sessionId: sid, message: { role: "user", content: "note" } }),
      JSON.stringify({ type: "api-request", sessionId: sid, id: "r1" }),
      JSON.stringify({ type: "assistant", isSidechain: false, uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1", sessionId: sid, message: { role: "assistant", content: [{ type: "text", text: "ack" }] } }),
      JSON.stringify({ type: "system", subtype: "turn_duration", isSidechain: false, sessionId: sid, durationMs: 5 }),
    ], sid, noteHash)).toBe(true);
    // Wrong snapshot messageId -> rejected
    expect(isAllowedUndoTrailingLines([
      JSON.stringify({ type: "file-history-snapshot", messageId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9", snapshot: {} }),
      JSON.stringify({ type: "user", isSidechain: false, uuid: noteUuid, sessionId: sid, message: { role: "user", content: "note" } }),
    ], sid, noteHash)).toBe(false);
    // Unknown type (e.g. ai-title) -> rejected
    expect(isAllowedUndoTrailingLines([
      JSON.stringify({ type: "ai-title", sessionId: sid, title: "x" }),
    ], sid, noteHash)).toBe(false);
    // >8 api-request lines -> rejected
    expect(isAllowedUndoTrailingLines(
      Array.from({ length: 9 }, (_, i) => JSON.stringify({ type: "api-request", sessionId: sid, id: `r${i}` })),
      sid, noteHash,
    )).toBe(false);
    // >2 file-history-snapshot lines -> rejected
    expect(isAllowedUndoTrailingLines([
      JSON.stringify({ type: "file-history-snapshot", messageId: noteUuid, snapshot: {} }),
      JSON.stringify({ type: "file-history-snapshot", messageId: noteUuid, snapshot: {} }),
      JSON.stringify({ type: "file-history-snapshot", messageId: noteUuid, snapshot: {} }),
      JSON.stringify({ type: "user", isSidechain: false, uuid: noteUuid, sessionId: sid, message: { role: "user", content: "note" } }),
    ], sid, noteHash)).toBe(false);
    expect(isAllowedUndoTrailingLines([
      JSON.stringify({ type: "user", isSidechain: false, uuid: noteUuid, sessionId: sid, message: { role: "user", content: "wrong" } }),
    ], sid, noteHash)).toBe(false);
  });
});

describe("M-5948 web-api route auth & UI copy", () => {
  const webToken = "c".repeat(48), local = "http://127.0.0.1:19280";
  function mockReq(path: string, headers: Record<string, string> = {}) {
    const req = Object.assign(new EventEmitter(), {
      method: "POST", url: path,
      headers: { host: "127.0.0.1:19280", ...headers } as Record<string, string>,
      destroy: vi.fn(), socket: { destroy: vi.fn() },
    });
    let status = 0, body = "";
    const resHeaders = new Map<string, string>();
    const res = Object.assign(new EventEmitter(), {
      destroyed: false, headersSent: false, writableEnded: false,
      setHeader(k: string, v: string) { resHeaders.set(k.toLowerCase(), String(v)); },
      writeHead: (code: number) => { status = code; },
      end: (text = "") => { body = text; },
      write: () => true,
      destroy: vi.fn(),
    });
    return {
      req, res,
      status: () => status,
      header: (k: string) => resHeaders.get(k.toLowerCase()),
      json: () => JSON.parse(body || "{}"),
      feed: (value: unknown) => { req.emit("data", Buffer.from(JSON.stringify(value))); req.emit("end"); },
    };
  }
  const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
  const makeCtx = (store: WebSessionStore, resolveClaudeSafeguardTrim: any) => ({
    webToken, webSessions: store, logger: { info() {}, debug() {}, error() {}, warn() {} }, sseClients: new Set(),
    getUiStatus: () => ({ instances: [] }), listWebPrompts: () => [], needsYouItems: () => [],
    resolveClaudeSafeguardTrim,
  }) as any;

  it.each(["admin", "read", "guest"] as const)("enforces admin-only + CSRF + confirmed on inspect-trim, trim, and undo-trim (%s)", async tier => {
    const store = new WebSessionStore();
    const s = store.create({
      tier, surface: "local", label: "t", tokenEpoch: tokenEpoch(webToken),
      ...(tier === "guest" ? { owner: { adapterId: "dc", userId: "guest-m5948" } } : {}),
    });
    const resolve = vi.fn(async () => ({ ok: true, planId: "p1", removeTurns: 1, laterTurns: 0, flaggedAt: 1700000000000, originalModel: "claude-sonnet-5-6" }));
    const c = makeCtx(store, resolve);
    const hdrs = { cookie: `agend_session=${s.sessionId}`, origin: local, "x-agend-csrf": csrfTokenFor(s.sessionId) };

    // inspect-trim
    const rInspect = mockReq("/ui/needs/claude-safeguard", hdrs);
    handleWebRequest(rInspect.req as never, rInspect.res as never, new URL(rInspect.req.url, local), c);
    rInspect.feed({ id: "model:w:s:notice:u", action: "inspect-trim" });
    await flush();
    expect(rInspect.header("cache-control")).toBe("private, no-store");
    expect(rInspect.status()).toBe(tier === "admin" ? 200 : 403);

    // trim without confirmed: true -> 400 (admin) or 403 (non-admin)
    const rNoConfirm = mockReq("/ui/needs/claude-safeguard", hdrs);
    handleWebRequest(rNoConfirm.req as never, rNoConfirm.res as never, new URL(rNoConfirm.req.url, local), c);
    rNoConfirm.feed({ id: "model:w:s:notice:u", action: "trim", planId: "p1", confirmed: false });
    await flush();
    expect(rNoConfirm.status()).toBe(tier === "admin" ? 400 : 403);

    // valid trim
    const rTrim = mockReq("/ui/needs/claude-safeguard", hdrs);
    handleWebRequest(rTrim.req as never, rTrim.res as never, new URL(rTrim.req.url, local), c);
    rTrim.feed({ id: "model:w:s:notice:u", action: "trim", planId: "p1", confirmed: true });
    await flush();
    expect(rTrim.status()).toBe(tier === "admin" ? 200 : 403);

    // undo-trim with bad prefix
    const rBadPrefix = mockReq("/ui/needs/claude-safeguard", hdrs);
    handleWebRequest(rBadPrefix.req as never, rBadPrefix.res as never, new URL(rBadPrefix.req.url, local), c);
    rBadPrefix.feed({ id: "model:w:s:notice:u", action: "undo-trim", confirmed: true });
    await flush();
    expect(rBadPrefix.status()).toBe(tier === "admin" ? 400 : 403);

    // valid undo-trim
    const rUndo = mockReq("/ui/needs/claude-safeguard", hdrs);
    handleWebRequest(rUndo.req as never, rUndo.res as never, new URL(rUndo.req.url, local), c);
    rUndo.feed({ id: "trim-undo:w:u1", action: "undo-trim", confirmed: true });
    await flush();
    expect(rUndo.status()).toBe(tier === "admin" ? 200 : 403);

    expect(resolve).toHaveBeenCalledTimes(tier === "admin" ? 3 : 0);
  });

  it("panel-needs.js uses the leader-approved EN/zh-TW copy (including no-time & 7-day result) and never says deleted", () => {
    const src = readFileSync(join(import.meta.dirname, "../src/ui/panel-needs.js"), "utf8");
    expect(src).toContain('safeguardTrim: "Remove flagged turn"');
    expect(src).toContain('safeguardTrim: "移除被擋下的那一輪"');
    expect(src).toContain("The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays.");
    expect(src).toContain("Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。");
    expect(src).toContain('safeguardTrimResult: "Removed the flagged turn and restarted on {0}. A backup is kept on the AgEnD computer for 7 days."');
    expect(src).toContain('safeguardTrimResult: "已移除被擋下的那一輪，並以 {0} 重新啟動。備份會在 AgEnD 電腦上保留 7 天。"');
    expect(src).toContain("remove the flagged turn, and restart it so the session continues on {0}.");
    expect(src).toContain("從對話中移除被擋下的那一輪，再重新啟動，改回使用 {0}。");
    expect(src).toContain("This conversation was compacted after the flagged turn, so AgEnD can't go back before it. Nothing was changed.");
    expect(src).toContain("這段對話在被擋下的那一輪之後已經壓縮過，AgEnD 無法退回那之前，因此沒有做任何修改。");
    expect(src).toContain("The flagged turn was removed and a backup kept, but the agent didn't restart. Start it from its screen.");
    expect(src).toContain("被擋下的那一輪已移除，備份也已保留，但 Agent 沒有重新啟動。請到它的畫面手動啟動。");
    expect(src).toContain("The earlier conversation was restored, but the agent didn't restart. Start it from its screen.");
    expect(src).toContain("已還原之前的對話，但 Agent 沒有重新啟動。請到它的畫面手動啟動。");
    // Ensure new safeguardTrim strings never say "deleted" or "刪除"
    const trimLines = src.split("\n").filter(l => l.includes("safeguardTrim"));
    for (const line of trimLines) {
      expect(line.toLowerCase()).not.toContain("deleted");
      expect(line).not.toContain("刪除");
    }
  });

  it("surfaces server-backed claude_safeguard_undo in Needs you only while undo is still accepted and only to admins (Lumen item 1)", async () => {
    const root = makeTempDir("m5948-srvundo-proj-");
    const instDir = makeTempDir("m5948-srvundo-inst-");
    const beforeRaw = readFixture("2.1.358-interactive-before-cut.jsonl");
    const afterNoteRaw = readFixture("2.1.358-interactive-after-note.jsonl");
    const rows = parseFixtureRows("2.1.358-interactive-before-cut.jsonl");
    const flagRow = rows.find(r => r.type === "system" && r.subtype === "model_refusal_fallback");
    const sessionId = flagRow.sessionId;
    const transcriptPath = join(root, `${sessionId}.jsonl`);
    writeFileSync(transcriptPath, beforeRaw);

    const plan = await inspectSafeguardTrim(root, transcriptPath, {
      sessionId,
      switchId: `${sessionId}:notice:${flagRow.uuid}`,
    });
    const noteRow = parseFixtureRows("2.1.358-interactive-after-note.jsonl").find(
      r => r.type === "user" && typeof r.message?.content === "string" && r.message.content.startsWith("[system:safeguard-trim]"),
    );
    const { undoId } = await cutSafeguardTrim(instDir, plan, {
      profile: "prof-alpha",
      noteHash: promptDigest(noteRow.message.content),
      checkAlive: () => {},
    });

    const cache = new Map<string, SafeguardUndoCheckCache>();
    // Available right after cut
    const avail1 = checkSafeguardUndoAvailable(instDir, root, transcriptPath, sessionId, "prof-alpha", cache, "w");
    expect(avail1?.undoId).toBe(undoId);
    // Still available after the recorded interactive note turn + exit
    writeFileSync(transcriptPath, afterNoteRaw);
    const avail2 = checkSafeguardUndoAvailable(instDir, root, transcriptPath, sessionId, "prof-alpha", cache, "w");
    expect(avail2?.undoId).toBe(undoId);

    // Derive Needs-you item and verify personalNotice (Dismiss hides locally only)
    const derived = deriveNeedsYou({
      instances: [{ name: "w", safeguardTrimUndo: { undoId, originalModel: "claude-sonnet-5-6", since: avail2!.createdAt } }],
      prompts: [],
      deliveries: [],
      ownerOf: () => "discord",
    } as never);
    const undoItem = derived.find(i => i.id === `trim-undo:w:${undoId}`);
    expect(undoItem).toMatchObject({ reason: "claude_safeguard_undo", quiet: true, instance: "w" });
    expect(personalNotice(undoItem)).toBe(true);

    // Verify /ui/poll shows claude_safeguard_undo to admin only and hides it from read/guest sessions
    const pollStore = new WebSessionStore();
    for (const tier of ["admin", "read", "guest"] as const) {
      const s = pollStore.create({
        tier, surface: "local", label: "poll", tokenEpoch: tokenEpoch(webToken),
        ...(tier === "guest" ? { owner: { adapterId: "dc", userId: "guest-m5948" } } : {}),
      });
      const rPoll = mockReq("/ui/poll", { cookie: `agend_session=${s.sessionId}` });
      rPoll.req.method = "GET";
      const cPoll = {
        ...makeCtx(pollStore, vi.fn()),
        needsYouItems: () => [undoItem],
      };
      handleWebRequest(rPoll.req as never, rPoll.res as never, new URL("/ui/poll", local), cPoll);
      await flush();
      expect(rPoll.status()).toBe(200);
      const ids = (rPoll.json().needs || []).map((x: any) => x.id);
      if (tier === "admin") expect(ids).toContain(undoItem!.id);
      else expect(ids).not.toContain(undoItem!.id);
    }

    // Disappears automatically once a new user message arrives
    appendFileSync(transcriptPath, JSON.stringify({
      type: "user", isSidechain: false, uuid: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      sessionId, message: { role: "user", content: "Later message" },
    }) + "\n");
    expect(checkSafeguardUndoAvailable(instDir, root, transcriptPath, sessionId, "prof-alpha", cache, "w")).toBeNull();
  });

  it("buildSafeguardTrimNote omits the timestamp cleanly when flaggedAt is missing or invalid", () => {
    const valid = buildSafeguardTrimNote(Date.UTC(2026, 11, 30, 14, 12, 0), 1, "claude-opus-4-7");
    expect(valid).toContain("before a safeguard-flagged turn from 2026-12-30T14:12:00.000Z (1 turn removed) so the session resumes on claude-opus-4-7.");
    for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, 1e20]) {
      const note = buildSafeguardTrimNote(bad as any, 2, "claude-opus-4-7");
      expect(note).toContain("before a safeguard-flagged turn (2 turns removed) so the session resumes on claude-opus-4-7.");
      expect(note).not.toContain("from ");
      expect(note).not.toContain("Invalid");
    }
  });
});
