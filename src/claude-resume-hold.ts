import { lstatSync } from "node:fs";
import { join } from "node:path";
import { credentialProfileHome } from "./backend/credential-profile.js";
import type { ClaudeTranscriptCopies } from "./backend/claude-transcript-copies.js";
import { loadLedger } from "./cache-ledger-load.js";
import { readConversationRecord, readStatusLine } from "./claude-conversation.js";
import { claudeProfileSpans } from "./claude-profile-history.js";

export interface PendingClaudeHold {
  id: string;
  agent: string;
  project: string;
  session: string;
  profile: string;
  target: string;
  placed: { path: string; ino: number; size: number };
}

/** Creating disable-claude-transcript-holds in the data directory stops new moves.
 * History, resume, explicit restoration and manual cleanup work independently. */
export function holdsEnabled(home: string) {
  try { return !lstatSync(join(home, "disable-claude-transcript-holds"), { throwIfNoEntry: false }); }
  catch { return false; }
}

/** A successful copy alone proves neither that Claude resumed nor that the old account
 * was charged. Require a matching live checkpoint and both persisted byte cursors. */
export async function holdAfterResume(home: string, dir: string, copy: PendingClaudeHold, store: ClaudeTranscriptCopies,
  current: () => boolean): Promise<"waiting" | "held" | "skip"> {
  const { target, project, session, placed } = copy;
  function confirmed() {
    const record = readConversationRecord(dir), launch = record?.launch;
    if (!launch || launch.began || launch.switched || launch.id !== session || launch.account !== target ||
        launch.folder !== project || record?.next !== "resume" || record.own?.id !== session ||
        record.own.folder !== project || record.own.account !== target) return false;
    const status = readStatusLine(dir);
    if (status?.launch !== launch.launch || status.id !== session) return false;
    try {
      const last = claudeProfileSpans(dir, session).at(-1);
      return last?.profile === target && last.launch === launch.launch;
    } catch { return false; }
  }

  try {
    if (!holdsEnabled(home) || !current()) return "skip";
    if (!confirmed()) return "waiting";
    const expected = join(credentialProfileHome(home, "claude-code", target), "projects", project, session + ".jsonl");
    if (placed.path !== expected) return "skip";
    const ledger = await loadLedger(join(dir, "cache-ledger.json"));
    const dest = ledger.files[expected];
    if (dest?.kind !== "claude" || !dest.profileSwitchAt || dest.ino !== placed.ino || dest.offset < placed.size) return "skip";
    const held = await store.hold(copy.id, copy, (path, bytes, ino) => {
      const src = ledger.files[path];
      return src?.kind === "claude" && src.profileSwitchAt === dest.profileSwitchAt &&
        Number.isSafeInteger(src.ino) && BigInt(src.ino) === ino && src.offset === bytes && bytes === placed.size &&
        lstatSync(expected).ino === placed.ino && holdsEnabled(home) && current() && confirmed();
    });
    return held ? "held" : "skip";
  } catch { return "skip"; }
}
