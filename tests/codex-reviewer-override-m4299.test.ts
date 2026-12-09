/**
 * M-4299: AgEnD pins Codex's approvals reviewer to the person (CODEX_HUMAN_REVIEWER), but a managed requirement can
 * still resolve it to automatic review. The rollout's `thread_settings_applied` records the effective reviewer; when an
 * on-request launch's is not `user`, the person is told once per launch. Fixtures: real lines from codex 0.174.0 and
 * 0.175.0 on a loopback mock, with /etc/codex/requirements.toml `allowed_approvals_reviewers = ["auto_review"]` overlaid
 * in a private mount namespace (managed) or absent (plain); paths and ids synthetic.
 */
import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";
import { codexReviewerOverride, codexTurnRecord, type CodexRecordState, type TranscriptRecordEvent } from "../src/transcript-records.js";
import { t } from "../src/locale.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { CodexRolloutSource } from "../src/transcript-sources.js";
import { resetSharedRolloutIndexesForTests } from "../src/rollout-index.js";
import { RuntimeTranscriptSource } from "../src/runtime-transcript-source.js";
import type { RuntimeTranscriptPort } from "../src/runtime-transcript-delta-reader.js";
import { PANE_TRANSCRIPT_EMPTY_ANCHOR, type PaneTranscriptCursor, type RuntimeTranscriptReference } from "../src/runtime-pane-transcript-protocol.js";

