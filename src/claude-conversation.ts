/**
 * M-5961: an agent's Claude conversation is one file, and AgEnD keeps one record of which: account, folder, id. The recorded
 * file is the agent's conversation by definition; a copy of it elsewhere, or another conversation of the folder, never is.
 *
 *  - AgEnD chooses the id of every new conversation and writes it down before the launch, so it knows the file without being told.
 *  - settle: what the last launch left, once its CLI has stopped (and at checkpoints while it runs).
 *  - planStart: what a start on an account does. Only a start copies.
 *  - noteLaunch: what a launch does. It follows the record and decides nothing.
 *
 * The record, `session-id` and the status line are files the agent can write: every account and id from them is checked, and
 * a path is only ever computed here.
 */
import { accessSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { InFlightTurnMarker } from "./turn-resume.js";
import { claudeConfigDirFor, claudeLastSaid, claudeOnlyOpened, claudeProjectKey } from "./backend/claude-code.js";
import { credentialProfileHome, isCredentialProfileName, isSharedCredentialProfile } from "./backend/credential-profile.js";

/** `account`: a credential profile, null for the shared login. `folder`: Claude's own key of the agent's folder. */
export interface Place { account: string | null; folder: string }
export interface Conversation extends Place { id: string }
export interface LaunchNote extends Conversation {
  launch: string;
  /** It began this conversation; otherwise it resumed it. */
  began: boolean;
  /** A `/clear` or `/resume` went through AgEnD in this launch. */
  switched?: true;
  /** Claude ended it with the word that it doesn't know this conversation. */
  refused?: true;
}
/** What the agent's chat hears. `back`: a later start could go on with it after all. */
export type Notice = "copy-failed" | "unreadable" | "gone" | "may-be-missing" | "clear-unseen" | "back";
/** `id`: this occurrence, from here to the chat's answer. `about`: the conversation it is about, where it is about one: only that one makes it untrue, or `back` true. */
export interface Due { id: string; what: Notice; about?: string }
export interface Told { id: string; account: string | null; what: Notice }
/** `unseen`: it was selected, or launched, and couldn't be read since: whether anything of anybody's is in it is not known yet.
 * `named`: Claude itself named it, so there was a file. `rivals`: found without a record, so each of these can be the latest instead. Which one is, only their last turns say, once it can be read: a file's date doesn't. */
export interface Own extends Conversation { unseen?: true; named?: true; rivals?: Conversation[] }
export interface ConversationRecord {
  v: 1;
  /** null: cleared, on purpose. */
  own: Own | null;
  /** While `own` is unseen: what was the agent's before it, latest first. If nothing is in `own`, that still is. */
  behind?: Own[];
  /** What every launch does until this changes. */
  next: "resume" | "new";
  launch: LaunchNote | null;
  /** The launches named so far, newest last, and the one whose status line was there when a launch was last closed. */
  known: string[];
  line?: string;
  /** Still to be said, oldest first. Each stays until the chat has it or it is untrue: none replaces another. */
  due: Due[];
  /** Said: that this conversation did not come along to this account. Once for each, and what `back` takes back. */
  told?: Told[];
}

const FILE = "claude-conversation.json", MAX_BYTES = 65_536, KNOWN = 200, DUE = 20, BEHIND = 5, TOLD = 50, RIVALS = 50;
/** Some drives keep a file's time only to two seconds, so it can stand a little before the last turn in it. */
const FILE_TIME_STEP = 2_000;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isConversationId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isAccount = (v: unknown): v is string | null => v === null || typeof v === "string" && isCredentialProfileName(v) && !isSharedCredentialProfile(v);
const isFolder = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]{1,255}$/.test(v);
const isConversation = (v: any): v is Conversation => !!v && typeof v === "object" && isAccount(v.account) && isFolder(v.folder) && isConversationId(v.id);
export const samePlace = (a: Place, b: Place): boolean => a.account === b.account && a.folder === b.folder;
const sameConversation = (a: Conversation | null, b: Conversation | null): boolean => !!a && !!b && samePlace(a, b) && a.id.toLowerCase() === b.id.toLowerCase();
export const placeOf = (account: string | null, workingDirectory: string): Place => ({ account, folder: claudeProjectKey(workingDirectory) });
export const emptyRecord = (): ConversationRecord => ({ v: 1, own: null, next: "new", launch: null, known: [], due: [] });

