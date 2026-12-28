import { busyQueueReleases } from "../cli-registry.js";
import { displayWidth } from "../ls-rows.js";
import { emptyOpenCodeComposer } from "./opencode-composer.js";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "../child-process.js";
import { atomicWriteFileSync } from "../atomic-write.js";
import { ensureInstanceDir } from "../private-dir.js";
import { t } from "../locale.js";
import { analyzeShellCommand, CLAUDE_DANGER_GUARD_REASONS, CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE } from "./claude-danger-guard.js";
import { openCode2Efforts } from "./effort-metadata.js";
import { writeOpencodeMcpWrapper } from "./opencode.js";
import { parseOpenCodeStyledCard } from "./opencode-permission.js";
import { discoverOpenCode2, openCode2Busy, openCode2Ready } from "./opencode2-probe.js";
import { UnsupportedCliError, shellQuote, validateModel, type CliBackend, type CliBackendConfig, type RemoteQuestionCard, type RuntimeDialog } from "./types.js";

function identity(path: string) {
  try {
    const s = statSync(path, { bigint: true });
    if (s.isFile()) return [s.dev, s.ino, s.size, s.ctimeNs].join(":");
  } catch { /* replaced or removed */ }
  return null;
}

// The pane can wrap or clip a command. Inspect the complete tool input in
// both modes, and override permission prompts only when skipping them.
function permissionConfig(instanceDir: string, skip: boolean) {
  const actions = ["external_directory", "shell"];
  const policies = actions.flatMap(name =>
    (skip ? ["experimental.permission.save"] : ["experimental.tool.auto", "experimental.permission.save"])
      .map(action => ({ action, resource: name + ":*", effect: "deny" })));

  const dir = join(instanceDir, "opencode2-guard");
  ensureInstanceDir(dir);
  // Like claudeDangerGuardScript, support esbuild's keepNames output.
  atomicWriteFileSync(join(dir, "server.js"), `var __name = (target) => target;
const analyze = ${analyzeShellCommand.toString()};
const reasons = ${JSON.stringify(CLAUDE_DANGER_GUARD_REASONS)};
export default {
  id: "agend-danger-guard",
  async setup(ctx) {
    await ctx.tool.hook("execute.before", event => {
      if (event.tool !== "shell" && event.tool !== "bash") return;
      const hit = analyze(event.input?.command);
      if (hit && hit.rule !== "too-deep") throw new Error(reasons[hit.rule]);
    });
    if (!${skip}) return;
    await ctx.permission.hook("evaluate", event => {
      if (event.effect === "ask" && (event.action === "shell" || event.action === "external_directory")) {
        event.effect = "allow";
      }
    });
  }
};
`, { mode: 0o600 });
  if (!skip) return { policies, plugins: [dir] };
  return {
    policies, plugins: [dir],
    permissions: actions.map(action => ({ action, resource: "*", effect: "ask" })),
  };
}

// The TUI can prefer a saved variant over the launch default. The resolver
// compares the returned ref to its input, so never mutate that input in place.
function effortPlugin(instanceDir: string, selection: { providerID: string; model: string; variant: string }): string {
  const dir = join(instanceDir, "opencode2-effort");
  ensureInstanceDir(dir);
  atomicWriteFileSync(join(dir, "server.js"), `const selected = ${JSON.stringify(selection)};
export default {
  id: "agend-effort",
  async setup(ctx) {
    await ctx.session.hook("experimental.model.resolve", event => {
      const model = event?.model;
      if (event?.kind !== "primary" || !model || model.providerID !== selected.providerID || model.id !== selected.model) return;
      event.model = { ...model, variant: selected.variant };
    });
  }
};
`, { mode: 0o600 });
  return dir;
}

