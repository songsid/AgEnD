/**
 * M-4443: when selection keeps today's updater because the readiness check isn't self, `agend update` names each check
 * that wasn't ok, in the string table's plain words, and each check self needs that has no result.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { preflightNotOkLines, summarize, type PreflightCheck } from "../src/update-readiness.js";
import { tForLocale } from "../src/locale.js";

const en = (key: string, ...args: string[]) => tForLocale("en", key, ...args);
const okAll = (...ids: PreflightCheck["id"][]): PreflightCheck[] => ids.map(id => ({ id, ok: true }));
const base = okAll("P1", "P2", "P3", "P4", "P8", "P9");
const swap = (rows: PreflightCheck[], ...repl: PreflightCheck[]) => rows.map(r => repl.find(x => x.id === r.id) ?? r);

describe("M-4443 preflightNotOkLines", () => {
  it("names one failing check in its plain words", () => {
    const p = summarize(swap(base, { id: "P9", ok: false, code: "container" }), 1);
    expect(p.class).toBe("stop");
    expect(preflightNotOkLines(p, en)).toEqual(["P9 isn't ok: AgEnD runs in a container; update the image."]);
  });

  it("names several failing checks, in check order, with the values their sentences name", () => {
    const p = summarize(swap(base,
      { id: "P3", ok: false, code: "unit-reload-pending" },
      { id: "P8", ok: false, code: "update-running", detail: { path: "pid 4242" } }), 1);
    expect(preflightNotOkLines(p, en)).toEqual([
      "P3 isn't ok: the service's unit file changed and isn't reloaded yet; run `systemctl --user daemon-reload` first.",
      "P8 isn't ok: another AgEnD update is running here (pid 4242); wait for it to finish.",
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
    expect(lines).toEqual(["P1 isn't ok: no reason was given."]);
    for (const line of preflightNotOkLines(summarize(swap(base, { id: "P9", ok: false, code: "container" }), 1), en)) {
      expect(line).not.toMatch(/update\.preflight\.code/);
    }
  });

  it("is empty for a self result", () => {
    expect(preflightNotOkLines(summarize(base, 1), en)).toEqual([]);
  });

  it("cli prints the lines under \"Today's updater runs\" only for a readiness result that isn't self, in English", () => {
    const src = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf-8");
    const at = src.indexOf("Today's updater runs:");
    const block = src.slice(at, at + 900);
    expect(block).toMatch(/readiness && readiness\.source !== "none" && readiness\.preflight\.class !== "self"/);
    expect(block).toMatch(/preflightNotOkLines\(readiness\.preflight, \(key, \.\.\.args\) => tForLocale\("en", key, \.\.\.args\)\)/);
  });
});