// ── The file ──

/** null: there is none, or it says nothing that can be used: an agent without a record. */
export function readConversationRecord(instanceDir: string): ConversationRecord | null {
  try {
    const path = join(instanceDir, FILE), st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const v = JSON.parse(readFileSync(path, "utf8"));
    if (v?.v !== 1 || !(v.own === null || isConversation(v.own)) || v.next !== "resume" && v.next !== "new" || v.next === "resume" && !v.own) return null;
    const l = v.launch, launch: LaunchNote | null = isConversation(l) && isConversationId((l as any).launch) && typeof (l as any).began === "boolean"
      ? { account: l.account, folder: l.folder, id: l.id, launch: (l as any).launch, began: (l as any).began, ...((l as any).switched === true ? { switched: true as const } : {}), ...((l as any).refused === true ? { refused: true as const } : {}) } : null;
    const isNotice = (x: unknown): x is Notice => ["copy-failed", "unreadable", "gone", "may-be-missing", "clear-unseen", "back"].includes(x as string);
    const told = v.told ? [v.told].flat().filter((x: any) => isConversationId(x?.id) && isAccount(x.account) && isNotice(x.what)).slice(-TOLD).map((x: any): Told => ({ id: x.id, account: x.account, what: x.what })) : [], own = (o: any): Own => ({ account: o.account, folder: o.folder, id: o.id, ...(o.unseen === true ? { unseen: true as const, ...(o.named === true ? { named: true as const } : {}), ...(Array.isArray(o.rivals) ? { rivals: o.rivals.filter(isConversation).slice(0, RIVALS).map((c: Conversation) => ({ account: c.account, folder: c.folder, id: c.id })) } : {}) } : {}) });
    const behind = Array.isArray(v.behind) ? bounded(v.behind.filter(isConversation).map(own)) : [];
    return { v: 1, own: v.own && own(v.own), ...(behind.length ? { behind } : {}), next: v.next, launch,
      known: Array.isArray(v.known) ? v.known.filter(isConversationId).slice(-KNOWN) : [], ...(isConversationId(v.line) ? { line: v.line } : {}), due: Array.isArray(v.due) ? v.due.filter((d: any) => isNotice(d?.what) && isConversationId(d.id)).slice(-DUE).map((d: any): Due => ({ id: d.id, what: d.what, ...(isConversationId(d.about) ? { about: d.about } : {}) })) : [], ...(told.length ? { told } : {}) };
  } catch { return null; }
}
/** Launch after launch can end while nothing can be read: of the ones never looked into the latest are kept, and what was the agent's for certain always. */
function bounded(waiting: Own[]): Own[] { let unseen = 0; return waiting.filter((c) => !c.unseen || !!c.rivals || ++unseen <= BEHIND); }
/** Complete on the disk before it counts. Throws: what depends on it must not go on. */
export function writeConversationRecord(instanceDir: string, record: ConversationRecord): void {
  const path = join(instanceDir, FILE), tmp = `${path}.${randomUUID()}`;
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try { writeSync(fd, JSON.stringify(record)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  } catch (err) { try { unlinkSync(tmp); } catch { /* not made */ } throw err; }
}

// ── The conversation's file ──

export interface Accounts { dataDir: string }
const accountRoot = (a: Accounts, account: string | null): string => claudeConfigDirFor(account ? credentialProfileHome(a.dataDir, "claude-code", account) : null);
export function conversationPath(a: Accounts, c: Conversation): string {
  if (!isConversation(c)) throw Error("Not a conversation");
  return join(accountRoot(a, c.account), "projects", c.folder, `${c.id}.jsonl`);
}
/** `turn`: a person's turn is in it. `empty`: there, without one. `gone`: certainly not there. `unreadable`: anything else, never taken for gone. */
export type Seen = "turn" | "empty" | "gone" | "unreadable";
export function lookAt(a: Accounts, c: Conversation): Seen {
  const path = conversationPath(a, c);
  try {
    if (!lstatSync(path).isFile()) return "unreadable";   // a link or a folder in its place: neither ours nor gone
    accessSync(path, constants.R_OK);
    const said = claudeLastSaid(path);
    return said === "unreadable" ? said : said ? "turn" : "empty";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return "unreadable";
    // Gone only where its account can be seen to be there: a folder that is not mounted hides everything below it.
    try { return statSync(accountRoot(a, c.account)).isDirectory() ? "gone" : "unreadable"; } catch { return "unreadable"; }
  }
}

// ── What the chat still has to hear ──

/** That a conversation didn't go on, for one reason or another. */
const didNotGoOn = (what: Notice): boolean => what === "copy-failed" || what === "unreadable" || what === "gone";
/**
 * One more thing to say. That a conversation didn't go on is one lasting fact: said again it is the same notice, and the latest
 * reason is enough. Anything else happens anew each time: it takes the place of one of its kind that still waits, under an id of its
 * own, so the chat's late answer to the earlier one doesn't use it up. Bounded without ever dropping what happened to a message.
 */
function toSay(record: ConversationRecord, what: Notice, about?: string): ConversationRecord {
  const fact = didNotGoOn(what);
  if (fact && record.due.some((d) => d.what === what && d.about === about)) return record;
  const rest = record.due.filter((d) => fact ? !(about && d.about === about && didNotGoOn(d.what)) : d.what !== what), oldest = rest.length < DUE ? -1 : rest.findIndex((d) => didNotGoOn(d.what));
  return { ...record, due: [...rest.filter((_, i) => i !== oldest), { id: randomUUID(), what, ...(about ? { about } : {}) }] };
}
/** What is still true once the agent is in `own` (null: in none): not that this one couldn't go on, and of no other that it is back. */
const stillTrue = (due: Due[], own: Conversation | null): Due[] => due.filter((d) => d.what === "back" ? !!own && d.about === own.id : !(own && d.about === own.id && didNotGoOn(d.what)));
/** The chat has this one. */
export function said(record: ConversationRecord, notice: Due, to: Place): ConversationRecord {
  const rest = { ...record, due: record.due.filter((d) => d.id !== notice.id) };
  const about = [record.own, ...(record.behind ?? [])].find((c) => c && c.id === notice.about);
  if (notice.what !== "copy-failed" && notice.what !== "unreadable" || !about) return rest;
  // The answer came late, and the agent is already back in it: then that is what the chat has to hear next.
  if (record.next === "resume" && about === record.own) return toSay(rest, "back", about.id);
  const now: Told = { id: about.id, account: to.account, what: notice.what };
  return { ...rest, told: [...(record.told ?? []).filter((x) => !(x.id === now.id && x.account === now.account)), now].slice(-TOLD) };
}

// ── What the last launch left ──

export interface StatusLine { launch: string; id: string }
/** Claude's own word on which conversation a launch is in. Only the id is taken from it. */
export function readStatusLine(instanceDir: string): StatusLine | null {
  const v = statusFile(instanceDir);
  return isConversationId(v?._agendLaunchId) && isConversationId(v?.session_id) ? { launch: v._agendLaunchId, id: v.session_id } : null;
}
function statusFile(instanceDir: string): any {
  try { const path = join(instanceDir, "statusline.json"), st = lstatSync(path); return st.isFile() && st.size <= 65_536 ? JSON.parse(readFileSync(path, "utf8")) : null; } catch { return null; }
}
/** Check the same open file that a caller is about to use. */
export function claudeForkedFrom(fd: number, source: string): boolean {
  const head = Buffer.alloc(256 * 1024), read = readSync(fd, head, 0, head.length, 0), rows = head.subarray(0, read).toString("utf8").split("\n");
  rows.pop();   // cut off, or not written to its end
  return rows.some(l => { try { return JSON.parse(l)?.forkedFrom?.sessionId === source; } catch { return false; } });
}
/**
 * M-6008: whether the launch that runs now has gone on in a copy of its conversation, by Claude's own files: its status line names another
 * conversation, and the rows there say that they come from this one (`forkedFrom`). Bound to what the launch is in when this is called:
 * the record can lag behind, so a status line of this launch decides, and what it names already is no news later (Prism on #6274).
 */
export function copyOfLaunched(a: Accounts, instanceDir: string): (() => boolean) | null {
  const from = readConversationRecord(instanceDir)?.launch;
  if (!from) return null;
  const before = readStatusLine(instanceDir), source = before?.launch === from.launch ? before.id : from.id;
  return () => {
    const now = readStatusLine(instanceDir);
    if (!now || now.launch !== from.launch || now.id === source || now.id === before?.id) return false;
    let fd: number | undefined;
    try {
      fd = openSync(conversationPath(a, { account: from.account, folder: from.folder, id: now.id }), constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));   // a pipe in its place must not hold the daemon
      if (!fstatSync(fd).isFile()) return false;
      return claudeForkedFrom(fd, source);
    } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
  };
}
/**
 * `launch`: whose end or checkpoint this is; one that is no longer the current one changes nothing.
 * `lost`: a message that this launch accepted is not in the conversation it is in.
 * What was selected is kept in the launch itself, a retired one too: a status line that is missing later can't bring back what was before it.
 */
