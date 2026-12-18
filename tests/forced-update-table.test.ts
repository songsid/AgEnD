import { expect, it } from "vitest";
import { channelMetadata, forcedUpdateTable, matchingRange } from "../src/forced-update-table.js";

const row = { from: "2.1.9", until: "2.1.11", minAgend: "2.5.0-alpha.2" };
const floor = { from: "2.5.0-alpha.1", until: "2.6.0", minCodex: "0.170.0" };
const table = { schema: 1, claudeSerious: [row], codexMinimum: [floor] };
const read = (forcedUpdates: unknown, version = "2.5.0") =>
  channelMetadata(JSON.stringify({ version, agend: { forcedUpdates } }), "latest");

it("uses half-open SemVer ranges on each independent axis", () => {
  const rules = read(table).rules!;
  expect(rules).toEqual({ version: "2.5.0", table });
  for (const v of [null, "unknown", "2.1.9-rc.1", row.until]) expect(matchingRange(rules.table.claudeSerious, v)).toBeUndefined();
  for (const v of [row.from, "2.1.10"]) expect(matchingRange(rules.table.claudeSerious, v)).toEqual(row);
  expect(matchingRange(rules.table.codexMinimum, floor.from)).toEqual(floor);
  expect(matchingRange(rules.table.codexMinimum, floor.until)).toBeUndefined();
});

it("rejects the whole policy on malformed, oversized or ambiguous data", () => {
  for (const bad of [undefined, null, [], {}, { ...table, schema: 2 }, { ...table, cmd: "extra" },
    { ...table, codexMinimum: [{ ...floor, minCodex: "latest" }] },
    ...[[null], [row, row], [{ ...row, until: row.from }], [{ ...row, from: row.until, until: row.from }],
      [{ ...row, url: "x" }], Array.from({ length: 257 }, (_, i) => ({ ...row, from: `1.0.${i}`, until: `1.0.${i+1}` })),
      ...["1.0.0 ", "v2.0.0", "01.0.0", "--force", "1.2.x", "2.0.0+build", null, 1].map(minAgend => [{ ...row, minAgend }])]
      .map(claudeSerious => ({ ...table, claudeSerious }))]) {
    expect(read(bad)).toEqual({ version: "2.5.0" });
  }
  expect(forcedUpdateTable({ ...table, claudeSerious: [row, { ...row, from: row.until, until: "2.1.12" }] })).toBeDefined();
});

it("keeps version-only replies inert and refuses invalid tag targets", () => {
  for (const v of ['"2.5.0"', "2.5.0\n"]) expect(channelMetadata(v, "latest")).toEqual({ version: "2.5.0" });
  for (const v of ["--force", "2.x", "2.0.0;echo", "latest"]) expect(() => read(table, v)).toThrow();
  expect(read(table, "2.5.0-beta.1")).not.toHaveProperty("rules");
});

it("accepts a stable release selected by a preview tag, never another preview line", () => {
  for (const tag of ["alpha", "beta"] as const) {
    const response = (version: string) => channelMetadata(JSON.stringify({ version, agend: { forcedUpdates: table } }), tag);
    expect(response("2.5.0").rules?.version).toBe("2.5.0");
    expect(response(tag === "alpha" ? "2.5.0-beta.3" : "2.5.0-alpha.2").rules).toBeUndefined();
  }
});
