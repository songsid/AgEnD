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
import { accessSync, closeSync, constants, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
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
}
/** What the agent's chat hears. `back`: a later start could go on with it after all. */
export type Notice = "copy-failed" | "unreadable" | "gone" | "may-be-missing" | "clear-unseen" | "back";
export interface ConversationRecord {
  v: 1;
  /** null: cleared, on purpose. */
  own: Conversation | null;
  /** What every launch does until this changes. */
  next: "resume" | "new";
  launch: LaunchNote | null;
  /** The launches named so far, newest last, and the one whose status line was there when a launch was last closed. */
  known: string[];
  line?: string;
  /** Still to be said: kept here until a start has worked and the chat has it, so a start that ends early loses nothing. */
  due?: Notice;
  /** The conversation that `due` is about, where it is about one: only that one makes it untrue, or `back` true. */
  about?: string;
  /** Said: that this conversation did not come along to this account. Once for each, and what `back` takes back. */
  told?: { id: string; account: string | null; what: Notice };
}

const FILE = "claude-conversation.json", MAX_BYTES = 16_384, KNOWN = 20;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isConversationId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const isAccount = (v: unknown): v is string | null => v === null || typeof v === "string" && isCredentialProfileName(v) && !isSharedCredentialProfile(v);
const isFolder = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]{1,255}$/.test(v);
const isConversation = (v: any): v is Conversation => !!v && typeof v === "object" && isAccount(v.account) && isFolder(v.folder) && isConversationId(v.id);
export const samePlace = (a: Place, b: Place): boolean => a.account === b.account && a.folder === b.folder;
const sameConversation = (a: Conversation | null, b: Conversation | null): boolean => !!a && !!b && samePlace(a, b) && a.id.toLowerCase() === b.id.toLowerCase();
export const placeOf = (account: string | null, workingDirectory: string): Place => ({ account, folder: claudeProjectKey(workingDirectory) });
export const emptyRecord = (): ConversationRecord => ({ v: 1, own: null, next: "new", launch: null, known: [] });

// ── The file ──

/** null: there is none, or it says nothing that can be used: an agent without a record. */
export function readConversationRecord(instanceDir: string): ConversationRecord | null {
  try {
    const path = join(instanceDir, FILE), st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const v = JSON.parse(readFileSync(path, "utf8"));
    if (v?.v !== 1 || !(v.own === null || isConversation(v.own)) || v.next !== "resume" && v.next !== "new" || v.next === "resume" && !v.own) return null;
    const l = v.launch, launch: LaunchNote | null = isConversation(l) && isConversationId((l as any).launch) && typeof (l as any).began === "boolean"
      ? { account: l.account, folder: l.folder, id: l.id, launch: (l as any).launch, began: (l as any).began, ...((l as any).switched === true ? { switched: true as const } : {}) } : null;
    const isNotice = (x: unknown): x is Notice => ["copy-failed", "unreadable", "gone", "may-be-missing", "clear-unseen", "back"].includes(x as string);
    const told = v.told && isConversationId(v.told.id) && isAccount(v.told.account) && isNotice(v.told.what) ? { id: v.told.id, account: v.told.account, what: v.told.what } : undefined;
    return { v: 1, own: v.own && { account: v.own.account, folder: v.own.folder, id: v.own.id }, next: v.next, launch,
      known: Array.isArray(v.known) ? v.known.filter(isConversationId).slice(-KNOWN) : [], ...(isConversationId(v.line) ? { line: v.line } : {}), ...(isNotice(v.due) ? { due: v.due, ...(isConversationId(v.about) ? { about: v.about } : {}) } : {}), ...(told ? { told } : {}) };
  } catch { return null; }
}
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

// ── What the last launch left ──

export interface StatusLine { launch: string; id: string }
/** Claude's own word on which conversation a launch is in. Only the id is taken from it. */
export function readStatusLine(instanceDir: string): StatusLine | null {
  try {
    const path = join(instanceDir, "statusline.json"), st = lstatSync(path);
    if (!st.isFile() || st.size > 65_536) return null;
    const v = JSON.parse(readFileSync(path, "utf8"));
    return isConversationId(v?._agendLaunchId) && isConversationId(v?.session_id) ? { launch: v._agendLaunchId, id: v.session_id } : null;
  } catch { return null; }
}
/**
 * `launch`: whose end or checkpoint this is; one that is no longer the current one changes nothing.
 * `lost`: a message that this launch accepted is not in the conversation it is in.
 * What was selected is kept in the launch itself, a retired one too: a status line that is missing later can't bring back what was before it.
 */
