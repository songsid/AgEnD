// M-4350 (sub-topic chats §3): before an agent is deleted, its own worktree is asked for uncommitted work. The delete
// dialogs say what would be discarded and, when the person goes ahead, send that they chose to discard it. Without
// that, the server refuses the delete and keeps everything (a change made while the dialog was open is caught there).
import { register, t } from "/assets/app-i18n.js";
import { api } from "./settings-confirm.js";

register("worktreeDelete", {
  en: {
    changesOne: "Its worktree has 1 uncommitted change. Deleting the agent discards it. Its branch and commits stay.",
    changes: "Its worktree has {0} uncommitted changes. Deleting the agent discards them. Its branch and commits stay.",
    unknown: "AgEnD couldn't check all the changes in this worktree. Review them in the worktree before deleting the agent.",
    refused: "The agent wasn't deleted: its worktree has new uncommitted changes. Press Delete again to review them.",
    inUse: "The agent wasn't deleted: a shell or editor has its worktree open. Close it, then try again.",
    running: "The agent wasn't deleted: one of its processes is still running. Stop it, then try again.",
  },
  "zh-TW": {
    changesOne: "它的 worktree 有 1 項未提交的變更。刪除這個 Agent 會捨棄這項變更，分支和已提交的內容會保留。",
    changes: "它的 worktree 有 {0} 項未提交的變更。刪除這個 Agent 會捨棄這些變更，分支和已提交的內容會保留。",
    unknown: "AgEnD 無法確認這個工作資料夾裡的所有變更。請先在工作資料夾裡檢查，再刪除 Agent。",
    refused: "Agent 沒有刪除：它的 worktree 有新的未提交變更。再按一次刪除即可查看。",
    inUse: "Agent 沒有刪除：有終端機或編輯器開著它的 worktree。關掉後再試一次。",
    running: "Agent 沒有刪除：它還有一個程序在執行。停止那個程序後再試一次。",
  },
});

// Settings' apply list words a refused step by its code (panel-settings.js applyErrorText): this one is ours.
register("settings", {
  en: {
    applyError_uncommitted_changes: "the agent wasn't deleted: its worktree has uncommitted changes now. Delete it again to review them",
    applyError_worktree_in_use: "the agent wasn't deleted: a shell or editor has its worktree open. Close it, then try again",
    applyError_agent_process_running: "the agent wasn't deleted: one of its processes is still running. Stop it, then try again",
  },
  "zh-TW": {
    applyError_uncommitted_changes: "Agent 沒有刪除：它的 worktree 現在有未提交的變更。再刪除一次即可查看",
    applyError_worktree_in_use: "Agent 沒有刪除：有終端機或編輯器開著它的 worktree。關掉後再試一次",
    applyError_agent_process_running: "Agent 沒有刪除：它還有一個程序在執行。停止那個程序後再試一次",
  },
});

/**
 * What deleting `name` would discard: `{ changes, preview }` (0 when nothing, null when it couldn't be read), or null when the
 * agent has no worktree of its own or the question couldn't be asked (the server still checks before it deletes).
 */
export async function worktreeChangesOf(name) {
  try {
    const r = await api(`/ui/instances/${encodeURIComponent(name)}/worktree-changes`);
    if (!r.ok || !r.body || r.body.worktree !== true) return null;
    return { changes: typeof r.body.changes === "number" ? r.body.changes : null, preview: r.body.preview };
  } catch { return null; }
}

/** Only an inspected, nonempty worktree can receive a discard grant. */
export const discards = (state) => state?.changes > 0 && /^[a-f0-9]{64}$/.test(state.preview);
export const discardQuery = (state) => discards(state) ? `?discard_changes=1&worktree_preview=${state.preview}` : "";

/** The dialog's line about it, or null when there is nothing to say. */
export function discardWarning(state) {
  if (!state || state.changes === 0) return null;
  if (state.changes === null) return t("worktreeDelete.unknown");
  return state.changes === 1 ? t("worktreeDelete.changesOne") : t("worktreeDelete.changes", state.changes);
}

/** A server answer that refused the delete for uncommitted work (changed after the dialog asked). */
export const refusedForChanges = (body) => !!body && body.code === "uncommitted_changes";
export const refusedText = () => t("worktreeDelete.refused");
/** #5082 review r4: refused because a shell or editor has the worktree open (nothing to re-read: closing it is the step). */
export const refusedInUse = (body) => !!body && body.code === "worktree_in_use";
export const inUseText = () => t("worktreeDelete.inUse");
/** #5082 review r6: refused because one of the agent's own processes is still running after its stop. */
export const refusedRunning = (body) => !!body && body.code === "agent_process_running";
export const runningText = () => t("worktreeDelete.running");
