/**
 * M-4515: Claude Code titled an agent's session from its first message — AgEnD's own headers
 * (`[agend-human-id:…] [system:headers] Human headers use [hid:h (Branch)`), in the box rule, the /resume picker and the
 * terminal title. Agents now launch with `--name <display name, else instance name>`: only on a claude whose `--help`
 * lists it (2.1.76+; 2.1.75 has none), and a resumed session keeps a title a person gave it.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetCliHelpCache } from "../src/backend/launch-effort.js";
import { ClaudeCodeBackend, claudeProjectKey, claudeSessionName, claudeTakesName, readClaudeInputBox, claudeSessionNameArg, claudeSessionTitle, newestClaudeSession } from "../src/backend/claude-code.js";
import { registerExecutableFixture } from "./support/process-guard.js";

/** The option's row as 2.1.346 prints it (`claude --help`). */
const NAME_ROW = "  -n, --name <name>                               Set a display name for this session";
const HELP = ["Usage: claude [options] [command] [prompt]", "", "Options:",
  "  --model <model>                                  Model for the current session", NAME_ROW,
  "  --effort <level>                                 Effort level for the current session (low, medium, high, xhigh, max)"].join("\n");
const OLD_HELP = HELP.split("\n").filter(l => l !== NAME_ROW).join("\n");
const help = (text: string | null) => (binary: string) => claudeTakesName(binary, () => text);
const HEADERS_TITLE = "[agend-human-id:hmsg-00000000-0000-4000-8000-000000000000] [system:headers] Human headers use [hid:h (Branch)";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "agend-m4515-")); resetCliHelpCache(); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); resetCliHelpCache(); });

const transcript = (name: string, entries: object[]) => {
  const path = join(root, name);
  writeFileSync(path, entries.map(e => JSON.stringify(e)).join("\n") + "\n");
  return path;
};
const title = (customTitle: string) => ({ type: "custom-title", customTitle, sessionId: "s" });
const turn = (text: string) => ({ type: "user", message: { role: "user", content: text } });

describe("the name", () => {
  it("is the display name, else the instance name; one line, at most 60 columns (wide characters count two)", () => {
    expect(claudeSessionName({ instanceName: "rd-web", displayName: "織頁" })).toBe("織頁");
    expect(claudeSessionName({ instanceName: "rd-web" })).toBe("rd-web");
    expect(claudeSessionName({ instanceName: "rd-web", displayName: "  \n " })).toBe("rd-web");
    expect(claudeSessionName({ instanceName: "x", displayName: "a\nb\tc\u0007d e" })).toBe("a b c d e");
    expect(claudeSessionName({ instanceName: "x", displayName: "長".repeat(100) })).toBe("長".repeat(30));
    expect(claudeSessionName({ instanceName: "x", displayName: "a".repeat(100) })).toBe("a".repeat(60));
    expect(claudeSessionName({ instanceName: "x", displayName: "a" + "長".repeat(30) })).toBe("a" + "長".repeat(29));
    expect(claudeSessionName({ instanceName: "x", displayName: "e\u0301".repeat(70) })).toBe("e\u0301".repeat(60));
  });
});

describe("a session's title in its transcript", () => {
  it("is the last custom-title entry; none: null; a missing file: unreadable", () => {
    expect(claudeSessionTitle(transcript("a.jsonl", [turn("hi"), title("first"), turn("x"), title("second"), turn("y")]))).toBe("second");
    expect(claudeSessionTitle(transcript("b.jsonl", [turn("hi"), turn("custom-title in a message")]))).toBeNull();
    expect(claudeSessionTitle(join(root, "missing.jsonl"))).toBe("unreadable");
  });
  it("is found across 1 MiB chunks, with wide characters cut at a chunk edge", () => {
    const filler = turn("字".repeat(400_000));                        // ~1.2 MB of three-byte characters
    const path = transcript("c.jsonl", [title("早先的標題"), filler, filler, turn("end")]);
    expect(claudeSessionTitle(path)).toBe("早先的標題");
  });
});

describe("--continue resumes the newest conversation", () => {
  it("by modification time; none, or no folder: null", () => {
    const dir = join(root, "proj"); mkdirSync(dir);
    const a = "11111111-2222-4333-8444-555555555555", b = "66666666-7777-4888-8999-aaaaaaaaaaaa";
    writeFileSync(join(dir, `${a}.jsonl`), "{}\n"); writeFileSync(join(dir, `${b}.jsonl`), "{}\n"); writeFileSync(join(dir, "notes.jsonl"), "{}\n");
    utimesSync(join(dir, `${a}.jsonl`), new Date(), new Date(Date.now() + 60_000));
    expect(newestClaudeSession(dir)).toBe(a);
    expect(newestClaudeSession(join(root, "none"))).toBeNull();
  });
});

