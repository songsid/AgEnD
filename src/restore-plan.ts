import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
import Database from "better-sqlite3";
import { loadYamlKeepingIds } from "./yaml-id-safe.js";
import { claudeProjectKey, newestClaudeSession } from "./backend/claude-code.js";
import { checkResumeId, findExactCwdCodexSession, newestResumableRollout } from "./backend/codex-session-lookup.js";
import { CREDENTIAL_HOMES, instanceCredentialProfile, isCredentialProfileName } from "./backend/credential-profile.js";
import { CLAUDE_USAGE_PROFILE_FOLDER } from "./usage/claude-usage-signin.js";
import { kasBucket } from "./backend/kiro-kas-store.js";
import { readKiroLedger, kiroLedgerPath } from "./backend/kiro-engine-ledger.js";
import { kiroOwnedConversation } from "./backend/kiro-identity.js";
import { readKiroV3Identity } from "./backend/kiro-v3-identity.js";
import { museSessionDirs } from "./backend/muse.js";
import { selectedGeneralHostSession } from "./general-binding.js";
import { CHAT_COPY_FILE, chatCopyAfterRestore } from "./web-chat-copy.js";

// Only fixed, non-sensitive details belong in the CLI integrity message.
export class ArchiveDetail extends Error {}

const settings = new Set([
  "fleet.yaml", ".env", "classicBot.yaml", "scheduler.db", "delivery-outbox.db", "events.db",
  "search.db", "profiles.db", "reply-buttons.db", "prompts.db", "config-history.db",
  "host-monitoring.sqlite", "claude-usage-signin.json", "codex-host-selection.json", "web-sessions.json", "web-authority.json", "web-devices.json", "web-chat-copy.json",
  "web-authorizations.json", "web-authorization-cards.json", "web-seen-users.json", "web-pins.json",
  "web-remote-access.json", "muse-door-tokens.json", "kiro-engine-ledger.json", "hub-member-invalidate.pending",
]);
const stores = new Set(["credential-vault", "agent-secrets", "secret-keys", "secret-migrations",
  "connectors", "hub-member", "access", "general-bindings", "kiro-identity", "kiro-v3", "assistant-inbox"]);
const logins = new Set([".claude.json", ".claude/.credentials.json", ".claude/.claude.json", ".codex/auth.json",
  ".grok/auth.json", ".config/muse/auth.json", ".local/share/opencode/auth.json",
  ".gemini/antigravity-cli/antigravity-oauth-token"]);
const safe = (s: string) => !!s && s !== "." && s !== ".." && !/[\\/:\x00-\x1f]/.test(s);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function allowedStore(path: string): boolean {
  return /^(?:\.claude\/projects\/[a-zA-Z0-9_-]+\/[a-f0-9-]{36}(?:\.jsonl|\/.+)|\.codex\/(?:state_5\.sqlite|sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[\w.-]+\.jsonl)|\.gemini\/antigravity-cli\/(?:conversations\/[a-f0-9-]{36}\.db|cache\/last_conversations\.json))$/.test(path);
}

function loginFiles(cli: string): readonly string[] {
  if (cli === CLAUDE_USAGE_PROFILE_FOLDER) return [".credentials.json", ".claude.json"];
  if (!Object.hasOwn(CREDENTIAL_HOMES, cli)) return [];
  const spec = CREDENTIAL_HOMES[cli];
  if (spec.env === "CLAUDE_CONFIG_DIR") return [".credentials.json", ".claude.json"];
  if (spec.storeSubdir === "kiro-cli") return ["kiro-cli/data.sqlite3"];
  return spec.files;
}

