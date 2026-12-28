/**
 * M-5487: how far the first setup got. Setup is complete only when an agent has really answered, and a setup that was
 * stopped continues where it was. `setup-progress.json` is written by a NEW setup only, so a fleet that is older than this
 * file never counts as unfinished. It holds no secret: a bot token goes to `.env` and nowhere else (`savedPlatform` copies
 * the fields it names, never the whole answer). What can be seen on the machine (fleet.yaml, a running fleet) is looked at,
 * not recorded here. No fleet import: the setup page's process may use it too.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export const SETUP_PROGRESS_FILE = "setup-progress.json";

export interface SavedPlatform { type: "telegram" | "discord"; tokenEnvName: string; botUsername: string; groupId: string; userId: string; generalChannelId?: string }
/** The answers given so far, kept until fleet.yaml is written (from then on it is what counts). */
export interface SetupAnswers {
  mode?: "web" | "bot";
  backend?: string;
  agent?: { name: string; workingDirectory: string; ownWorkspace: boolean };
  /** The first agent's name, while its folder is still the open question. */
  agentName?: string;
  channels?: Array<"telegram" | "discord">;
  platforms?: SavedPlatform[];
  /** The Discord step's IDs answered so far, while it isn't finished (M-5507). They belong to the bot whose token was kept. */
  discord?: { groupId?: string; userId?: string };
  /** Asked and answered, also with none ([]). */
  projectRoots?: string[];
}
export interface SetupProgress {
  v: 1;
  startedAt: string;
  by: "quickstart" | "init" | "setup";
  answers?: SetupAnswers;
  /** When the first agent was asked for an answer, and when one was seen. */
  askedAt?: string;
  answeredAt?: string;
  /** The person put the dashboard's card away for good ("Later"). Settings keeps the way back. */
  laterAt?: string;
  /** M-5771: the person dismissed the post-answer "What General can do" starter panel. Gone for good. */
  dismissedAt?: string;
}

const str = (v: unknown, max = 512): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\p{Cc}]/u.test(v);
/** A platform's ID: digits only (a Telegram group's may be negative). A token pasted at an ID's question by mistake is never kept. */
const id = (v: unknown): v is string => typeof v === "string" && /^-?\d{1,20}$/.test(v);
const time = (v: unknown): v is string => str(v, 40) && Number.isFinite(Date.parse(v));
const kind = (v: unknown): v is "telegram" | "discord" => v === "telegram" || v === "discord";

/** The fields of a platform's answers that may be kept: named one by one, so a token can never come along. */
export function savedPlatform(p: SavedPlatform): SavedPlatform {
  return { type: p.type, tokenEnvName: p.tokenEnvName, botUsername: p.botUsername, groupId: p.groupId, userId: p.userId,
    ...(p.generalChannelId ? { generalChannelId: p.generalChannelId } : {}) };
}

function answersOf(raw: unknown): SetupAnswers {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const a = raw as Record<string, unknown>, out: SetupAnswers = {};
  if (a.mode === "web" || a.mode === "bot") out.mode = a.mode;
  if (str(a.backend, 64)) out.backend = a.backend;
  const agent = a.agent as Record<string, unknown> | null | undefined;
  if (agent && typeof agent === "object" && str(agent.name, 128) && str(agent.workingDirectory, 4096)) {
    out.agent = { name: agent.name, workingDirectory: agent.workingDirectory, ownWorkspace: agent.ownWorkspace === true };
  }
  else if (str(a.agentName, 128)) out.agentName = a.agentName;
  if (Array.isArray(a.channels) && a.channels.length > 0 && a.channels.every(kind)) out.channels = [...new Set(a.channels)];
  const ids = a.discord as Record<string, unknown> | null | undefined;
  if (ids && typeof ids === "object" && !Array.isArray(ids)) {
    const discord = { ...(id(ids.groupId) ? { groupId: ids.groupId } : {}), ...(id(ids.userId) ? { userId: ids.userId } : {}) };
    if (Object.keys(discord).length) out.discord = discord;
  }
  if (Array.isArray(a.platforms)) {
    out.platforms = (a.platforms as Array<Record<string, unknown>>).filter(p => !!p && typeof p === "object" && kind(p.type) && str(p.tokenEnvName, 128)
      && /^[A-Z][A-Z0-9_]*$/.test(p.tokenEnvName) && typeof p.botUsername === "string" && id(p.groupId) && id(p.userId)
      && (p.generalChannelId === undefined || id(p.generalChannelId))).map(p => savedPlatform(p as unknown as SavedPlatform));
  }
  if (Array.isArray(a.projectRoots) && a.projectRoots.every(r => str(r, 4096))) out.projectRoots = a.projectRoots as string[];
  return out;
}

