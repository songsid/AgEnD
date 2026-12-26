import { createHash } from "node:crypto";
import { z } from "zod";
import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { AgentSecretStore } from "./agent-secret-store.js";
import { beforeSecretStore } from "./older-version-secrets.js";
import { AgentSecretError, ownerOnly, SECRETS_DIR, validSecretName, validSecretValue } from "./agent-secrets.js";
import { checkedSecretPath, readSecretBytes, secretDirectory, syncSecretDirectory, writeSecretBytes } from "./agent-secret-files.js";
import { getLocale, t } from "./locale.js";
import { localSecretWorkspaces, type AgentSecretEntries } from "./agent-secret-target.js";

const README = "AgEnD moved these secrets out of the workspace. Use `agend secret list` and `agend secret exec` in the agent's session. Older AgEnD versions require the secrets to be entered again.\n";

const RECEIPT_LIMIT = 1024 * 1024;
const DONE = Buffer.from("complete-v1\n");
const pending = z.strictObject({
  v: z.literal(1), recipients: z.string(),
  files: z.array(z.strictObject({ name: z.string().refine(validSecretName), identity: z.string() })),
});
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
function identity(path: string): string | null {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return st ? [st.dev, st.ino, st.size, st.ctimeNs].join(":") : null;
}

// Only Fleet startup (after update commit) writes receipts. Persist the original
// file set before the first copy, so retries cannot pick up later workspace files.
function originals(receipt: string, legacy: string, recipients: string) {
  const saved = readSecretBytes(receipt, RECEIPT_LIMIT);
  if (saved?.equals(DONE)) return [];
  const exists = secretDirectory(legacy, false);
  if (saved) {
    const batch = pending.parse(JSON.parse(saved.toString("utf8")));
    if (!exists || batch.recipients !== recipients) throw new AgentSecretError("folder");
    return batch.files;
  }
  const files = [];
  // Older releases wrote this exact notice only after a successful move.
  if (exists && readSecretBytes(join(legacy, ".README"), 4096)?.toString("utf8") !== README) {
    for (const name of readdirSync(legacy).filter(validSecretName)) {
      const stamp = identity(join(legacy, name));
      if (stamp) files.push({ name, identity: stamp });
    }
  }
  const bytes = files.length ? Buffer.from(JSON.stringify({ v: 1, recipients, files })) : DONE;
  if (bytes.length > RECEIPT_LIMIT) throw new AgentSecretError("folder");
  writeSecretBytes(receipt, bytes, true);
  return files;
}

/**
 * One plaintext file into every agent's store, then removed: read twice around the copies, and only while it is the file
 * that was listed. False: it is already gone (every copy was verified before it was removed).
 */
function moveFile(legacy: string, name: string, expected: string, take: (value: string) => void): boolean {
  const path = join(legacy, name), current = identity(path);
  if (current === null) return false;
  if (current !== expected) throw new AgentSecretError("folder");
  const st = checkedSecretPath(path, "file");
  const data = readSecretBytes(path, 16 * 1024);
  if (!st || !data) throw new AgentSecretError("folder");
  try {
    const value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    if (identity(path) !== expected || !validSecretValue(value)) throw new AgentSecretError("invalid_value");
    take(value);
    const same = readSecretBytes(path, 16 * 1024);
    try {
      const live = checkedSecretPath(path, "file");
      if (!same?.equals(data) || live?.ino !== st.ino || live.dev !== st.dev) throw new AgentSecretError("folder");
      unlinkSync(path);
      syncSecretDirectory(legacy);
    } finally { same?.fill(0); }
    return true;
  } finally { data.fill(0); }
}

function workspaceGroups(instances: AgentSecretEntries): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const [agent, root] of localSecretWorkspaces(instances)) groups.set(root, [...(groups.get(root) ?? []), agent]);
  return groups;
}
const recipientsOf = (agents: readonly string[], instances: AgentSecretEntries): string => digest(JSON.stringify([...agents].sort().map(name => [name, instances[name]?.agent_nonce])));

/** Secret files of one folder that no further start can move (M-5562): for the owner, by name. */
export interface UnmovedSecrets {
  agents: string[]; folder: string; names: string[];
  /** Another account on this computer can read one of them. */
  open: boolean;
  /** Call once the owner has been told: the same files are not told again. A notice twice is better than none. */
  told(): void;
}

