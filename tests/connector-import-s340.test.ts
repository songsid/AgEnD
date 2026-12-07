import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ConnectorImportOptions, findImportableConnectors } from "../src/connector-import.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "s340-import-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const at = (...parts: string[]): string => join(home, ...parts);
const write = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const json = (value: unknown): string => JSON.stringify(value);
const opts = (extra: Partial<ConnectorImportOptions> = {}): ConnectorImportOptions => ({ home, env: {}, ...extra });
const keysOf = (list: { key: string }[]): string[] => list.map(c => c.key);

/** Every file under `dir` with its content and mtime, to show a run changed nothing. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else out[path] = `${readFileSync(path, "utf8")}|${statSync(path).mtimeMs}`;
    }
  };
  walk(dir);
  return out;
}

describe("findImportableConnectors (S-340)", () => {
  it("returns nothing when no CLI file exists", () => {
    expect(findImportableConnectors(opts())).toEqual([]);
  });

  it("reads Claude Code's user scope and every project's local scope, stdio and http, with their values", () => {
    write(at(".claude.json"), json({
      mcpServers: {
        wiki: { type: "stdio", command: "npx", args: ["-y", "wiki-mcp"], env: { WIKI_TOKEN: "t1", PORT: 8080 } },
        tracker: { type: "http", url: "https://tracker.example/mcp", headers: { Authorization: "Bearer a" } },
        legacy: { type: "sse", url: "https://legacy.example/sse" },
        implicit: { command: "uvx", args: ["thing"] },
      },
      projects: {
        "/work/app": { mcpServers: { "local-db": { type: "stdio", command: "db-mcp" } } },
        "/work/empty": {},
      },
    }));

    expect(findImportableConnectors(opts())).toEqual([
      { key: "claude:user:implicit", source: "claude", scope: "user", name: "implicit", kind: "stdio", command: "uvx", args: ["thing"] },
      { key: "claude:user:legacy", source: "claude", scope: "user", name: "legacy", kind: "http", url: "https://legacy.example/sse" },
      { key: "claude:user:tracker", source: "claude", scope: "user", name: "tracker", kind: "http", url: "https://tracker.example/mcp", headers: { Authorization: "Bearer a" } },
      { key: "claude:user:wiki", source: "claude", scope: "user", name: "wiki", kind: "stdio", command: "npx", args: ["-y", "wiki-mcp"], env: { WIKI_TOKEN: "t1" } },
      { key: "claude:local:/work/app:local-db", source: "claude", scope: "local:/work/app", name: "local-db", kind: "stdio", command: "db-mcp" },
    ]);
  });

  it("skips AgEnD's own Claude entries and drops entries it cannot represent", () => {
    write(at(".claude.json"), json({
      mcpServers: {
        agend: { type: "stdio", command: "/usr/bin/agend" },
        "agend-docs": { type: "stdio", command: "docs" },
        AgEnD: { command: "x" },
        "agenda-notes": { command: "notes" },
        "no-command": { type: "stdio", args: ["x"] },
        "no-url": { type: "http" },
        "bad-args": { command: "x", args: ["ok", 3] },
        "bad-env": { command: "x", env: ["A"] },
        "bad-type": { type: "ws", url: "wss://x.example" },
        "": { command: "x" },
        ["n".repeat(129)]: { command: "x" },
        ["n".repeat(128)]: { command: "x" },
      },
    }));

    const names = findImportableConnectors(opts()).map(c => c.name);
    expect(names).toEqual(["agenda-notes", "n".repeat(128)]);
  });

  it("reads Codex config.toml stdio and http tables, ignores bearer_token_env_var and skips AgEnD's tables", () => {
    write(at(".codex", "config.toml"), `model = "gpt-x"

[mcp_servers.docs]
command = "docs-mcp"
args = ["--read-only"]
env = { DOCS_KEY = "k", DEBUG = 1 }

[mcp_servers.search]
url = "https://search.example/mcp"
bearer_token_env_var = "SEARCH_TOKEN"
http_headers = { "X-Team" = "core" }

[mcp_servers.agend]
command = "/opt/agend"

[mcp_servers.agend-kiro]
command = "/opt/agend-kiro"

[mcp_servers.paused]
command = "paused-mcp"
enabled = false
`);

    expect(findImportableConnectors(opts())).toEqual([
      { key: "codex:user:docs", source: "codex", scope: "user", name: "docs", kind: "stdio", command: "docs-mcp", args: ["--read-only"], env: { DOCS_KEY: "k" } },
      { key: "codex:user:search", source: "codex", scope: "user", name: "search", kind: "http", url: "https://search.example/mcp", headers: { "X-Team": "core" } },
    ]);
  });

  it("reads Kiro's user and workspace files, skipping disabled entries and AgEnD wrapper entries", () => {
    const instancesRoot = at("data", "instances");
    const wrapper = join(instancesRoot, "inst-a", "mcp-wrapper-docs.sh");
    const ws = at("work", "app");
    write(at(".kiro", "settings", "mcp.json"), json({
      mcpServers: {
        github: { command: "gh-mcp", args: [], env: { GH_TOKEN: "g" } },
        remote: { url: "https://k.example/mcp", headers: { Authorization: "a" } },
        off: { command: "off-mcp", disabled: true },
        "own-wrapper": { command: wrapper, args: [] },
        "other-wrapper": { command: "/opt/tools/mcp-wrapper-docs.sh", args: [] },
        "unnamed-wrapper": { command: wrapper },
      },
    }));
    write(join(ws, ".kiro", "settings", "mcp.json"), json({
      mcpServers: { local: { command: "local-mcp" }, paused: { command: "x", disabled: true } },
    }));

    expect(findImportableConnectors(opts({ workspaces: [ws], instancesRoot }))).toEqual([
      { key: "kiro:user:github", source: "kiro", scope: "user", name: "github", kind: "stdio", command: "gh-mcp", args: [], env: { GH_TOKEN: "g" } },
      { key: "kiro:user:other-wrapper", source: "kiro", scope: "user", name: "other-wrapper", kind: "stdio", command: "/opt/tools/mcp-wrapper-docs.sh", args: [] },
      { key: "kiro:user:remote", source: "kiro", scope: "user", name: "remote", kind: "http", url: "https://k.example/mcp", headers: { Authorization: "a" } },
      { key: `kiro:workspace:${ws}:local`, source: "kiro", scope: `workspace:${ws}`, name: "local", kind: "stdio", command: "local-mcp" },
    ]);
  });

  it("treats any absolute mcp-wrapper-*.sh as AgEnD's when instancesRoot is not known", () => {
    write(at(".kiro", "settings", "mcp.json"), json({
      mcpServers: {
        github: { command: "gh-mcp" },
        "other-wrapper": { command: "/opt/tools/mcp-wrapper-docs.sh" },
      },
    }));

    expect(keysOf(findImportableConnectors(opts()))).toEqual(["kiro:user:github"]);
  });

  it("reads Muse settings.json under XDG_CONFIG_HOME, or ~/.config when it is unset", () => {
    write(at("xdg", "muse", "settings.json"), json({
      mcpServers: { notes: { command: "notes-mcp", args: ["--x"] }, agend: { command: "x" }, hub: { url: "https://hub.example/mcp" } },
    }));
    write(at(".config", "muse", "settings.json"), json({ mcpServers: { ignored: { command: "x" } } }));

    expect(findImportableConnectors(opts({ env: { XDG_CONFIG_HOME: at("xdg") } }))).toEqual([
      { key: "muse:user:hub", source: "muse", scope: "user", name: "hub", kind: "http", url: "https://hub.example/mcp" },
      { key: "muse:user:notes", source: "muse", scope: "user", name: "notes", kind: "stdio", command: "notes-mcp", args: ["--x"] },
    ]);
    expect(keysOf(findImportableConnectors(opts()))).toEqual(["muse:user:ignored"]);
  });

  it("honours CLAUDE_CONFIG_DIR, CODEX_HOME and KIRO_HOME from opts.env, never from process.env", () => {
    write(at("decoy", "config.toml"), `[mcp_servers.decoy-codex]\ncommand = "x"\n`);
    write(at("decoy", ".claude.json"), json({ mcpServers: { "decoy-claude": { command: "x" } } }));
    write(at("decoy", "settings", "mcp.json"), json({ mcpServers: { "decoy-kiro": { command: "x" } } }));
    write(at(".codex", "config.toml"), `[mcp_servers.home-codex]\ncommand = "x"\n`);
    write(at(".claude.json"), json({ mcpServers: { "home-claude": { command: "x" } } }));
    write(at(".kiro", "settings", "mcp.json"), json({ mcpServers: { "home-kiro": { command: "x" } } }));
    write(at("custom-codex", "config.toml"), `[mcp_servers.custom-codex]\ncommand = "x"\n`);
    write(at("custom-claude", ".claude.json"), json({ mcpServers: { "custom-claude": { command: "x" } } }));
    write(at("custom-kiro", "settings", "mcp.json"), json({ mcpServers: { "custom-kiro": { command: "x" } } }));

    const saved = { CODEX_HOME: process.env.CODEX_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, KIRO_HOME: process.env.KIRO_HOME };
    process.env.CODEX_HOME = at("decoy");
    process.env.CLAUDE_CONFIG_DIR = at("decoy");
    process.env.KIRO_HOME = at("decoy");
    try {
      const found = findImportableConnectors(opts({
        env: { CODEX_HOME: at("custom-codex"), CLAUDE_CONFIG_DIR: at("custom-claude"), KIRO_HOME: at("custom-kiro") },
      }));
      expect(found.map(c => c.name)).toEqual(["custom-claude", "custom-codex", "custom-kiro"]);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("ignores malformed, non-regular and oversized files without throwing, and keeps the readable ones", () => {
    write(at(".claude.json"), "{ not json");
    write(at(".codex", "config.toml"), `[mcp_servers.broken\ncommand = `);
    write(at(".kiro", "settings", "mcp.json"), json({ mcpServers: { huge: { command: "x" } }, pad: "a".repeat(4 * 1024 * 1024) }));
    mkdirSync(at(".config", "muse", "settings.json"), { recursive: true });
    write(at("work", "app", ".kiro", "settings", "mcp.json"), json({ mcpServers: { ok: { command: "ok-mcp" } } }));

    const found = findImportableConnectors(opts({ workspaces: [at("work", "app")] }));
    expect(found.map(c => c.key)).toEqual([`kiro:workspace:${at("work", "app")}:ok`]);
  });

  it("follows a symlinked config file", () => {
    write(at("real", "claude.json"), json({ mcpServers: { linked: { command: "x" } } }));
    symlinkSync(at("real", "claude.json"), at(".claude.json"));

    expect(keysOf(findImportableConnectors(opts()))).toEqual(["claude:user:linked"]);
  });

  it("orders by source, then user before local or workspace scopes, then name", () => {
    write(at(".claude.json"), json({
      mcpServers: { b: { command: "x" } },
      projects: { "/z": { mcpServers: { zz: { command: "x" } } }, "/a": { mcpServers: { aa: { command: "x" } } } },
    }));
    write(at(".codex", "config.toml"), `[mcp_servers.c]\ncommand = "x"\n`);
    write(at(".kiro", "settings", "mcp.json"), json({ mcpServers: { d: { command: "x" } } }));
    write(at("work", "app", ".kiro", "settings", "mcp.json"), json({ mcpServers: { e: { command: "x" } } }));
    write(at(".config", "muse", "settings.json"), json({ mcpServers: { f: { command: "x" } } }));

    const found = findImportableConnectors(opts({ workspaces: [at("work", "app")] }));
    expect(keysOf(found)).toEqual([
      "claude:user:b",
      "claude:local:/a:aa",
      "claude:local:/z:zz",
      "codex:user:c",
      "kiro:user:d",
      `kiro:workspace:${at("work", "app")}:e`,
      "muse:user:f",
    ]);
  });

  it("writes nothing", () => {
    write(at(".claude.json"), json({ mcpServers: { wiki: { command: "npx", env: { TOKEN: "t" } } } }));
    write(at(".codex", "config.toml"), `[mcp_servers.docs]\nurl = "https://d.example/mcp"\n`);
    write(at(".kiro", "settings", "mcp.json"), json({ mcpServers: { gh: { command: "gh" } } }));
    write(at(".config", "muse", "settings.json"), json({ mcpServers: { notes: { command: "n" } } }));
    const before = snapshot(home);

    findImportableConnectors(opts({ workspaces: [at("work")] }));

    expect(snapshot(home)).toEqual(before);
  });
});
