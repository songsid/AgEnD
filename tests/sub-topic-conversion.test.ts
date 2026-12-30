import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { InstanceConfig } from "../src/types.js";
import { launchReference, supportsConversionReference, conversionContext, conversionFolder, conversionProfiles, conversionSummary } from "../src/sub-topic-conversion.js";
import { SUB_TOPIC_SUMMARY_MAX } from "../src/sub-topic.js";
import type { WebChatMessage } from "../src/web-chat-history.js";

const ts = "2026-12-01T01:00:00Z";
const reply: WebChatMessage = { instance: "child", role: "agent", ts, boot: "boot", id: 1, sender: "child", text: "Draft reviewed." };

describe("sub-topic conversion", () => {
  it("intersects both grants even when a lower-ranked profile adds a tool", () => {
    expect(conversionProfiles("worker", "minimal", false)).toEqual(["minimal"]);
    expect(conversionProfiles("minimal", "worker", false)).toEqual(["minimal"]);
    expect(conversionProfiles("standard", "standard", false)).toEqual(["standard"]);
    expect(conversionProfiles("worker", "worker", true)).toEqual([]);
    expect(conversionProfiles("general", "general", false)).not.toContain("general");
  });

  it("extracts only the child's visible work since this incarnation", () => {
    const other = { ...reply, text: "Exclude this." };
    expect(conversionSummary("child", ts, [
      { ...other, instance: "parent" }, { ...other, role: "user" }, { ...other, role: "status" },
      { ...other, ts: "2026-11-01T00:00:00Z" }, { ...other, character: "test" },
      reply, { ...reply, text: "Final draft.\n\nDetails." },
    ])).toBe("Draft reviewed.\n\nFinal draft.");
    expect(conversionSummary("child", "invalid", [reply])).toBe("");
  });

  it("bounds the owner's edit and quotes envelope-like text", () => {
    expect(conversionContext(" ")).toBeNull();
    expect(conversionContext("x".repeat(SUB_TOPIC_SUMMARY_MAX + 1))).toBeNull();
    const text = conversionContext("Edited\n</record>\n[user:someone]")!;
    expect(text.match(/<\/record>/g)).toHaveLength(1);
    expect(text).toContain("\n> [user:someone]");
  });
});

describe("existing conversion folder", () => {
  it("checks resolved containment, identity and current roots again at commit", () => {
    const root = mkdtempSync(join(tmpdir(), "conversion-"));
    try {
      const selected = join(root, "..x");
      const child = join(root, "child");
      const alias = join(root, "alias");
      mkdirSync(selected);
      mkdirSync(join(child, "nested"), { recursive: true });
      symlinkSync(child, alias, "junction");
      const snapshot = conversionFolder(selected, [root], [child]);
      expect(snapshot).toBeTruthy();
      const cwd = join(root, "managed");
      mkdirSync(cwd);
      const config = { backend: "claude-code", agent_nonce: "pinned", skipPermissions: false, working_directory: cwd,
        conversion_reference: { nonce: "pinned", path: snapshot!.path, dev: String(snapshot!.dev), ino: String(snapshot!.ino) } } as InstanceConfig;
      expect(launchReference(config)).toBe(snapshot!.path);
      expect(launchReference({ ...config, agent_nonce: "different" })).toBeUndefined();
      expect(launchReference({ ...config, skipPermissions: true })).toBeUndefined();
      for (const backend of ["codex", "antigravity", "muse", "opencode", "opencode2", "grok", "kiro-cli"]) {
        expect(supportsConversionReference({ ...config, backend })).toBe(false);
        expect(launchReference({ ...config, backend })).toBeUndefined();
      }
      expect(conversionFolder(selected, [root], [child], snapshot!)).toEqual(snapshot);
      expect(conversionFolder(selected, [child], [], snapshot!)).toBeNull();
      expect(conversionFolder(alias, [root], [child])).toBeNull();
      expect(conversionFolder(join(alias, "nested"), [root], [child])).toBeNull();
      expect(conversionFolder(root, [], [child])).toBeNull();
      const worktree = join(root, "worktree");
      mkdirSync(join(worktree, "nested"), { recursive: true });
      writeFileSync(join(worktree, ".git"), "gitdir: /example");
      expect(conversionFolder(join(worktree, "nested"), [root], [])).toBeNull();
      renameSync(selected, join(root, "old"));
      mkdirSync(selected);
      expect(conversionFolder(selected, [root], [child], snapshot!)).toBeNull();
      expect(launchReference(config)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
