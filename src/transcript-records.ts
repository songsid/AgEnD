/** Provider record grammar only. No filesystem, SQLite, backend construction or account access. */
import type { TranscriptEvents } from "./transcript-sources.js";
import type { TranscriptTurnEvent } from "./transcript-turns.js";
import { claudeFollowRecords, type FollowObservation } from "./workspace-follow-records.js";
import { isClaudeMainRecord, type ClaudeModelRecord } from "./claude-model-observation.js";
import type { Compaction } from "./compaction-divider.js";
export interface ClaudePromptObservation { at: number | null; fromNewInput: boolean }
/**
 * M-4600 (#5372): a claude.ai connector's sign-in that Claude holds for the person — its `authenticate` tool call waits,
 * and the transcript records a system/informational row marked `heldToConnectors: true`. `link`: an https address the
 * row's own text carries (the step to take), if any; `at`: when Claude wrote it.
 */
export interface ClaudeConnectorSigninHeld { text: string; link: string | null; at: number | null }
const HTTPS_LINK = /https:\/\/[^\s<>()"'`]+/;

export type TranscriptRecordEvent =
  | ["tool_use", string, unknown, string?] | ["tool_result", string, unknown]
  | ["connector_signin_held", ClaudeConnectorSigninHeld] | ["connector_auth_call", string, string]
  | ["assistant_text", string] | ["model_answer"] | ["system_informational", string, number | null]
  | ["api_error", string, number | null, number | null, string | null] | ["user_prompt", ClaudePromptObservation?]
  | ["codex_model_status", "unavailable" | "available", string | undefined]
  | ["codex_reviewer_override", string]
  | ["claude_session_refused", string, number]
  | ["workspace_follow", FollowObservation]
  | ["model_observation", ClaudeModelRecord, undefined, boolean]
  | ["background_task", "started" | "ended", string]
  | ["compaction", Compaction];
export interface CodexRecordState { appliedModel?: string; openTurnId: string; openTurn: string | null; turnKnown: boolean }
const CODE_MODE_HOST_SPAWN_FAILED = /^failed to spawn code-mode host (\/[^\n]*)\/bin\/codex-code-mode-host: No such file or directory \(os error 2\)$/;

/** The package root a rollout tool output reports a missing code-mode host under, or null. */
export function codexCodeModeHostMissingRoot(output: unknown): string | null {
  return typeof output === "string" ? CODE_MODE_HOST_SPAWN_FAILED.exec(output)?.[1] ?? null : null;
}

/**
 * M-4299: the reviewer Codex actually routes on-request approvals to, when it is not the person. AgEnD launches every
 * on-request Codex with `approvals_reviewer="user"` (CODEX_HUMAN_REVIEWER); a managed requirement (requirements.toml,
 * cloud or MDM) can still resolve it to automatic review. `thread_settings_applied` records the effective reviewer
 * (`approvals_reviewer`) next to the one asked for (`requested_approvals_reviewer`, 0.174+), measured on 0.174 and 0.175.
 * Bypass launches record `approval_policy: "never"` and are never reported.
 * #5026 review: only an override is reported — the person was asked for (`requested_approvals_reviewer: "user"`) and
 * something else was applied. Automatic review asked for (a thread from before AgEnD pinned the reviewer, or one chosen
 * in Codex) proves the routing, not a managed setting, so the notice's cause would be a guess: nothing is said.
 * Codex writes the line on every turn, so a launch's own settings arrive after the transcript attaches.
 */
export function codexReviewerOverride(settings: unknown): string | null {
  const s = settings as { approval_policy?: unknown; approvals_reviewer?: unknown; requested_approvals_reviewer?: unknown } | null | undefined;
  const reviewer = s?.approvals_reviewer;
  if (s?.approval_policy !== "on-request" || s.requested_approvals_reviewer !== "user"
      || typeof reviewer !== "string" || !/^[a-z_]{1,40}$/.test(reviewer)) return null;
  return reviewer === "user" ? null : reviewer;
}

export function codexTurnRecord(entry: Record<string, unknown>, state: CodexRecordState, turns: TranscriptTurnEvent[], records?: TranscriptRecordEvent[]): boolean {
    const p = entry.payload as Record<string, unknown> | undefined;
    if (!p) return false;
    if (entry.type === "event_msg") {
      if (p.type === "thread_settings_applied") {
        const model = (p.thread_settings as { model?: unknown } | undefined)?.model;
        state.appliedModel = typeof model === "string" && /^[a-zA-Z0-9._:/-]{1,160}$/.test(model) ? model : undefined;
        const reviewer = codexReviewerOverride(p.thread_settings);
        if (reviewer) records?.push(["codex_reviewer_override", reviewer]);
      }
      if (p.type === "task_complete") {
        const info = (p.error as { codex_error_info?: unknown } | null)?.codex_error_info;
        if (info === "model_not_found") records?.push(["codex_model_status", "unavailable", state.appliedModel]);
        else if (!p.error && typeof p.last_agent_message === "string") records?.push(["codex_model_status", "available", state.appliedModel]);
      }
      if (p.type === "task_started" && typeof p.turn_id === "string") {
        state.openTurnId = p.turn_id;
        state.openTurn = p.turn_id;
        state.turnKnown = true;
        turns.push({ kind: "start", turnId: p.turn_id });
      } else if ((p.type === "task_complete" || p.type === "turn_aborted") && typeof p.turn_id === "string") {
        const end = p.type === "turn_aborted" ? "aborted" : p.last_agent_message == null ? "error" : "complete";
        if (state.openTurn === p.turn_id) state.openTurn = null;
        state.turnKnown = true;
        turns.push({ kind: "end", turnId: p.turn_id, end });
      }
      return true;
    }
    if (entry.type === "response_item" && p.type === "message" && p.role === "user") {
      const text = (p.content as Array<Record<string, unknown>> | undefined ?? [])
        .map(block => typeof block.text === "string" ? block.text : "").join("\n");
      const at = Date.parse(String(entry.timestamp ?? ""));
      if (text.trim() && Number.isFinite(at)) turns.push({ kind: "user", turnId: state.openTurnId, text, at });
      return true;
    }
    return false;
}
export function codexToolRecord(entry: Record<string, unknown>, events: TranscriptEvents): void {
  const p = entry.payload as Record<string, unknown> | undefined;
  if (!p || entry.type !== "response_item") return;
      if (p.type === "function_call") {
        let input: unknown = p.arguments;
        if (typeof input === "string") { try { input = JSON.parse(input); } catch { /* keep raw */ } }
        events.toolUses.push({ name: String(p.name ?? "unknown"), input });
      } else if (p.type === "custom_tool_call") {
        events.toolUses.push({ name: String(p.name ?? "unknown"), input: p.input });
      } else if (p.type === "local_shell_call") {
        const action = p.action as Record<string, unknown> | undefined;
        events.toolUses.push({ name: "shell", input: { command: action?.command } });
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        events.toolResults.push({ name: String(p.name ?? "unknown") });
        const root = codexCodeModeHostMissingRoot(p.output);
        if (root) (events.codexPackageMissingHost ??= []).push(root);
      } else if (p.type === "message" && p.role === "assistant") {
        const content = p.content as Array<Record<string, unknown>> | undefined;
        for (const block of content ?? []) {
          const text = block.text;
          if (typeof text === "string" && text.trim()) events.assistantTexts.push(text);
        }
      }
}
export function codexWholeLine(head: string): boolean {
  return head.includes('"type":"event_msg"') || (head.includes('"type":"response_item"') && /"payload":\{"type":"message"/.test(head));
}

/**
 * #1218 P0: a rollout line too long to parse (an output of MBs, a huge call input) — what its head still says, so the
 * bubble keeps the step: a call by its name, or an output. Turn records and messages are read whole (codexWholeLine).
 */
export function codexLongHead(head: string, events: TranscriptEvents): void {
  if (!head.includes('"type":"response_item"')) return;
  const type = /"payload":\{[^{}]{0,400}?"type":"(function_call|custom_tool_call|function_call_output|custom_tool_call_output)"/.exec(head)?.[1];
  if (type === "function_call" || type === "custom_tool_call") {
    const name = /"name":"([^"]{1,200})"/.exec(head)?.[1];
    events.toolUses.push({ name: name ?? "unknown", input: undefined });
  } else if (type) events.toolResults.push({ name: "unknown" });
}

/** Claude writes this stub into the main conversation when it rejects a tool use or is interrupted. */
export function isClaudeInterruptRecord(entry: any): boolean {
  const message = entry?.message;
  return entry?.type === "user" && message?.role === "user"
    && Array.isArray(message.content) && message.content.length === 1
    && message.content[0]?.type === "text"
    && typeof message.content[0].text === "string"
    && /^\[Request interrupted by user(?: for tool use)?\]$/.test(message.content[0].text);
}

/** M-4279: Claude's reply to an Agent call that runs on in the background (its main turn may end before it does). */
const ASYNC_AGENT_LAUNCHED = /^Async agent launched successfully\b/;
/** A child that stopped only to wait on background work of its own: it has not finished (Claude Code 2.1.326, M-3270). */
const TASK_WAITING = /\bis waiting on its own background work\b/i;
const TASK_TOOL_USE = /<tool-use-id>([\w-]{1,160})<\/tool-use-id>/;
/** The text of a tool result (a string, or its text blocks). */
function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).join("") : "";
}
/**
 * M-4279: a background task's end, as the parent's transcript tells it — the task notification naming the call that
 * launched it: a system prompt (the parent was idle) or the queued command a busy turn took in. Null for anything else.
 */