export function settle(a: Accounts, before: ConversationRecord, launch: string, status: StatusLine | null, lost = false): ConversationRecord {
  const l = before.launch;
  if (!l || l.launch !== launch) return before;
  const selected = selectedIn(a, l, status), other = !sameConversation(selected, l), seen = lookAt(a, selected), missing = lost ? { due: "may-be-missing" as const } : {};
  const record: ConversationRecord = other ? { ...before, launch: { ...selected, launch, began: seen === "empty" } } : before;
  const moved = (): ConversationRecord => ({ ...record, own: selected, next: "resume", ...stillDue(record, selected), told: undefined, ...missing });
  // The agent's own conversation still waits to come along, and nobody has worked in the new one: AgEnD's handover and the answer to it don't replace it.
  if (seen === "turn" && !other && onlyOpened(a, record)) return { ...record, ...missing };
  if (seen === "turn") return sameConversation(record.own, selected) ? { ...record, next: "resume", ...missing } : moved();
  // One that can't be read just now was selected all the same: what was before it is retired. What is in it shows later; until then the start says so.
  if (seen === "unreadable") return other ? moved() : record;
  if (other) return cleared(record, missing.due ?? record.due);   // a /clear retires what was before it, also without a new message
  if (l.began) return lost ? cleared(record, "may-be-missing") : record;   // nobody wrote to it: what the record says still holds
  return { ...record, ...missing };
}
/** The agent's own conversation waits to come along, and the last launch began another that holds only AgEnD's opening. */
function onlyOpened(a: Accounts, record: ConversationRecord): boolean {
  const l = record.launch;
  return !!l?.began && record.next === "new" && !!record.own && !sameConversation(record.own, l) && lookAt(a, l) === "turn" && claudeOnlyOpened(conversationPath(a, l));
}
/** A wake or respawn in the same process copies nothing, so nothing new is known: it goes on with the opened one, while the agent's own still waits for the next start. */
export const openedBefore = (a: Accounts, record: ConversationRecord, to: Place): string | null => record.launch && samePlace(record.launch, to) && onlyOpened(a, record) ? record.launch.id : null;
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
  const settled = settle(a, record, l.launch, status, !!inFlight && isLost(a, selectedIn(a, l, status), inFlight));
  // A /clear that went through AgEnD, and nothing ever showed another conversation: the one before it was given up all the same.
  return { ...(settled.launch?.switched ? cleared(settled, "clear-unseen") : settled), ...line, launch: null };
}
/** Claude had taken the message, and nothing of it is in the conversation: killed right after it, Claude 2.1.358 leaves no trace of it (measured). */
function isLost(a: Accounts, c: Conversation, message: InFlightTurnMarker): boolean {
  const seen = lookAt(a, c);
  if (seen !== "turn") return seen !== "unreadable";
  const said = claudeLastSaid(conversationPath(a, c)), at = said && said !== "unreadable" ? said.at : null;
  // AgEnD noted where the folder's latest conversation stood as it sent the message. That can be another one, and says nothing about this one.
  const before = message.before?.sessionId === c.id ? message.before : null;
  // Later than that, or, without a note, not before it was sent. Where that can't be told, the chat hears it: better once too often.
  return at === null || (before?.tailTimestampMs != null ? at <= before.tailTimestampMs : at < message.armedAt);
}
/** AgEnD has typed a `/clear` into this launch: until something shows what came of it, the conversation before it is not certain any more. */
export const switchedByAgend = (record: ConversationRecord, launch: string): ConversationRecord => record.launch?.launch === launch ? { ...record, launch: { ...record.launch, switched: true } } : record;

// ── What a start does ──

export type StartPlan = { kind: "resume" } | { kind: "copy"; from: Conversation; to: Conversation } | { kind: "new"; why: "unreadable" | "gone" | null };
/** After settle, never while a CLI of this agent runs. */
export function planStart(a: Accounts, record: ConversationRecord, to: Place): StartPlan {
  const own = record.own;
  if (!own || own.folder !== to.folder) return { kind: "new", why: null };   // cleared, or a conversation of another folder
  const seen = lookAt(a, own);
  if (seen === "turn") return own.account === to.account ? { kind: "resume" } : { kind: "copy", from: own, to: { ...to, id: own.id } };
  return { kind: "new", why: seen === "empty" ? null : seen };
}
/** What still has to be said once the agent is in `own`: that this one couldn't go on is untrue now, that it is back is true of no other. */
function stillDue(record: ConversationRecord, own: Conversation | null): { due: Notice | undefined; about: string | undefined } {
  const same = !!own && record.about === own.id, untrue = record.due === "back" ? !same : (record.due === "copy-failed" || record.due === "unreadable") && same;
  return untrue ? { due: undefined, about: undefined } : { due: record.due, about: record.about };
}
/** The start goes on with its conversation, now at `own`. What was only about to be said of it is not; what was said is taken back. */
export function goesOn(record: ConversationRecord, own: Conversation): ConversationRecord {
  return { ...record, own, next: "resume", ...(record.told?.id === own.id && record.due !== "may-be-missing" ? { due: "back" as const, about: own.id } : stillDue(record, own)), told: undefined };
}
/** The start begins a new one. One that is certainly gone leaves the record; any other stays in it, for the next start to try. */
export function beginsNew(record: ConversationRecord, to: Place, why: "copy-failed" | "unreadable" | "gone" | null): ConversationRecord {
  if (why === "gone") return cleared(record, "gone");
  const said = why && record.told?.id === record.own?.id && record.told?.account === to.account && record.told?.what === why;
  return { ...record, next: "new", ...(why && !said ? { due: why, about: record.own?.id } : {}) };
}
/** Forgotten on purpose: a fresh start, a broken session set aside, another CLI. Only after settle, so no turn is lost by it. */
export const cleared = (record: ConversationRecord, due?: Notice): ConversationRecord => ({ ...record, own: null, next: "new", due, about: due && due === record.due ? record.about : undefined, told: undefined });
/** The chat has it. */
export function said(record: ConversationRecord, to: Place): ConversationRecord {
  const { due, about, ...rest } = record;
  return (due === "copy-failed" || due === "unreadable") && record.own && record.own.id === about ? { ...rest, told: { id: record.own.id, account: to.account, what: due } } : rest;
}

