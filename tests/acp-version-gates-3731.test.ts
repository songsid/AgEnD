/**
 * #3731 design review, must-fix 4: every non-standard field or quirk the ACP profiles depend on has a verified range of releases, backed by
 * redacted real fixtures, and a release outside it takes the safe path (own tools ask, an interjection waits in the queue).
 *
 * The fixture test below fails when a range has no fixture at either end, names a fixture that is missing, or a fixture that does not show
 * the behaviour (each is checked by what it records, not by its name).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGY_PROFILE, GATED_BEHAVIOURS, GROK_PROFILE, behaviourGate, checkVersion, compareVersions, ownToolName, unverifiedBehaviours, type AcpProfile, type GatedBehaviour } from "../src/adapters/acp/profiles.js";

const FIX = join(import.meta.dirname, "fixtures", "acp");
type Row = { t: number; dir: "in" | "out" | "note"; frame?: any; text?: string };
const jsonl = (file: string): Row[] => readFileSync(join(FIX, file), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter((r: any) => !r._about);
const versionOf = (file: string): string | null => /^[a-z]+-(\d+\.\d+\.\d+)-/.exec(file)?.[1] ?? null;

/** What a fixture must show for each behaviour (a problem text, or null). */
const SHOWS: Record<GatedBehaviour, (profile: AcpProfile, file: string) => string | null> = {
  ownTool: (_p, file) => {
    const frame = file.endsWith(".json") ? JSON.parse(readFileSync(join(FIX, file), "utf8")) : jsonl(file).find(r => r.frame?.method === "session/request_permission")?.frame;
    if (frame?.method !== "session/request_permission") return "no session/request_permission in it";
    return ownToolName(frame.params.toolCall) ? null : "its permission request is not recognised as an own tool";
  },
  interject: (profile, file) => {
    const rows = jsonl(file);
    const spec = profile.interject;
    if (spec?.via === "method") {
      const out = rows.find(r => r.dir === "out" && r.frame?.method === spec.method);
      const answer = out && rows.find(r => r.dir === "in" && r.frame?.id === out.frame.id && "result" in r.frame);
      if (!answer || !spec.accepted(answer.frame.result)) return "no accepted answer to the interjection";
      if (rows.some(r => r.dir === "out" && r.frame?.method === "session/cancel")) return "a cancel was sent";
      const end = rows.filter(r => r.dir === "in" && r.frame?.result?.stopReason);
      return end.length === 1 && end[0]!.frame.result.stopReason === "end_turn" ? null : "the turn did not end once, normally";
    }
    const promptsOut = rows.filter(r => r.dir === "out" && r.frame?.method === "session/prompt");
    if (promptsOut.length !== 2) return "not two prompts";
    const [first, second] = promptsOut as [Row, Row];
    const answerOf = (p: Row) => rows.find(r => r.dir === "in" && r.frame?.id === p.frame.id && r.frame?.result);
    const a1 = answerOf(first), a2 = answerOf(second);
    if (!a1 || !a2) return "a prompt was not answered";
    if (a1.t < second.t) return "the first prompt ended before the second was sent";
    if (a1.frame.result.stopReason !== "end_turn" || a2.frame.result.stopReason !== "end_turn" || a2.t <= a1.t) return "not folded (first answered at once, second at the end)";
    return rows.some(r => r.dir === "out" && r.frame?.method === "session/cancel") ? "a cancel was sent" : null;
  },
  asksPermission: (_p, file) => {
    // The older recordings keep each frame as its raw line (`{dir, line}`), the newer ones parsed (`{dir, frame}`).
    const rows = jsonl(file).map(r => r.frame || typeof (r as { line?: unknown }).line !== "string" ? r : { ...r, frame: JSON.parse((r as unknown as { line: string }).line) });
    const ask = rows.find(r => r.dir === "in" && r.frame?.method === "session/request_permission");
    if (!ask) return "no session/request_permission in it";
    const answer = rows.find(r => r.dir === "out" && r.frame?.id === ask.frame.id && r.frame?.result);
    return answer ? null : "the request was not answered";
  },
  cancelAfterLoad: (_p, file) => {
    const rows = jsonl(file);
    const load = rows.find(r => r.dir === "out" && r.frame?.method === "session/load");
    const prompt = rows.find(r => r.dir === "out" && r.frame?.method === "session/prompt");
    const cancel = rows.find(r => r.dir === "out" && r.frame?.method === "session/cancel");
    if (!load || !prompt || !cancel || !(load.t < prompt.t && prompt.t < cancel.t)) return "not session/load, then a prompt, then a cancel";
    const answer = rows.find(r => r.dir === "in" && r.frame?.id === prompt.frame.id && r.frame?.result);
    return answer?.frame.result.stopReason === "cancelled" ? null : "the prompt did not end cancelled";
  },
};

