/**
 * #5669 (M-4973): Per-agent Antigravity data folder (`<instanceDir>/agy-home`),
 * Codex-style symlinked `antigravity-oauth-token`, per-instance statusLine
 * conversation-ID capture, and one-time read-only migration from legacy
 * account folders.
 *
 * Security invariants:
 * - Neither `<instanceDir>/agy-home` nor the source account folder or its
 *   `antigravity-oauth-token` may be a symlink.
 * - Legacy account folders are strictly READ-ONLY during migration: zero
 *   writes, WAL checkpoints, renames, or deletes ever touch them.
 * - Token values are never logged, copied into markers, or surfaced in errors.
 */
import Database from "better-sqlite3";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  type Stats,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { AGY_TOKEN_NAME, antigravityTokenMeta, readAntigravityTokenFileText, sameAntigravityRefreshToken } from "../antigravity-store.js";
import { antigravityConversation } from "../antigravity-usage-scan.js";
import { sameAntigravityAccount } from "../claude-auth-status.js";
import { t } from "../locale.js";
import { ensureInstanceDir } from "../private-dir.js";
import { shellQuote } from "./types.js";

export const AGY_HOME_DIR_NAME = "agy-home";
export const AGY_MIGRATION_MARKER = ".agend-migrated-v1";
export const AGY_MIGRATION_HANDOVER_FILE = "agy-migration-handover.txt";
export const AGY_STATUSLINE_DATA_FILE = "agy-statusline.json";
export const AGY_STATUSLINE_SCRIPT_NAME = "agy-statusline.sh";
export const AGY_STATUSLINE_JS_NAME = "agy-statusline.cjs";
export const AGY_LAUNCH_ID_ENV = "AGEND_AGY_LAUNCH_ID";

export const AGY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_ANNOTATION_BYTES = 1 * 1024 * 1024;
const MAX_BRAIN_COPY_BYTES = 64 * 1024 * 1024;
const MAX_BRAIN_COPY_FILES = 2_000;

export function antigravityAgentHome(instanceDir: string): string {
  return join(instanceDir, AGY_HOME_DIR_NAME);
}

export function antigravityAgentConversationsDir(instanceDir: string): string {
  return join(instanceDir, AGY_HOME_DIR_NAME, "conversations");
}

function lstatOrNull(path: string): Stats | null {
  try { return lstatSync(path); } catch { return null; }
}

/** True iff `<folder>/antigravity-oauth-token` exists as a regular file (never a symlink). */
export function hasRealAntigravityTokenFile(folder: string): boolean {
  const st = lstatOrNull(join(folder, AGY_TOKEN_NAME));
  return !!st && st.isFile() && !st.isSymbolicLink();
}

/**
 * True iff `<instanceDir>/agy-home` is already an active per-agent folder
 * (migrated or holding conversations/token). Once an agent has adopted its
 * per-agent folder, signing out its account keeps it there rather than falling
 * back to the legacy shared account folder or system keyring.
 */
export function hasActiveAntigravityAgentHome(instanceDir: string): boolean {
  const home = antigravityAgentHome(instanceDir);
  const st = lstatOrNull(home);
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return false;
  if (lstatOrNull(join(home, AGY_MIGRATION_MARKER))) return true;
  if (lstatOrNull(join(home, AGY_TOKEN_NAME))) return true;
  const convDir = join(home, "conversations");
  const convSt = lstatOrNull(convDir);
  if (convSt?.isDirectory() && !convSt.isSymbolicLink()) {
    try {
      if (readdirSync(convDir).some(n => n.endsWith(".db"))) return true;
    } catch { /* unreadable */ }
  }
  return false;
}

/**
 * Whether this launch should use the per-agent `<instanceDir>/agy-home` folder.
 *
 * Keyring-only safety (#5669): if an agent has not adopted `agy-home` yet AND
 * its account folder has no real `antigravity-oauth-token` file (e.g. a desktop
 * host whose default login lives only in the OS keyring), keep the legacy
 * launch so a working agent never starts signed out.
 */
export function shouldUsePerAgentAntigravityHome(instanceDir: string, accountFolder: string): boolean {
  return hasRealAntigravityTokenFile(accountFolder) || hasActiveAntigravityAgentHome(instanceDir);
}

/** Create `<instanceDir>/agy-home` as a real 0700 directory; refuse if symlink. */
export function ensureAntigravityAgentHome(instanceDir: string): string {
  const home = antigravityAgentHome(instanceDir);
  const st = lstatOrNull(home);
  if (st?.isSymbolicLink()) {
    throw new Error(`Antigravity agent home is a symlink, so it is not isolated: ${home}`);
  }
  if (st && !st.isDirectory()) {
    throw new Error(`Antigravity agent home exists and is not a directory: ${home}`);
  }
  ensureInstanceDir(instanceDir);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const convDir = join(home, "conversations");
  const convSt = lstatOrNull(convDir);
  if (convSt?.isSymbolicLink()) {
    throw new Error(`Antigravity agent conversations directory is a symlink, so it is not isolated: ${convDir}`);
  }
  mkdirSync(convDir, { recursive: true, mode: 0o700 });
  chmodSync(convDir, 0o700);
  return home;
}

export interface LinkAuthResult {
  status: "linked" | "unchanged" | "unlinked_missing" | "recovered_replaced";
  /**
   * agy had replaced the link with a real file (M-5372). `renewed`: the same account's login, which agy only renewed (log
   * only). `moved`: the login of the account the agent used until a person chose this one (nothing to say). `other_account`:
   * a login of another account. `unconfirmed`: AgEnD can't tell, or the account has no login file.
   */
  replaced?: "renewed" | "moved" | "other_account" | "unconfirmed";
}

