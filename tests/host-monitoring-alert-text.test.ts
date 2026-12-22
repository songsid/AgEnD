import { describe, expect, it } from "vitest";
import { hostAlertSummary } from "../src/host-monitoring-alert-text.js";
import type { HostAlertRecord } from "../src/host-monitoring-alert-policy.js";
import type { HostAlertPending } from "../src/host-monitoring-alert-store.js";

type Transition = HostAlertPending["transition"];
type Change = { transition: Transition; record: HostAlertRecord };

const GiB = 1024 ** 3;

function makeRecord(overrides: Partial<HostAlertRecord> = {}): HostAlertRecord {
  return {
    key: "cpu",
    kind: "cpu",
    level: "warning",
    revision: 1,
    openedAt: 1_000,
    updatedAt: 2_000,
    value: 92,
    threshold: 90,
    ...overrides,
  };
}

function makeChange(
  recordOverrides: Partial<HostAlertRecord> = {},
  transition: Transition = "opened",
): Change {
  return { transition, record: makeRecord(recordOverrides) };
}

describe("hostAlertSummary", () => {
  it("uses English header and footer for English locale", () => {
    const lines = hostAlertSummary(
      [makeChange({ level: "urgent", value: 92 })],
      "en",
    ).split("\n");

    expect(lines).toEqual([
      "Host health",
      "Urgent: CPU · 92.0%",
      "Open Fleet → Host health: /ui/fleet/host-health",
    ]);
  });

  it("uses zh-TW header and footer when locale is zh-TW", () => {
    const lines = hostAlertSummary(
      [makeChange({ level: "urgent", value: 92 })],
      "zh-TW",
    ).split("\n");

    expect(lines).toEqual([
      "主機狀態",
      "緊急: CPU · 92.0%",
      "在網頁開啟 Fleet → 主機狀態：/ui/fleet/host-health",
    ]);
  });

  it("falls back to English text for any other locale", () => {
    const expected = [
      "Host health",
      "Warning: CPU · 92.0%",
      "Open Fleet → Host health: /ui/fleet/host-health",
    ].join("\n");

    for (const locale of ["en", "zh-CN", ""]) {
      expect(hostAlertSummary([makeChange()], locale)).toBe(expected);
    }
  });

  it("formats status words for resolved, urgent, and warning in English and zh-TW", () => {
    const cases: Change[] = [
      makeChange({ level: "warning", value: 91 }, "opened"),
      makeChange({ level: "urgent", value: 98.5 }, "escalated"),
      makeChange({ level: "warning", value: 75 }, "resolved"),
      makeChange({ level: "urgent", value: 70 }, "resolved"),
    ];

    const enLines = hostAlertSummary(cases, "en").split("\n");
    expect(enLines.slice(1, -1)).toEqual([
      "Warning: CPU · 91.0%",
      "Urgent: CPU · 98.5%",
      "Recovered: CPU · 75.0%",
      "Recovered: CPU · 70.0%",
    ]);

    const zhLines = hostAlertSummary(cases, "zh-TW").split("\n");
    expect(zhLines.slice(1, -1)).toEqual([
      "注意: CPU · 91.0%",
      "緊急: CPU · 98.5%",
      "已恢復: CPU · 75.0%",
      "已恢復: CPU · 70.0%",
    ]);
  });

  it("formats values for percentage kinds, memory pressure states, and backing-drive GiB", () => {
    const cases: Change[] = [
      makeChange({ key: "cpu", kind: "cpu", value: 87.25 }),
      makeChange({ key: "fs", kind: "filesystem", value: 87.25 }),
      makeChange({ key: "ino", kind: "inodes", value: 87.25 }),
      makeChange({ key: "memory", kind: "memory", value: 0 }, "resolved"),
      makeChange({ key: "memory", kind: "memory", level: "warning", value: 1 }),
      makeChange({ key: "memory", kind: "memory", level: "urgent", value: 2 }),
      makeChange({
        key: "backing",
        kind: "backing-drive",
        level: "urgent",
        value: 5 * GiB,
      }),
    ];

    const enLines = hostAlertSummary(cases, "en").split("\n");
    expect(enLines.slice(1, -1)).toEqual([
      "Warning: CPU · 87.3%",
      "Warning: Filesystem · 87.3%",
      "Warning: Inodes · 87.3%",
      "Recovered: Memory pressure · normal",
      "Warning: Memory pressure · elevated",
      "Urgent: Memory pressure · critical",
      "Urgent: Windows backing drive · 5.0 GiB free",
    ]);

    const zhLines = hostAlertSummary(cases, "zh-TW").split("\n");
    expect(zhLines.slice(1, -1)).toEqual([
      "注意: CPU · 87.3%",
      "注意: 檔案系統 · 87.3%",
      "注意: inode · 87.3%",
      "已恢復: 記憶體壓力 · 正常",
      "注意: 記憶體壓力 · 偏高",
      "緊急: 記憶體壓力 · 嚴重",
      "緊急: 存放 WSL 的 Windows 磁碟 · 5.0 GiB 可用",
    ]);
  });

  it("appends the last 6 characters for disk: keys and nothing for other keys", () => {
    const cases: Change[] = [
      makeChange({
        key: "disk:0123456789abcdef",
        kind: "filesystem",
        value: 88.4,
      }),
      makeChange({
        key: "disk:fedcba9876543210",
        kind: "backing-drive",
        level: "urgent",
        value: 25 * GiB,
      }),
      makeChange({
        key: "volume_1",
        kind: "filesystem",
        value: 88.4,
      }),
    ];

    const enLines = hostAlertSummary(cases, "en").split("\n");
    expect(enLines.slice(1, -1)).toEqual([
      "Warning: Filesystem · abcdef · 88.4%",
      "Urgent: Windows backing drive · 543210 · 25.0 GiB free",
      "Warning: Filesystem · 88.4%",
    ]);

    const zhLines = hostAlertSummary(cases, "zh-TW").split("\n");
    expect(zhLines.slice(1, -1)).toEqual([
      "注意: 檔案系統 · abcdef · 88.4%",
      "緊急: 存放 WSL 的 Windows 磁碟 · 543210 · 25.0 GiB 可用",
      "注意: 檔案系統 · 88.4%",
    ]);
  });

  it("appends the reminder suffix only for reminder transitions", () => {
    const cases: Change[] = [
      makeChange({ value: 91 }, "reminder"),
      makeChange({ value: 91 }, "opened"),
      makeChange({ level: "urgent", value: 99 }, "escalated"),
      makeChange({ value: 70 }, "resolved"),
    ];

    const enLines = hostAlertSummary(cases, "en").split("\n");
    expect(enLines.slice(1, -1)).toEqual([
      "Warning: CPU · 91.0% (reminder)",
      "Warning: CPU · 91.0%",
      "Urgent: CPU · 99.0%",
      "Recovered: CPU · 70.0%",
    ]);

    const zhLines = hostAlertSummary(cases, "zh-TW").split("\n");
    expect(zhLines.slice(1, -1)).toEqual([
      "注意: CPU · 91.0%（再次提醒）",
      "注意: CPU · 91.0%",
      "緊急: CPU · 99.0%",
      "已恢復: CPU · 70.0%",
    ]);
  });

  it("preserves input order for multiple changes and returns only header and footer for an empty list", () => {
    const multi: Change[] = [
      makeChange({ key: "cpu", kind: "cpu", level: "urgent", value: 99 }),
      makeChange(
        { key: "memory", kind: "memory", level: "warning", value: 1 },
        "reminder",
      ),
      makeChange(
        { key: "disk:0123456789abcdef", kind: "filesystem", value: 78 },
        "resolved",
      ),
    ];

    expect(hostAlertSummary(multi, "en")).toBe(
      [
        "Host health",
        "Urgent: CPU · 99.0%",
        "Warning: Memory pressure · elevated (reminder)",
        "Recovered: Filesystem · abcdef · 78.0%",
        "Open Fleet → Host health: /ui/fleet/host-health",
      ].join("\n"),
    );

    expect(hostAlertSummary(multi, "zh-TW")).toBe(
      [
        "主機狀態",
        "緊急: CPU · 99.0%",
        "注意: 記憶體壓力 · 偏高（再次提醒）",
        "已恢復: 檔案系統 · abcdef · 78.0%",
        "在網頁開啟 Fleet → 主機狀態：/ui/fleet/host-health",
      ].join("\n"),
    );

    expect(hostAlertSummary([], "en")).toBe(
      "Host health\nOpen Fleet → Host health: /ui/fleet/host-health",
    );
    expect(hostAlertSummary([], "zh-TW")).toBe(
      "主機狀態\n在網頁開啟 Fleet → 主機狀態：/ui/fleet/host-health",
    );
  });

  it("renders all five kind labels in English and zh-TW", () => {
    const allKinds: Change[] = [
      makeChange({ key: "cpu", kind: "cpu", value: 90 }),
      makeChange({ key: "memory", kind: "memory", value: 1 }),
      makeChange({ key: "fs", kind: "filesystem", value: 86 }),
      makeChange({ key: "backing", kind: "backing-drive", value: 40 * GiB }),
      makeChange({ key: "ino", kind: "inodes", value: 88 }),
    ];

    const enLines = hostAlertSummary(allKinds, "en").split("\n");
    expect(enLines.slice(1, -1)).toEqual([
      "Warning: CPU · 90.0%",
      "Warning: Memory pressure · elevated",
      "Warning: Filesystem · 86.0%",
      "Warning: Windows backing drive · 40.0 GiB free",
      "Warning: Inodes · 88.0%",
    ]);

    const zhLines = hostAlertSummary(allKinds, "zh-TW").split("\n");
    expect(zhLines.slice(1, -1)).toEqual([
      "注意: CPU · 90.0%",
      "注意: 記憶體壓力 · 偏高",
      "注意: 檔案系統 · 86.0%",
      "注意: 存放 WSL 的 Windows 磁碟 · 40.0 GiB 可用",
      "注意: inode · 88.0%",
    ]);
  });
});