/** Every problem with a profile's verified ranges; empty when each range is backed at both ends by fixtures that show the behaviour. */
export function rangeProblems(profile: AcpProfile): string[] {
  const out: string[] = [];
  for (const b of GATED_BEHAVIOURS) {
    const range = profile.verified[b];
    if (!range) continue;
    const where = `${profile.id}.${b} ${range.from}–${range.through}`;
    if (compareVersions(range.from, range.through) === null || compareVersions(range.from, range.through)! > 0) out.push(`${where}: not a range`);
    if (!range.fixtures.length) { out.push(`${where}: no fixture`); continue; }
    const versions = new Set<string>();
    for (const file of range.fixtures) {
      const v = versionOf(file);
      if (!file.startsWith(`${profile.id}-`) || !v) { out.push(`${where}: ${file} is not named <cli>-<version>-…`); continue; }
      if (!existsSync(join(FIX, file))) { out.push(`${where}: ${file} is missing`); continue; }
      if (behaviourGate(profile, b, v) !== "verified") out.push(`${where}: ${file} is outside the range`);
      const problem = SHOWS[b](profile, file);
      if (problem) out.push(`${where}: ${file}: ${problem}`);
      versions.add(v);
    }
    for (const end of new Set([range.from, range.through])) if (!versions.has(end)) out.push(`${where}: no fixture at ${end}`);
  }
  return out;
}