/** The text a launch owes for a replaced link: in the chat (`tell`), or for the log only. Null: nothing to say. */
export function replacedLoginText(replaced: LinkAuthResult["replaced"], agent: string): { text: string; tell: boolean } | null {
  if (replaced === "renewed") return { text: t("agy.login_renewed", agent), tell: false };
  if (replaced === "other_account") return { text: t("agy.login_other_account", agent), tell: true };
  return replaced === "unconfirmed" ? { text: t("agy.login_unconfirmed", agent), tell: true } : null;
}

const REPLACED_PREFIX = `${AGY_TOKEN_NAME}.replaced-`;
/** The account folder this agent's login link was last made for (a path, never a credential): what tells an account a person chose for the agent from one it was signed in to by hand. */
export const AGY_LINKED_ACCOUNT_FILE = ".agend-linked-account";

function readLinkedAccount(agyHome: string): string | null {
  const file = join(agyHome, AGY_LINKED_ACCOUNT_FILE), st = lstatOrNull(file);
  if (!st?.isFile() || st.size > 4096) return null;
  try { return readFileSync(file, "utf8").trim() || null; } catch { return null; }
}
function recordLinkedAccount(agyHome: string, accountFolder: string): void {
  const file = join(agyHome, AGY_LINKED_ACCOUNT_FILE), folder = resolve(accountFolder);
  if (readLinkedAccount(agyHome) === folder) return;
  try {
    const st = lstatOrNull(file);
    if (st) unlinkSync(file);   // never written through a link
    writeFileSync(file, `${folder}\n`, { mode: 0o600, flag: "wx" });
  } catch { /* best effort: without it a move is reported as before */ }
}

/** Whose login `file` is, against the account's own `source`: the address when both name one, else the refresh token. */
function compareAgyLogin(file: string, source: string): "same" | "other" | "unknown" {
  const mine = readAntigravityTokenFileText(file), shared = readAntigravityTokenFileText(source);
  if (typeof mine !== "string" || typeof shared !== "string") return "unknown";
  const account = sameAntigravityAccount(mine, shared);
  if (account !== null) return account ? "same" : "other";
  return sameAntigravityRefreshToken(mine, shared) ? "same" : "unknown";
}

/** Whether `source` holds a login that lasts at least as long as `file`'s: then `file` has nothing the account lacks. */
function sharedLoginIsNewer(file: string, source: string): boolean {
  const mine = readAntigravityTokenFileText(file), shared = readAntigravityTokenFileText(source);
  if (typeof mine !== "string" || typeof shared !== "string") return false;
  const a = antigravityTokenMeta(mine), b = antigravityTokenMeta(shared);
  return a.state === "ok" && b.state === "ok" && b.hasRefresh && a.expiresAt !== undefined && b.expiresAt !== undefined && b.expiresAt >= a.expiresAt;
}

/** M-5372: at most one set-aside copy (the newest), and none once the account's own login is confirmed as new. */
function pruneReplacedTokens(agyHome: string, source: string): void {
  let names: string[];
  try { names = readdirSync(agyHome).filter(name => name.startsWith(REPLACED_PREFIX)); } catch { return; }
  const age = (name: string): number => Number(name.slice(REPLACED_PREFIX.length)) || 0;
  names.sort((a, b) => age(b) - age(a));
  names.forEach((name, i) => {
    const path = join(agyHome, name), st = lstatOrNull(path);
    if (!st || !(st.isFile() || st.isSymbolicLink())) return;
    if (i === 0 && !(st.isFile() && compareAgyLogin(path, source) === "same" && sharedLoginIsNewer(path, source))) {
      if (st.isFile() && (st.mode & 0o077) !== 0) { try { chmodSync(path, 0o600); } catch { /* best effort */ } }
      return;
    }
    try { unlinkSync(path); } catch { /* best effort */ }
  });
}

/**
 * Point `<agyHome>/antigravity-oauth-token` at `<accountFolder>/antigravity-oauth-token`.
 *
 * Mirrors Codex's `linkAuthFile` (`src/backend/codex.ts`):
 * - Account folder and its token file must never be symlinks.
 * - If `agy` replaced the link with a real file, re-link to the account file. agy does
 *   that on every renewal of its login, so for an agent that ran longer than a login
 *   lasts it is the normal case (M-5372): the same account's login is only logged; any
 *   other is reported to the person. The file is kept as one
 *   `antigravity-oauth-token.replaced-<ts>` (0600) until the account's own is as new.
 * - If the account folder has no token file (e.g. signed out), remove any stale
 *   link so the agent never stays silently pointing at a previous account.
 */