const NAMES_TOLD = 10;
/** The owner's message: which agent, which secrets (never a value), where, what to do. */
export function unmovedSecretsNotice({ agents, folder, names, open }: Pick<UnmovedSecrets, "agents" | "folder" | "names" | "open">): string {
  const sep = t("older.secrets.sep"), more = names.length - NAMES_TOLD, gap = getLocale() === "zh-TW" ? "" : " ";
  const shown = names.slice(0, NAMES_TOLD).join(sep) + (more > 0 ? `${gap}${t("secrets.unmoved.more", more)}` : "");
  const one = names.length === 1;
  return `🔒 ${t(one ? "secrets.unmoved.one" : "secrets.unmoved.many", agents.join(sep), shown, folder, names.length)}${open ? `\n${t(one ? "secrets.unmoved.open.one" : "secrets.unmoved.open.many")}` : ""}`;
}

/** Whether this file can never be moved as the one that was listed. Not for a read that only failed this time. */
function unmovable(path: string, listed: string | null): boolean {
  try {
    const st = checkedSecretPath(path, "file");
    if (!st) return false;
    if (listed !== null && identity(path) !== listed) return true;   // changed since: also by making it owner-only now
    const data = readSecretBytes(path, 16 * 1024);
    try { return !data || !validSecretValue(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data)); }
    finally { data?.fill(0); }
  } catch (error) { return error instanceof AgentSecretError || error instanceof TypeError; }   // TypeError: not UTF-8
}

/**
 * What stays behind in a folder whose move didn't finish, only looked at: nothing here reads a value on, moves a file or
 * changes the list. A folder that isn't this account's own is left alone.
 */
function unmovedSecrets(legacy: string, receipt: string, agents: string[], recipients: string, since: bigint | null = null): UnmovedSecrets | null {
  const dir = lstatSync(legacy, { throwIfNoEntry: false }), uid = process.getuid?.();
  if (!dir?.isDirectory() || (uid !== undefined && dir.uid !== uid)) return null;
  const saved = readSecretBytes(receipt, RECEIPT_LIMIT), list = saved && !saved.equals(DONE) ? pending.parse(JSON.parse(saved.toString("utf8"))) : null;
  const whole = !ownerOnly(dir) || (list !== null && list.recipients !== recipients);   // then none of them can be
  const files = list ? list.files : readdirSync(legacy).filter(validSecretName).map(name => ({ name, identity: null }));
  let open = false;
  const names = files.filter(f => {
    const path = join(legacy, f.name), st = lstatSync(path, { throwIfNoEntry: false });
    if (!st || !(whole || unmovable(path, f.identity))) return false;
    // Of that trip: this account's own plain file, changed since.
    if (since !== null && (!st.isFile() || (uid !== undefined && st.uid !== uid) || lstatSync(path, { bigint: true }).ctimeNs <= since)) return false;
    open ||= st.isFile() && (st.mode & 0o044) !== 0 && (dir.mode & 0o011) !== 0;
    return true;
  }).map(f => f.name).sort();
  const toldPath = `${receipt}.unmoved`, now = names.length ? digest(JSON.stringify([[...agents].sort(), names])) : "";
  if (now === (readSecretBytes(toldPath, 128)?.toString("utf8") ?? "")) return null;
  const told = () => writeSecretBytes(toldPath, Buffer.from(now), true);
  if (!names.length) { told(); return null; }
  return { agents, folder: legacy, names, open, told };
}

/** Copy to every agent sharing the workspace before removing the only plaintext copy. */
export function migrateAgentSecrets(home: string, instances: AgentSecretEntries): {
  moved: Map<string, string[]>;
  retained: string[][];
  shared: string[][];
  unmoved: UnmovedSecrets[];
} {
  const groups = workspaceGroups(instances);
  const moved = new Map<string, string[]>(), retained: string[][] = [], shared: string[][] = [], unmoved: UnmovedSecrets[] = [];
  for (const [root, agents] of groups) {
    const legacy = join(root, SECRETS_DIR), receipts = join(home, "secret-migrations"), receipt = join(receipts, digest(root)), recipients = recipientsOf(agents, instances);
    let failed = false, migrated = false;
    try {
      secretDirectory(receipts, true);
      const entries = originals(receipt, legacy, recipients);
      if (!entries.length) continue;
      for (const { name, identity: expected } of entries) {
        try {
          if (!moveFile(legacy, name, expected, value => { for (const agent of agents) new AgentSecretStore(home, agent, [...groups.keys()]).migrate(name, value); })) continue;
          for (const agent of agents) moved.set(agent, [...(moved.get(agent) ?? []), name]);
          migrated = true;
        } catch { failed = true; }
      }
      if (!failed) {
        writeSecretBytes(join(legacy, ".README"), Buffer.from(README), true);
        writeSecretBytes(receipt, DONE, true);
      }
    } catch { failed = true; }
    if (failed) {
      retained.push(agents);
      try { const left = unmovedSecrets(legacy, receipt, agents, recipients); if (left) unmoved.push(left); } catch { /* it can't be looked at: only the log's line */ }
    }
    if (migrated && agents.length > 1) shared.push(agents);
  }
  return { moved, retained, shared, unmoved };
}

