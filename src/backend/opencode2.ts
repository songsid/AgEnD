import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "../child-process.js";
import { atomicWriteFileSync } from "../atomic-write.js";
import { ensureInstanceDir } from "../private-dir.js";
import { t } from "../locale.js";
import { writeOpencodeMcpWrapper } from "./opencode.js";
import { discoverOpenCode2, openCode2Busy, openCode2Ready } from "./opencode2-probe.js";
import { UnsupportedCliError, shellQuote, validateModel, type CliBackend, type CliBackendConfig, type RuntimeDialog } from "./types.js";

function identity(path: string) {
  try {
    const s = statSync(path, { bigint: true });
    if (s.isFile()) return [s.dev, s.ino, s.size, s.ctimeNs].join(":");
  } catch { /* replaced or removed */ }
  return null;
}

// Native --auto respects explicit denials. A prompt still on screen
// requires a person, even if a transcript above it quotes a previous grant.
export function openCode2Permission(pane: string): string | null {
  const start = pane.lastIndexOf("△ Permission required");
  if (start < 0) return null;
  const card = pane.slice(start).trimEnd();
  if (!/Allow once\s+(?:Always allow\s+)?Reject\s+[^\n]*⇆\s+select\s+enter\s+confirm$/.test(card)) return null;
  return card;
}

export class OpenCode2Backend implements CliBackend {
  readonly binaryName = "opencode2";
  private binary?: { path: string; identity: string };
  private session: string | null = null;
  private content?: string;
  constructor(private readonly instanceDir: string) {}

  async assertLaunchSupported(): Promise<void> {
    this.binary = undefined;
    this.content = undefined;
    const found = await discoverOpenCode2({ fresh: true });
    const stamp = found && identity(found.path);
    if (!found || !stamp) throw new UnsupportedCliError(t("opencode2.unverified"));
    this.binary = { path: found.path, identity: stamp };
  }

  private executable(): string {
    if (!this.binary || identity(this.binary.path) !== this.binary.identity) {
      throw new UnsupportedCliError(t("opencode2.unverified"));
    }
    return this.binary.path;
  }

  writeConfig(config: CliBackendConfig): void {
    this.executable();
    ensureInstanceDir(this.instanceDir);
    const servers = Object.fromEntries(Object.entries(config.mcpServers).map(([name, entry]) =>
      [name, { type: "local", command: [writeOpencodeMcpWrapper(config, name, entry)], codemode: false }]));
    const instructions = join(this.instanceDir, "fleet-instructions.md");
    if (config.instructions) atomicWriteFileSync(instructions, config.instructions, { mode: 0o600 });
    // The standalone server owns its config. Never edit a shared project file.
    this.content = JSON.stringify({
      update: "disable", mcp: { servers },
      ...(config.instructions ? { instructions: [instructions] } : {}),
      ...(config.model ? { model: validateModel(config.model) } : {}),
    });
  }

  buildCommand(config: CliBackendConfig): string {
    const binary = this.executable();
    if (!this.content) throw new UnsupportedCliError(t("opencode2.unverified"));
    // 2.x creates the requested ID on first submission. Allocate before launch so
    // a sibling agent in this folder can never win a newest-session race.
    this.session = (!config.skipResume && this.savedSession()) || "ses_" + randomBytes(13).toString("hex");
    return "OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_CONFIG_CONTENT=" + shellQuote(this.content)
      + " " + shellQuote(binary) + " --standalone --session " + this.session
      + (config.skipPermissions === false ? "" : " --auto");
  }

  private savedSession(): string | null {
    try {
      const id = readFileSync(join(this.instanceDir, "session-id"), "utf8").trim();
      return /^ses_[A-Za-z0-9]{26}$/.test(id) ? id : null;
    } catch { return null; }
  }

  getSessionId() { return this.session ?? this.savedSession(); }
  getContextUsage() { return null; }
  getReadyPattern() { return openCode2Ready; }
  getBusyPattern() { return openCode2Busy; }
  getQuitCommand() { return "/quit"; }
  getCompactCommand() { return "/compact"; }
  getClearCommand() { return "/clear"; }
  getCancelKey() { return "Escape"; }
  getRuntimeDialogs(): RuntimeDialog[] {
    return [{
      pattern: /△ Permission required/, keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true,
      description: "OpenCode 2", isActive: pane => openCode2Permission(pane) !== null,
      requestIdentity: openCode2Permission,
    }];
  }

  async probeCLIEnv() {
    const found = await discoverOpenCode2();
    if (!found) return { models: [] };
    return { version: found.version, models: await this.readModels(found.path) };
  }

  async listModels() {
    return (await this.probeCLIEnv()).models;
  }

  private async readModels(path: string) {
    try {
      const { stdout } = await promisify(execFile)(path, ["models"], {
        timeout: 10000, encoding: "utf8", env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: "1" },
      });
      return [...new Set(stdout.split(/\r?\n/).map(s => s.trim()).filter(id => /^[\w.-]+\/[\w./-]+$/.test(id)))]
        .map(id => ({ id, label: id }));
    } catch { return []; }
  }
}