describe("--name for a launch", () => {
  const cfg = { instanceName: "rd-web", displayName: "織頁" };
  const dir = () => { const d = join(root, "inst"); mkdirSync(d, { recursive: true }); return d; };

  it("a new session is named, and the name is kept in the instance folder", () => {
    const d = dir();
    expect(claudeSessionNameArg(cfg, d, "claude", null, help(HELP))).toBe("織頁");
  });
  it("a claude whose help has no --name (2.1.75 and older), or whose help cannot be read, launches without it", () => {
    expect(claudeSessionNameArg(cfg, dir(), "claude", null, help(OLD_HELP))).toBeNull();
    expect(claudeSessionNameArg(cfg, dir(), "claude", null, help(null))).toBeNull();
  });
  it("a resumed session with no title, AgEnD's first message as its title, or the name AgEnD gave it, gets the name", () => {
    const d = dir();
    expect(claudeSessionNameArg(cfg, d, "claude", transcript("n.jsonl", [turn("hi")]), help(HELP))).toBe("織頁");
    expect(claudeSessionNameArg(cfg, d, "claude", transcript("h.jsonl", [title(HEADERS_TITLE)]), help(HELP))).toBe("織頁");
    for (const t of ["[hid:hmsg-0] [user:x@dc#1] hi", "[agend-delivery-id:1] [from:boss] go", "[from:leader] a task", "[STEERING — mid-task course correction.]", "[system:headers] Human"])
      expect(claudeSessionNameArg(cfg, d, "claude", transcript("m.jsonl", [title(t)]), help(HELP)), t).toBe("織頁");
    expect(claudeSessionNameArg(cfg, d, "claude", transcript("s.jsonl", [title("織頁")]), help(HELP))).toBe("織頁");
    // The agent was given another display name since: its session follows it.
    expect(claudeSessionNameArg({ instanceName: "rd-web", displayName: "Weaver" }, d, "claude", transcript("r.jsonl", [title("織頁")]), help(HELP))).toBe("Weaver");
  });
  it("a title a person gave the session (/rename) is kept: no --name", () => {
    const d = dir();
    claudeSessionNameArg(cfg, d, "claude", null, help(HELP));       // AgEnD named it 織頁 before
    for (const t of ["my deploy work", "織頁 (Branch)", "[draft] notes", "Release 2.4"])
      expect(claudeSessionNameArg(cfg, d, "claude", transcript("p.jsonl", [title("織頁"), title(t)]), help(HELP)), t).toBeNull();
  });
  it("a resumed session whose transcript cannot be read keeps whatever title it has", () => {
    expect(claudeSessionNameArg(cfg, dir(), "claude", join(root, "missing.jsonl"), help(HELP))).toBeNull();
    expect(claudeSessionNameArg(cfg, dir(), "claude", "unknown", help(HELP))).toBeNull();
  });
});