// The CLI resolves provider defaults and session switches after launch.
// Change only AgEnD's runtime lines in this request, never the shared
// instructions on disk or the person's messages.
function modelPlugin(config: CliBackendConfig): string | undefined {
  const runtime = config.instructions?.match(/^Runtime: kind=(?:classic|fleet-topic), backend=opencode2, model=.+\.$/m)?.[0];
  if (!runtime) return;
  const dir = join(config.instanceDir, "opencode2-runtime");
  ensureInstanceDir(dir);
  const prefix = runtime.slice(0, runtime.indexOf("model=") + 6);
  atomicWriteFileSync(join(dir, "server.js"), `const original = ${JSON.stringify(runtime)};
const prefix = ${JSON.stringify(prefix)};
export default {
  id: "agend-runtime",
  async setup(ctx) {
    await ctx.session.hook("context", event => {
      const { providerID, id } = event.model ?? {};
      if (![providerID, id].every(value => typeof value === "string" && /^[a-zA-Z0-9._:/-]{1,256}$/.test(value))) return;
      const runtime = prefix + providerID + "/" + id + ".";
      // OpenCode keeps the original instructions for the session, even
      // when a later launch changes AgEnD's description of the default.
      const known = [original, prefix + "default.", prefix + "default (this CLI does not report a default).",
        prefix + "default (detected when it starts)."];
      const refresh = part => {
        if (typeof part.text !== "string" || !part.text.includes(prefix)) return part;
        const text = part.text.split("\\n").map(line => {
          const previous = known.find(value => line.endsWith(value));
          if (previous) return line.slice(0, -previous.length) + runtime;
          // A prior explicit selection can differ from this launch too.
          // Bound it to the same provider and model lengths plus the slash.
          const at = line.lastIndexOf(prefix);
          if (at < 0 || !line.endsWith(".")) return line;
          const prior = line.slice(at + prefix.length, -1);
          return /^[a-zA-Z0-9._:/-]{1,513}$/.test(prior) ? line.slice(0, at) + runtime : line;
        }).join("\\n");
        return text === part.text ? part : { ...part, text };
      };
      event.system = event.system.map(refresh);
      // On resume, instruction updates arrive as separate system messages.
      event.messages = event.messages.map(message => message.role === "system"
        ? { ...message, content: message.content.map(refresh) } : message);
    });
  }
};
`, { mode: 0o600 });
  return dir;
}

export function openCode2Permission(pane: string): string | null {
  const start = pane.lastIndexOf("△ Permission required");
  if (start < 0) return null;
  // tmux retains the left border on the empty padding row below the
  // options. Strip only border-only rows, never a later nonempty footer.
  const card = pane.slice(start).trimEnd().replace(/(?:\n[ \t]*┃)+$/, "").trimEnd();
  if (!/Allow once\s+(?:Always allow\s+)?Reject\s+[^\n]*⇆\s+select\s+enter\s+confirm$/.test(card)) return null;
  return card;
}

type OpenCode2DangerRule = keyof typeof CLAUDE_DANGER_GUARD_REASONS;

function dangerousShellRule(pane: string): OpenCode2DangerRule | null {
  const card = openCode2Permission(pane);
  // The 2.x shell card prints "$ command" directly under the heading.
  if (!card) return null;
  // The validated footer is last. A command may itself quote the option.
  const command = card.slice(0, card.lastIndexOf("Allow once")).replace(/^[ ┃│]+/gm, "").trim()
    .match(/^△ Permission required\s+\$ ([\s\S]+)$/)?.[1];
  const hit = command && analyzeShellCommand(command);
  return hit && hit.rule !== "too-deep" ? hit.rule : null;
}

function dangerousShell(pane: string): boolean {
  return dangerousShellRule(pane) !== null;
}

/**
 * M-4879 (rule e836a515; leader copy PASS): the two-line notice to the main agent after AgEnD
 * declined a dangerous shell prompt with Escape. Uses the rule-specific guard reason and falls
 * back to the static notice if the rule cannot be read — 100% code-owned words, never the command.
 */
export function openCode2DangerousBlockedNotice(pane: string): string {
  const rule = dangerousShellRule(pane);
  return rule
    ? "[system:dangerous-command-blocked]\n" + CLAUDE_DANGER_GUARD_REASONS[rule]
    : CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE;
}

/** M-5670: remoteCardStyled reader for OpenCode 2's held `△ Permission required` prompt (excludes dangerousShell). */
export function openCode2PermissionCard(styledPane: string): RemoteQuestionCard | null {
  return parseOpenCodeStyledCard(styledPane, {
    title: "OpenCode 2",
    idPrefix: "opencode2-permission",
    headingText: "Permission required",
    headingAny: /△\s*Permission required/,
    plainActive: plain => openCode2Permission(plain) !== null && !dangerousShell(plain),
  });
}

export class OpenCode2Backend implements CliBackend {
  readonly binaryName = "opencode2";
  private binary?: { path: string; identity: string; version: string };
  private session: string | null = null;
  private content?: string;
  constructor(private readonly instanceDir: string) {}

