/**
 * #1809: any name shown in `agend ls`'s human table resolves to the real instance name.
 *
 * S-350: these cases run against what `agend attach`/`resolveInstance` (cli.ts) actually uses: the labels from
 * assignDisplayLabels, then resolveCandidate (ls-attach-resolve.ts). They used to exercise a separate resolveName
 * pipeline that nothing in the product called.
 *   1. exact real-name match → wins
 *   2. exact label match (assignDisplayLabels) → resolved
 *   3. ambiguous (case-collision between two labels) → refused
 *   4. nothing → none
 *
 * Each mutation below should turn red:
 *  M1: remove real-name-first guard → "display_name equals another instance's real name" test fails
 *  M2: replace label match with `return names[0]` → specific-name tests fail
 */
import { describe, expect, it } from "vitest";
import { assignDisplayLabels } from "../src/topic-commands.js";
import { resolveCandidate, type Candidate } from "../src/ls-attach-resolve.js";

/** Convenience: build an entries array. */
function ents(items: Array<{ name: string; displayName?: string | null }>) { return items; }

/** The candidates resolveInstance builds (cli.ts), and the result in the old test's shape. */
function resolveName(query: string, entries: Array<{ name: string; displayName?: string | null }>) {
  const labels = assignDisplayLabels(entries);
  const candidates: Candidate[] = entries.map((e, i) => ({ idx: i + 1, realName: e.name, displayLabel: labels.get(e.name) ?? e.name, teams: [], status: "running" }));
  const result = resolveCandidate(query, candidates);
  if (result.kind === "exact") return { kind: "name" as const, realName: result.candidate.realName };
  if (result.kind === "ambiguous") return { kind: "ambiguous" as const, realNames: result.candidates.map(c => c.realName) };
  return { kind: "none" as const };
}

describe("agend ls names resolve (#1809): the attach/resolveInstance pipeline", () => {
  it("exact real-name match resolves (case-insensitive)", () => {
    const result = resolveName("CODE-REVIEWER", ents([
      { name: "code-reviewer", displayName: "Reviewer" },
    ]));
    expect(result).toEqual({ kind: "name", realName: "code-reviewer" });
  });

  it("display_name label resolves when it differs from real name", () => {
    const result = resolveName("Reviewer", ents([
      { name: "code-reviewer", displayName: "Reviewer" },
    ]));
    expect(result).toEqual({ kind: "name", realName: "code-reviewer" });
  });

  it("short -tNNNNNN label resolves", () => {
    const result = resolveName("code-reviewer-t111111", ents([
      { name: "code-reviewer-t1111111111111111111", displayName: null },
      { name: "fleet-lead", displayName: null },
    ]));
    expect(result).toEqual({ kind: "name", realName: "code-reviewer-t1111111111111111111" });
  });

  it("emoji display_name resolves", () => {
    const result = resolveName("📚 Wiki 管理員", ents([
      { name: "wiki-keeper", displayName: "📚 Wiki 管理員" },
    ]));
    expect(result).toEqual({ kind: "name", realName: "wiki-keeper" });
  });

  it("label resolves case-insensitively", () => {
    const result = resolveName("STORY HELPER", ents([
      { name: "story-writer", displayName: "Story helper" },
    ]));
    expect(result).toEqual({ kind: "name", realName: "story-writer" });
  });

  it("real name wins over a label of the same text (real-name-first priority)", () => {
    // instance-a's display_name happens to equal instance-b's real name.
    // The real name (instance-b) wins over instance-a's label.
    const result = resolveName("instance-b-t0000000000000000002", ents([
      { name: "instance-a-t0000000000000000001", displayName: "instance-b-t0000000000000000002" },
      { name: "instance-b-t0000000000000000002", displayName: null },
    ]));
    expect(result).toEqual({ kind: "name", realName: "instance-b-t0000000000000000002" });
  });

  it("no match returns none", () => {
    const result = resolveName("no-such-thing", ents([
      { name: "code-reviewer", displayName: "Reviewer" },
    ]));
    expect(result).toEqual({ kind: "none" });
  });

  it("two instances with the same display_name get disambiguated labels that each resolve correctly", () => {
    const entries = ents([
      { name: "instance-a-t0000000000000000001", displayName: "Shared Name" },
      { name: "instance-b-t0000000000000000002", displayName: "Shared Name" },
    ]);
    // Alphabetically first keeps the plain label, second gets a qualified one.
    const resultA = resolveName("Shared Name", entries);
    expect(resultA).toEqual({ kind: "name", realName: "instance-a-t0000000000000000001" });

    const resultB = resolveName("Shared Name (instance-b-t000002)", entries);
    expect(resultB).toEqual({ kind: "name", realName: "instance-b-t0000000000000000002" });
  });

  it("case-collision between two display_names returns ambiguous (#1809 P3-1)", () => {
    // "Prism" and "prism" fold to the same key — assignDisplayLabels cannot disambiguate this.
    const result = resolveName("prism", ents([
      { name: "instance-a-t0000000000000000001", displayName: "Prism" },
      { name: "instance-b-t0000000000000000002", displayName: "prism" },
    ]));
    expect(result.kind).toBe("ambiguous");
    if (result.kind === "ambiguous") {
      expect(result.realNames.sort()).toEqual([
        "instance-a-t0000000000000000001",
        "instance-b-t0000000000000000002",
      ]);
    }
  });
});