export function claudeTaskNotificationCall(entry: any): string | null {
  if (!entry || entry.isSidechain === true) return null;
  const a = entry.attachment;
  const text = entry.type === "user" && entry.origin?.kind === "task-notification" && entry.origin?.producer === "session-task"
    && typeof entry.message?.content === "string" ? entry.message.content
    : entry.type === "attachment" && a?.type === "queued_command" && a.commandMode === "task-notification"
      && a.origin?.kind === "task-notification" && a.origin?.producer === "session-task" && typeof a.prompt === "string" ? a.prompt : null;
  if (text === null || !text.startsWith("<task-notification>") || TASK_WAITING.test(text)) return null;
  return TASK_TOOL_USE.exec(text)?.[1] ?? null;
}

export function claudeTranscriptRecord(entry: any, emit: (...event: TranscriptRecordEvent) => void): void {
    for (const observation of claudeFollowRecords(entry)) emit("workspace_follow", observation);
    const ended = claudeTaskNotificationCall(entry);
    if (ended) emit("background_task", "ended", ended);
    // #2834: Claude's own status notes (e.g. its usage-limit auto-continue) — a system record, not model output.
    if (entry.type === "system" && entry.subtype === "informational" && (typeof entry.content === "string" || entry.heldToConnectors === true)) {
      const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
      const text = typeof entry.content === "string" ? entry.content : "";
      // M-4600 (#5372): a connector sign-in held for the person (its `authenticate` call waits for it).
      if (entry.heldToConnectors === true) {
        emit("connector_signin_held", { text, link: HTTPS_LINK.exec(text)?.[0]?.replace(/[.,;:!?]+$/, "") ?? null, at: Number.isFinite(at) ? at : null });
      }
      if (typeof entry.content === "string") emit("system_informational", entry.content, Number.isFinite(at) ? at : null);   // when Claude wrote it: a reset already past is old
      return;
    }
    const msg = entry.message;
    if (!msg?.role || !msg?.content) return;
    // #2822: Claude records a failed API call as an assistant record of its own (`isApiErrorMessage`) — the CLI's own
    // error, not model output: told as "api_error", never as "assistant_text".
    if (entry.type === "assistant" && entry.isApiErrorMessage === true) {
      const text = Array.isArray(msg.content)
        ? msg.content.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).join("")
        : String(msg.content);
      const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
      // Claude emits stored_login_refused for several unrelated configuration problems.
      // Only these session-owner diagnostics require the original AI account.
      if (entry.apiError === "stored_login_refused" && entry.error === "invalid_request" &&
          msg.role === "assistant" && isClaudeMainRecord({ ...entry, isApiErrorMessage: false }) &&
          typeof entry.sessionId === "string" && entry.sessionId && Number.isFinite(at) &&
          (text === "This session belongs to another account, so nothing was sent. Send a message to choose which account to use." ||
           text.startsWith("Nothing was sent: this session can't continue on your current sign-in."))) {
        emit("claude_session_refused", entry.sessionId, at);
      }
      emit("api_error", text, typeof entry.apiErrorStatus === "number" ? entry.apiErrorStatus : null, Number.isFinite(at) ? at : null,
        typeof entry.error === "string" ? entry.error : null);
      return;
    }

    // #2822: a prompt (a person's message, a system notice; a string, or text/image blocks) — never a meta record or a
    // tool result. The point a later API error is judged against.
    if (entry.type === "user" && entry.isMeta !== true && (typeof msg.content === "string"
      ? msg.content.trim() !== ""
      : Array.isArray(msg.content) && msg.content.length > 0 && msg.content.every((b: any) => b?.type === "text" || b?.type === "image"))) {
      const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
      emit("user_prompt", {
        at: Number.isFinite(at) ? at : null,
        fromNewInput: isClaudeMainRecord(entry) && !isClaudeInterruptRecord(entry)
          && !(entry.origin?.kind === "task-notification" && entry.origin?.producer === "session-task"),
      });
    }
    const contents = Array.isArray(msg.content) ? msg.content : [{ type: "text", text: msg.content }];
    // M-4293: the model itself answered in the main conversation — text or a tool call, never a sidechain's, a
    // subagent's or one of Claude's own synthetic records. Only this proves a sign-in works again.
    if (entry.type === "assistant" && msg.role === "assistant" && isClaudeMainRecord(entry) && msg.model !== "<synthetic>"
      && contents.some((b: any) => b?.type === "tool_use" || (b?.type === "text" && typeof b.text === "string" && b.text.trim() !== ""))) {
      emit("model_answer");
    }

    for (const block of contents) {
      if (block.type === "tool_use") {
        emit("tool_use", block.name ?? "unknown", block.input ?? {}, typeof block.id === "string" ? block.id : undefined);
        // M-4600: a claude.ai connector's authenticate call (its own event, so a resumed transcript's history never
        // seeds a live sign-in: the monitor drops it as history, as it does the held rows).
        if (typeof block.name === "string" && typeof block.id === "string" && /^mcp__claude_ai_.+__authenticate$/.test(block.name)) {
          emit("connector_auth_call", block.name, block.id);
        }
      } else if (block.type === "tool_result") {
        emit("tool_result", block.tool_use_id ?? "unknown", block.content);
        if (entry.isSidechain !== true && typeof block.tool_use_id === "string" && ASYNC_AGENT_LAUNCHED.test(toolResultText(block.content).trimStart())) {
          emit("background_task", "started", block.tool_use_id);
        }
      } else if (block.type === "text" && msg.role === "assistant" && block.text?.trim()) {
        emit("assistant_text", block.text);
      }
    }
}
export function claudeTranscriptLongHead(head: string, emit: (...event: TranscriptRecordEvent) => void): void {
    if (head.includes('"type":"tool_result"')) {
      for (const m of head.matchAll(/"tool_use_id":"([^"]{1,200})"/g)) emit("tool_result", m[1], undefined);
    }
    for (const m of head.matchAll(/"type":"tool_use"/g)) {
      const name = /"name":"([^"]{1,200})"/.exec(head.slice(m.index, m.index + 400));
      if (name) emit("tool_use", name[1], {});
    }
}