export function linkAntigravityAuthFile(agyHome: string, accountFolder: string): LinkAuthResult {
  const homeSt = lstatOrNull(agyHome);
  if (!homeSt || !homeSt.isDirectory() || homeSt.isSymbolicLink()) {
    throw new Error(`Antigravity agent home is not a real directory: ${agyHome}`);
  }
  const acctSt = lstatOrNull(accountFolder);
  if (acctSt?.isSymbolicLink()) {
    throw new Error(`Antigravity account folder is a symlink, so it is not isolated: ${accountFolder}`);
  }
  const source = resolve(accountFolder, AGY_TOKEN_NAME);
  const sourceSt = lstatOrNull(source);
  if (sourceSt?.isSymbolicLink()) {
    throw new Error(`${AGY_TOKEN_NAME} in ${accountFolder} is a symlink, so this account is not isolated`);
  }

  const target = join(agyHome, AGY_TOKEN_NAME);
  const existing = lstatOrNull(target);
  const hasSource = !!sourceSt && sourceSt.isFile();
  let replaced: LinkAuthResult["replaced"];

  if (existing?.isSymbolicLink()) {
    let current = "";
    try { current = resolve(dirname(target), readlinkSync(target)); } catch { /* unreadable */ }
    if (current === source && hasSource) {
      pruneReplacedTokens(agyHome, source);
      recordLinkedAccount(agyHome, accountFolder);
      return { status: "unchanged" };
    }
    try { unlinkSync(target); } catch { /* raced */ }
  } else if (existing) {
    // agy (1.6.1, 1.6.3) renews its login a few minutes before it ends, about hourly: it writes a temp file and renames
    // it over the link. Set the file aside first, so a failure below never loses a login the account doesn't have.
    const whose = existing.isFile() && hasSource ? compareAgyLogin(target, source) : "unknown";
    const before = readLinkedAccount(agyHome);
    const left = before && before !== resolve(accountFolder) ? resolve(before, AGY_TOKEN_NAME) : null;
    replaced = whose === "same" ? "renewed"
      : left && existing.isFile() && compareAgyLogin(target, left) === "same" ? "moved"
      : whose === "other" ? "other_account" : "unconfirmed";
    const stranded = join(agyHome, `${REPLACED_PREFIX}${Date.now()}`);
    renameSync(target, stranded);
    if (existing.isFile()) {
      try { chmodSync(stranded, 0o600); } catch { /* best effort */ }
    }
    console.warn(`[agend] agy replaced ${AGY_TOKEN_NAME} in ${agyHome} with a real file (${replaced})`);
    if (replaced === "moved" && left) {
      // The account it left has a login as new in its own folder: no copy of it stays with an agent that no longer uses it.
      // Otherwise the agent's may be the only one that still works, so it is kept (gate ruling on #5823, 2026-12-23).
      if (sharedLoginIsNewer(stranded, left)) { try { unlinkSync(stranded); } catch { /* best effort */ } }
      else console.warn(`[agend] the account ${agyHome} was moved from has no login as new as the agent's: kept as ${basename(stranded)}`);
    }
  }
  pruneReplacedTokens(agyHome, source);

  if (!hasSource) {
    return { status: "unlinked_missing", ...(replaced ? { replaced } : {}) };
  }

  try {
    symlinkSync(source, target, "file");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  recordLinkedAccount(agyHome, accountFolder);
  return replaced ? { status: "recovered_replaced", replaced } : { status: "linked" };
}

/**
 * Write the per-instance Antigravity statusLine hook (`<instanceDir>/agy-statusline.sh`
 * invoking AgEnD's own Node binary on `<instanceDir>/agy-statusline.cjs`).
 *
 * Captures the validated `conversation_id` and `context_window.used_percentage`
 * into `<instanceDir>/agy-statusline.json` (0600, atomic rename) and prints
 * `Context N% used` on stdout so `/ctx` scraping continues unchanged.
 */
export function writeAgyStatusLineScript(instanceDir: string): string {
  ensureInstanceDir(instanceDir);
  const dataPath = join(instanceDir, AGY_STATUSLINE_DATA_FILE);
  const jsPath = join(instanceDir, AGY_STATUSLINE_JS_NAME);
  const shPath = join(instanceDir, AGY_STATUSLINE_SCRIPT_NAME);

  const js = [
    "const fs = require('node:fs');",
    `const outPath = ${JSON.stringify(dataPath)};`,
    "const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;",
    "let raw = '';",
    "process.stdin.on('data', c => { raw += c; });",
    "process.stdin.on('end', () => {",
    "  try {",
    "    const j = JSON.parse(raw);",
    "    const pctRaw = j && j.context_window ? j.context_window.used_percentage : 0;",
    "    const pct = typeof pctRaw === 'number' && Number.isFinite(pctRaw) ? pctRaw : 0;",
    "    const cid = typeof j?.conversation_id === 'string' && UUID_RE.test(j.conversation_id.trim()) ? j.conversation_id.trim() : null;",
    `    const launchId = process.env[${JSON.stringify(AGY_LAUNCH_ID_ENV)}] || null;`,
    "    const payload = { conversation_id: cid, context_window: { used_percentage: pct }, launch_id: launchId, updated_at: Date.now() };",
    "    const tmp = `${outPath}.${process.pid}.tmp`;",
    "    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });",
    "    try { fs.chmodSync(tmp, 0o600); } catch {}",
    "    fs.renameSync(tmp, outPath);",
    "    console.log('Context ' + Math.round(pct) + '% used');",
    "  } catch {}",
    "});",
    "",
  ].join("\n");

  const sh = [
    "#!/bin/bash",
    "# AgEnD-generated per-instance agy statusline — records conversation_id and prints Context N% used.",
    `exec ${shellQuote(process.execPath)} ${shellQuote(jsPath)}`,
    "",
  ].join("\n");

  writeFileSync(jsPath, js, { mode: 0o600 });
  chmodSync(jsPath, 0o600);
  writeFileSync(shPath, sh, { mode: 0o755 });
  chmodSync(shPath, 0o755);
  return shPath;
}

export function clearAgyStatusLineData(instanceDir: string): void {
  try { unlinkSync(join(instanceDir, AGY_STATUSLINE_DATA_FILE)); } catch { /* absent */ }
}

/**
 * Read this instance's recorded Antigravity conversation UUID.
 * Prefers live `<instanceDir>/agy-statusline.json` (when not filtered out by
 * `expectedLaunchId`), falling back to `<instanceDir>/session-id`.
 */
export function readRecordedAgyConversationId(instanceDir: string, expectedLaunchId?: string, requireLaunch = false): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(instanceDir, AGY_STATUSLINE_DATA_FILE), "utf8")) as {
      conversation_id?: unknown;
      launch_id?: unknown;
    };
    const launchMatches = requireLaunch ? !!expectedLaunchId && raw.launch_id === expectedLaunchId
      : !expectedLaunchId || !raw.launch_id || raw.launch_id === expectedLaunchId;
    if (launchMatches && typeof raw.conversation_id === "string") {
      const cid = raw.conversation_id.trim();
      if (AGY_UUID_RE.test(cid)) return cid;
    }
  } catch { /* absent or malformed */ }
  if (requireLaunch) return null;

  try {
    const sid = readFileSync(join(instanceDir, "session-id"), "utf8").trim();
    if (AGY_UUID_RE.test(sid)) return sid;
  } catch { /* absent */ }

  return null;
}