export function settle(a: Accounts, before: ConversationRecord, launch: string, status: StatusLine | null, lost = false): ConversationRecord {
  const l = before.launch;
  if (!l || l.launch !== launch) return before;
  const selected = selectedIn(a, l, status), other = !sameConversation(selected, l), seen = lookAt(a, selected);
  const record: ConversationRecord = other ? { ...before, launch: { ...selected, launch, began: seen === "empty" } } : before;
  const settled = (): ConversationRecord => {
    const moved: ConversationRecord = { ...record, own: { ...selected, ...(seen === "unreadable" ? { unseen: true as const, named: true as const } : {}) }, behind: undefined, next: "resume", due: stillTrue(record.due, selected), told: undefined };
    // The agent's own conversation still waits to come along, and nobody has worked in the new one: AgEnD's handover and the answer to it don't replace it.
    if (seen === "turn" && !other && onlyOpened(a, record)) return record;
    if (seen === "turn") return !sameConversation(record.own, selected) || record.own!.unseen ? moved : record.next === "resume" ? record : { ...record, next: "resume" };
    // One that can't be read just now was selected all the same: what was before it is retired. What is in it shows later; until then the start says so.
    if (seen === "unreadable") return other ? moved : record;
    return other ? cleared(record) : record;   // a /clear retires what was before it. Else nothing of anybody's is in it: what the record says still holds
  };
  return lost ? toSay(settled(), "may-be-missing") : settled();
}
/** The agent's own conversation waits to come along, and the last launch began another that holds only AgEnD's opening. */
function onlyOpened(a: Accounts, record: ConversationRecord): boolean {
  const l = record.launch;
  return !!l?.began && record.next === "new" && !!record.own && !sameConversation(record.own, l) && lookAt(a, l) === "turn" && claudeOnlyOpened(conversationPath(a, l));
}
/** A wake or respawn in the same process copies nothing, so nothing new is known: it goes on with the opened one, while the agent's own still waits for the next start. */
export const openedBefore = (a: Accounts, record: ConversationRecord, to: Place): string | null => record.launch && !record.launch.refused && samePlace(record.launch, to) && onlyOpened(a, record) ? record.launch.id : null;
/**
 * The conversation this launch is in: the one its status line names, else the last one known. An id without a file is none
 * yet: Claude forks a conversation it goes on with under another account into a new id (M-4238, measured on 2.1.339), and may
 * name it before its file is there. A `/clear` writes its file at once (measured on 2.1.356 and 2.1.358).
 */