/** A fresh start waits to be used up by the daemon: asked for, or because the session is broken. A crash loop's own mark still resumes. */
export function freshStartAsked(instanceDir: string): boolean {
  try {
    const s = JSON.parse(readFileSync(join(instanceDir, "crash-state.json"), "utf8"));
    const loop = (s?.reason === undefined || s.reason === "crash_loop") && Number.isInteger(s?.crashesInWindow) && s.crashesInWindow >= 3 && Number.isFinite(s?.lastCrashAt) && s.lastCrashAt > 0;
    return s?.resumeFailed === true || s?.resumeDisabled === true && !loop;
  } catch { return false; }
}

// ── An agent without a record ──

/**
 * Once per agent, and again only after an AgEnD without this record ran in between. The conversation it last had (by
 * `session-id`, and by the last status line) is looked for under every account, in its folder. An earlier switch leaves an
 * older copy in the account it left, so of several the one with the latest turn is it. Where that can't be told: a new one.
 */
export function findConversation(a: Accounts, instanceDir: string, to: Place): ConversationRecord {
  let named: string | null = null;
  try { const path = join(instanceDir, "session-id"), st = lstatSync(path); if (st.isFile() && st.size < 256) named = readFileSync(path, "utf8").trim(); } catch { /* none */ }
  // The last status line's launch is known from here on: read again later, it is no news.
  const status = readStatusLine(instanceDir), none: ConversationRecord = { ...emptyRecord(), ...(status ? { line: status.launch } : {}) };
  if (!isConversationId(named)) return none;   // AgEnD set it aside, or it never had one
  const ids = [...new Set([named, status?.id].filter(isConversationId).map((id) => id.toLowerCase()))];
  let accounts: Array<string | null> = [];
  try { accounts = readdirSync(join(a.dataDir, "credential-profiles", "claude-code"), { withFileTypes: true }).filter((e) => e.isDirectory() && isAccount(e.name)).map((e) => e.name); } catch { /* the shared login only */ }
  const found = new Map<string, { own: Conversation; at: number | null; size: number }>();
  for (const id of ids) for (const account of [to.account, ...[null, ...accounts].filter((x) => x !== to.account)]) {
    const own: Conversation = { account, folder: to.folder, id };
    if (lookAt(a, own) !== "turn") continue;
    try { const path = conversationPath(a, own), real = realpathSync(path); if (!found.has(real)) found.set(real, { own, at: (claudeLastSaid(path) as { at: number | null }).at, size: statSync(path).size }); } catch { /* gone meanwhile */ }
  }
  const copies = [...found.values()];
  if (!copies.length) return none;
  if (copies.length > 1 && copies.some((c) => c.at === null)) return cleared(none, "unreadable");
  // The same last turn: copies of one state. The one in place is as good, else the longer has the later bookkeeping lines.
  const best = copies.sort((x, y) => (y.at ?? 0) - (x.at ?? 0) || Number(y.own.account === to.account) - Number(x.own.account === to.account) || y.size - x.size)[0]!;
  return { ...none, own: best.own, next: "resume" };
}

// ── What a launch does ──

/** Written down before the CLI starts. A new conversation gets an id nobody has used under this account. */
export function noteLaunch(a: Accounts, record: ConversationRecord, launch: string, to: Place, newId: () => string = randomUUID, opened: string | null = null): { record: ConversationRecord; launch: LaunchNote; resume: boolean } {
  const own = record.own, resumed = record.next === "resume" && !!own && samePlace(own, to), again = !resumed && !!own && opened !== null;
  let id = resumed ? own.id : again ? opened : newId();
  if (!resumed && !again) for (let i = 0; i < 5 && lookAt(a, { ...to, id }) !== "gone" && lookAt(a, { ...to, id }) !== "unreadable"; i++) id = newId();
  const note: LaunchNote = { ...to, id, launch, began: !resumed };
  return { record: { ...record, launch: note, known: [...record.known.filter((k) => k !== launch), launch].slice(-KNOWN) }, launch: note, resume: resumed || again };
}
/** Only with positive evidence that an AgEnD without this record ran in between: a status line that was not there before, of a launch no record named. */
export const ranWithoutRecord = (record: ConversationRecord, status: StatusLine | null): boolean => !!status && status.launch !== record.line && !record.known.includes(status.launch);