export function agyConversationDbExists(agyHome: string, conversationId: string): boolean {
  if (!AGY_UUID_RE.test(conversationId)) return false;
  const st = lstatOrNull(join(agyHome, "conversations", `${conversationId}.db`));
  return !!st && st.isFile() && !st.isSymbolicLink();
}

function normalizePath(p: string): string {
  const resolved = resolve(p);
  try { return realpathSync(resolved); } catch { return resolved; }
}

function isSharedWorkspace(workingDirectory: string, peerWorkingDirectories?: () => string[]): boolean {
  if (!peerWorkingDirectories) return false;
  const mine = normalizePath(workingDirectory);
  try {
    return peerWorkingDirectories().some(peer => peer && normalizePath(peer) === mine);
  } catch {
    return true; // fail safe: treat unreadable peer list as potentially shared
  }
}

/**
 * File times of one `<id>.db` and its `-wal`, taken BEFORE any database is opened (#5720): opening a WAL-mode database
 * leaves a fresh 0-byte `<id>.db-wal` beside it, so a time read after any open — this scan's or an earlier agent's —
 * says nothing about use. A 0-byte `-wal` carries no writes and never counts. null: not a regular `.db`, or its `-wal`
 * is a symlink or other non-file (skipped, as before).
 */
interface LegacyDbTimes { mtime: number; walMtime: number }
function legacyConversationDbTimes(dbPath: string): LegacyDbTimes | null {
  const st = lstatOrNull(dbPath);
  if (!st || !st.isFile() || st.isSymbolicLink()) return null;
  const walSt = lstatOrNull(`${dbPath}-wal`);
  if (walSt && (!walSt.isFile() || walSt.isSymbolicLink())) return null; // skip symlinked wal
  return { mtime: st.mtimeMs, walMtime: walSt && walSt.size > 0 ? walSt.mtimeMs : 0 };
}

/**
 * Read-only probe of one `<id>.db`: workspace path and best modification timestamp (ms), ranked only on times taken
 * before any open (#5720). The open is read-only (`query_only`); SQLite may still leave `-wal`/`-shm` files beside a
 * WAL-mode database (this build has no URI `immutable=1`), and those are exactly what the times above ignore.
 */