describe("each gated behaviour's range is backed by redacted real fixtures", () => {
  it("grok and agy: every range has a fixture at both ends, and each fixture shows the behaviour", () => {
    expect(rangeProblems(GROK_PROFILE)).toEqual([]);
    expect(rangeProblems(AGY_PROFILE)).toEqual([]);
  });
  it("a range with no fixture at an end, a missing fixture, or one that does not show it, fails", () => {
    const widened = { ...GROK_PROFILE, verified: { ...GROK_PROFILE.verified, interject: { ...GROK_PROFILE.verified.interject!, through: "1.0.99" } } };
    expect(rangeProblems(widened)).toEqual(["grok.interject 1.0.92–1.0.99: no fixture at 1.0.99"]);
    const missing = { ...AGY_PROFILE, verified: { ...AGY_PROFILE.verified, cancelAfterLoad: { from: "1.5.24", through: "1.5.24", fixtures: ["agy-1.5.24-nothing.jsonl"] } } };
    expect(rangeProblems(missing)).toEqual(["agy.cancelAfterLoad 1.5.24–1.5.24: agy-1.5.24-nothing.jsonl is missing", "agy.cancelAfterLoad 1.5.24–1.5.24: no fixture at 1.5.24"]);
    const wrong = { ...AGY_PROFILE, verified: { ...AGY_PROFILE.verified, interject: { from: "1.5.24", through: "1.5.24", fixtures: ["agy-1.5.24-cancel-after-load.jsonl"] } } };
    expect(rangeProblems(wrong)).toEqual(["agy.interject 1.5.24–1.5.24: agy-1.5.24-cancel-after-load.jsonl: not two prompts"]);
    expect(rangeProblems({ ...AGY_PROFILE, verified: { ...AGY_PROFILE.verified, ownTool: { from: "1.5.9", through: "1.5.9", fixtures: [] } } })).toEqual(["agy.ownTool 1.5.9–1.5.9: no fixture"]);
  });
  it("agy 1.5.27 asks none either, and reports the call another way (call_mcp_tool, kind execute): the own-tool shape is not verified there", () => {
    const rows = jsonl("agy-1.5.27-agend-tool-no-permission.jsonl");
    expect(rows.some(r => r.frame?.method === "session/request_permission")).toBe(false);
    const call = rows.find(r => r.frame?.params?.update?.sessionUpdate === "tool_call")?.frame.params.update;
    expect(call).toMatchObject({ name: "call_mcp_tool", kind: "execute", args: { ServerName: "agend_acp", ToolName: "reply" } });
    expect(ownToolName(call)).toBeNull();                                    // not taken for an own tool: it would ask
    expect(behaviourGate(AGY_PROFILE, "ownTool", "1.5.27")).toBe("unverified");
  });
  it("agy 1.5.28 does the same: no request, the call reported as call_mcp_tool", () => {
    const rows = jsonl("agy-1.5.28-agend-tool-no-permission.jsonl");
    expect(rows.some(r => r.frame?.method === "session/request_permission")).toBe(false);
    const call = rows.find(r => r.frame?.params?.update?.sessionUpdate === "tool_call")?.frame.params.update;
    expect(call).toMatchObject({ name: "call_mcp_tool", kind: "execute", args: { ServerName: "agend_acp", ToolName: "reply" } });
    expect(ownToolName(call)).toBeNull();
    expect(behaviourGate(AGY_PROFILE, "ownTool", "1.5.28")).toBe("unverified");
  });
  it("agy 1.5.29 does the same: no request, the call reported as call_mcp_tool", () => {
    const rows = jsonl("agy-1.5.29-agend-tool-no-permission.jsonl");
    expect(rows.some(r => r.frame?.method === "session/request_permission")).toBe(false);
    const call = rows.find(r => r.frame?.params?.update?.sessionUpdate === "tool_call")?.frame.params.update;
    expect(call).toMatchObject({ name: "call_mcp_tool", kind: "execute", args: { ServerName: "agend_acp", ToolName: "reply" } });
    expect(ownToolName(call)).toBeNull();
    expect(behaviourGate(AGY_PROFILE, "ownTool", "1.5.29")).toBe("unverified");
  });
  it("agy 1.5.24 asks no permission for the instance's own MCP tool at all (recorded), so its own-tool range stays at 1.5.9", () => {
    const rows = jsonl("agy-1.5.24-agend-tool-no-permission.jsonl");
    expect(rows.some(r => r.frame?.method === "session/request_permission")).toBe(false);
    expect(rows.find(r => r.frame?.params?.update?.sessionUpdate === "tool_call")?.frame.params.update).toMatchObject({ name: "mcp_agend_acp_reply", kind: "other" });
    expect(behaviourGate(AGY_PROFILE, "ownTool", "1.5.24")).toBe("unverified");
  });
});

describe("the releases on hand when this was recorded (grok 1.0.92, agy 1.5.29), and the ones after them", () => {
  it("grok 1.0.92 is inside every range it has: nothing takes the safe path", () => {
    expect(unverifiedBehaviours(GROK_PROFILE, "1.0.92")).toEqual([]);
    expect(checkVersion(GROK_PROFILE, { _meta: { agentVersion: "1.0.92" } })).toEqual({ ok: true, version: "1.0.92", verified: true });
  });
  it("agy 1.5.29: interjecting and the cancel after a resume are verified; its own tools are not (it asks for none), so they would ask", () => {
    expect(GATED_BEHAVIOURS.map(b => behaviourGate(AGY_PROFILE, b, "1.5.29"))).toEqual(["unverified", "verified", "verified", "unverified"]);
    expect(checkVersion(AGY_PROFILE, { agentInfo: { version: "1.5.29" } })).toMatchObject({ ok: true, version: "1.5.29", verified: false, warning: expect.stringContaining("ownTool (verified 1.5.9)") });
  });
  it("a release newer than every fixture is unverified for each behaviour it has, and starts on the safe path; none is refused", () => {
    expect(unverifiedBehaviours(GROK_PROFILE, "1.0.93")).toEqual(["ownTool", "interject", "asksPermission"]);
    expect(unverifiedBehaviours(AGY_PROFILE, "1.5.31")).toEqual(["ownTool", "interject", "cancelAfterLoad", "asksPermission"]);
    for (const [profile, init] of [[GROK_PROFILE, { _meta: { agentVersion: "1.0.93" } }], [AGY_PROFILE, { agentInfo: { version: "1.5.31" } }]] as const) {
      expect(checkVersion(profile, init)).toMatchObject({ ok: true, verified: false, warning: expect.stringMatching(/own tools ask, interjections wait in the queue/) });
    }
  });
});