// ── M-5524: back on an older version for a while, and then here again ──
// The one-time move above stays one-time (M-4462): a file that turns up in a working folder later is never imported. Only a
// trip `agend rollback` itself recorded opens that door again, once per folder, and only for files changed since.

const TRIP_FILE_LIMIT = 4096;
const tripFile = z.strictObject({ from: z.string(), to: z.string(), closedAt: z.string() });
const tripState = z.strictObject({ v: z.literal(1), trip: z.number().int(), done: z.boolean(), recipients: z.string(), files: pending.shape.files });
/** M-5531: listed files that can never come in, as they were when they were given up, and whether the owner has heard. A file of its own: 2.5.0 refuses a trip state with anything more in it. */
const givenUp = z.strictObject({ v: z.literal(1), files: z.array(z.strictObject({ name: z.string().refine(validSecretName), identity: z.string(), told: z.boolean() })) });

/**
 * When this computer went from 2.5 or later back to a version before it, as `agend rollback` wrote it down (tmux-rollback.ts,
 * in AGEND_HOME, beside the store's own key). Null: no such trip, or a record that isn't exactly that.
 */
export function tripBefore25(home: string, now = Date.now()): number | null {
  try {
    const path = join(home, "rollback.json"), st = lstatSync(path);
    if (!st.isFile() || st.size > TRIP_FILE_LIMIT || (process.getuid && st.uid !== process.getuid())) return null;
    const { from, to, closedAt } = tripFile.parse(JSON.parse(readFileSync(path, "utf8")));
    const at = Date.parse(closedAt);
    if (!/^v?\d+\.\d+\.\d/.test(from) || beforeSecretStore(from) || !beforeSecretStore(to)) return null;
    return Number.isFinite(at) && new Date(at).toISOString() === closedAt && at <= now ? at : null;
  } catch { return null; }
}

/** The files with a secret's name still lying in a working folder, whatever they are. */
function leftFiles(legacy: string): { name: string; identity: string }[] {
  if (!secretDirectory(legacy, false)) return [];
  return readdirSync(legacy).filter(validSecretName).sort().flatMap(name => { const stamp = identity(join(legacy, name)); return stamp ? [{ name, identity: stamp }] : []; });
}

export interface SecretTripResult {
  /** Per agent, what came in from the older version: names only. */
  taken: Map<string, { added: string[]; replaced: string[] }>;
  retained: string[][];
  /** Listed files that can never come in: for the owner, by name, until told() (M-5531). */
  unmoved: UnmovedSecrets[];
  /** Folders with secret files AgEnD doesn't use, each set of files told once. */
  unread: { agents: string[]; folder: string; count: number }[];
}

