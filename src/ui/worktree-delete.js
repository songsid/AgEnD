// M-4350 (sub-topic chats §3): before an agent is deleted, its own worktree is asked for uncommitted work. The delete
// dialogs say what would be discarded and, when the person goes ahead, send that they chose to discard it. Without
// that, the server refuses the delete and keeps everything (a change made while the dialog was open is caught there).
import { register, t } from "/assets/app-i18n.js";
import { api } from "./settings-confirm.js";

register("worktreeDelete", {
  en: {
    changesOne: "Its worktree has 1 uncommitted change. Deleting the agent discards it. Its branch and commits stay.",
    changes: "Its worktree has {0} uncommitted changes. Deleting the agent discards them. Its branch and commits stay.",
    unknown: "AgEnD couldn't check its worktree for uncommitted changes. Deleting the agent removes the worktree with anything uncommitted. Its branch and commits stay.",
    refused: "The agent is still here: its worktree has uncommitted changes. Delete again to review them.",
  },
  "zh-TW": {
    changesOne: "它的 worktree 有 1 項未提交的變更。刪除這個 Agent 會捨棄這項變更，分支和已提交的內容會保留。",
    changes: "它的 worktree 有 {0} 項未提交的變更。刪除這個 Agent 會捨棄這些變更，分支和已提交的內容會保留。",
    unknown: "AgEnD 無法確認它的 worktree 有沒有未提交的變更。刪除這個 Agent 會連同未提交的內容一起移除 worktree。分支和已提交的內容會保留。",
    refused: "Agent 仍保留：它的 worktree 有未提交的變更。再按一次刪除即可查看。",
  },
});

// Settings' apply list words a refused step by its code (panel-settings.js applyErrorText): this one is ours.
register("settings", {
  en: {
    applyError_uncommitted_changes: "the agent's worktree has uncommitted changes now, so the agent is still here. Delete it again to review them",
  },
  "zh-TW": {
    applyError_uncommitted_changes: "這個 Agent 的 worktree 現在有未提交的變更，所以 Agent 仍保留。再刪除一次即可查看",
  },
});

/**
 * What deleting `name` would discard: `{ changes }` (0 when nothing, null when it couldn't be read), or null when the
 * agent has no worktree of its own or the question couldn't be asked (the server still checks before it deletes).
 */
export async function worktreeChangesOf(name) {
  try {
    const r = await api(`/ui/instances/${encodeURIComponent(name)}/worktree-changes`);
    if (!r.ok || !r.body || r.body.worktree !== true) return null;
    return { changes: typeof r.body.changes === "number" ? r.body.changes : null };
  } catch { return null; }
}

/** True when the delete must say it discards the worktree's uncommitted work (and send that the person chose to). */
export const discards = (state) => !!state && state.changes !== 0;

/** The dialog's line about it, or null when there is nothing to say. */
export function discardWarning(state) {
  if (!discards(state)) return null;
  if (state.changes === null) return t("worktreeDelete.unknown");
  return state.changes === 1 ? t("worktreeDelete.changesOne") : t("worktreeDelete.changes", state.changes);
}

/** A server answer that refused the delete for uncommitted work (changed after the dialog asked). */
export const refusedForChanges = (body) => !!body && body.code === "uncommitted_changes";
export const refusedText = () => t("worktreeDelete.refused");