function selectedIn(a: Accounts, l: LaunchNote, status: StatusLine | null): Conversation {
  const known: Conversation = { account: l.account, folder: l.folder, id: l.id }, named = status?.launch === l.launch ? { ...known, id: status.id } : known;
  return sameConversation(named, known) || lookAt(a, named) === "gone" ? known : named;
}

/**
 * At the end of a launch: settled once, then closed. Settled again later, it would undo what a start has decided since.
 * `inFlight`: the message this launch was still working on as it ended (turn-resume.ts).
 */
export function closeLaunch(a: Accounts, record: ConversationRecord, status: StatusLine | null, inFlight: InFlightTurnMarker | null = null): ConversationRecord {
  const l = record.launch, line = status ? { line: status.launch } : {};
  if (!l) return !status || record.line === status.launch ? record : { ...record, ...line };
  const settled = notReadSince(a, settle(a, record, l.launch, status, !!inFlight && isLost(a, selectedIn(a, l, status), inFlight)));
  // A /clear that went through AgEnD, and nothing ever showed another conversation: the one before it was given up all the same.
  return { ...(settled.launch?.switched ? toSay(cleared(settled), "clear-unseen") : l.refused ? withoutRefused(a, settled, l) : settled), ...line, launch: null };
}
/** Claude refuses this launch: written down at once, so it holds whatever becomes of AgEnD before the next one. */
export const refusedByClaude = (record: ConversationRecord, launch: string): ConversationRecord => record.launch?.launch === launch ? { ...record, launch: { ...record.launch, refused: true } } : record;
/**
 * It is about the conversation of that launch. That can be one with no more than AgEnD's opening: then the agent's own still waits as it did.
 * Where AgEnD can't read the file either, it says nothing about what is in it, and the conversation stays for a later start.
 */
