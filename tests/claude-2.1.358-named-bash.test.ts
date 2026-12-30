import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudePaneDetectors, claudeBashPermissionActive } from "../src/backend/claude-code.js";

// Offline 2.1.358, manual mode, --name rig, 120 columns. No answer was sent.
const pane = readFileSync(new URL("./fixtures/claude-2.1.358-named-bash.pane.txt", import.meta.url), "utf8");
const rule = pane.trimEnd().split("\n").at(-1)!;
const plain = pane.slice(0, pane.lastIndexOf(rule));
const matches = (text: string) => new ClaudePaneDetectors().getRuntimeDialogs()
  .filter(d => d.isActive ? d.isActive(text) : d.pattern.test(text));

describe("Claude 2.1.358 named Bash permission", () => {
  it("holds delivery without sending keys and preserves the approval request", () => {
    const dialogs = matches(pane);
    expect(dialogs).toHaveLength(1);
    const dialog = dialogs[0]!;
    expect(dialog).toMatchObject({ interactionKind: "permission", holdOnly: true, blocksDelivery: true, keys: [] });
    const card = dialog.remoteCard?.(pane);
    expect(card).toMatchObject({ approval: true, question: expect.stringContaining("touch /work/approval-marker") });
    expect(card?.identity).toBe(dialog.remoteCard?.(plain)?.identity);
    expect(dialog.requestIdentity?.(pane)).toBe(card?.identity);
    const changedEcho = pane.replace("$ touch /work/approval-marker", "$ touch /work/other");
    expect(changedEcho).not.toBe(pane);
    expect(dialog.requestIdentity?.(changedEcho)).toBe(card?.identity);

    const changedCommand = pane.replace(/^ touch \/work\/approval-marker$/m, " touch /work/other");
    const updated = dialog.remoteCard?.(changedCommand);
    expect(updated).toMatchObject({ approval: true, question: expect.stringContaining("touch /work/other") });
    expect(dialog.requestIdentity?.(changedCommand)).toBe(updated?.identity);
    expect(updated?.identity).not.toBe(card?.identity);
    expect(claudeBashPermissionActive(pane.replace(" rig ─", " 測a ─"))).toBe(true);
  });

  it("rejects trailing output, a returned composer, and stale or malformed frames", () => {
    for (const stale of [
      pane + "finished\n",
      pane + "❯ draft\n" + "─".repeat(120),
      pane + rule,
      plain + "\n" + rule,
      plain + "─".repeat(120),
      plain + rule.slice(1),
      plain + "finished\n" + rule,
      pane.replace("Bash command", "Tool use"),
      pane.replace("4. No", "4. Other"),
      pane.replace("tab to amend", "tab to edit"),
      pane.replace("─".repeat(120), "─".repeat(80)),
      "Bash command\n" + pane.replace(" Bash command", " Tool use"),
    ]) expect(claudeBashPermissionActive(stale)).toBe(false);
  });
});
