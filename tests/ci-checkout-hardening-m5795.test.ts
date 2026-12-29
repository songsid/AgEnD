/**
 * M-5795: Every `actions/checkout` step across `.github/workflows/*.yml` must:
 * 1. Carry a bounded `timeout-minutes` (positive integer <= 10) so fetch stalls fail fast instead of hanging jobs.
 * 2. Explicitly set `with.fetch-depth` to `1` (shallow) or `0` (full history).
 * 3. For every `fetch-depth: 0` left in a workflow, place a one-line `# ...` reason comment directly above (or on) it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

const WORKFLOWS_DIR = join(import.meta.dirname, "..", ".github", "workflows");

interface Step {
  uses?: string;
  "timeout-minutes"?: unknown;
  with?: Record<string, unknown>;
}
interface Workflow {
  jobs?: Record<string, { steps?: Step[] }>;
}

export function auditWorkflowCheckouts(file: string, raw: string): { checked: number; fullHistory: number; issues: string[] } {
  const doc = yaml.load(raw) as Workflow | null;
  const issues: string[] = [];
  let checked = 0;
  let fullHistory = 0;
  for (const [jobId, job] of Object.entries(doc?.jobs ?? {})) {
    for (const [idx, step] of (job?.steps ?? []).entries()) {
      if (typeof step?.uses !== "string" || !step.uses.startsWith("actions/checkout@")) continue;
      checked++;
      const loc = `${file} :: ${jobId}[${idx}]`;
      const timeout = step["timeout-minutes"];
      if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout <= 0 || timeout > 10) {
        issues.push(`${loc}: missing or out-of-range timeout-minutes (${String(timeout)})`);
      }
      const depth = step.with?.["fetch-depth"];
      if (depth !== 0 && depth !== 1) {
        issues.push(`${loc}: fetch-depth must be explicitly 0 or 1 (got ${String(depth)})`);
      } else if (depth === 0) {
        fullHistory++;
      }
    }
  }
  const lines = raw.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!/^\s*fetch-depth:\s*0(?:\s+#\s*\S.*)?\s*$/.test(line)) return;
    const inlineReason = /#\s*\S/.test(line);
    const prevReason = i > 0 && /^\s*#\s*\S/.test(lines[i - 1]!);
    if (!inlineReason && !prevReason) {
      issues.push(`${file}:${i + 1}: fetch-depth: 0 is missing an adjacent one-line reason comment`);
    }
  });
  return { checked, fullHistory, issues };
}

describe("M-5795: actions/checkout timeout and fetch-depth policy", () => {
  it("every actions/checkout in .github/workflows has timeout-minutes, explicit fetch-depth 0/1, and a reason on every fetch-depth: 0", () => {
    const files = readdirSync(WORKFLOWS_DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
    expect(files.length).toBeGreaterThanOrEqual(15);
    let totalChecked = 0;
    let totalFull = 0;
    const allIssues: string[] = [];
    for (const file of files) {
      const res = auditWorkflowCheckouts(file, readFileSync(join(WORKFLOWS_DIR, file), "utf8"));
      totalChecked += res.checked;
      totalFull += res.fullHistory;
      allIssues.push(...res.issues);
    }
    expect(totalChecked).toBeGreaterThanOrEqual(35);
    expect(totalFull).toBe(14);
    expect(allIssues).toEqual([]);
  });

  it("ci.yml sets GIT_HTTP_LOW_SPEED_LIMIT and GIT_HTTP_LOW_SPEED_TIME so post-TLS stalls abort inside the 2-minute primary checkout (M-5840 / M-5846)", () => {
    const raw = readFileSync(join(WORKFLOWS_DIR, "ci.yml"), "utf8");
    const doc = yaml.load(raw) as { env?: Record<string, unknown> } | null;
    const limit = Number(doc?.env?.GIT_HTTP_LOW_SPEED_LIMIT);
    const time = Number(doc?.env?.GIT_HTTP_LOW_SPEED_TIME);
    expect(Number.isInteger(limit) && limit >= 100 && limit <= 10000).toBe(true);
    expect(Number.isInteger(time) && time >= 30 && time <= 60).toBe(true);
    // 3 fetch attempts plus actions/checkout's worst-case 2 x 20s retry backoff must fit under 5 min retry (300s) and 7 min total.
    expect(3 * time + 40).toBeLessThanOrEqual(5 * 60);
  });

  it("every ci.yml job pairs its primary actions/checkout with a bounded retry step within 7 minutes total (M-5846)", () => {
    const raw = readFileSync(join(WORKFLOWS_DIR, "ci.yml"), "utf8");
    const doc = yaml.load(raw) as {
      jobs?: Record<string, {
        steps?: Array<{
          id?: string;
          if?: string;
          uses?: string;
          "continue-on-error"?: boolean;
          "timeout-minutes"?: number;
          with?: Record<string, unknown>;
        }>;
      }>;
    } | null;
    let pairedJobs = 0;
    for (const [jobId, job] of Object.entries(doc?.jobs ?? {})) {
      const steps = job?.steps ?? [];
      const indices = steps
        .map((s, idx) => (typeof s?.uses === "string" && s.uses.startsWith("actions/checkout@") ? idx : -1))
        .filter((idx) => idx >= 0);
      if (indices.length === 0) continue;
      pairedJobs++;
      expect(indices, `${jobId} must have primary + retry checkout`).toHaveLength(2);
      const [firstIdx, secondIdx] = indices as [number, number];
      expect(secondIdx, `${jobId} retry must immediately follow primary checkout`).toBe(firstIdx + 1);
      const primary = steps[firstIdx]!;
      const retry = steps[secondIdx]!;
      expect(primary.id, `${jobId} primary id`).toBe("checkout");
      expect(primary["continue-on-error"], `${jobId} primary continue-on-error`).toBe(true);
      expect(primary["timeout-minutes"], `${jobId} primary timeout`).toBeGreaterThanOrEqual(1);
      expect(primary["timeout-minutes"], `${jobId} primary timeout`).toBeLessThanOrEqual(3);
      expect(retry.if, `${jobId} retry if`).toBe("steps.checkout.outcome != 'success'");
      expect(retry["continue-on-error"], `${jobId} retry must fail job on error`).toBeUndefined();
      expect(retry.uses, `${jobId} retry uses same pinned SHA`).toBe(primary.uses);
      expect(retry.with, `${jobId} retry inputs match primary`).toEqual(primary.with);
      expect((primary["timeout-minutes"] ?? 0) + (retry["timeout-minutes"] ?? 0), `${jobId} combined timeout <= 7 min`).toBeLessThanOrEqual(7);
    }
    expect(pairedJobs).toBe(14);
  });

  it("control: catches missing timeout-minutes, implicit fetch-depth, and uncommented fetch-depth: 0", () => {
    const bad = [
      "jobs:",
      "  a:",
      "    steps:",
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "  b:",
      "    steps:",
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "        timeout-minutes: 7",
      "        with:",
      "          fetch-depth: 0",
    ].join("\n");
    const res = auditWorkflowCheckouts("bad.yml", bad);
    expect(res.checked).toBe(2);
    expect(res.fullHistory).toBe(1);
    expect(res.issues).toHaveLength(3);
    expect(res.issues[0]).toContain("timeout-minutes");
    expect(res.issues[1]).toContain("fetch-depth");
    expect(res.issues[2]).toContain("missing an adjacent one-line reason comment");
  });
});
