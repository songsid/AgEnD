/** M-5325: what each CLI's real launch command says about the conversation it continues. Commands are built, never run. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntigravityBackend } from "../src/backend/antigravity.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { CodexBackend } from "../src/backend/codex.js";
import { GrokBackend } from "../src/backend/grok.js";
import { MockBackend } from "../src/backend/mock.js";
import { MuseBackend } from "../src/backend/muse.js";
import { OpenCodeBackend } from "../src/backend/opencode.js";
import { OpenCode2Backend } from "../src/backend/opencode2.js";
import type { CliBackend } from "../src/backend/types.js";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true })); });
const ID = "0192aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee", SES = "ses_" + "a".repeat(26);

const cases: Array<{ name: string; make: (dir: string) => CliBackend; saved: string; want: "own" | "folder"; names: RegExp }> = [
  { name: "antigravity", make: d => new AntigravityBackend(d), saved: ID, want: "folder", names: /--continue/ },
  { name: "grok", make: d => new GrokBackend(d), saved: ID, want: "folder", names: new RegExp(`--resume ${ID}`) },
  { name: "muse", make: d => new MuseBackend(d), saved: ID, want: "folder", names: new RegExp(`resume ${ID}`) },
  { name: "opencode", make: d => new OpenCodeBackend(d), saved: SES, want: "folder", names: new RegExp(`--session ${SES}`) },
  { name: "opencode2", make: d => Object.assign(new OpenCode2Backend(d) as any, { content: "{}", executable: () => "opencode2" }), saved: SES, want: "own", names: new RegExp(`--session ${SES}`) },
  { name: "claude-code", make: d => Object.assign(new ClaudeCodeBackend(d) as any, { hasProjectSession: () => true }), saved: ID, want: "folder", names: /--continue|--resume/ },
  { name: "codex", make: d => Object.assign(new CodexBackend(d) as any, { planResume: (c: any) => c.skipResume ? { mode: "fresh", reason: "none" } : { mode: "resume", id: ID } }), saved: ID, want: "folder", names: new RegExp(`resume '?${ID}`) },
  { name: "mock", make: d => new MockBackend(d), saved: ID, want: "own", names: /./ },
];
describe("the conversation a launch continues (M-5325)", () => {
  it.each([true, false])("keeps agy manual permissions session-local (skipResume=%s)", skipResume => {
    const dir = mkdtempSync(join(tmpdir(), "agy-manual-")); roots.push(dir);
    const b = new AntigravityBackend(dir, dir, dir);
    const config = { workingDirectory: dir, instanceDir: dir, instanceName: "worker", mcpServers: {}, skipResume };
    const manual = b.buildCommand({ ...config, skipPermissions: false });
    expect(manual).toContain(`--settings '{"agentMode":"","toolPermission":"strict"}'`);
    expect(manual).not.toContain("--dangerously-skip-permissions");
    expect(manual.includes("--continue")).toBe(!skipResume);
    for (const auto of [b.buildCommand(config), b.buildCommand({ ...config, skipPermissions: true })]) {
      expect(auto).toContain("--dangerously-skip-permissions");
      expect(auto).not.toContain("--settings");
    }
  });

  it.each(cases)("$name", ({ make, saved, want, names }) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = mkdtempSync(join(tmpdir(), "launched-")); roots.push(root);
    vi.stubEnv("HOME", root); vi.stubEnv("AGEND_HOME", join(root, "agend"));
    const dir = join(root, "agend", "instances", "worker"), workingDirectory = join(root, "ws"); mkdirSync(dir, { recursive: true }); mkdirSync(workingDirectory);
    const b = make(dir), config = { workingDirectory, instanceDir: dir, instanceName: "worker", mcpServers: {} };
    writeFileSync(join(dir, "session-id"), saved);
    expect(b.buildCommand(config)).toMatch(names); expect(b.launchedConversation!()).toBe(want);
    // The same object launches fresh next: the answer is about the last command, not the first.
    b.buildCommand({ ...config, skipResume: true }); expect(b.launchedConversation!()).toBe("fresh");
  });
});
