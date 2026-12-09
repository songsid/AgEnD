/**
 * M-4299: AgEnD pins Codex's approvals reviewer to the person (CODEX_HUMAN_REVIEWER), but a managed requirement can
 * still resolve it to automatic review. The rollout's `thread_settings_applied` records the effective reviewer; when an
 * on-request launch's is not `user`, the person is told once per launch. Fixtures: real lines from codex 0.174.0 and
 * 0.175.0 on a loopback mock, with /etc/codex/requirements.toml `allowed_approvals_reviewers = ["auto_review"]` overlaid
 * in a private mount namespace (managed) or absent (plain); paths and ids synthetic.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";
import { codexReviewerOverride, codexTurnRecord, type CodexRecordState, type TranscriptRecordEvent } from "../src/transcript-records.js";
import { t } from "../src/locale.js";

const line = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/codex-reviewer-m4299/${name}.jsonl`, import.meta.url), "utf8"));
const records = (name: string) => {
  const out: TranscriptRecordEvent[] = [];
  const state: CodexRecordState = { openTurnId: "", openTurn: null, turnKnown: false };
  codexTurnRecord(line(name), state, [], out);
  return { out: out.filter(r => r[0] === "codex_reviewer_override"), state };
};

describe("M-4299: the effective Codex approvals reviewer, read from the rollout", () => {
  it.each([
    ["0174-managed-pin-user", "auto_review"], ["0175-managed-pin-user", "auto_review"], ["0175-managed-no-pin", "auto_review"],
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
    [{ approval_policy: "on-request", approvals_reviewer: "user" }, null],
    [{ approval_policy: "never", approvals_reviewer: "auto_review" }, null],
    [{ approval_policy: "on-failure", approvals_reviewer: "auto_review" }, null],
    [{ approval_policy: "on-request" }, null],
    [{ approval_policy: "on-request", approvals_reviewer: 3 }, null],
    [{ approval_policy: "on-request", approvals_reviewer: "Auto Review; rm" }, null],
    [{ approval_policy: "on-request", approvals_reviewer: "guardian_subagent" }, "guardian_subagent"],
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