  async assertLaunchSupported(): Promise<void> {
    this.binary = undefined;
    this.session = null;
    this.content = undefined;
    const found = await discoverOpenCode2({ fresh: true });
    const stamp = found && identity(found.path);
    if (!found || !stamp) throw new UnsupportedCliError(t("opencode2.unverified"));
    this.binary = { path: found.path, identity: stamp, version: found.version };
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
    const permissions = permissionConfig(this.instanceDir, config.skipPermissions !== false);
    const runtime = modelPlugin(config);
    const plugins = [...(permissions.plugins ?? [])];
    if (runtime) plugins.push(runtime);
    const model = config.model ? validateModel(config.model) : undefined;
    const selection = model && config.effort && openCode2Efforts(model).includes(config.effort)
      ? { providerID: "google-ai-plan", model: model.slice(model.indexOf("/") + 1), variant: config.effort }
      : undefined;
    if (selection) plugins.push(effortPlugin(config.instanceDir, selection));
    this.content = JSON.stringify({
      update: "disable", ...permissions, mcp: { servers },
      ...(plugins.length ? { plugins } : {}),
      ...(config.instructions ? { instructions: [instructions] } : {}),
      model: selection ?? model,
    });
  }

  private launchResumes = false;
  /** AgEnD made this id for this instance alone. */
  launchedConversation(): "own" | "fresh" { return this.launchResumes ? "own" : "fresh"; }

  buildCommand(config: CliBackendConfig): string {
    const binary = this.executable();
    if (!this.content) throw new UnsupportedCliError(t("opencode2.unverified"));
    // 2.x creates the requested ID on first submission. Allocate before launch so
    // a sibling agent in this folder can never win a newest-session race.
    const saved = config.skipResume ? null : this.savedSession();
    this.launchResumes = !!saved;
    this.session = saved || "ses_" + randomBytes(13).toString("hex");
    // Disable .claude skill discovery only. AgEnD publishes to .agents/skills.
    return "OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1 OPENCODE_CONFIG_CONTENT=" + shellQuote(this.content)
      + " " + shellQuote(binary) + " --standalone --session " + this.session;
  }

  private savedSession(): string | null {
    try {
      const id = readFileSync(join(this.instanceDir, "session-id"), "utf8").trim();
      return /^ses_[A-Za-z0-9]{26}$/.test(id) ? id : null;
    } catch { return null; }
  }

  busyQueueSession(): string | null {
    const bin = this.binary;
    return bin && busyQueueReleases("opencode2")?.includes(bin.version) && identity(bin.path) === bin.identity
      ? this.session : null;
  }

  busyQueueFits(wire: string): boolean {
    const rows = wire.split("\n");
    // Before pasting, require literal cells we can compare against the pane.
    // Other text (including tabs, controls and composed glyphs) waits for idle.
    // OpenCode 2.5.1 collapsed a 151-character paste to [Pasted ~2 lines].
    // Count the marker and newline too. All accepted characters are in the BMP.
    if (wire.length > 150) return false;
    return rows.length <= 2 && rows.every(row => /^[ -~\u3001-\u3002\u4e00-\u9fff\uff01-\uff5e]+$/u.test(row)
      && row.trimEnd() === row && displayWidth(row) <= 108);
  }

  busyQueueInput(pane: string) {
    // The 120-column pane has a 115-cell bottom rule after the left border.
    const rule = pane.trimEnd().split(/\r?\n/).at(-2);
    return rule && /^  ╹▀{115,}$/.test(rule) && openCode2Busy.test(pane) && emptyOpenCodeComposer(pane)
      ? { text: "", collapsedPastes: 0 } : null;
  }

  busyQueueDraft(pane: string, wire: string): boolean {
    if (!openCode2Busy.test(pane) || !this.busyQueueFits(wire)) return false;
    const rows = pane.trimEnd().split(/\r?\n/);
    rows.pop();
    if (!/^  ╹▀+$/.test(rows.pop() ?? "") || !/^  ┃  \S.* · \S/.test(rows.pop() ?? "") || rows.pop() !== "  ┃") return false;
    for (const line of wire.split("\n").reverse()) if (rows.pop() !== (line ? "  ┃  " + line : "  ┃")) return false;
    return rows.pop() === "  ┃" && rows.pop()?.trim() === "";
  }

  // Only a user bubble directly above an empty composer can acknowledge
  // handoff. The database must still prove consumption of the whole wire.
  readTakenMarkers(pane: string): string[] {
    if (!this.busyQueueInput(pane)) return [];
    const rows = pane.trimEnd().split(/\r?\n/).slice(0, -6);
    while (rows.at(-1)?.trim() === "") rows.pop();
    if (rows.pop() !== "  ┃") return [];
    // Interior blank lines look like padding. Walk only this contiguous
    // frame and accept a marker solely on its first content row.
    let first = rows.length;
    while (first > 0 && (rows[first - 1] === "  ┃" || rows[first - 1]?.startsWith("  ┃  "))) first--;
    if (rows[first] !== "  ┃") return [];
    const marker = rows[first + 1]?.slice(5) ?? "";
    return /^\[(?:(?:hid|agend-human-id):hmsg-|agend-delivery-id:)[\da-f-]+\]$/.test(marker) ? [marker] : [];
  }