// Both directions use the same closed set. Archive names never supply an absolute root.
export function restorePath(data: string, home: string, name: string): string {
  const [root, ...parts] = name.split("/");
  const path = parts.join("/");
  if (!parts.length || !parts.every(safe) || parts.some(s => /^(node_modules|logs?|\.git|\.worktrees)$|\.(sock|pid|log)$|-(shm|wal|journal)$/.test(s))) {
    throw new ArchiveDetail("Invalid restore path");
  }
  if (root === "fleet") {
    if (settings.has(path) || (parts.length > 1 && stores.has(parts[0])) || /^instances\/[^/]+\/session-id$/.test(path)) return join(data, ...parts);
    const [base, cli, profile, ...rest] = parts;
    if (/^cx\/[a-f0-9]{8}\/state_5\.sqlite$/.test(path)) return join(data, ...parts);
    if (base === "credential-profiles" && isCredentialProfileName(profile ?? "")) {
      const sub = rest.join("/");
      if (loginFiles(cli).includes(sub)) return join(data, ...parts);
      if (CREDENTIAL_HOMES[cli]?.env === "CLAUDE_CONFIG_DIR" && allowedStore(".claude/" + sub)) return join(data, ...parts);
      if (CREDENTIAL_HOMES[cli]?.kind === "launch-argument" && allowedStore(".gemini/antigravity-cli/" + sub)) return join(data, ...parts);
    }
  }
  if (root === "user" && (logins.has(path) || allowedStore(path)
      || /^\.local\/share\/(opencode\/opencode\.db|kiro-cli\/data\.sqlite3)$/.test(path)
      || /^\.kiro\/sessions\/(cli\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}\.(?:jsonl?|history)|[0-9a-f]{16}\/[\w-]+\/(messages\.jsonl|session\.json))$/.test(path)
      || /^\.grok\/sessions\/[^/]+\/[\w-]+\/.+/.test(path)
      || /^\.local\/share\/muse\/sessions\/\d{4}\/\d{2}\/\d{2}\/[a-f0-9-]{36}\/.+/.test(path))) return join(home, ...parts);
  throw new ArchiveDetail("Unsupported restore entry");
}

type Selector = "threads" | "conversations_v2" | "session";
export type Source = { path: string; bytes: number; database: boolean; filter?: Selector; ids?: Set<string>; json?: string };
type Instance = { backend?: string; working_directory?: string; runtime?: string; backend_options?: Record<string, Record<string, unknown>> };
type Agent = { name: string; cli: string; status: "included" | "conversation not included" };