describe("whether a claude takes --name", () => {
  it("from the version on disk without starting it: a native install's versions/<v>, an npm package's package.json", () => {
    const never = () => { throw new Error("help must not be read"); };
    for (const [v, ok] of [["2.1.75", false], ["2.1.76", true], ["2.1.346", true], ["2.0.99", false], ["3.0.0", true]] as const) {
      const bin = join(root, "share", "claude", "versions", v); mkdirSync(join(root, "share", "claude", "versions"), { recursive: true });
      writeFileSync(bin, "#!/bin/sh\nexit 9\n"); chmodSync(bin, 0o755); registerExecutableFixture(bin);
      expect(claudeTakesName(bin, never), v).toBe(ok);
    }
    const pkg = join(root, "lib", "node_modules", "@anthropic-ai", "claude-code"); mkdirSync(join(pkg, "bin"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.75" }));
    writeFileSync(join(pkg, "bin", "claude"), "#!/bin/sh\nexit 9\n"); chmodSync(join(pkg, "bin", "claude"), 0o755); registerExecutableFixture(join(pkg, "bin", "claude"));
    expect(claudeTakesName(join(pkg, "bin", "claude"), never)).toBe(false);
  });
  it("elsewhere, from its --help", () => {
    const bin = join(root, "claude-elsewhere"); writeFileSync(bin, "#!/bin/sh\nexit 9\n"); chmodSync(bin, 0o755); registerExecutableFixture(bin);
    expect(claudeTakesName(bin, () => HELP)).toBe(true);
    expect(claudeTakesName(bin, () => OLD_HELP)).toBe(false);
    expect(claudeTakesName(bin, () => null)).toBe(false);
  });
});

describe("the real builder", () => {
  const fakeBinary = (name: string, text: string) => {
    const path = join(root, name);
    writeFileSync(path, `#!/bin/sh\ncat <<'AGEND_HELP_EOF'\n${text}\nAGEND_HELP_EOF\n`);
    chmodSync(path, 0o755);
    registerExecutableFixture(path);
    return path;
  };
  const config = (d: string, over: Record<string, unknown> = {}) =>
    ({ workingDirectory: d, instanceDir: d, instanceName: "rd-web", mcpServers: {}, ...over }) as never;

  it("names a fresh launch with the display name (shell-quoted), else the instance name; an old claude gets none", () => {
    const d = join(root, "agend", "instances", "rd-web"); mkdirSync(d, { recursive: true });
    const b = new ClaudeCodeBackend(d);
    (b as any).binaryPath = fakeBinary("claude", HELP);
    expect(b.buildCommand(config(d, { displayName: "織頁 it's" }))).toContain(` --name '織頁 it'\\''s'`);
    expect(b.buildCommand(config(d))).toContain(" --name 'rd-web'");
    (b as any).binaryPath = fakeBinary("claude-old", OLD_HELP);
    expect(b.buildCommand(config(d))).not.toContain("--name");
  });

  it("on --continue, names the newest conversation only when its title is AgEnD's", () => {
    const home = join(root, "home"); mkdirSync(home, { recursive: true });
    const d = join(root, "agend", "instances", "rd-web"); mkdirSync(d, { recursive: true });
    const ws = join(root, "ws"); mkdirSync(ws, { recursive: true });
    const b = new ClaudeCodeBackend(d);
    (b as any).binaryPath = fakeBinary("claude", HELP);
    writeFileSync(join(d, "session-id"), "abc");
    const projects = join(root, "cfg", "projects");
    (b as any).hasProjectSession = () => true;
    const prev = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(root, "cfg");
    try {
      const key = claudeProjectKey(ws);
      mkdirSync(join(projects, key), { recursive: true });
      const file = join(projects, key, "11111111-2222-4333-8444-555555555555.jsonl");
      writeFileSync(file, JSON.stringify(title(HEADERS_TITLE)) + "\n");
      const cmd = b.buildCommand(config(ws, { instanceDir: d, displayName: "織頁" }));
      expect(cmd).toContain(" --continue");
      expect(cmd).toContain(" --name '織頁'");
      writeFileSync(file, JSON.stringify(title("a person's own title")) + "\n");
      expect(b.buildCommand(config(ws, { instanceDir: d, displayName: "織頁" }))).not.toContain("--name");
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
    }
  });
});

// The real 2.1.346 pane from the M-4515 rig: agent w launched by AgEnD with --name <its long CJK display name>, a web
// message just delivered (unique-id-pane). The name is what the box's upper rule carries.
describe("the box with the name as its title (live 2.1.346, rig rh-m4515)", () => {
  const live = readFileSync(join(__dirname, "fixtures", "claude-2.1.346-named-box.pane.txt"), "utf8");
  const rows = live.split("\n");
  const top = rows.findIndex(r => / ─$/.test(r) && /^─+ \S/.test(r));
  const cols = (s: string) => [...s].reduce((n, c) => n + (/[\u3000-\u9fff\uff00-\uffef]/.test(c) ? 2 : 1), 0);
  /** The upper rule as Claude draws it for this title on a pane this wide: dashes, a space, the title, ` ─`. */
  const rule = (title: string, width: number) => `${"─".repeat(width - cols(title) - 3)} ${title} ─`;

  it("the captured rule is the agent's name, and the box under it is read", () => {
    expect(rows[top]).toBe(rule("這是一個很長的中文顯示名稱用來測試對話標題在訊息框上緣會不會被截斷然後收據還能不能確認送達再多幾個字讓它更長", 120));
    expect(readClaudeInputBox(live)).toEqual({ text: "", collapsedPastes: 0 });
  });
  it("the widest name AgEnD gives, branched, still leaves a full frame on a 120- and an 80-column pane", () => {
    const name = claudeSessionName({ instanceName: "w", displayName: "長".repeat(100) });
    for (const width of [120, 80]) {
      const r = [...rows]; r[top] = rule(`${name} (Branch 12)`, width);
      expect(/^(─+) /.exec(r[top]!)![1]!.length, String(width)).toBeGreaterThanOrEqual(4);
      expect(readClaudeInputBox(r.join("\n")), String(width)).toEqual({ text: "", collapsedPastes: 0 });
    }
  });
});

describe("the daemon hands the display name to the launch", () => {
  it("as displayName when the agent has one; none otherwise", async () => {
    const { Daemon } = await import("../src/daemon.js");
    const logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } };
    const make = (instance: Record<string, unknown>) => {
      const dir = join(root, "instances", "rep"); mkdirSync(dir, { recursive: true });
      return new Daemon("rep", { working_directory: root, backend: "codex", log_level: "silent",
        restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, ...instance } as any,
        dir, false, {} as any, {} as any, logger) as any;
    };
    expect(make({ display_name: "織頁" }).buildBackendConfig(true)).toMatchObject({ instanceName: "rep", displayName: "織頁" });
    expect(make({}).buildBackendConfig(true).displayName).toBeUndefined();
  });
});