/** After `migrateAgentSecrets`, on every Fleet start. `trip`: tripBefore25(home). */
export function takeSecretsAfterTrip(home: string, instances: AgentSecretEntries, trip: number | null): SecretTripResult {
  const groups = workspaceGroups(instances), receipts = join(home, "secret-migrations");
  const result: SecretTripResult = { taken: new Map(), retained: [], unmoved: [], unread: [] };
  for (const [root, agents] of groups) {
    const legacy = join(root, SECRETS_DIR), receipt = join(receipts, digest(root)), statePath = `${receipt}.trip`, toldPath = `${receipt}.unread`, givenPath = `${receipt}.given-up`;
    const given = () => { const saved = readSecretBytes(givenPath, RECEIPT_LIMIT); return saved ? givenUp.parse(JSON.parse(saved.toString("utf8"))).files : []; };
    const saveGiven = (files: ReturnType<typeof given>) => writeSecretBytes(givenPath, Buffer.from(JSON.stringify({ v: 1, files })), true);
    try {
      // The first move comes first: while its own list is unfinished, nothing else is taken from this folder.
      if (!secretDirectory(receipts, false) || !readSecretBytes(receipt, RECEIPT_LIMIT)?.equals(DONE)) continue;
      const recipients = recipientsOf(agents, instances);
      const save = (state: z.infer<typeof tripState>) => { const bytes = Buffer.from(JSON.stringify(state)); if (bytes.length > RECEIPT_LIMIT) throw new AgentSecretError("folder"); writeSecretBytes(statePath, bytes, true); };
      // An interrupted list is finished before another trip's is made. Each trip opens each folder once.
      for (;;) {
        const saved = readSecretBytes(statePath, RECEIPT_LIMIT);
        let state = saved ? tripState.parse(JSON.parse(saved.toString("utf8"))) : null;
        if (!state || state.done) {
          if (trip === null || (state && state.trip >= trip)) break;
          const since = BigInt(trip) * 1_000_000n;
          const files = leftFiles(legacy).filter(f => { const st = lstatSync(join(legacy, f.name), { bigint: true, throwIfNoEntry: false }); return !!st && st.isFile() && st.ctimeNs > since; });
          save(state = { v: 1, trip, done: false, recipients, files });
        }
        // The list was made for other agents: nothing of it comes in any more.
        const whole = state.recipients !== recipients, again: typeof state.files = [], never: string[] = [];
        for (const { name, identity: expected } of state.files) {
          const outcome = new Map<string, "added" | "replaced" | "same">();
          if (whole) { never.push(name); continue; }
          try { moveFile(legacy, name, expected, value => { for (const agent of agents) outcome.set(agent, new AgentSecretStore(home, agent, [...groups.keys()]).adopt(name, value)); }); }
          catch { if (unmovable(join(legacy, name), expected)) never.push(name); else again.push({ name, identity: expected }); }
          for (const [agent, how] of outcome) {
            if (how === "same") continue;
            const taken = result.taken.get(agent) ?? { added: [], replaced: [] };
            taken[how].push(name); result.taken.set(agent, taken);
          }
        }
        // Written down before they leave the list: a crash in between tells them twice, never not at all.
        const lost = never.flatMap(name => { const stamp = identity(join(legacy, name)); return stamp ? [{ name, identity: stamp, told: false }] : []; });
        if (lost.length) saveGiven([...given().filter(g => !never.includes(g.name)), ...lost]);
        save({ ...state, done: !again.length, files: again });
        if (again.length) throw new AgentSecretError("folder");
      }
    } catch {
      result.retained.push(agents);
      // Others can read the folder, so the trip's list can't be made (M-5574). What was entered since is told by name; nothing is read or moved.
      // Not if they can write to it: a file in there may be theirs, and the owner must not be advised to save it. Then only the log's line.
      try {
        const saved = readSecretBytes(statePath, RECEIPT_LIMIT), state = saved ? tripState.parse(JSON.parse(saved.toString("utf8"))) : null, dir = lstatSync(legacy, { throwIfNoEntry: false });
        if (trip !== null && dir && !ownerOnly(dir) && (dir.mode & 0o022) === 0 && (!state || (state.done && state.trip < trip))) {
          const left = unmovedSecrets(legacy, receipt, agents, recipientsOf(agents, instances), BigInt(trip) * 1_000_000n);
          if (left) result.unmoved.push(left);
        }
      } catch { /* it can't be looked at: only the log's line */ }
    }
    // Whatever is left is not used by AgEnD, with or without a trip: said once for this set of files.
    try {
      if (!secretDirectory(receipts, false) || !readSecretBytes(receipt, RECEIPT_LIMIT)?.equals(DONE)) continue;
      const left = leftFiles(legacy), told = readSecretBytes(toldPath, 128)?.toString("utf8") ?? "";
      const named = given().filter(g => left.some(f => f.name === g.name && f.identity === g.identity)), news = named.filter(g => !g.told);
      // `open` is false: a folder others can enter isn't looked into here at all (leftFiles).
      if (news.length) result.unmoved.push({ agents, folder: legacy, names: news.map(g => g.name).sort(), open: false, told: () => saveGiven(named.map(g => ({ ...g, told: true }))) });
      const now = left.length ? digest(JSON.stringify(left)) : "";
      if (now === told) continue;
      writeSecretBytes(toldPath, Buffer.from(now), true);
      const count = left.length - named.length;   // those named above are not counted once more
      if (count) result.unread.push({ agents, folder: legacy, count });
    } catch { /* a folder that isn't AgEnD's own any more: nothing is read there, so nothing is said of it */ }
  }
  return result;
}