function withoutRefused(a: Accounts, record: ConversationRecord, l: LaunchNote): ConversationRecord {
  return sameConversation(record.own, l) ? beginsNew(record, l, lookAt(a, l) === "unreadable" ? "unreadable" : "gone") : { ...record, next: "new" };
}
/**
 * The launch is over, and its own conversation can't be read just now. The latest work can be in it, though no checkpoint saw any:
 * it is the agent's until it can be read, and what was the agent's before waits behind it. Never an older one in its place unsaid.
 */
function notReadSince(a: Accounts, record: ConversationRecord): ConversationRecord {
  const l = record.launch;
  if (!l || sameConversation(record.own, l) || lookAt(a, l) !== "unreadable") return record;
  return { ...record, own: { account: l.account, folder: l.folder, id: l.id, unseen: true }, behind: bounded([...(record.own ? [record.own] : []), ...(record.behind ?? [])]), next: "resume" };
}
/** Now that it can be read: with something of anybody's in it, it is the agent's. With nothing, what waited behind it is again. */
function lookInto(a: Accounts, record: ConversationRecord, to: Place): ConversationRecord {
  let now = record;
  while (now.own?.unseen) {
    const { unseen, named, rivals, ...own } = now.own, seen = lookAt(a, own), behind = now.behind ?? [];
    if (rivals) {
      const latest = latestOf(a, [own, ...rivals], to);
      if (latest === "unclear") return toSay(cleared(now), "unreadable");
      if (latest) return { ...now, own: latest, ...(latest.unseen ? {} : { behind: undefined }) };
    } else if (seen === "unreadable") return now;
    else if (seen === "turn" && !(behind.length && claudeOnlyOpened(conversationPath(a, own)))) return { ...now, own, behind: undefined };
    const rest: ConversationRecord = { ...now, due: now.due.filter((d) => !(d.about === own.id && didNotGoOn(d.what))), told: now.told?.map((x) => x.id === own.id && behind.length ? { ...x, id: behind[0]!.id } : x) };   // heard of this one: then that the one behind it is back is news
    if (!behind.length && named && seen === "gone") return now;   // the start says so
    now = behind.length ? { ...rest, own: behind[0]!, behind: behind.length > 1 ? behind.slice(1) : undefined, next: "new" } : cleared(rest);
  }
  return now;
}
/** Claude had taken the message, and nothing of it is in the conversation: killed right after it, Claude 2.1.358 leaves no trace of it (measured). */
function isLost(a: Accounts, c: Conversation, message: InFlightTurnMarker): boolean {
  const seen = lookAt(a, c);
  if (seen !== "turn") return true;   // also where it can't be read just now: AgEnD's note of the message is used up here, so nobody would hear it later
  const said = claudeLastSaid(conversationPath(a, c)), at = said && said !== "unreadable" ? said.at : null;
  // AgEnD noted where the folder's latest conversation stood as it sent the message. That can be another one, and says nothing about this one.
  const before = message.before?.sessionId === c.id ? message.before : null;
  // Later than that, or, without a note, not before it was sent. Where that can't be told, the chat hears it: better once too often.
  return at === null || (before?.tailTimestampMs != null ? at <= before.tailTimestampMs : at < message.armedAt);
}
/** AgEnD types a `/clear` into this launch: until something shows what came of it, the conversation before it is not certain any more. `typed` false: it didn't. */
export function switchedByAgend(record: ConversationRecord, launch: string, typed = true): ConversationRecord {
  if (record.launch?.launch !== launch || !!record.launch.switched === typed) return record;
  const { switched, ...note } = record.launch;
  return { ...record, launch: typed ? { ...note, switched: true } : note };
}

