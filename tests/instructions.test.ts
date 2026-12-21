import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { buildFleetInstructions, buildMcpCoreInstructions } from "../src/instructions.js";

describe("buildFleetInstructions", () => {
  const base = { instanceName: "test-inst", workingDirectory: "/home/user/project" };

  it("includes instance name and working directory", () => {
    const result = buildFleetInstructions(base);
    expect(result).toContain("**test-inst**");
    expect(result).toContain("`/home/user/project`");
  });

  it("includes the effective runtime identity when provided", () => {
    const result = buildFleetInstructions({
      ...base,
      runtimeIdentity: {
        kind: "classic",
        backend: "codex",
        model: "gpt-5.6-sol",
      },
    });
    expect(result).toContain("Runtime: kind=classic, backend=codex, model=gpt-5.6-sol.");
  });

  it("includes message format and collaboration rules", () => {
    const result = buildFleetInstructions(base);
    expect(result).toContain("[user:");
    expect(result).toContain("[from:");
    expect(result).toContain("`reply` tool");
    expect(result).toContain("send_to_instance");
  });

  it("tells agents the turn is not done until the conclusion is posted to the channel", () => {
    // The reply-tool guidance was rewritten from prohibitive ("your terminal text
    // is NOT delivered") to procedural ("a turn isn't finished until the channel
    // has your conclusion"). These assertions still named the old phrasing.
    const result = buildFleetInstructions(base);
    expect(result).toContain("A turn isn't finished until the channel has your conclusion");
    expect(result).toContain("not your terminal text");
    expect(result).toContain("having a conclusion you never posted is not");
    expect(result).toContain("close with a short line like `.`");
  });

  it("teaches how to call react and edit_message, not just that they exist", () => {
    // #625: the Tool Usage line listed `react` by name but never said what it
    // takes, so instances remembered the tool existed (permanent instructions)
    // and forgot how to call it (conversation, lost to compaction). Both tools
    // take a named `message_id`, so both are taught here — and the schemas are
    // named-parameter objects (ReactArgs = { message_id, emoji }), never
    // positional, so the wording must not read like `react(emoji, message_id)`.
    const result = buildFleetInstructions(base);
    expect(result).toContain("react: add an emoji reaction — needs `message_id` + `emoji`");
    expect(result).toContain("edit_message: update a sent message — needs `message_id` + `text`");
    expect(result).toContain("`message_id` comes from the inbound message header line `(message_id: … | …)`, which lists the fields that are set.");
    expect(result).not.toContain("react(emoji, message_id)");
  });

  it("does not repeat the reserved-emoji rule that lives in Context Protection", () => {
    // The 👀 ⏳ ✅ ❌ carve-out belongs to the workflow template's Context
    // Protection section; duplicating it next to `react` was explicitly
    // rejected in #625.
    const result = buildFleetInstructions({ ...base, workflow: false });
    expect(result).not.toContain("👀");
  });

  it("routes user replies and instance replies to different tools", () => {
    const result = buildFleetInstructions(base);
    expect(result).toContain("reply with the `reply` tool");
    expect(result).toContain("`send_to_instance` or `report_result`, NOT the `reply` tool");
  });

  it("keeps fleet-topic cross-instance replies off the human channel", () => {
    const params = {
      ...base,
      runtimeIdentity: { kind: "fleet-topic" as const, backend: "codex", model: "gpt-5.6-sol" },
      workflow: false as const,
    };
    const full = buildFleetInstructions(params);
    const core = buildMcpCoreInstructions(params);

    expect(full).toContain("`send_to_instance` or `report_result`, NOT the `reply` tool");
    // M-3528 (rec 4): said once, on the Message Format line (Collaboration rule 2 repeated it).
    expect(full).toContain("`reply required →` in the header means a reply is owed: report_result with that id");
    expect(full).not.toContain("Reply via send_to_instance or report_result, NOT reply");
    expect(core).toContain("Never `reply`");
    expect(full).not.toContain("bound ClassicBot channel");
    expect(core).not.toContain("bound ClassicBot channel");
  });

  it("#2785 (a): both layers name the reply-required marker; the delivery-id rule is said once, in the system prompt", () => {
    for (const kind of ["fleet-topic", "classic"] as const) {
      const params = { ...base, runtimeIdentity: { kind, backend: "codex", model: "gpt-5.6-sol" }, workflow: false as const };
      const full = buildFleetInstructions(params);
      const core = buildMcpCoreInstructions(params);
      expect(full, kind).toContain("`reply required →`");
      expect(core, kind).toContain("`reply required →`");
      expect(full, kind).not.toContain("requires_reply=true");
      expect(core, kind).not.toContain("requires_reply=true");
      const rule = "`[agend-delivery-id:<uuid>]` at the start of a message is system metadata";
      expect(full.split(rule).length - 1, kind).toBe(1);
      expect(core, kind).not.toContain(rule);
      expect(Buffer.byteLength(core, "utf8"), kind).toBeLessThan(2048);
    }
    expect(readFileSync(new URL("../src/agent-cli-instructions.md", import.meta.url), "utf8")).toContain("`reply required → agend-agent report …`");
  });

  it("lets ClassicBot complete delegated human work and explicitly requested channel work", () => {
    const params = {
      ...base,
      runtimeIdentity: { kind: "classic" as const, backend: "codex", model: "gpt-5.6-sol" },
      workflow: false as const,
    };
    const full = buildFleetInstructions(params);
    const core = buildMcpCoreInstructions(params);

    for (const instructions of [full, core]) {
      expect(instructions).toContain("For other channel-facing work");
      expect(instructions).toContain("bound ClassicBot channel");
      expect(instructions).toContain("When the header says `reply required →`, also report the outcome to the sender");
    }
    expect(full).toContain("ask, notify, follow up, or mention someone");
    expect(core).toContain("require an explicit peer request");
    // The exception is keyed only by instance kind, not by request_kind, so
    // send_to_instance and delegate_task can assign the same channel work.
    expect(core).toContain("`delegate_task` → work silently → `report_result`");
    expect(Buffer.byteLength(core, "utf8")).toBeLessThan(2048);
    expect(full).not.toContain("NOT the `reply` tool");
    expect(core).not.toContain("Never `reply`");
  });

  it("gives CLI-mode agents equivalent delivery and final-text rules", () => {
    const cliInstructions = readFileSync(
      new URL("../src/agent-cli-instructions.md", import.meta.url),
      "utf8",
    );
    expect(cliInstructions).toContain("Everything for a human user goes inside the `agend-agent reply` command");
    expect(cliInstructions).toContain("NOT delivered to their chat");
    expect(cliInstructions).toContain("end the turn with final text of exactly `.`");
    expect(cliInstructions).toContain("if the command fails, say so in the final text");
    expect(cliInstructions).toContain("After the command succeeds, likewise end the turn with exactly");
  });

  it("applies the same runtime-scoped exception in CLI mode", () => {
    const cliInstructions = readFileSync(
      new URL("../src/agent-cli-instructions.md", import.meta.url),
      "utf8",
    );
    const classic = buildFleetInstructions({
      ...base,
      runtimeIdentity: { kind: "classic", backend: "grok", model: "grok-code-fast-1" },
      cliInstructions,
      workflow: false as const,
    });
    const fleetTopic = buildFleetInstructions({
      ...base,
      runtimeIdentity: { kind: "fleet-topic", backend: "grok", model: "grok-code-fast-1" },
      cliInstructions,
      workflow: false as const,
    });

    expect(classic).toContain("This is a ClassicBot instance");
    expect(classic).toContain("For other channel-facing work");
    expect(classic).toContain("use `agend-agent reply` only when the request explicitly asks");
    expect(classic).toContain("When the header says `reply required →`, also report the outcome to the sender");
    expect(fleetTopic).toContain("This is a fleet-topic instance");
    expect(fleetTopic).toContain("never use `agend-agent reply`");
    expect(fleetTopic).not.toContain("bound ClassicBot channel");
  });

  it("does not tell backends to scan Kiro steering at startup", () => {
    const result = buildFleetInstructions(base);
    expect(result).not.toContain("Read all steering files");
    expect(result).not.toContain("find .kiro/steering");
  });

  it("includes display name when provided", () => {
    const result = buildFleetInstructions({ ...base, displayName: "Luna" });
    expect(result).toContain('"Luna"');
  });

  it("prompts for display name when not provided", () => {
    const result = buildFleetInstructions(base);
    expect(result).toContain("set_display_name");
  });

  it("omits the display-name nudge only for restricted Classic rooms", () => {
    const classic = { ...base, runtimeIdentity: { kind: "classic" as const, backend: "codex", model: "default" }, workflow: false as const };
    expect(buildFleetInstructions({ ...classic, restrictedClassic: true })).not.toContain("Use set_display_name");
    expect(buildFleetInstructions(classic)).toContain("Use set_display_name");
    expect(buildFleetInstructions({ ...classic, restrictedClassic: true, runtimeIdentity: { ...classic.runtimeIdentity, kind: "fleet-topic" } })).toContain("Choose a display name with set_display_name");
    expect(buildFleetInstructions({ ...classic, restrictedClassic: true, displayName: "Example" })).toContain('Your display name is "Example"');
  });

  it("includes description as role", () => {
    const result = buildFleetInstructions({ ...base, description: "Code reviewer" });
    expect(result).toContain("## Role");
    expect(result).toContain("Code reviewer");
  });

  it("includes custom prompt", () => {
    const result = buildFleetInstructions({ ...base, customPrompt: "Always use TypeScript" });
    expect(result).toContain("Always use TypeScript");
  });

  it("includes inline workflow content", () => {
    const result = buildFleetInstructions({ ...base, workflow: "Custom workflow rules" });
    expect(result).toContain("## Development Workflow");
    expect(result).toContain("Custom workflow rules");
  });

  it("excludes workflow when false", () => {
    const result = buildFleetInstructions({ ...base, workflow: false });
    expect(result).not.toContain("## Development Workflow");
  });

  it("includes decisions", () => {
    const result = buildFleetInstructions({
      ...base,
      decisions: [{ title: "Use ESM", content: "All modules should use ESM imports." }],
    });
    expect(result).toContain("## Active Decisions");
    // M-3528 (rec 3): titles only; the content is read on demand.
    expect(result).toContain("- Use ESM");
    expect(result).not.toContain("All modules should use ESM imports");
  });

  it("caps decisions at 15 with overflow note", () => {
    const decisions = Array.from({ length: 20 }, (_, i) => ({
      title: `Decision ${i}`,
      content: `Content ${i}`,
    }));
    const result = buildFleetInstructions({ ...base, decisions });
    expect(result).toContain("5 more");
    expect(result).toContain("list_decisions");
    // M-3528: how to read and page them is said once, under the heading.
    const header = result.split("## Active Decisions\n")[1]!.split("\n")[0]!;
    expect(header).toContain("next_cursor");
    expect(header).toContain("list_decisions { id, detail: true }");
    expect(result.split("\n").filter(l => /^- Decision \d+$/.test(l))).toHaveLength(15);
  });

  it("omits decisions section when empty", () => {
    const result = buildFleetInstructions({ ...base, decisions: [] });
    expect(result).not.toContain("## Active Decisions");
  });
});

