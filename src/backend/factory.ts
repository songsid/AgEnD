import { isRemovedBackend, removedBackendMessage } from "./removed.js";
import type { CliBackend } from "./types.js";
import { ClaudeCodeBackend } from "./claude-code.js";
import { CodexBackend } from "./codex.js";
import { OpenCode2Backend } from "./opencode2.js";
import { OpenCodeBackend } from "./opencode.js";
import { KiroBackend } from "./kiro.js";
import { AntigravityBackend } from "./antigravity.js";
import { GrokBackend } from "./grok.js";
import { MuseBackend } from "./muse.js";
import { MockBackend } from "./mock.js";

export function createBackend(name: string, instanceDir: string): CliBackend {
  switch (name) {
    case "claude-code":
      return new ClaudeCodeBackend(instanceDir);
    case "codex":
      return new CodexBackend(instanceDir);
    case "opencode2":
      return new OpenCode2Backend(instanceDir);
    case "opencode":
      return new OpenCodeBackend(instanceDir);
    case "kiro-cli":
      return new KiroBackend(instanceDir);
    case "antigravity":
      return new AntigravityBackend(instanceDir);
    case "grok":
      return new GrokBackend(instanceDir);
    case "muse":
      return new MuseBackend(instanceDir);
    case "mock":
      return new MockBackend(instanceDir);
    default:
      // A removed backend says so and names its replacement (#1280); it is never swapped for another silently.
      if (isRemovedBackend(name)) throw new Error(removedBackendMessage(name));
      throw new Error(`Unknown backend: ${name}. Available: claude-code, codex, opencode, opencode2, kiro-cli, antigravity, grok, muse, mock`);
  }
}