// ── What a start does ──

export type StartPlan = { kind: "resume" } | { kind: "copy"; from: Conversation; to: Conversation } | { kind: "new"; why: "unreadable" | "gone" | null };
/** After settle, never while a CLI of this agent runs. */
export function planStart(a: Accounts, record: ConversationRecord, to: Place): StartPlan {
  const own = record.own;
  if (!own || own.folder !== to.folder) return { kind: "new", why: null };   // cleared, or a conversation of another folder
  const seen = lookAt(a, own);
  if (seen === "turn") return own.account === to.account ? { kind: "resume" } : { kind: "copy", from: own, to: { ...to, id: own.id } };
  return { kind: "new", why: seen === "empty" ? "gone" : seen };   // it had turns once: a file without any has lost them
}
/** The start goes on with its conversation, now at `own`. What was only about to be said of it is not; what was said is taken back. */
export function goesOn(record: ConversationRecord, own: Conversation): ConversationRecord {
  const on: ConversationRecord = { ...record, own, behind: undefined, next: "resume", due: stillTrue(record.due, own), told: undefined };
  return record.told?.some((x) => x.id === own.id) ? toSay(on, "back", own.id) : on;
}
/** The start begins a new one. One that is certainly gone leaves the record; any other stays in it, for the next start to try. */
export function beginsNew(record: ConversationRecord, to: Place, why: "copy-failed" | "unreadable" | "gone" | null): ConversationRecord {
  const id = record.own?.id, begun: ConversationRecord = why === "gone" ? cleared(record) : { ...record, next: "new", due: stillTrue(record.due, null) };
  // Said once of a conversation, and of launch after launch that couldn't be read since: what is in those nobody knows, and the chat knows that one is missing.
  const one = [id, ...(why === "unreadable" ? record.behind?.map((c) => c.id) ?? [] : [])];
  return !why || record.told?.some((x) => one.includes(x.id) && x.account === to.account && x.what === why) || begun.due.some((d) => d.what === why && !!d.about && one.includes(d.about)) ? begun : toSay(begun, why, id);
}
/** Forgotten on purpose: a fresh start, a broken session set aside, another CLI. Only after settle, so no turn is lost by it. */
export const cleared = (record: ConversationRecord): ConversationRecord => ({ ...record, own: null, behind: undefined, next: "new", due: stillTrue(record.due, null), told: undefined });

/** What a start has decided. `reason`: why its conversation, last under `left`, does not go on. */
export interface Started { record: ConversationRecord; left: Conversation | null; copied: Copied | null; reason?: string }
export interface Copied { bytes: number; ms: number; replacedOlderCopy: boolean }
/** Everything a start decides, once the last launch is closed; `copy` is the only thing it does. `fresh`: a new one was asked for. */
export async function decideStart(a: Accounts, closed: ConversationRecord, to: Place, fresh: boolean, copy: (from: Conversation, to: Conversation) => Promise<({ carried: true } & Copied) | { carried: false; reason: string }>): Promise<Started> {
  const record = lookInto(a, closed, to), left = record.own, plan = fresh ? null : planStart(a, record, to);
  if (!plan) return { record: cleared(record), left, copied: null };
  if (plan.kind === "resume") return { record: goesOn(record, record.own!), left, copied: null };
  if (plan.kind === "new") return { record: beginsNew(record, to, plan.why), left, copied: null, ...(plan.why ? { reason: plan.why === "gone" ? "the conversation could no longer be found" : "the conversation could not be opened" } : {}) };
  const result = await copy(plan.from, plan.to);
  return result.carried ? { record: goesOn(record, plan.to), left, copied: result } : { record: beginsNew(record, to, "copy-failed"), left, copied: null, reason: result.reason };
}

