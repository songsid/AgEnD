/**
 * M-5345: `agend update` and Go back speak the Fleet's language in the terminal; the update's own record and the lines a
 * program reads back stay in English. No updater is started here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBackLine, setLocale, t, tForLocale } from "../src/locale.js";
import { reportUpdateRestart } from "../src/update-check.js";
import { updateFixHint } from "../src/update-launch.js";
import { refreshServiceDefinition } from "../src/update-hands.js";
import { goBackWords, phase2Words, type GoBackRunResult, type Phase2Result } from "../src/update-phase2.js";

afterEach(() => setLocale("en"));
const cli = readFileSync(join(process.cwd(), "src", "cli.ts"), "utf8");

const attempt = { id: "x" } as never;
const update = (outcome: "abandoned" | "rolled-back" | "manual" | "retry"): Phase2Result => ({ ran: true, result: { ok: false, outcome, reason: "the trial failed", attempt } as never });
const back = (outcome: "refused" | "abandoned" | "rolled-back" | "manual" | "retry"): GoBackRunResult => ({ ran: true, from: "2.5.0", result: { ok: false, outcome, reason: "the trial failed", attempt } as never });

describe("M-5345: how an update or a Go back ended", () => {
  it.each([
    ["abandoned", "沒有更新到 v2.5.1，版本維持不變。原因：the trial failed", "Not updated to v2.5.1: the trial failed — nothing was changed."],
    ["rolled-back", "沒有更新到 v2.5.1，已恢復執行上一版。原因：the trial failed", "Not updated to v2.5.1: the trial failed — the previous version runs again."],
    ["manual", "沒有更新到 v2.5.1，需要你處理。請執行 `agend update --resolve`。原因：the trial failed", "Not updated to v2.5.1: the trial failed — it needs a person: run `agend update --resolve`."],
    ["retry", "更新到 v2.5.1 還沒完成，Fleet 下次啟動時會繼續。原因：the trial failed", "Not updated to v2.5.1: the trial failed — it resumes on the next fleet start."],
  ] as const)("an update that ended %s: each language on the screen, English in its record", (outcome, zh, en) => {
    expect(phase2Words(update(outcome), "2.5.1")).toMatchObject({ lines: [`  ✗ ${en}`], record: `✗ ${en}`, exitCode: 1 });
    setLocale("zh-TW");
    expect(phase2Words(update(outcome), "2.5.1")).toMatchObject({ lines: [`  ✗ ${zh}`], record: `✗ ${en}`, exitCode: 1 });
  });

  it("an update that never began, and one that worked", () => {
    setLocale("zh-TW");
    expect(phase2Words({ ran: false, reason: "x" }, "2.5.1")).toMatchObject({ lines: ["  ✗ 沒有更新，版本維持不變。原因：x"], record: "✗ Not updated: x. Nothing was changed." });
    expect(phase2Words({ ran: true, result: { ok: true, attempt } as never }, "2.5.1")).toMatchObject({ lines: ["  ✓ 已更新到 v2.5.1。"], record: null, exitCode: 0 });
  });

  it.each([
    ["refused", "沒有退回 v2.5.0，版本維持不變。原因：the trial failed", "Not gone back to v2.5.0: the trial failed — nothing was changed."],
    ["abandoned", "沒有退回 v2.5.0，版本維持不變。原因：the trial failed", "Not gone back to v2.5.0: the trial failed — nothing was changed."],
    ["rolled-back", "沒有退回 v2.5.0，已恢復執行目前的版本。原因：the trial failed", "Not gone back to v2.5.0: the trial failed — the current version runs again."],
    ["manual", "沒有退回 v2.5.0，需要你處理。請執行 `agend update --resolve`。原因：the trial failed", "Not gone back to v2.5.0: the trial failed — it needs a person: run `agend update --resolve`."],
    ["retry", "退回 v2.5.0 還沒完成，Fleet 下次啟動時會繼續。原因：the trial failed", "Not gone back to v2.5.0: the trial failed — it resumes on the next fleet start."],
  ] as const)("a Go back that ended %s", (outcome, zh, en) => {
    expect(goBackWords(back(outcome))).toEqual({ lines: [`  ✗ ${en}`], exitCode: 1 });
    setLocale("zh-TW");
    expect(goBackWords(back(outcome))).toEqual({ lines: [`  ✗ ${zh}`], exitCode: 1 });
  });

  it("a Go back that never began says the reason in the person's language where it has one; one that worked", () => {
    setLocale("zh-TW");
    expect(goBackWords({ ran: false, reason: "in use by vim", said: "vim 正在使用。" }).lines).toEqual(["  ✗ 沒有退回，版本維持不變。原因：vim 正在使用。"]);
    expect(goBackWords({ ran: false, reason: "the install can't be proven: x" }).lines).toEqual(["  ✗ 沒有退回，版本維持不變。原因：the install can't be proven: x"]);
    expect(goBackWords({ ran: true, from: "2.5.0", result: { ok: true, attempt } as never })).toEqual({ lines: ["  ✓ 已退回 v2.5.0。"], exitCode: 0 });
  });
});

describe("M-5345: the lines in between", () => {
  it.each([
    ["update.terminal.restarting", [], "Restarting fleet...", "正在重新啟動 Fleet…"],
    ["update.terminal.backBegun", ["2.5.1", "2.5.0", "g1", "u1"], "Going back from AgEnD v2.5.1 to v2.5.0 (go-back g1 of u1)", "正在將 AgEnD 從 v2.5.1 退回 v2.5.0（退回 g1，原更新 u1）"],
  ] as const)("%s", (key, args, en, zh) => {
    expect([tForLocale("en", key, ...args), tForLocale("zh-TW", key, ...args)]).toEqual([en, zh]);
  });

  it("how the restart after an update went", () => {
    const said = (status: number | null) => { const lines: string[] = []; const outcome = reportUpdateRestart(status, { log: m => lines.push(m), error: m => lines.push(m) }); return [outcome, ...lines]; };
    expect(said(0)).toEqual(["restarted", "  ✓ Service restarted"]);
    expect(said(75)).toEqual(["pending", "  … The service restart is still running; the new fleet reports when it is up (check: agend status)."]);
    expect(said(1)).toEqual(["failed", "\n  ✗ Auto-restart FAILED. Fleet may be stopped.", "  Run: agend start", "  Service status: agend status\n"]);
    setLocale("zh-TW");
    expect(said(0)).toEqual(["restarted", "  ✓ 已重新啟動服務"]);
    expect(said(75)).toEqual(["pending", "  … 服務還在重新啟動，新的 Fleet 啟動後會通知你（查看狀態：agend status）。"]);
    expect(said(1)).toEqual(["failed", "\n  ✗ 自動重新啟動失敗，Fleet 可能已停止。", "  請執行：agend start", "  查看服務狀態：agend status\n"]);
  });

  it("a hand-started fleet's update has no service to refresh, and says so in the person's language", () => {
    const refresh = () => refreshServiceDefinition({ bin: "/p/bin/agend", version: "2.5.1", service: null }, {} as never);
    expect(refresh()).toEqual({ kind: "unchanged", note: "no service definition to refresh (a hand-started fleet)" });
    setLocale("zh-TW");
    expect(phase2Words({ ran: true, result: { ok: true, attempt } as never, refresh: refresh() }, "2.5.1").lines).toEqual(["  ✓ 已更新到 v2.5.1。", "  這個 Fleet 是手動啟動的，沒有服務設定需要更新。"]);
  });
});

describe("M-5345: the command", () => {
  // Not started here: AgEnD refuses `agend update` from a test runner, and that guard stays on for a test of words.
  it("a Go back with an id that is none is refused in the Fleet's language", () => {
    expect(cli).toMatch(/\.test\(committedId\)\) \{ refuseGoBack\(t\("update\.terminal\.why\.id"\)\); return; \}/);
    expect(cli).toMatch(/function refuseGoBack\(why: string\): void \{\s*console\.error\(`  ✗ \$\{t\("update\.terminal\.notBack", why\)\}`\);\s*process\.exitCode = 1;/);
    const words = () => t("update.terminal.notBack", t("update.terminal.why.id"));
    expect(words()).toBe("Not gone back: that isn't an update's id. Nothing was changed.");
    setLocale("zh-TW");
    expect(words()).toBe("沒有退回，版本維持不變。原因：這不是更新的 ID");
  });

  it("the record of a failed update is the English one, never the terminal's lines", () => {
    expect(cli).toContain('updateRecordOutcome(words.exitCode ? "failed" : "complete", words.record !== null ? { error: words.record }');
    expect(cli).toMatch(/failUpdate\(`  \$\{t\("update\.terminal\.nvmFailed", link\)\}`, tForLocale\("en", "update\.terminal\.nvmFailed", link\)\);/);
  });

  it("a line a program reads back is translated only in a person's own terminal", () => {
    const en = "Updating AgEnD v2.5.0 → v2.5.1 (its own installer)...", zh = "正在用新版的安裝程式，將 AgEnD 從 v2.5.0 更新到 v2.5.1…";
    setLocale("zh-TW");
    expect(readBackLine(en, zh, true)).toBe(zh);
    expect(readBackLine(en, zh, false), "a log gets the English, to the byte").toBe(en);
    // What the log's reader makes of a line it reads: the version for the fix it suggests.
    const direct = readBackLine("Updating AgEnD v2.5.0 → v2.5.1...", "正在將 AgEnD 從 v2.5.0 更新到 v2.5.1…", false);
    expect(updateFixHint(direct, { agendGone: true })).toContain("AGEND_VERSION=2.5.1 ");
    setLocale("en");
    expect(readBackLine(en, zh, true)).toBe(en);
    expect(cli.match(/console\.log\(readBackLine\(`/g)).toHaveLength(4);
  });
});