const line = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/codex-reviewer-m4299/${name}.jsonl`, import.meta.url), "utf8"));
const records = (name: string) => {
  const out: TranscriptRecordEvent[] = [];
  const state: CodexRecordState = { openTurnId: "", openTurn: null, turnKnown: false };
  codexTurnRecord(line(name), state, [], out);
  return { out: out.filter(r => r[0] === "codex_reviewer_override"), state };
};

describe("M-4299: the effective Codex approvals reviewer, read from the rollout", () => {
  it.each([
    ["0174-managed-pin-user", "auto_review"], ["0175-managed-pin-user", "auto_review"],
    // #5026 review: automatic review asked for proves the routing, not its cause — managed or chosen in Codex, it reads the same.
    ["0175-managed-no-pin", null], ["0175-unmanaged-chose-auto-synthetic", null],
    ["0175-plain-pin-user", null], ["0174-plain-no-pin", null], ["0175-bypass", null],
  ])("%s → %s", (name, expected) => {
    expect(codexReviewerOverride(line(name).payload.thread_settings)).toBe(expected);
    expect(records(name).out).toEqual(expected ? [["codex_reviewer_override", expected]] : []);
  });

  it("the fixtures are what they say: AgEnD's pin was asked for and the managed setting won", () => {
    const s = line("0175-managed-pin-user").payload.thread_settings;
    expect([s.approval_policy, s.requested_approvals_reviewer, s.approvals_reviewer]).toEqual(["on-request", "user", "auto_review"]);
    expect(line("0175-bypass").payload.thread_settings.approval_policy).toBe("never");
  });

  it("still reads the model as before", () => {
    expect(records("0175-managed-pin-user").state.appliedModel).toBe(line("0175-managed-pin-user").payload.thread_settings.model);
  });

  it.each([
    [{ approval_policy: "on-request", requested_approvals_reviewer: "user", approvals_reviewer: "user" }, null],
    [{ approval_policy: "never", requested_approvals_reviewer: "user", approvals_reviewer: "auto_review" }, null],
    [{ approval_policy: "on-failure", requested_approvals_reviewer: "user", approvals_reviewer: "auto_review" }, null],
    [{ approval_policy: "on-request", requested_approvals_reviewer: "user" }, null],
    [{ approval_policy: "on-request", requested_approvals_reviewer: "user", approvals_reviewer: 3 }, null],
    [{ approval_policy: "on-request", requested_approvals_reviewer: "user", approvals_reviewer: "Auto Review; rm" }, null],
    [{ approval_policy: "on-request", approvals_reviewer: "auto_review" }, null],                 // nothing says the person was asked for
    [{ approval_policy: "on-request", requested_approvals_reviewer: "guardian_subagent", approvals_reviewer: "auto_review" }, null],
    [{ approval_policy: "on-request", requested_approvals_reviewer: "user", approvals_reviewer: "guardian_subagent" }, "guardian_subagent"],
    [null, null], [undefined, null], ["x", null],
  ])("%j → %s", (settings, expected) => {
    expect(codexReviewerOverride(settings)).toBe(expected);
  });
});

describe("M-4299: the person is told once per launch", () => {
  const daemon = () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-"));
    writeFileSync(join(dir, "window-id"), "@9");
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const d = new Daemon("codex-reviewer", {
      working_directory: "/tmp", backend: "codex",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
      context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
      hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
      log_level: "silent",
    } as any, dir, false, new CodexBackend(dir) as any, undefined, { child: () => logger } as any) as any;
    const warnings: Array<{ name: string; message: string }> = [];
    d.on("backend_launch_warning", (w: { name: string; message: string }) => warnings.push(w));
    const monitor = new EventEmitter();
    d.transcriptMonitor = monitor;
    d.watchCodexModel(monitor);
    return { d, monitor, warnings };
  };

  it("one notice per launch, in the agent's topic text; a new launch tells again", () => {
    const { d, monitor, warnings } = daemon();
    monitor.emit("codex_reviewer_override", "auto_review");
    monitor.emit("codex_reviewer_override", "auto_review");
    expect(warnings).toEqual([{ name: "codex-reviewer", message: t("codex.reviewer_overridden") }]);
    d.launchAttempt++;
    monitor.emit("codex_reviewer_override", "auto_review");
    expect(warnings).toHaveLength(2);
  });

  it("nothing from a monitor that is no longer the agent's, or from an earlier spawn", () => {
    const { d, monitor, warnings } = daemon();
    d.transcriptMonitor = new EventEmitter();
    monitor.emit("codex_reviewer_override", "auto_review");
    expect(warnings).toEqual([]);
    d.transcriptMonitor = monitor;
    d.spawnGeneration++;
    monitor.emit("codex_reviewer_override", "auto_review");
    expect(warnings).toEqual([]);
  });

  it("has both strings", () => {
    expect(t("codex.reviewer_overridden")).toMatch(/automatic review, not to you/);
  });
});

describe("#5026 review: from the transcript source to the warning, with the settings record already there at attach", () => {
  const raw = (name: string) => readFileSync(new URL(`./fixtures/codex-reviewer-m4299/${name}.jsonl`, import.meta.url), "utf8").trim();
  const turn = (id: string, settings: string) => [JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: id } }), settings,
    JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: id, last_agent_message: "ok" } })];
  const silent: any = new Proxy({}, { get: (_t, k) => (k === "child" ? () => silent : () => {}) });
  function wire(source: unknown) {
    const { d, warnings } = (() => {
      const dir = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-src-"));
      writeFileSync(join(dir, "window-id"), "@9");
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const d = new Daemon("codex-reviewer", {
        working_directory: "/tmp", backend: "codex", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
        context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 }, log_level: "silent",
      } as any, dir, false, new CodexBackend(dir) as any, undefined, { child: () => logger } as any) as any;
      const warnings: string[] = [];
      d.on("backend_launch_warning", (w: { message: string }) => warnings.push(w.message));
      return { d, warnings };
    })();
    const monitor = new TranscriptMonitor(mkdtempSync(join(tmpdir(), "agend-codex-reviewer-mon-")), silent, source as never);
    d.transcriptMonitor = monitor;
    d.watchCodexModel(monitor);
    return { d, monitor, warnings };
  }

  it("Linux: a resumed rollout's old override is not replayed; the launch's first turn writes its own, and it is told once", async () => {
    resetSharedRolloutIndexesForTests(0);
    const work = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-work-")), sessions = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-sess-"));
    const day = join(sessions, "2026", "12", "09"); mkdirSync(day, { recursive: true });
    const rollout = join(day, "rollout-2026-12-09T00-00-00-resumed.jsonl");
    writeFileSync(rollout, [JSON.stringify({ type: "session_meta", payload: { id: "x", cwd: work } }), ...turn("old", raw("0175-managed-pin-user"))].join("\n") + "\n");
    await new Promise(r => setTimeout(r, 10));
    const { monitor, warnings } = wire(new CodexRolloutSource(work, sessions));
    await monitor.initialize(); await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(warnings).toEqual([]);                                             // the earlier launch's record: history
    appendFileSync(rollout, turn("new", raw("0175-managed-pin-user")).join("\n") + "\n");
    await monitor.pollIncrement();
    expect(warnings).toEqual([t("codex.reviewer_overridden")]);
    appendFileSync(rollout, turn("next", raw("0175-managed-pin-user")).join("\n") + "\n");
    await monitor.pollIncrement();
    expect(warnings).toHaveLength(1);                                         // every turn writes it; told once per launch
  });

  it("Linux: a new session's rollout, born after attach, is read from its first line", async () => {
    resetSharedRolloutIndexesForTests(0);
    const work = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-work-")), sessions = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-sess-"));
    const { monitor, warnings } = wire(new CodexRolloutSource(work, sessions, Date.now() - 1000));
    await monitor.initialize(); await monitor.pollIncrement();
    const day = join(sessions, "2026", "12", "10"); mkdirSync(day, { recursive: true });
    writeFileSync(join(day, "rollout-2026-12-10T00-00-00-new.jsonl"), [JSON.stringify({ type: "session_meta", payload: { id: "y", cwd: work } }), ...turn("first", raw("0175-managed-pin-user"))].join("\n") + "\n");
    await monitor.pollIncrement();
    expect(warnings).toEqual([t("codex.reviewer_overridden")]);
  });

  it("Windows native pane: the baseline swallows the resumed history; the launch's next turn is told", async () => {
    let data = "";
    const reference: RuntimeTranscriptReference = { version: 1, machineId: randomUUID(), hostBootId: randomUUID(), paneId: randomUUID(), launchId: randomUUID(), agentId: randomUUID(), provider: "codex",
      cursor: { sessionId: randomUUID(), offset: 0, fileId: null, anchor: PANE_TRANSCRIPT_EMPTY_ANCHOR } } as RuntimeTranscriptReference;
    const batch = (cursor: PaneTranscriptCursor) => ({ state: "ready" as const, cursor: { ...cursor, fileId: "a".repeat(64), offset: Buffer.byteLength(data), anchor: createHash("sha256").update(data.slice(-4096)).digest("hex") },
      data: Buffer.from(data.slice(cursor.offset)).toString("base64"), gap: false, complete: true });
    const port: RuntimeTranscriptPort = { isTranscriptObservationCurrent: () => true, readTranscript: vi.fn(async (cursor: PaneTranscriptCursor) => batch(cursor)) as never };
    data = turn("old", raw("0175-managed-pin-user")).join("\n") + "\n";
    const { monitor, warnings } = wire(new RuntimeTranscriptSource(port, reference, false));
    await monitor.initialize(); await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(warnings).toEqual([]);
    data += turn("new", raw("0175-managed-pin-user")).join("\n") + "\n";
    await monitor.pollIncrement();
    expect(warnings).toEqual([t("codex.reviewer_overridden")]);
  });

  it("the same path stays silent for automatic review asked for, and for the person's own reviewer", async () => {
    resetSharedRolloutIndexesForTests(0);
    const work = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-work-")), sessions = mkdtempSync(join(tmpdir(), "agend-codex-reviewer-sess-"));
    const { monitor, warnings } = wire(new CodexRolloutSource(work, sessions, Date.now() - 1000));
    await monitor.initialize();
    const day = join(sessions, "2026", "12", "10"); mkdirSync(day, { recursive: true });
    writeFileSync(join(day, "rollout-2026-12-10T00-00-01-q.jsonl"), [JSON.stringify({ type: "session_meta", payload: { id: "z", cwd: work } }),
      ...turn("a", raw("0175-managed-no-pin")), ...turn("b", raw("0175-unmanaged-chose-auto-synthetic")), ...turn("c", raw("0175-plain-pin-user"))].join("\n") + "\n");
    await monitor.pollIncrement(); await monitor.pollIncrement();
    expect(warnings).toEqual([]);
  });
});