/** A fresh start that somebody asked for waits to be used up by the daemon. A crash loop's own mark still resumes, and what Claude refused stands in the record. */
export function freshStartAsked(instanceDir: string): boolean {
  try {
    const s = JSON.parse(readFileSync(join(instanceDir, "crash-state.json"), "utf8"));
    const loop = (s?.reason === undefined || s.reason === "crash_loop") && Number.isInteger(s?.crashesInWindow) && s.crashesInWindow >= 3 && Number.isFinite(s?.lastCrashAt) && s.lastCrashAt > 0;
    return s?.resumeDisabled === true && !loop;
  } catch { return false; }
}

// ── An agent without a record ──

/**
 * Once per agent, and again only after an AgEnD without this record ran in between. The conversation it last had (by
 * `session-id`, and by the last status line) is looked for under every account, in its folder. An earlier switch leaves an
 * older copy in the account it left, so of several the one with the latest turn is it. Where that can't be told: a new one.
 * Without a saved id there is nothing to look for, whatever the status line says: AgEnD set it aside, the agent has been on
 * another CLI, or it never had one. An old conversation that nobody asked for is worse than a new one.
 */
export function findConversation(a: Accounts, instanceDir: string, to: Place): ConversationRecord {
  let named: string | null = null;
  try { const path = join(instanceDir, "session-id"), st = lstatSync(path); if (st.isFile() && st.size < 256) named = readFileSync(path, "utf8").trim(); } catch { /* none */ }
  // The last status line's launch is known from here on: read again later, it is no news.
  const status = readStatusLine(instanceDir), none: ConversationRecord = { ...emptyRecord(), ...(status ? { line: status.launch } : {}) };
  if (!isConversationId(named)) return none;
  const ids = [...new Set([named, status?.id].filter(isConversationId).map((id) => id.toLowerCase()))];
  let accounts: Array<string | null> = [];
  try { accounts = readdirSync(join(a.dataDir, "credential-profiles", "claude-code"), { withFileTypes: true }).filter((e) => e.isDirectory() && isAccount(e.name)).map((e) => e.name); } catch { /* the shared login only */ }
  const latest = latestOf(a, ids.flatMap((id) => [to.account, ...[null, ...accounts].filter((x) => x !== to.account)].map((account) => ({ account, folder: to.folder, id }))), to, String(statusFile(instanceDir)?.transcript_path ?? ""));   // only compared with the paths computed here, never opened: the agent can write that file
  return latest === "unclear" ? toSay(none, "unreadable") : latest ? { ...none, own: latest, next: "resume" } : none;
}
/**
 * Of these copies the one with the latest turn; null: none has any. One that can't be read, and changed no earlier than that turn, can have the
 * same or a later one: then it is that one, unseen, with the others as its rivals. Claude writes more than turns into a file, so its date can only rule
 * it out. "unclear": two went on differently at the same time, or don't say when.
 * Not such a one is what can never be read, a link or a folder in its place. Nor, at the first look (`last`: the file Claude's status line
 * named then), one in a folder that hides whether there is any: it counts where Claude was last, or if no other can be read. Else one
 * account that can't be opened would take every agent's conversation away.
 */