export function planRestore(data: string, home: string) {
  const files = new Map<string, Source>();
  const agents: Agent[] = [];
  const dest = (key: string) => restorePath(data, home, key);
  function add(key: string, filter?: Selector): Source | undefined {
    if (files.has(key)) return files.get(key);
    const path = dest(key);
    if (!existsSync(path)) return;
    if (files.size >= 65536) throw new ArchiveDetail("Restore manifest exceeds limit");
    const st = lstatSync(path);
    if (!st.isFile() || st.nlink !== 1 || realpathSync(path) !== path) throw new Error("Restore input must be a regular file without links");
    const database = /\.(db|sqlite|sqlite3)$/.test(key);
    let bytes = st.size;
    if (database) for (const suffix of ["-wal", "-shm", "-journal"]) {
      const side = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (side && (!side.isFile() || side.nlink !== 1)) throw new ArchiveDetail("Unsafe SQLite sidecar");
      if (side && suffix !== "-shm") bytes += side.size;
    }
    const source = { path, bytes, database, filter, ids: filter ? new Set<string>() : undefined };
    files.set(key, source);
    return source;
  }
  function tree(key: string, path: string, depth = 0) {
    if (!existsSync(path)) return;
    if (depth > 32) throw new ArchiveDetail("Restore manifest exceeds limit");
    if (realpathSync(path) !== path) throw new Error("Restore refuses a folder reached through a link. Use the folder's real path.");
    for (const f of readdirSync(path, { withFileTypes: true })) {
      if (!safe(f.name) || /^(node_modules|logs?|cache|\.git|\.worktrees)$|\.(sock|pid|log)$|-(wal|shm|journal)$/.test(f.name)) continue;
      const child = key + "/" + f.name;
      if (f.isFile()) add(child);
      else if (f.isDirectory()) tree(child, join(path, f.name), depth + 1);
    }
  }
  for (const key of settings) add("fleet/" + key);
  // M-5444: an archive never holds the secret of the chat copies browsers keep, only who turned them off.
  const copies = files.get("fleet/" + CHAT_COPY_FILE);
  if (copies) {
    const json = chatCopyAfterRestore(readFileSync(copies.path, "utf8"), null);
    if (json === null) files.delete("fleet/" + CHAT_COPY_FILE); else files.set("fleet/" + CHAT_COPY_FILE, { ...copies, bytes: Buffer.byteLength(json), json });
  }
  for (const key of stores) tree("fleet/" + key, join(data, key));
  for (const key of logins) add("user/" + key);
  const profiles = join(data, "credential-profiles");
  for (const cli of [...Object.keys(CREDENTIAL_HOMES), CLAUDE_USAGE_PROFILE_FOLDER]) {
    const paths = loginFiles(cli);
    const base = join(profiles, cli);
    if (!existsSync(base)) continue;
    for (const dir of readdirSync(base, { withFileTypes: true })) {
      if (!dir.isDirectory() || !isCredentialProfileName(dir.name)) continue;
      for (const path of paths) add(`fleet/credential-profiles/${cli}/${dir.name}/${path}`, cli === "kiro-cli" ? "conversations_v2" : undefined);
    }
  }
  add("user/.local/share/kiro-cli/data.sqlite3", "conversations_v2");
  const config = loadYamlKeepingIds(readFileSync(dest("fleet/fleet.yaml"), "utf8")) as {
    instances: Record<string, Instance>; defaults?: Instance;
  };
  const indexes = new Map<string, Map<string, string>>();
  const ledger = readKiroLedger(kiroLedgerPath(data));
  const marker = (name: string) => `fleet/instances/${name}/session-id`;
  function select(name: string, written: Instance, cli: string): boolean {
    if (!safe(name) || (written.runtime ?? config.defaults?.runtime ?? "wsl") !== "wsl") return false;
    const cwd = written.working_directory || join(data, "workspaces", name);
    const profile = instanceCredentialProfile(written, config.defaults, cli);
    const base = profile ? `fleet/credential-profiles/${cli}/${profile}` : undefined;
    const instance = join(data, "instances", name);
    const file = dest(marker(name));
    const id = existsSync(file) && lstatSync(file).isFile() && realpathSync(file) === file && lstatSync(file).size <= 256
      ? readFileSync(file, "utf8").trim() : "";
    if (cli === "claude-code") {
      const prefix = (base ?? "user/.claude") + "/projects/" + claudeProjectKey(cwd);
      const folder = join(base ? data : home, prefix.slice(prefix.indexOf("/") + 1));
      const pin = selectedGeneralHostSession(instance, name, cli, cwd);
      const current = pin ?? (id ? newestClaudeSession(folder) : null);
      if (!current || !uuid.test(current)) return false;
      const transcript = prefix + "/" + current + ".jsonl";
      if (!existsSync(dest(transcript)) || !lstatSync(dest(transcript)).size || !add(transcript)) return false;
      tree(prefix + "/" + current, join(folder, current));
      return true;
    }
    if (cli === "codex") {
      // Codex prefers an existing per-instance database. A link to the shared
      // file is reconstructed by the backend, never stored as an archive link.
      const hash = createHash("sha256").update(instance).digest("hex").slice(0, 8);
      const local = "fleet/cx/" + hash + "/state_5.sqlite";
      const shared = "user/.codex/state_5.sqlite";
      const db = existsSync(dest(local)) && realpathSync(dest(local)) !== dest(shared) ? local : shared;
      if (existsSync(dest(db)) && realpathSync(dest(db)) !== dest(db)) return false;
      const dir = join(home, ".codex", "sessions");
      const pin = selectedGeneralHostSession(instance, name, cli, cwd);
      const found = existsSync(dest(db)) ? findExactCwdCodexSession(dest(db), cwd) : null;
      const wanted = pin ?? (found?.kind === "found" ? found.id : null);
      const check = wanted ? checkResumeId(dir, cwd, wanted) : null;
      const rollout = check ? (check.ok ? check.rollout : null) : newestResumableRollout(dir, cwd);
      if (!rollout || !add("user/.codex/sessions/" + relative(dir, rollout.path).split(sep).join("/"))?.bytes) return false;
      add(db, "threads")?.ids?.add(rollout.id);
      return true;
    }
    if (cli === "muse" && uuid.test(id)) {
      const dir = join(home, ".local/share/muse/sessions");
      const matches = museSessionDirs(dir).filter(path => path.endsWith(sep + id));
      if (matches.length !== 1) return false;
      const key = "user/" + relative(home, matches[0]).split(sep).join("/");
      if (!add(key + "/session.jsonl")?.bytes) return false;
      tree(key, matches[0]);
      return true;
    }
    if (cli === "grok" && uuid.test(id)) {
      const rel = ".grok/sessions/" + encodeURIComponent(cwd) + "/" + id;
      if (!add("user/" + rel + "/events.jsonl")?.bytes) return false;
      tree("user/" + rel, join(home, rel));
      return true;
    }
    if (cli === "antigravity") {
      const root = base ?? "user/.gemini/antigravity-cli";
      const index = root + "/cache/last_conversations.json";
      if (!existsSync(dest(index)) || realpathSync(dest(index)) !== dest(index)) return false;
      let map;
      try { map = JSON.parse(readFileSync(dest(index), "utf8")); } catch { return false; }
      if (!map || typeof map !== "object") return false;
      const current = map[cwd] ?? (existsSync(cwd) ? map[realpathSync(cwd)] : undefined);
      if (typeof current !== "string" || !uuid.test(current) || !add(root + "/conversations/" + current + ".db")) return false;
      const selected = indexes.get(index) ?? new Map<string, string>();
      selected.set(cwd, current);
      indexes.set(index, selected);
      return true;
    }
    switch (cli) {
    case "opencode":
    case "opencode2": {
      if (!/^ses_[a-zA-Z0-9]+$/.test(id)) return false;
      if (cli === "opencode2" && id.length !== 30) return false;
      const key = "user/.local/share/opencode/opencode.db";
      if (!existsSync(dest(key)) || realpathSync(dest(key)) !== dest(key)) return false;
      try {
        const db = new Database(dest(key), { readonly: true, fileMustExist: true });
        try {
          if (!db.prepare("SELECT 1 FROM session WHERE id=? AND directory=?").get(id, cwd)) return false;
        } finally { db.close(); }
      } catch { return false; }
      add(key, "session")!.ids!.add(id);
      return true;
    }
    }
    if (cli === "kiro-cli") {
      const ui = ledger[name]?.lastLaunch.ui;
      if (ui === "v3") {
        const v3 = readKiroV3Identity(name, data);
        if (v3.kind !== "owned" || !v3.claimHeld || v3.credentialProfile !== profile || !safe(v3.id)) return false;
        const key = "user/.kiro/sessions/" + kasBucket(cwd) + "/" + v3.id;
        return !!add(key + "/session.json") && !!add(key + "/messages.jsonl");
      }
      const engine = ui === "legacy" ? "v1" : "v2";
      const current = kiroOwnedConversation({ agendHome: data, instance: name, engine, workingDirectory: cwd, credentialProfile: profile }) ?? (!ui ? id : null);
      if (!current || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(current)) return false;
      if (engine === "v2") {
        const file = "user/.kiro/sessions/cli/" + current + ".json";
        if (!add(file)?.bytes) return false;
        add(file + "l");
        add(file.slice(0, -5) + ".history");
        return true;
      }
      const src = files.get((base ?? "user/.local/share") + "/kiro-cli/data.sqlite3");
      if (!src) return false;
      const db = new Database(src.path, { readonly: true, fileMustExist: true });
      try {
        if (!db.prepare("SELECT 1 FROM conversations_v2 WHERE conversation_id=? AND key=?").get(current, cwd)) return false;
      } finally { db.close(); }
      src.ids!.add(current);
      return true;
    }
    return false;
  }
  for (const [name, written] of Object.entries(config.instances)) {
    const cli = written?.backend ?? config.defaults?.backend ?? "claude-code";
    const included = select(name, written ?? {}, cli);
    if (included) add(marker(name));
    agents.push({ name, cli, status: included ? "included" : "conversation not included" });
  }
  for (const [key, selected] of indexes) {
    const json = JSON.stringify(Object.fromEntries(selected));
    files.set(key, { path: dest(key), bytes: Buffer.byteLength(json), database: false, json });
  }
  return { files, agents };
}