function inspectLegacyConversationDb(dbPath: string, times: LegacyDbTimes): { workspace: string | null; updatedAt: number } | null {
  let db: Database.Database | null = null;
  try {
    try {
      db = new Database(dbPath, { readonly: true, fileMustExist: true });
    } catch {
      // A WAL-mode DB in a read-only directory without an existing -shm file
      // cannot map -shm; retry with immutable=1 (still reads trajectory_metadata_blob).
      const uri = `file:${dbPath.replace(/%/g, "%25").replace(/\?/g, "%3F").replace(/#/g, "%23")}?mode=ro&immutable=1`;
      db = new Database(uri, { readonly: true, fileMustExist: true });
    }
    db.pragma("query_only = ON");
    const meta = db.prepare("SELECT data FROM trajectory_metadata_blob LIMIT 1").get() as { data?: Buffer } | undefined;
    const conv = antigravityConversation(meta?.data ?? null);
    let updatedAt = Math.max(conv.created ?? 0, times.mtime, times.walMtime);
    // Prefer internal step timestamps when available (steps.metadata field 1 is protobuf Timestamp)
    try {
      const last = db.prepare("SELECT metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx DESC LIMIT 1").get() as { metadata?: Buffer } | undefined;
      if (last?.metadata) {
        const stepTs = parseLeadingTimestampMs(last.metadata);
        if (stepTs !== null && stepTs > updatedAt) updatedAt = stepTs;
      }
    } catch { /* schema variation — fallback to created/mtime */ }
    return { workspace: conv.workspace, updatedAt };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * #5720: agy's own record of a working directory's last conversation, `<account>/cache/last_conversations.json`
 * (`{ "<cwd>": "<conversation id>" }`), for the directory as given or its real path. null: no record, or not an id.
 */
const MAX_LAST_CONVERSATIONS_BYTES = 1024 * 1024;
function agyLastConversationFor(sourceAccountFolder: string, workingDirectory: string): string | null {
  const file = join(sourceAccountFolder, "cache", "last_conversations.json");
  const st = lstatOrNull(file);
  if (!st || !st.isFile() || st.isSymbolicLink() || st.size > MAX_LAST_CONVERSATIONS_BYTES) return null;
  let table: unknown;
  try { table = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
  if (!table || typeof table !== "object" || Array.isArray(table)) return null;
  const keys = [workingDirectory, resolve(workingDirectory), normalizePath(workingDirectory)];
  for (const key of keys) {
    const id = Object.prototype.hasOwnProperty.call(table, key) ? (table as Record<string, unknown>)[key] : undefined;
    if (typeof id === "string" && AGY_UUID_RE.test(id)) return id;
  }
  return null;
}

/**
 * #5720: a subagent's conversation shares its parent's working directory, so a scan must not pick it. agy writes the
 * parent's invocation into the subagent's `brain/<id>/.system_generated/messages/*.json`: recipient this conversation,
 * `sourceMetadata.tool.toolCall.name` `invoke_subagent`, from another conversation. Plain files, read-only, bounded.
 */
const MAX_SUBAGENT_PROBE_FILES = 400;
const MAX_SUBAGENT_PROBE_BYTES = 256 * 1024;
function isAgySubagentConversation(sourceAccountFolder: string, id: string): boolean {
  const dir = join(sourceAccountFolder, "brain", id, ".system_generated", "messages");
  const dst = lstatOrNull(dir);
  if (!dst || !dst.isDirectory() || dst.isSymbolicLink()) return false;
  let names: string[];
  try { names = readdirSync(dir).filter(n => n.endsWith(".json")).slice(0, MAX_SUBAGENT_PROBE_FILES); } catch { return false; }
  for (const name of names) {
    const f = join(dir, name), fst = lstatOrNull(f);
    if (!fst || !fst.isFile() || fst.isSymbolicLink() || fst.size > MAX_SUBAGENT_PROBE_BYTES) continue;
    try {
      const m = JSON.parse(readFileSync(f, "utf8")) as { recipient?: unknown; sourceMetadata?: { tool?: { conversationId?: unknown; toolCall?: { name?: unknown } } } };
      const tool = m?.sourceMetadata?.tool;
      if (m?.recipient === id && tool?.toolCall?.name === "invoke_subagent" && typeof tool.conversationId === "string" && tool.conversationId !== id) return true;
    } catch { /* not a message file */ }
  }
  return false;
}

/** Parse protobuf field #1 Timestamp { #1 seconds, #2 nanos } if present at the top of `buf`. */
function parseLeadingTimestampMs(buf: Uint8Array): number | null {
  let i = 0;
  const varint = (): number | null => {
    let r = 0, mul = 1;
    for (let k = 0; k < 10 && i < buf.length; k++) {
      const b = buf[i++]!;
      r += (b & 0x7f) * mul; mul *= 128;
      if (b < 0x80) return r;
    }
    return null;
  };
  while (i < buf.length) {
    const key = varint();
    if (key === null) return null;
    const n = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) { if (varint() === null) return null; }
    else if (wire === 1) { if (i + 8 > buf.length) return null; i += 8; }
    else if (wire === 5) { if (i + 4 > buf.length) return null; i += 4; }
    else if (wire === 2) {
      const len = varint();
      if (len === null || i + len > buf.length) return null;
      const sub = buf.subarray(i, i + len); i += len;
      if (n === 1) {
        let j = 0, s = 0, ns = 0;
        const sv = (): number | null => {
          let r = 0, mul = 1;
          for (let k = 0; k < 10 && j < sub.length; k++) {
            const b = sub[j++]!;
            r += (b & 0x7f) * mul; mul *= 128;
            if (b < 0x80) return r;
          }
          return null;
        };
        while (j < sub.length) {
          const sk = sv();
          if (sk === null) break;
          const sn = Math.floor(sk / 8), sw = sk % 8;
          if (sw === 0) {
            const v = sv();
            if (v === null) break;
            if (sn === 1) s = v; else if (sn === 2) ns = v;
          } else if (sw === 1) j += 8;
          else if (sw === 5) j += 4;
          else if (sw === 2) { const l = sv(); if (l === null) break; j += l; }
          else break;
        }
        return s > 0 && ns <= 999_999_999 ? s * 1000 + Math.floor(ns / 1e6) : null;
      }
    } else return null;
  }
  return null;
}

/** Read-only copy of a regular file (never follows a symlink; copies strictly from the O_NOFOLLOW fd; bounded by maxBytes). */
function copyRegularFileNoFollow(src: string, dst: string, maxBytes?: number): boolean {
  const st = lstatOrNull(src);
  if (!st || !st.isFile() || st.isSymbolicLink()) return false;
  if (maxBytes !== undefined && st.size > maxBytes) return false;
  let srcFd: number | null = null;
  let dstFd: number | null = null;
  let wroteDst = false;
  try {
    srcFd = openSync(src, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const fst = fstatSync(srcFd);
    if (!fst.isFile() || (maxBytes !== undefined && fst.size > maxBytes)) return false;
    mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
    const dstSt = lstatOrNull(dst);
    if (dstSt?.isSymbolicLink()) return false;
    dstFd = openSync(
      dst,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    wroteDst = true;
    const buf = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      const n = readSync(srcFd, buf, 0, buf.length, null);
      if (n <= 0) break;
      total += n;
      if (maxBytes !== undefined && total > maxBytes) {
        throw new Error("source file grew beyond maxBytes during copy");
      }
      let off = 0;
      while (off < n) {
        off += writeSync(dstFd, buf, off, n - off);
      }
    }
    closeSync(dstFd); dstFd = null;
    chmodSync(dst, 0o600);
    return true;
  } catch {
    if (dstFd !== null) { try { closeSync(dstFd); } catch { /* ignore */ } dstFd = null; }
    if (wroteDst) { try { unlinkSync(dst); } catch { /* ignore */ } }
    return false;
  } finally {
    if (srcFd !== null) { try { closeSync(srcFd); } catch { /* ignore */ } }
    if (dstFd !== null) { try { closeSync(dstFd); } catch { /* ignore */ } }
  }
}

/** Bounded read-only recursive copy of `brain/<uuid>/` skipping symlinks. */
function copyBrainTreeBestEffort(srcRoot: string, dstRoot: string): void {
  const rootSt = lstatOrNull(srcRoot);
  if (!rootSt || !rootSt.isDirectory() || rootSt.isSymbolicLink()) return;
  let totalBytes = 0;
  let totalFiles = 0;
  const walk = (srcDir: string, dstDir: string) => {
    let entries;
    try { entries = readdirSync(srcDir, { withFileTypes: true }); } catch { return; }
    mkdirSync(dstDir, { recursive: true, mode: 0o700 });
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const s = join(srcDir, e.name), d = join(dstDir, e.name);
      if (e.isDirectory()) {
        walk(s, d);
      } else if (e.isFile()) {
        if (totalFiles >= MAX_BRAIN_COPY_FILES) return;
        const st = lstatOrNull(s);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        if (totalBytes + st.size > MAX_BRAIN_COPY_BYTES) continue;
        if (copyRegularFileNoFollow(s, d, MAX_BRAIN_COPY_BYTES - totalBytes)) {
          totalBytes += st.size;
          totalFiles++;
        }
      }
    }
  };
  try { walk(srcRoot, dstRoot); } catch { /* best effort */ }
}

/**
 * Copy `<srcDir>/<id>.db` (+ optional `-wal`) into private staging inside
 * `<dstConvDir>`, run `PRAGMA wal_checkpoint(TRUNCATE)` ONLY on the private
 * staging copy, verify readability, and atomically rename into place.
 * Source directory is NEVER written to.
 */
function snapshotAndCheckpointDb(srcConvDir: string, dstConvDir: string, id: string): void {
  mkdirSync(dstConvDir, { recursive: true, mode: 0o700 });
  const srcDb = join(srcConvDir, `${id}.db`);
  const srcWal = `${srcDb}-wal`;
  const tag = `.migrate-${process.pid}-${Date.now()}`;
  const stageDb = join(dstConvDir, `${tag}-${id}.db`);
  const stageWal = `${stageDb}-wal`;
  const stageShm = `${stageDb}-shm`;
  const finalDb = join(dstConvDir, `${id}.db`);

  const cleanupStage = () => {
    for (const p of [stageDb, stageWal, stageShm]) {
      try { unlinkSync(p); } catch { /* absent */ }
    }
  };

  try {
    if (!copyRegularFileNoFollow(srcDb, stageDb)) {
      throw new Error(`source DB unreadable or symlink: ${srcDb}`);
    }
    const walSt = lstatOrNull(srcWal);
    if (walSt) {
      if (!walSt.isFile() || walSt.isSymbolicLink()) {
        throw new Error(`source WAL is not a regular file: ${srcWal}`);
      }
      if (walSt.size > 0 && !copyRegularFileNoFollow(srcWal, stageWal)) {
        throw new Error(`source WAL unreadable or symlink: ${srcWal}`);
      }
    }

    // Open ONLY the private staging copy read-write to fold any copied WAL and verify integrity.
    const db = new Database(stageDb, { fileMustExist: true });
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
      db.pragma("journal_mode = DELETE");
      const check = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
      if (!check || check.n === 0) throw new Error("empty conversation database");
    } finally {
      db.close();
    }
    try { unlinkSync(stageWal); } catch { /* absent */ }
    try { unlinkSync(stageShm); } catch { /* absent */ }

    chmodSync(stageDb, 0o600);
    renameSync(stageDb, finalDb);
  } catch (err) {
    cleanupStage();
    throw err;
  }
}

export type AgyMigrationResult =
  | { status: "already_done" }
  | { status: "migrated"; conversationId: string; source: "recorded" | "agy-record" | "workspace" }
  | { status: "fresh"; reason: string; hadLegacyConversation: boolean };

export interface AgyMigrationOptions {
  instanceDir: string;
  agyHome: string;
  sourceAccountFolder: string;
  sourceProfile: string | null;
  workingDirectory: string;
  peerWorkingDirectories?: () => string[];
}

function writeMigrationMarker(agyHome: string, data: Record<string, unknown>): void {
  const marker = join(agyHome, AGY_MIGRATION_MARKER);
  const tmp = `${marker}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, ...data, at: Date.now() }, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, marker);
}

/**
 * M-5051 (#5720 follow-up, the leader's option A): an agent migrated before the #5722 fix may have been given the wrong
 * conversation by the old scan. True when its marker says `source: "workspace"`, agy's own record for its working
 * directory in the SOURCE account names a different conversation that exists there and is not a subagent's, the
 * workspace is not shared, and this notice has not been shown yet. Read-only; nothing is switched — the person decides.
 * Returns that recorded conversation id, or null.
 */
export function agyMigrationMismatch(opts: { agyHome: string; sourceAccountFolder: string; sourceProfile: string | null; workingDirectory: string; peerWorkingDirectories?: () => string[] }): string | null {
  const marker = readMigrationMarker(opts.agyHome);
  if (!marker || marker.migrated !== true || marker.source !== "workspace" || marker.mismatchNoticeShown === true) return null;
  if (typeof marker.conversationId !== "string") return null;
  // Prism on #5723: only against the account the migration came FROM — after a switch the current account's record is
  // about other conversations. Deferred, never marked, until the agent runs on that account again.
  if ((marker.sourceProfile ?? null) !== opts.sourceProfile) return null;
  if (isSharedWorkspace(opts.workingDirectory, opts.peerWorkingDirectories)) return null;
  const recorded = agyLastConversationFor(opts.sourceAccountFolder, opts.workingDirectory);
  if (!recorded || recorded === marker.conversationId) return null;
  // Prism on #5723: the same checks #5722's pick makes — a readable conversation for THIS workspace, not a subagent's.
  const dbPath = join(opts.sourceAccountFolder, "conversations", `${recorded}.db`);
  const times = legacyConversationDbTimes(dbPath);
  if (!times) return null;
  const info = inspectLegacyConversationDb(dbPath, times);
  if (!info?.workspace || normalizePath(info.workspace) !== normalizePath(opts.workingDirectory)) return null;
  if (isAgySubagentConversation(opts.sourceAccountFolder, recorded)) return null;
  return recorded;
}

/** The migration marker as an object, or null (missing, unreadable, or JSON that is not an object). */
function readMigrationMarker(agyHome: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(readFileSync(join(agyHome, AGY_MIGRATION_MARKER), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * M-5051: record that the mismatch notice was handed out, so it is shown once. The marker keeps every field it had,
 * its migration time and version included (Prism on #5723).
 */
export function markAgyMigrationMismatchNoticeShown(agyHome: string): void {
  const marker = readMigrationMarker(agyHome);
  if (!marker) return;
  try {
    const path = join(agyHome, AGY_MIGRATION_MARKER), tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...marker, mismatchNoticeShown: true }, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch { /* best effort: at worst the notice comes once more */ }
}

function writeMigrationHandover(instanceDir: string, reason: string, sourceProfile: string | null): void {
  const profileLabel = sourceProfile ?? "the default login";
  const text = [
    `Your Antigravity agent moved to its own private data folder so future account switches keep your conversation.`,
    `Your previous conversation from ${profileLabel} could not be carried over automatically (${reason}), so this is a fresh session.`,
    `Check your active task-board cards and git branch before continuing work.`,
  ].join("\n");
  try {
    const p = join(instanceDir, AGY_MIGRATION_HANDOVER_FILE);
    writeFileSync(p, text + "\n", { mode: 0o600 });
    chmodSync(p, 0o600);
  } catch { /* best effort */ }
}

/** Consume any pending one-time migration handover note (returns null if absent). */
export function consumeAgyMigrationHandover(instanceDir: string): string | null {
  const p = join(instanceDir, AGY_MIGRATION_HANDOVER_FILE);
  try {
    const text = readFileSync(p, "utf8").trim();
    try { unlinkSync(p); } catch { /* best effort */ }
    return text || null;
  } catch {
    return null;
  }
}

/**
 * One-time read-only migration from a legacy shared account folder into
 * `<instanceDir>/agy-home`.
 *
 * - Strictly read-only on `sourceAccountFolder`.
 * - Prefers this instance's recorded conversation ID (`agy-statusline.json` or
 *   `session-id`) when present in `sourceAccountFolder/conversations/`.
 * - Then agy's own record of the directory's last conversation
 *   (`cache/last_conversations.json`, #5720), then the newest matching
 *   `workingDirectory` — ranked on file times taken before any database is
 *   opened, a 0-byte `-wal` ignored, subagent conversations skipped — and both
 *   only when the workspace is not shared with another Antigravity agent.
 * - Never throws / never blocks launch: falls back to fresh start + handover
 *   note (only when a legacy conversation existed that could not be carried).
 */
export function migrateLegacyAntigravityConversation(opts: AgyMigrationOptions): AgyMigrationResult {
  const { instanceDir, agyHome, sourceAccountFolder, sourceProfile, workingDirectory, peerWorkingDirectories } = opts;
  if (lstatOrNull(join(agyHome, AGY_MIGRATION_MARKER))) return { status: "already_done" };

  const dstConvDir = join(agyHome, "conversations");
  if (lstatOrNull(dstConvDir)?.isDirectory()) {
    try {
      if (readdirSync(dstConvDir).some(n => n.endsWith(".db"))) {
        writeMigrationMarker(agyHome, { migrated: false, reason: "already_populated", sourceProfile });
        return { status: "already_done" };
      }
    } catch { /* proceed */ }
  }

  const srcSt = lstatOrNull(sourceAccountFolder);
  if (!srcSt || !srcSt.isDirectory() || srcSt.isSymbolicLink()) {
    writeMigrationMarker(agyHome, { migrated: false, reason: "no_source_folder", sourceProfile });
    return { status: "fresh", reason: "no_source_folder", hadLegacyConversation: false };
  }

  const srcConvDir = join(sourceAccountFolder, "conversations");
  const srcConvSt = lstatOrNull(srcConvDir);
  if (!srcConvSt || !srcConvSt.isDirectory() || srcConvSt.isSymbolicLink()) {
    writeMigrationMarker(agyHome, { migrated: false, reason: "no_source_conversations", sourceProfile });
    return { status: "fresh", reason: "no_source_conversations", hadLegacyConversation: false };
  }

  let chosenId: string | null = null;
  let chosenSource: "recorded" | "agy-record" | "workspace" | null = null;
  let hadLegacyConversation = false;

  // 1. Prefer recorded conversation ID when present in sourceAccountFolder/conversations/
  const recorded = readRecordedAgyConversationId(instanceDir);
  if (recorded) {
    hadLegacyConversation = true;
    const recDb = join(srcConvDir, `${recorded}.db`);
    const recSt = lstatOrNull(recDb);
    const recWalSt = lstatOrNull(`${recDb}-wal`);
    if (recSt?.isFile() && !recSt.isSymbolicLink() && (!recWalSt || (recWalSt.isFile() && !recWalSt.isSymbolicLink()))) {
      chosenId = recorded;
      chosenSource = "recorded";
    }
  }

  // 2. Fallback: agy's own last conversation for this working directory, then the newest DB matching it — both
  //    guarded against shared workspaces (agy's record names whichever agent used the directory last).
  if (!chosenId) {
    const shared = isSharedWorkspace(workingDirectory, peerWorkingDirectories);
    const mine = normalizePath(workingDirectory);
    let names: string[] = [];
    try { names = readdirSync(srcConvDir).filter(n => n.endsWith(".db")); } catch { /* unreadable */ }
    // #5720: every file time first, before any database is opened (an open leaves a fresh 0-byte -wal behind).
    const times = new Map<string, LegacyDbTimes>();
    for (const name of names) {
      const id = name.slice(0, -3);
      if (!AGY_UUID_RE.test(id)) continue;
      const t = legacyConversationDbTimes(join(srcConvDir, name));
      if (t) times.set(id, t);
    }

    const lastRecorded = shared ? null : agyLastConversationFor(sourceAccountFolder, workingDirectory);
    // Prism on #5722: agy's record can name a subagent's conversation too; that one falls through to the scan.
    if (lastRecorded && times.has(lastRecorded) && !isAgySubagentConversation(sourceAccountFolder, lastRecorded)) {
      const info = inspectLegacyConversationDb(join(srcConvDir, `${lastRecorded}.db`), times.get(lastRecorded)!);
      if (info?.workspace && normalizePath(info.workspace) === mine) {
        hadLegacyConversation = true;
        chosenId = lastRecorded;
        chosenSource = "agy-record";
      }
    }

    let best: { id: string; updatedAt: number } | null = null;
    for (const [id, t] of chosenId ? [] : times) {
      const info = inspectLegacyConversationDb(join(srcConvDir, `${id}.db`), t);
      if (!info?.workspace) continue;
      if (normalizePath(info.workspace) !== mine) continue;
      hadLegacyConversation = true;
      if (shared) break; // ambiguous owner — do not steal another agent's DB
      if (isAgySubagentConversation(sourceAccountFolder, id)) continue; // #5720: a subagent's, under its parent's cwd
      if (!best || info.updatedAt > best.updatedAt) best = { id, updatedAt: info.updatedAt };
    }

    if (shared) {
      writeMigrationMarker(agyHome, { migrated: false, reason: "shared_workspace", sourceProfile });
      if (hadLegacyConversation) writeMigrationHandover(instanceDir, "workspace is shared with another Antigravity agent", sourceProfile);
      return { status: "fresh", reason: "shared_workspace", hadLegacyConversation };
    }
    if (best && !chosenId) {
      chosenId = best.id;
      chosenSource = "workspace";
    }
  }

  if (!chosenId || !chosenSource) {
    const reason = recorded ? "recorded_conversation_missing" : "no_matching_conversation";
    writeMigrationMarker(agyHome, { migrated: false, reason, sourceProfile });
    if (hadLegacyConversation) writeMigrationHandover(instanceDir, reason, sourceProfile);
    return { status: "fresh", reason, hadLegacyConversation };
  }

  try {
    snapshotAndCheckpointDb(srcConvDir, dstConvDir, chosenId);
    // Best-effort read-only sidecars (never required for resume; skip symlinks)
    copyRegularFileNoFollow(
      join(sourceAccountFolder, "annotations", `${chosenId}.pbtxt`),
      join(agyHome, "annotations", `${chosenId}.pbtxt`),
      MAX_ANNOTATION_BYTES,
    );
    copyBrainTreeBestEffort(
      join(sourceAccountFolder, "brain", chosenId),
      join(agyHome, "brain", chosenId),
    );
    // Pin session-id so the first launch resumes with --conversation <chosenId>
    const sidPath = join(instanceDir, "session-id");
    writeFileSync(sidPath, chosenId, { mode: 0o600 });
    chmodSync(sidPath, 0o600);
    writeMigrationMarker(agyHome, { migrated: true, conversationId: chosenId, source: chosenSource, sourceProfile });
    console.info(`[agend] migrated Antigravity conversation ${chosenId} (${chosenSource}) from ${sourceProfile ?? "default"} into ${agyHome}`);
    return { status: "migrated", conversationId: chosenId, source: chosenSource };
  } catch (err) {
    const msg = (err as Error).message;
    console.warn(`[agend] Antigravity migration failed for ${chosenId}; starting fresh: ${msg}`);
    writeMigrationMarker(agyHome, { migrated: false, reason: "copy_failed", error: msg, sourceProfile });
    writeMigrationHandover(instanceDir, `copy failed: ${msg}`, sourceProfile);
    return { status: "fresh", reason: "copy_failed", hadLegacyConversation: true };
  }
}

/** Check if `<instanceDir>/agy-home/conversations` exists as a real directory (not symlink). */
export function existingAntigravityAgentConversationsDir(instanceDir: string): string | undefined {
  const home = antigravityAgentHome(instanceDir);
  const hst = lstatOrNull(home);
  if (!hst || !hst.isDirectory() || hst.isSymbolicLink()) return undefined;
  const conv = join(home, "conversations");
  const cst = lstatOrNull(conv);
  if (!cst || !cst.isDirectory() || cst.isSymbolicLink()) return undefined;
  return conv;
}

/** Check whether `agy-home` exists as a real directory (even before first conversation is created). */
export function existingAntigravityAgentHome(instanceDir: string): string | undefined {
  const home = antigravityAgentHome(instanceDir);
  const hst = lstatOrNull(home);
  if (!hst || !hst.isDirectory() || hst.isSymbolicLink()) return undefined;
  return home;
}

/** Check whether `statSync` reports a directory at `p`. */
export function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}
