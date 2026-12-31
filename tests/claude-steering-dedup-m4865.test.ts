/**
 * M-4865: Claude Code takes Antigravity's deduplicated steering (M-4860, version E) verbatim, plus one Claude-only
 * section: Context Protection, cut to the sub-agent advice (Claude has sub-agents; the other bullets repeated Claude's
 * own guidance or ## Memory, and the system-emoji list is in ## Message Format). Every safety, go-ahead, verification,
 * memory and decision constant stays verbatim; Antigravity's text is byte-identical; the other backends are unchanged.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GO_AHEAD_SCOPE_RULE,
  HUB_REQUEST_PROVENANCE_RULE,
  INBOUND_HEADER_RULE,
  OPERATIONS_PREFACE,
  VERIFY_PEER_MESSAGE_RULE,
  WEB_CHAT_LINE,
  WEB_RECEIPT_RULE,
  buildFleetInstructions,
  buildNativeFleetInstructions,
  type FleetInstructionsParams,
} from "../src/instructions.js";
import { MEMORY_SECTION } from "../src/memory-guidance.js";

const CLI_FILE = readFileSync(join(process.cwd(), "src/agent-cli-instructions.md"), "utf8");
const CONTEXT = "## Context Protection\n- Read images and run searches across many files in a sub-agent (it keeps your main context small); never through `create_instance` or `delegate_task`.";

function makeParams(backend: string, extra: Partial<FleetInstructionsParams> = {}): FleetInstructionsParams {
  return { instanceName: "claude-dev", workingDirectory: "/work/repo", runtimeIdentity: { kind: "fleet-topic", backend, model: "opus" }, ...extra };
}

describe("M-4865: Claude Code uses the deduplicated steering", () => {
  it("is Antigravity's text plus the one Context Protection section, nothing else", () => {
    for (const extra of [{}, { taskBoard: false }, { description: "Role.", decisions: [{ title: "Rule A", content: "x" }] }] as Partial<FleetInstructionsParams>[]) {
      const claude = buildFleetInstructions(makeParams("claude-code", extra));
      const agy = buildFleetInstructions(makeParams("antigravity", extra));
      const neutral = (s: string) => s.replace(/backend=[a-z-]+, model=\w+/, "backend=…");
      expect(neutral(claude.replace(`\n\n${CONTEXT}`, ""))).toBe(neutral(agy));
      expect(claude.split(CONTEXT)).toHaveLength(2);
    }
  });

  it("is about 38% smaller than the full prompt it replaces", () => {
    const decisions = Array.from({ length: 15 }, (_, i) => ({ title: `Decision ${i + 1}: keep shared rules concise`, content: "Full." }));
    const claude = Buffer.byteLength(buildFleetInstructions(makeParams("claude-code", { description: "Role.", decisions })));
    const full = Buffer.byteLength(buildFleetInstructions(makeParams("opencode", { description: "Role.", decisions })));
    expect(full - claude).toBeGreaterThan(3_500);
    // #6068 adds only the reviewed receipt rules to the byte budget: header (+67), web chat (+399) and peer verification (+398).
    // S-1646 adds one reviewed sentence: the checks run silently (+183).
    expect(Buffer.byteLength(buildFleetInstructions(makeParams("claude-code")))).toBeLessThan(7_500 + 864 + 183);
  });

  it("keeps every verbatim safety, routing, memory and decision rule, in order", () => {
    const text = buildFleetInstructions(makeParams("claude-code", {
      description: "Worker role.", operations: "Running unit tests is routine.", requestContextPolicyInstalled: true,
      decisions: [{ title: "Rule A", content: "Details." }],
    }));
    expect(text).toContain(`## What needs a go-ahead\n${GO_AHEAD_SCOPE_RULE}`);
    expect(text).toContain(`## Owner and routine operations\n${OPERATIONS_PREFACE}`);
    expect(text).toContain(`## Hub request provenance\n${HUB_REQUEST_PROVENANCE_RULE}`);
    for (const rule of [INBOUND_HEADER_RULE, WEB_CHAT_LINE, VERIFY_PEER_MESSAGE_RULE, MEMORY_SECTION]) expect(text).toContain(rule);
    expect(text).toContain("- Rule A");
    expect(text).toContain("Terminal text alone never finishes a turn");
    expect(text).toContain("NOT the `reply` tool");
    for (const gone of ["## Tool Usage", "## Mentioning Users & Bots", "**Big codebases**", "**Long conversations**"]) expect(text).not.toContain(gone);
    expect(text.indexOf("## What needs a go-ahead")).toBeLessThan(text.indexOf("## Message Format"));
    expect(text.indexOf("## Progress Tracking")).toBeLessThan(text.indexOf("## Context Protection"));
    expect(text.indexOf("## Context Protection")).toBeLessThan(text.indexOf(MEMORY_SECTION));
    expect(text.indexOf(MEMORY_SECTION)).toBeLessThan(text.indexOf("## Active Decisions"));
  });

  it("names the instance's own status emojis (#1005), and handles a custom workflow, workflow: false, ClassicBot, native and CLI mode", () => {
    const custom = buildFleetInstructions(makeParams("claude-code", { statusEmojis: [":inbox:", "⏳", "✅", "❌"] }));
    expect(custom).toContain("avoid these AgEnD system emojis: :inbox: ⏳ ✅ ❌.");
    expect(custom).not.toContain("👀");

    const customWf = buildFleetInstructions(makeParams("claude-code", { workflow: "## Custom Workflow\nSteps." }));
    expect(customWf).toContain("## Custom Workflow\nSteps.");
    expect(customWf).not.toContain("## Context Protection");
    const wfOff = buildFleetInstructions(makeParams("claude-code", { workflow: false }));
    expect(wfOff).not.toContain("## Communication Protocol");
    expect(wfOff).toContain(VERIFY_PEER_MESSAGE_RULE);

    const classic = buildFleetInstructions(makeParams("claude-code", { runtimeIdentity: { kind: "classic", backend: "claude-code", model: "opus" }, restrictedClassic: true }));
    expect(classic).toContain(WEB_RECEIPT_RULE);
    expect(classic).toContain("## Delegated channel work");

    expect(buildNativeFleetInstructions(makeParams("claude-code"), false)).toContain(VERIFY_PEER_MESSAGE_RULE);
    const cli = buildFleetInstructions(makeParams("claude-code", { cliInstructions: CLI_FILE }));
    expect(cli).toContain("# AgEnD Agent CLI Reference");
    expect(cli).toContain(VERIFY_PEER_MESSAGE_RULE);
  });
});