  workingSessionId(): string | null { return this.session; }
  emptyRecoveryInput(pane: string): boolean { return emptyOpenCodeComposer(pane); }
  emptyRecoveryInputProvesSent(): boolean { return true; }

  getSessionId() { return this.session ?? this.savedSession(); }
  getContextUsage() { return null; }
  // 2.5.1 shows the last submitted user bubble immediately above three
  // empty composer rows. Stop at that bubble: never search older messages.
  confirmsHumanSubmission(pane: string, wire: string): boolean {
    // A short transcript leaves unused terminal rows above the composer.
    // Keep all framed rows, including the empty ones that prove its shape.
    const lines = pane.trimEnd().split(/\r?\n/).filter(row => !/^ *$/.test(row));
    if (!/^ +[⬝■]{8} esc (?:again to )?interrupt +.*ctrl\+p commands$/.test(lines.pop() ?? "")
      || !/^  ╹▀+$/.test(lines.pop() ?? "")
      || !/^  ┃  \S.* · \S/.test(lines.pop() ?? "")) return false;
    // Three blank composer rows plus the submitted bubble's bottom padding.
    for (let i = 0; i < 4; i++) if (lines.pop() !== "  ┃") return false;
    const marker = wire.split("\n", 1)[0] ?? "";
    if (!/^\[(?:hid|agend-human-id):hmsg-[\da-f-]+\]$/.test(marker)) return false;
    const first = lines.lastIndexOf("  ┃  " + marker);
    if (first < 1 || lines[first - 1] !== "  ┃") return false;
    const rows = lines.slice(first);
    if (rows.some(row => !/^  ┃(?:  .*|)$/.test(row))) return false;
    // tmux drops trailing padding and the TUI wraps the long header.
    return rows.map(row => row.slice(5)).join("").replace(/\s/g, "") === wire.replace(/\s/g, "");
  }

  getReadyPattern() { return openCode2Ready; }
  getBusyPattern() { return openCode2Busy; }
  getQuitCommand() { return "/quit"; }
  getCompactCommand() { return "/compact"; }
  getClearCommand() { return "/clear"; }
  getCancelKey() { return "Escape"; }
  interruptFooter(pane: string): "busy" | "confirm" | null {
    // Match the live spinner below the composer, never a quote in the transcript.
    const rows = pane.trimEnd().split(/\r?\n/);
    const footer = /^ +[⬝■]{8} esc (again to )?interrupt +shift\+tab agents +ctrl\+p commands$/.exec(rows.pop() ?? "");
    if (!footer || !/^  ╹▀+$/.test(rows.pop() ?? "") || !/^  ┃  \S.* · \S/.test(rows.pop() ?? "")) return null;
    return footer[1] ? "confirm" : "busy";
  }
  getRuntimeDialogs(): RuntimeDialog[] {
    return [{
      interactionKind: "permission", pattern: /△ Permission required/, keys: [],
      holdOnly: true, humanOnly: true, inputBlocked: true, blocksDelivery: true,
      description: "OpenCode 2", isActive: pane => openCode2Permission(pane) !== null && !dangerousShell(pane),
      requestIdentity: openCode2Permission,
      remoteCardStyled: openCode2PermissionCard,
    }, {
      // Escape rejects independently of the highlighted choice. Never send
      // Enter, including when a child session opens a rejection-reason form.
      interactionKind: "dangerous_command", pattern: /△ Permission required/,
      keys: ["Escape"], isActive: dangerousShell, description: "OpenCode 2",
      inputBlocked: true, blocksDelivery: true, verifyAfterKeys: true,
      autoResolutionKey: "opencode2-dangerous-command", answeredByAgend: true,
      requestIdentity: openCode2Permission,
      postDismissNotice: {
        text: CLAUDE_DANGEROUS_COMMAND_BLOCKED_NOTICE,
        label: "dangerous-command-blocked",
        retryAfterDismissal: true,
        build: openCode2DangerousBlockedNotice,
        completeRequest: openCode2Permission,
      },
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
      return [...new Set(stdout.split(/\r?\n/).map(s => s.trim()).filter(id => /^[\w.-]+\/[\w.:/-]+$/.test(id)))]
        .map(id => ({ id, label: id }));
    } catch { return []; }
  }
}
