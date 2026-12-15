/**
 * M-4565 (found by the M-4521 rig at ee283f0e): fleet.yaml was read with js-yaml's implicit timestamp type, so the ISO
 * times AgEnD writes unquoted (a sub-topic's started_at, archived_at) came back as Date objects. The retention sort's
 * localeCompare then threw, and every sub-topic sweep failed once a parent had two archived sub-topics: no retention, no
 * Needs you card, no idle archive, no orphan clean-up. Times now read back as the text that was written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadYamlKeepingIds } from "../src/yaml-id-safe.js";
import { FleetManager } from "../src/fleet-manager.js";

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("M-4565 fleet.yaml times read back as text", () => {
  it("an unquoted ISO time or date is the text written; an explicit !!timestamp is still a Date; long IDs stay text", () => {
    const v = loadYamlKeepingIds([
      "at: 2026-12-15T02:57:59.136Z", "day: 2026-12-15", "quoted: \"2026-12-15T02:57:59.136Z\"", "tagged: !!timestamp 2026-12-15T02:57:59Z",
      "id: 1234567890123456789", "n: 42", "on: true",
    ].join("\n")) as Record<string, unknown>;
    expect([v.at, v.day, v.quoted, v.id, v.n, v.on]).toEqual(["2026-12-15T02:57:59.136Z", "2026-12-15", "2026-12-15T02:57:59.136Z", "1234567890123456789", 42, true]);
    expect(v.tagged).toBeInstanceOf(Date);
  });

  it("any other field: a person's description or display name that is an unquoted date loads as that text (the leader on #5328)", () => {
    const home = mkdtempSync(join(tmpdir(), "agend-m4565-")); dirs.push(home);
    vi.stubEnv("AGEND_HOME", home);
    const configPath = join(home, "fleet.yaml");
    writeFileSync(configPath, ["instances:", "  dev:", `    working_directory: ${join(home, "w")}`,
      "    description: 2026-12-15T02:57:59Z", "    display_name: 2026-12-15"].join("\n") + "\n");
    const fm = new FleetManager(home) as any;
    fm.loadConfig(configPath);
    const dev = fm.fleetConfig.instances.dev;
    expect([dev.description, dev.display_name]).toEqual(["2026-12-15T02:57:59Z", "2026-12-15"]);
  });

  it("a sweep over a real fleet.yaml with two archived sub-topics of one parent runs (it threw on every pass)", async () => {
    const home = mkdtempSync(join(tmpdir(), "agend-m4565-")); dirs.push(home);
    vi.stubEnv("AGEND_HOME", home);
    const child = (title: string, at: string) => [
      `    working_directory: ${join(home, "w")}`, "    parent: dev", "    sub_topic:", `      title: ${title}`, "      started_by: Ann",
      "      started_at: 2026-12-14T00:00:00.000Z", "      state: archived", "      folder: folder", `      archived_at: ${at}`, "      archived_by: idle",
    ].join("\n");
    const configPath = join(home, "fleet.yaml");
    writeFileSync(configPath, ["instances:", "  dev:", `    working_directory: ${join(home, "w")}`,
      // dev-sub1 is titled with a bare date, as the Fleet writes it (unquoted): its record's title used to come back a Date
      // (GrokCore on M-4571: finishClose then threw on it).
      "  dev-sub1:", child("2026-12-15", "2026-12-15T01:00:00.000Z"), "  dev-sub2:", child("B", "2026-12-15T02:00:00.000Z")].join("\n") + "\n");
    const fm = new FleetManager(home) as any;
    fm.loadConfig(configPath);
    vi.spyOn(fm, "saveFleetConfig").mockImplementation(() => {});
    const record = fm.fleetConfig.instances["dev-sub1"].sub_topic;
    expect([typeof record.started_at, typeof record.archived_at, record.title]).toEqual(["string", "string", "2026-12-15"]);
    const warn = vi.spyOn(fm.logger, "warn");
    // A fixed clock (Prism on #5328): both archived within retention, so both stay and are sorted together.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-15T12:00:00.000Z"));
    await expect(fm.subTopics().sweep()).resolves.toBeUndefined();
    expect(warn.mock.calls.filter(([, m]) => m === "Sub-topic sweep failed")).toEqual([]);
    // Neither is due (archived within retention): both stay, archived.
    expect(["dev-sub1", "dev-sub2"].map((n) => fm.fleetConfig.instances[n]?.sub_topic?.state)).toEqual(["archived", "archived"]);
  });
});
