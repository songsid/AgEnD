/**
 * M-4444: the service-refresh warnings after a Phase 2 update, and their "Run … to refresh it" wrapper, come from the
 * string table in en and zh-TW. `agend update` runs in the fleet's language (cli.ts setLocale(detectLocale(fleet.yaml))),
 * writes the notice to the update record, and the chat's completion shows that text as written — so the chat notice is
 * in the fleet's language.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { refreshServiceDefinition, type RefreshEnv } from "../src/update-hands.js";
import { phase2Words } from "../src/update-phase2.js";
import { formatRestartProgressCompletion } from "../src/restart-progress.js";
import { setLocale, tForLocale, type Locale } from "../src/locale.js";

const BIN = "/p/bin/agend";
const service = { kind: "systemd" as const, unit: "agend.service", fragmentPath: "/u/agend.service" };

function host(o: { version?: string; installStatus?: number | null; changes?: boolean; reloadFails?: boolean } = {}): RefreshEnv {
  let unit = "old";
  return {
    uid: () => 1000,
    readFile: () => unit,
    run: (command, args) => {
      if (command === BIN && args[0] === "--version") return { status: 0, stdout: o.version ?? "2.5.1" };
      if (command === BIN && args[0] === "install") {
        if (o.installStatus !== undefined) return { status: o.installStatus, stdout: "" };
        if (o.changes !== false) unit = "new";
        return { status: 0, stdout: "" };
      }
      if (args.includes("show")) return { status: 0, stdout: "yes" };
      if (args.includes("daemon-reload")) return { status: o.reloadFails ? 1 : 0, stdout: "" };
      return { status: 0, stdout: "" };
    },
  };
}
const refresh = (h: RefreshEnv, svc: typeof service | { kind: "launchd"; unit: string; fragmentPath: string } = service) =>
  refreshServiceDefinition({ bin: BIN, version: "2.5.1", service: svc }, h);

const CASES: Array<{ name: string; run: () => ReturnType<typeof refreshServiceDefinition>; en: string; zh: string }> = [
  { name: "launchd", run: () => refresh(host(), { ...service, kind: "launchd" }),
    en: "the launchd job isn't refreshed by this updater", zh: "這個更新程式不會重新整理 launchd 工作" },
  { name: "another version", run: () => refresh(host({ version: "2.5.0" })),
    en: `${BIN} reports 2.5.0, not v2.5.1; the service definition wasn't refreshed`, zh: `${BIN} 回報的版本是 2.5.0，不是 v2.5.1，所以服務設定沒有重新整理` },
  { name: "no version", run: () => refresh(host({ version: "" })),
    en: `${BIN} reports no version (expected v2.5.1), so the service definition wasn't refreshed`, zh: `${BIN} 沒有回報版本（應為 v2.5.1），所以服務設定沒有重新整理` },
  { name: "install exit", run: () => refresh(host({ installStatus: 3 })),
    en: "the service definition couldn't be refreshed (exit 3)", zh: "服務設定無法重新整理（結束代碼 3）" },
  { name: "install didn't finish (no exit status: a signal or a spawn error)", run: () => refresh(host({ installStatus: null })),
    en: "the service definition couldn't be refreshed (the install didn't finish)", zh: "服務設定無法重新整理（安裝沒有完成）" },
  { name: "reload failed, unchanged", run: () => refresh(host({ changes: false, reloadFails: true })),
    en: "systemd needs to reload AgEnD's service, and the reload failed", zh: "systemd 需要重新載入 AgEnD 的服務，但重新載入失敗" },
  { name: "reload failed, changed", run: () => refresh(host({ reloadFails: true })),
    en: "AgEnD's service was updated, but systemd couldn't reload it", zh: "AgEnD 的服務已更新，但 systemd 無法重新載入" },
];

afterEach(() => setLocale("en"));

describe("M-4444 refresh warnings through the string table", () => {
  for (const c of CASES) {
    it(`${c.name}: en and zh-TW`, () => {
      setLocale("en");
      expect(c.run()).toMatchObject({ warning: c.en });
      setLocale("zh-TW");
      expect(c.run()).toMatchObject({ warning: c.zh });
    });
  }

  it("the notice wrapper is in the fleet's language, and the chat completion shows it as written", () => {
    const at = { id: "x" } as never;
    const words = (l: Locale) => {
      setLocale(l);
      return phase2Words({ ran: true, result: { ok: true, attempt: at }, refresh: refresh(host({ reloadFails: true })) }, "2.5.1");
    };
    const en = words("en");
    expect(en.notice).toBe("AgEnD's service was updated, but systemd couldn't reload it. Run `systemctl --user daemon-reload` to refresh it.");
    const zh = words("zh-TW");
    expect(zh.notice).toBe("AgEnD 的服務已更新，但 systemd 無法重新載入。請執行 `systemctl --user daemon-reload` 重新整理。");
    expect(zh.lines).toContain(`  ⚠ ${zh.notice}`);
    const summary = { running: 1, total: 1, version: "2.5.1", pausedNames: [], warningText: zh.notice!, warningCommand: zh.command };
    expect(formatRestartProgressCompletion("update", summary, 0, 1_000)).toContain(`⚠️ ${zh.notice}`);
  });

  it("every update.refresh key is in both tables; the zh text has no full-width semicolon", () => {
    const keys = ["launchd", "wrong_version", "no_version", "install_failed", "install_unfinished", "reload_failed", "reload_failed_changed", "notice"]
      .map(k => `update.refresh.${k}`);
    for (const key of keys) {
      expect(tForLocale("en", key)).not.toBe(key);
      const zh = tForLocale("zh-TW", key);
      expect(zh).not.toBe(tForLocale("en", key));
      expect(zh).not.toMatch(/；/);
    }
  });

  it("the CLI runs in the fleet's language and records the notice it printed", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf-8");
    expect(cli).toMatch(/setLocale\(detectLocale\(configForLocale\)\);/);
    expect(cli).toMatch(/warning: words\.notice/);
    for (const f of ["../src/update-hands.ts", "../src/update-phase2.ts"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf-8");
      expect(src).not.toMatch(/to refresh it\.|couldn't reload it"|the reload failed"|isn't refreshed by this updater"/);
    }
  });
});
