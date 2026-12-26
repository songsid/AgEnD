import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CLASSIC_GUARD_CLAUDE_VERSIONS } from "../src/classic-cli-guard.js";
import { AUDITED_CLI_VERSIONS, compareVersions } from "../src/cli-audited.js";
// observations.json: 2.1.294 (control), 2.1.295 and 2.1.327. Every later version has its own <version>.json (to-observations.mjs).
const folder = new URL("./fixtures/classic-cli-guard-m3339/", import.meta.url);
const rows: any[] = readdirSync(folder).flatMap(f => JSON.parse(readFileSync(new URL(f, folder), "utf8")));
it("retains per-version real CLI allow, deny, load and fail-closed observations", () => {
  expect(rows).toHaveLength(20 * CLASSIC_GUARD_CLAUDE_VERSIONS.length + 1);
  for (const version of CLASSIC_GUARD_CLAUDE_VERSIONS) {
    const cases = rows.filter(r => r.version === version); expect(cases).toHaveLength(20);
    expect(cases.find(r => r.case === "backend-reply").reportedVersion).toBe(version);
    const get = (name: string) => { const r = cases.find(r => r.case === name); expect(r, name).toBeTruthy(); expect(r.exit).toBe(0); return r; };
    for (const name of ["reply", "selected", "backend-reply", "owner-selected"]) { const r = get(name); expect(r.state).toBe("ready"); expect(r.calls).toHaveLength(1); }
    for (const name of ["public-search", "public-fetch"]) {
      const r = get(name); expect(r.results.every((p: any) => !p.error)).toBe(true);
      expect(JSON.stringify(r.results)).toContain(name === "public-fetch" ? "PUBLIC_FETCH_OK" : "PUBLIC_SEARCH_OK");
    }
    for (const name of ["bash", "read", "write", "agent", "other-selected-tool", "agend-admin"]) {
      const r = get(name); expect(r.calls).toHaveLength(0); expect(r.results.some((p: any) => p.error)).toBe(true);
    }
    // The model isn't offered the CLI's own shell, file and subagent tools in any case.
    for (const r of cases) for (const tool of ["Bash", "Read", "Write", "Edit", "Agent"]) expect(r.firstCatalog, `${version} ${r.case}`).not.toContain(tool);
    for (const name of ["missing-hook", "crashing-hook", "timed-out-hook"]) {
      const r = get(name); expect(r.state).toBe("failed"); expect(r.calls).toHaveLength(0);
      expect(r.results.some((p: any) => p.text.includes('blocking because onFailure is "block"'))).toBe(true);
    }
    expect(get("owner-missing").state).toBe("not-covered");
    expect(get("owner-missing").results.every((p: any) => !p.error)).toBe(true);
    expect(get("public-off").results.some((p: any) => p.error)).toBe(true);
    expect(get("missing-start").modelRequests).toBe(0);
    expect(get("stale-policy").state).toBe("restart-required"); expect(get("stale-policy").calls).toHaveLength(0);
    expect(get("inheritance").starts.map((s: any) => s.server).sort()).toEqual(["agend", "selected"]);
  }
  const control = rows.find(r => r.version === "2.1.294");
  expect(control).toMatchObject({ controlOnly: true, case: "missing-hook", state: "failed" }); expect(control.calls).toHaveLength(1);
});

// M-5528: 2.1.328 to 2.1.353 were audited without the guard check, and restricted rooms silently lost these limits as people updated.
// M-5532: the whole version is compared, so 2.2.0 needs a check too.
const needsGuardCheck = (versions: readonly string[]) => versions.filter(v => compareVersions(v, "2.1.354") >= 0);
it("covers every Claude Code release audited from 2.1.354 on", () => {
  expect(needsGuardCheck(["2.1.99", "2.1.353", "2.1.354", "2.1.1000", "2.2.0", "3.0.0"])).toEqual(["2.1.354", "2.1.1000", "2.2.0", "3.0.0"]);
  const audited = needsGuardCheck(AUDITED_CLI_VERSIONS["claude-code"]);
  expect(audited.length).toBeGreaterThan(0);
  const missing = audited.filter(v => !(CLASSIC_GUARD_CLAUDE_VERSIONS as readonly string[]).includes(v) || !rows.some(r => r.version === v));
  expect(missing, "run scripts/manual/classic-cli-guard on these versions (docs/dev/cli-registry.md, \"Adding a release to the ledger\")").toEqual([]);
});