function latestOf(a: Accounts, copies: Conversation[], to: Place, last?: string): Own | null | "unclear" {
  const found = new Map<string, { own: Conversation; at: number | null; turn: string; size: number }>(), hidden: Array<{ own: Conversation; changed: number; path: string }> = [];
  for (const own of copies) {
    const path = conversationPath(a, own), said = lookAt(a, own) === "turn" ? claudeLastSaid(path) : null;
    if (said && said !== "unreadable") try { const real = realpathSync(path); if (!found.has(real)) found.set(real, { own, ...said, size: statSync(path).size }); continue; } catch { /* gone meanwhile */ }
    const changed = changedAt(path); if (changed !== null && lookAt(a, own) === "unreadable" && isThere(accountRoot(a, own.account))) hidden.push({ own, changed, path });
  }
  // The same last turn: copies of one state. The one in place is as good, else the longer has the later bookkeeping lines.
  const readable = [...found.values()].sort((x, y) => (y.at ?? 0) - (x.at ?? 0) || Number(y.own.account === to.account) - Number(x.own.account === to.account) || y.size - x.size), best = readable[0];
  const [newest, ...later] = hidden.filter((h) => !best || h.changed + FILE_TIME_STEP >= (best.at ?? 0) && (h.changed !== Infinity || last === undefined || h.path === last)).sort((x, y) => y.changed - x.changed).map((h) => h.own);
  if (newest) return { ...newest, unseen: true, rivals: [...readable.map((c) => c.own), ...later].slice(0, RIVALS) };
  if (!best) return null;
  return readable.length > 1 && readable.some((c) => c.at === null || c.at === best.at && c.turn !== best.turn) ? "unclear" : best.own;
}
/** An account that is certainly not there hides nothing. */
function isThere(root: string): boolean { try { statSync(root); return true; } catch (err) { return (err as NodeJS.ErrnoException).code !== "ENOENT"; } }
/** Where not even that can be seen, it can have been just now. null: no file, and never one that is read. */
function changedAt(path: string): number | null { try { const st = lstatSync(path); return st.isFile() ? st.mtimeMs : null; } catch { return Infinity; } }

// ── What a launch does ──

/** Written down before the CLI starts. A new conversation gets an id nobody has used under this account. */
export function noteLaunch(a: Accounts, record: ConversationRecord, launch: string, to: Place, newId: () => string = randomUUID, opened: string | null = null): { record: ConversationRecord; launch: LaunchNote; resume: boolean } {
  const own = record.own, resumed = record.next === "resume" && !!own && samePlace(own, to), again = !resumed && !!own && opened !== null;
  let id = resumed ? own.id : again ? opened : newId();
  if (!resumed && !again) for (let i = 0; i < 5 && lookAt(a, { ...to, id }) !== "gone" && lookAt(a, { ...to, id }) !== "unreadable"; i++) id = newId();
  const note: LaunchNote = { ...to, id, launch, began: !resumed };
  return { record: { ...record, launch: note, known: [...record.known.filter((k) => k !== launch), launch].slice(-KNOWN) }, launch: note, resume: resumed || again };
}
/**
 * Everything a launch decides: a start's own, a wake, a respawn. `fresh`: the daemon uses up a fresh start that was asked for. `general`: the conversation General is held to (general-host-sessions.ts).
 */
export function decideLaunch(a: Accounts, record: ConversationRecord, launch: string, to: Place, status: StatusLine | null, inFlight: InFlightTurnMarker | null, o: { fresh: boolean; general?: string | null }): ReturnType<typeof noteLaunch> {
  const opened = openedBefore(a, record, to), closed = closeLaunch(a, record, status, inFlight);
  const now = o.general ? goesOn(closed, { ...to, id: o.general }) : o.fresh ? cleared(closed) : record.launch || closed.next === "resume" && closed.own?.unseen ? again(a, closed, to) : closed;   // the second: found just now, as no record was there, and no start has looked into it
  return noteLaunch(a, now, launch, to, undefined, now.next === "new" ? opened : null);
}
/**
 * No start came before this launch, so nothing was looked at or copied: a wake, a respawn. What is in place goes on if it can. One that was
 * read before is given to Claude also when AgEnD can't read it at this moment. One that never was may not be there at all: Claude
 * would refuse it, and what waits behind it would be lost with it.
 */
function again(a: Accounts, closed: ConversationRecord, to: Place): ConversationRecord {
  const record = lookInto(a, closed, to), plan = planStart(a, record, to);
  if (plan.kind === "new" && plan.why === "unreadable" && !record.own!.unseen) return record;
  return plan.kind === "resume" ? record.next === "resume" ? record : goesOn(record, record.own!) : plan.kind === "new" && plan.why ? beginsNew(record, to, plan.why) : record;
}
/** Only with positive evidence that an AgEnD without this record ran in between: a status line that was not there before, of a launch no record named. */
export const ranWithoutRecord = (record: ConversationRecord, status: StatusLine | null): boolean => !!status && status.launch !== record.line && !record.known.includes(status.launch);