/** Null: no setup of this kind was begun here, or its file cannot be used (setup then simply starts at the beginning). */
export function readSetupProgress(dataDir: string): SetupProgress | null {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(join(dataDir, SETUP_PROGRESS_FILE), "utf8")) as Record<string, unknown>; } catch { return null; }
  if (!raw || typeof raw !== "object" || raw.v !== 1 || !time(raw.startedAt) || !(raw.by === "quickstart" || raw.by === "init" || raw.by === "setup")) return null;
  return { v: 1, startedAt: raw.startedAt, by: raw.by, ...(raw.answers ? { answers: answersOf(raw.answers) } : {}),
    ...(time(raw.askedAt) ? { askedAt: raw.askedAt } : {}), ...(time(raw.answeredAt) ? { answeredAt: raw.answeredAt } : {}),
    ...(time(raw.laterAt) ? { laterAt: raw.laterAt } : {}), ...(time(raw.dismissedAt) ? { dismissedAt: raw.dismissedAt } : {}) };
}

function write(dataDir: string, progress: SetupProgress): SetupProgress {
  atomicWriteFileSync(join(dataDir, SETUP_PROGRESS_FILE), JSON.stringify(progress) + "\n", { mode: 0o600 });
  return progress;
}

export function beginSetup(dataDir: string, by: SetupProgress["by"], now = new Date()): SetupProgress {
  return write(dataDir, { v: 1, startedAt: now.toISOString(), by });
}
/** One more answer. Nothing is kept where no setup is under way. */
export function saveAnswers(dataDir: string, answers: SetupAnswers): void {
  const p = readSetupProgress(dataDir);
  if (p && !p.answeredAt) write(dataDir, { ...p, answers: answersOf({ ...p.answers, ...answers, ...(answers.platforms ? { platforms: answers.platforms.map(savedPlatform) } : {}) }) });
}
/** fleet.yaml is written: from here on it is what counts, and the answers are not kept beside it. */
export function dropAnswers(dataDir: string): void {
  const p = readSetupProgress(dataDir);
  if (p?.answers) { const { answers: _answers, ...rest } = p; void _answers; write(dataDir, rest); }
}
export function noteAsked(dataDir: string, now = new Date()): void {
  const p = readSetupProgress(dataDir);
  if (p) write(dataDir, { ...p, askedAt: now.toISOString() });
}
export function noteAnswered(dataDir: string, now = new Date()): void {
  const p = readSetupProgress(dataDir);
  if (p && !p.answeredAt) { const { answers: _answers, ...rest } = p; void _answers; write(dataDir, { ...rest, answeredAt: now.toISOString() }); }
}
export function noteLater(dataDir: string, now = new Date()): void {
  const p = readSetupProgress(dataDir);
  if (p && !p.answeredAt && !p.laterAt) write(dataDir, { ...p, laterAt: now.toISOString() });
}
export function noteDismissed(dataDir: string, now = new Date()): void {
  const p = readSetupProgress(dataDir);
  if (p && p.answeredAt && !p.dismissedAt) write(dataDir, { ...p, dismissedAt: now.toISOString() });
}
/** A setup was begun here and no agent has answered yet. */
export const setupUnfinished = (p: SetupProgress | null): p is SetupProgress => !!p && !p.answeredAt;
