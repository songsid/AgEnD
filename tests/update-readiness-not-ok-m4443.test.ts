/**
 * M-4443: when selection keeps today's updater because the readiness check isn't self, `agend update` names each check
 * that wasn't ok, in the string table's plain words, and each check self needs that has no result.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { preflightNotOkLines, summarize, type PreflightCheck } from "../src/update-readiness.js";
import { tForLocale } from "../src/locale.js";
import { askFleetPreflight } from "../src/update-selection-preflight.js";

const en = (key: string, ...args: string[]) => tForLocale("en", key, ...args);
const okAll = (...ids: PreflightCheck["id"][]): PreflightCheck[] => ids.map(id => ({ id, ok: true }));
const base = okAll("P1", "P2", "P3", "P4", "P8", "P9");
const swap = (rows: PreflightCheck[], ...repl: PreflightCheck[]) => rows.map(r => repl.find(x => x.id === r.id) ?? r);

describe("M-4443 preflightNotOkLines", () => {
  it("names one failing check in its plain words", () => {
    const p = summarize(swap(base, { id: "P9", ok: false, code: "container" }), 1);
    expect(p.class).toBe("stop");
    expect(preflightNotOkLines(p, en)).toEqual(["P9 failed: AgEnD runs in a container; update the image."]);
  });

  it("names several failing checks, in check order, with the values their sentences name", () => {
    const p = summarize(swap(base,
      { id: "P3", ok: false, code: "unit-reload-pending" },
      { id: "P8", ok: false, code: "update-running", detail: { path: "pid 4242" } }), 1);
    expect(preflightNotOkLines(p, en)).toEqual([
      "P3 failed: the service's unit file changed and isn't reloaded yet; run `systemctl --user daemon-reload` first.",
      "P8 failed: another AgEnD update is running here (pid 4242); wait for it to finish.",
    ]);
  });

  it("names a check self needs that has no result (admin-only with nothing failing)", () => {
    const p = summarize(base.filter(c => c.id !== "P2"), 1);
    expect(p.class).toBe("admin-only");
    expect(preflightNotOkLines(p, en)).toEqual(["P2 wasn't checked: that this fleet alone owns its home and install."]);
  });

  it("says so when a failing check carries no reason, and never prints an internal code alone", () => {
    const p = summarize(swap(base, { id: "P1", ok: false }), 1);
    const lines = preflightNotOkLines(p, en);
    expect(lines).toEqual(["P1 failed: no reason was given."]);
    for (const line of preflightNotOkLines(summarize(swap(base, { id: "P9", ok: false, code: "container" }), 1), en)) {
      expect(line).not.toMatch(/update\.preflight\.code/);
    }
  });

  it("Prism #5194 P3: a code from a newer fleet that this version has no sentence for reads as no reason, never the key", () => {
    const p = summarize(swap(base, { id: "P9", ok: false, code: "new-platform" as never }, { id: "P1", ok: false, code: "checkout" }), 1);
    const lines = preflightNotOkLines(p, en);
    expect(lines).toEqual([
      "P1 failed: this AgEnD runs from a source checkout, not the global install npm updates; update it with git, or run the fleet from the global install.",
      "P9 failed: no reason was given.",
    ]);
    expect(lines.join("\n")).not.toMatch(/update\.preflight\.code/);
    // The known P9 code still prints its sentence.
    expect(preflightNotOkLines(summarize(swap(base, { id: "P9", ok: false, code: "container" }), 1), en)).toEqual(["P9 failed: AgEnD runs in a container; update the image."]);
  });

  it("Prism #5194 P2: rows off the wire that aren't checks are skipped, never read — the formatter can't throw", async () => {
    const bad = [null, 5, "P3", [], { id: 3, ok: false }, { id: "P3\u001b[2J", ok: false }, { id: "P9", ok: false, code: { toString() { throw new Error("x"); } } },
      { id: "P8", ok: false, code: "update-running", detail: "not an object" }];
    // The same shape the fleet's HTTP answer can carry: the reader checks only the class and that checks is an array.
    const fetchImpl = (async () => new Response(JSON.stringify({ preflight: { class: "stop", checks: [null] } }), { status: 200 })) as typeof fetch;
    const answered = await askFleetPreflight(19280, "tok", "2.5.1", fetchImpl);
    expect(answered).not.toBeNull();
    expect(() => preflightNotOkLines(answered!, en)).not.toThrow();
    expect(preflightNotOkLines(answered!, en)).toEqual([
      "P1 wasn't checked: which install is running.", "P2 wasn't checked: that this fleet alone owns its home and install.",
      "P3 wasn't checked: that the service brings AgEnD back after an update.", "P4 wasn't checked: that AgEnD may write its install.",
      "P8 wasn't checked: that no other update or rehearsal is running.", "P9 wasn't checked: that AgEnD updates itself on this platform.",
    ]);
    const lines = preflightNotOkLines({ class: "stop", checks: bad } as never, en);
    expect(lines.slice(0, 2)).toEqual(["P9 failed: no reason was given.", "P8 failed: another AgEnD update is running here (); wait for it to finish."]);
    expect(lines.join("\n")).not.toMatch(/\u001b/);
    expect(() => preflightNotOkLines({ class: "stop", checks: null } as never, en)).not.toThrow();
  });

  it("is empty for a self result", () => {
    expect(preflightNotOkLines(summarize(base, 1), en)).toEqual([]);
  });

  it("keeps check IDs and translates failures, absent results and unknown reasons", () => {
    const rows = swap(base, { id: "P9", ok: false, code: "container" }, { id: "P1", ok: false }).filter(c => c.id !== "P2");
    expect(preflightNotOkLines(summarize(rows, 1), (key, ...args) => tForLocale("zh-TW", key, ...args))).toEqual([
      "P1 檢查失敗。檢查結果未提供原因。", "P9 檢查失敗。AgEnD 在容器裡執行；請更新映像檔。", "P2 未檢查「是否只有這個 Fleet 使用這份 AgEnD 資料夾和安裝資料夾」。",
    ]);
  });

  it("cli uses the fleet language for the fallback and non-self checks", () => {
    const src = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf-8");
    const at = src.indexOf('t("update.terminal.fallback"');
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, at + 900);
    expect(block).toMatch(/readiness && readiness\.source !== "none" && readiness\.preflight\.class !== "self"/);
    expect(block).toContain("preflightNotOkLines(readiness.preflight, t)");
    expect(block).toMatch(/try \{\s*const \{ preflightNotOkLines \} = await import\("\.\/update-readiness\.js"\);[\s\S]*?\} catch \{ \/\* the checks go unnamed; the update goes on \*\/ \}/);
  });
});
