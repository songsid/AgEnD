/**
 * M-4860 (M-4838 version E): Antigravity (`agy`) uses a deduplicated steering block (~6.9 KB base,
 * well under agy 1.6.1's silent 24,000 B per-file rules cap) while keeping every security, go-ahead,
 * verification, reply-routing, mention, task-board, memory, and decision invariant verbatim, and
 * leaving all other backends byte-identical.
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

function makeParams(backend: string, extra: Partial<FleetInstructionsParams> = {}): FleetInstructionsParams {
  return {
    instanceName: "agy-dev-2",
    workingDirectory: "/work/repo",
    runtimeIdentity: { kind: "fleet-topic", backend, model: "gemini-4-neon-high" },
    ...extra,
  };
}

describe("M-4860: Antigravity deduplicated version E steering text", () => {
  it("cuts Antigravity MCP steering size substantially while staying well below 24,000 B even with Role + 15 decisions", () => {
    const decisions = Array.from({ length: 15 }, (_, i) => ({
      title: `Decision ${i + 1}: keep shared rules concise and verified before acting`,
      content: "Full detail.",
    }));
    const role = "AgEnD developer on Antigravity. One card at a time, PR on release branch, never merges.";

    const agyBase = buildFleetInstructions(makeParams("antigravity"));
    const agyFull = buildFleetInstructions(makeParams("antigravity", { description: role, decisions }));
    // M-4865: Claude Code takes this text too now, so the full prompt is measured on OpenCode.
    const claudeFull = buildFleetInstructions(makeParams("opencode", { description: role, decisions }));

    const agyBaseBytes = Buffer.byteLength(agyBase, "utf8");
    const agyFullBytes = Buffer.byteLength(agyFull, "utf8");
    const claudeFullBytes = Buffer.byteLength(claudeFull, "utf8");

    // #6068 adds only the reviewed receipt rules to the byte budget: header (+67), web chat (+399) and peer verification (+398).
    expect(agyBaseBytes).toBeLessThan(7_500 + 864);
    expect(agyFullBytes).toBeLessThan(10_000);
    expect(claudeFullBytes - agyFullBytes).toBeGreaterThan(3_500);

    // Verbose redundant sections are removed only for Antigravity.
    expect(agyFull).not.toContain("## Tool Usage");
    expect(agyFull).not.toContain("## Mentioning Users & Bots");
    expect(agyFull).not.toContain("## Context Protection");
    expect(claudeFull).toContain("## Tool Usage");
    expect(claudeFull).toContain("## Mentioning Users & Bots");
    expect(claudeFull).toContain("## Context Protection");
  });

  it("leaves OpenCode, Kiro, Grok, Muse, and unset runtimeIdentity on the original prompt", () => {
    for (const backend of ["opencode", "opencode2", "kiro-cli", "grok", "muse"]) {
      const text = buildFleetInstructions(makeParams(backend));
      expect(text, backend).toContain("## Tool Usage");
      expect(text, backend).toContain("## Mentioning Users & Bots");
      expect(text, backend).toContain("## Context Protection");
    }
    const unset = buildFleetInstructions({ instanceName: "w", workingDirectory: "/w" });
    expect(unset).toContain("## Tool Usage");
  });

  it("preserves every verbatim safety, reply-routing, mention, memory, and decision rule on Antigravity", () => {
    const text = buildFleetInstructions(makeParams("antigravity", {
      description: "Worker role.",
      operations: "Running unit tests is routine.",
      requestContextPolicyInstalled: true,
      decisions: [{ title: "Rule A", content: "Details." }],
    }));

    expect(text).toContain(`## What needs a go-ahead\n${GO_AHEAD_SCOPE_RULE}`);
    expect(text).toContain(`## Owner and routine operations\n${OPERATIONS_PREFACE}`);
    expect(text).toContain(`## Hub request provenance\n${HUB_REQUEST_PROVENANCE_RULE}`);
    expect(text).toContain(INBOUND_HEADER_RULE);
    expect(text).toContain(WEB_CHAT_LINE);
    expect(text).toContain(VERIFY_PEER_MESSAGE_RULE);
    expect(text).toContain(MEMORY_SECTION);
    expect(text).toContain("## Active Decisions");
    expect(text).toContain("- Rule A");

    // Reconciles agy's <cli_overrides> with channel reply delivery + keeps the 1-line mention rule.
    expect(text).toContain("terminal text does not reach people");
    expect(text).toContain("Terminal text alone never finishes a turn");
    expect(text).toContain("NOT the `reply` tool");
    expect(text).toContain("Discord `<@USER_ID>`");
    expect(text).toContain("Telegram `@username`");
    expect(text).toContain("`task-board` skill");

    // Ordering invariants (go-ahead before Message Format; Communication Protocol before Memory before Active Decisions).
    expect(text.indexOf("## What needs a go-ahead")).toBeLessThan(text.indexOf("## Message Format"));
    expect(text.indexOf("## Communication Protocol")).toBeLessThan(text.indexOf(MEMORY_SECTION));
    expect(text.indexOf(MEMORY_SECTION)).toBeLessThan(text.indexOf("## Active Decisions"));
  });

  it("substitutes custom statusEmojis in Antigravity's emoji avoid list (#1005)", () => {
    const def = buildFleetInstructions(makeParams("antigravity"));
    expect(def).toContain("avoid these AgEnD system emojis: 👀 ⏳ ✅ ❌");

    const custom = buildFleetInstructions(makeParams("antigravity", {
      statusEmojis: [":32:", "⏳", ":Fox05:", ":c898632f32a:"],
    }));
    expect(custom).toContain("avoid these AgEnD system emojis: :32: ⏳ :Fox05: :c898632f32a:");
    expect(custom).not.toContain("👀 ⏳ ✅ ❌");
  });

  it("handles taskBoard: false, custom workflow, workflow: false, ClassicBot, native worker, and CLI mode cleanly on Antigravity", () => {
    const noBoard = buildFleetInstructions(makeParams("antigravity", { taskBoard: false }));
    expect(noBoard).toContain("## Communication Protocol");
    expect(noBoard).not.toContain("## Progress Tracking");
    expect(noBoard).not.toContain("Task Board");

    const customWf = buildFleetInstructions(makeParams("antigravity", { workflow: "## Custom Workflow\nFollow custom steps." }));
    expect(customWf).toContain("## Custom Workflow\nFollow custom steps.");
    expect(customWf).not.toContain("## Progress Tracking");

    const wfOff = buildFleetInstructions(makeParams("antigravity", { workflow: false }));
    expect(wfOff).not.toContain("## Communication Protocol");
    expect(wfOff).toContain(VERIFY_PEER_MESSAGE_RULE);
    expect(wfOff).toContain("avoid these AgEnD system emojis: 👀 ⏳ ✅ ❌");

    const classic = buildFleetInstructions(makeParams("antigravity", {
      runtimeIdentity: { kind: "classic", backend: "antigravity", model: "gemini-4-neon-high" },
      restrictedClassic: true,
    }));
    expect(classic).toContain(WEB_RECEIPT_RULE);
    expect(classic).toContain("## Delegated channel work");
    expect(classic).not.toContain("Use set_display_name");

    const nativeWorker = buildNativeFleetInstructions(makeParams("antigravity"), false);
    expect(nativeWorker).toContain(WEB_RECEIPT_RULE);
    expect(nativeWorker).toContain(VERIFY_PEER_MESSAGE_RULE);

    const cli = buildFleetInstructions(makeParams("antigravity", { cliInstructions: CLI_FILE }));
    expect(cli).toContain("# AgEnD Agent CLI Reference");
    expect(cli).toContain(VERIFY_PEER_MESSAGE_RULE);
    expect(cli).not.toContain("## Context Protection");
  });
});