describe("#1634: what the injected texts say is what main does", () => {
  const base = { instanceName: "test-inst", workingDirectory: "/home/user/project" };
  it("the MCP instructions name the AgEnD version (an agent can tell an older tool copy) and stay within Claude Code's ~2 KB", () => {
    const withVersion = buildMcpCoreInstructions({ ...base, agendVersion: "2.2.0-beta.2", runtimeIdentity: { kind: "fleet-topic", backend: "claude-code", model: "x".repeat(40) } });
    expect(withVersion.split("\n")[0]).toBe("You are **test-inst** in an AgEnD fleet (AgEnD 2.2.0-beta.2). Working directory: `/home/user/project`. Runtime: kind=fleet-topic, backend=claude-code, model=" + "x".repeat(40) + ".");
    expect(Buffer.byteLength(withVersion, "utf-8")).toBeLessThan(2048);
    expect(buildMcpCoreInstructions(base).split("\n")[0]).toBe("You are **test-inst** in an AgEnD fleet. Working directory: `/home/user/project`.");
  });
  it("the MCP server reports the package's version, not a hard-coded one", () => {
    const src = readFileSync(new URL("../src/channel/mcp-server.ts", import.meta.url), "utf-8");
    expect(src).not.toMatch(/version: "\d+\.\d+\.\d+"/);
    expect(src).toMatch(/\{ name: "agend", version: AGEND_VERSION \?\? "unknown" \}/);
    expect(src).toMatch(/agendVersion: AGEND_VERSION,/);
  });
  it("reply's buttons and stickers, the web-chat sender, and the real image / file / reply_to markers are taught", () => {
    const r = buildFleetInstructions(base);
    expect(r).toContain("`buttons` (1–10, `{label, value?}`); a click comes back as a message `[button] <label>` (or `[button] <label> (value: <value>)` when the value differs)");
    expect(r).toContain("`stickers` (up to 3 ids from `list_stickers`; not together with buttons)");
    expect(r).toContain("web-chat user (`@web`)");
    expect(r).toContain("`[📷 Image: PATH]` in a message: Read PATH");
    expect(r).toContain('`(reply_to: "…")` after a message');
    expect(r).not.toContain("has image_path");
    expect(r).not.toContain("reply_to_text");
  });
});
