import { isClaudeMainRecord } from "./claude-model-observation.js";

export interface ClaudeSafeguardError {
  model: string;
  id: string;
  session: string;
  since: number;
  parent: string | null;
}

// The initial refusal, continuation and fallback are not terminal events.
// Only accept Claude's own final diagnostic, including its second sentence.
function stoppedModel(raw: string): string | null {
  const text = raw.replace(/\s+/g, " ").trim();
  const match = /^API Error: ((?:Claude )?[A-Z][A-Za-z0-9.-]*(?: [A-Za-z0-9.-]+){0,4})(?:'s safeguards flagged this (message|session)(?=\.| \()| can't help with this\. Start a new session to continue\.(?= |$))/.exec(text);
  if (!match) return null;
  const [, model, scope] = match;
  if (scope && !text.includes("Claude Code can't respond to " +
    (scope === "session" ? "your last message" : "this message") + " with " + model + ".")) return null;
  return model;
}

export function claudeSafeguardError(entry: any): ClaudeSafeguardError | null {
  if (entry?.type !== "assistant" || entry.isApiErrorMessage !== true ||
      !isClaudeMainRecord({ ...entry, isApiErrorMessage: false }) ||
      entry.message?.role !== "assistant" || entry.message.stop_reason !== "refusal" ||
      typeof entry.uuid !== "string" || !entry.uuid || typeof entry.sessionId !== "string" || !entry.sessionId ||
      (entry.session_id && entry.session_id !== entry.sessionId)) return null;
  const since = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  const content = entry.message.content;
  const text = Array.isArray(content) && content.length === 1 && content[0]?.type === "text" ? content[0].text : content;
  const model = typeof text === "string" && stoppedModel(text);
  if (!model || !Number.isFinite(since)) return null;
  return { model, id: entry.uuid, session: entry.sessionId, since,
    parent: typeof entry.parentUuid === "string" ? entry.parentUuid : null };
}

// The pane can justify a delivery hold, never a transcript cut or a resend.
// Require the last CLI error block immediately above an empty input box.
export function claudeSafeguardPane(pane: string): string | null {
  const lines = pane.split(/\r?\n/).map(line => line.trimEnd());
  const prompt = lines.lastIndexOf("❯");
  if (prompt < 2 || !/^─{8,}$/.test(lines[prompt - 1]) || !/^─{8,}$/.test(lines[prompt + 1] ?? "")) return null;
  let start = prompt - 2;
  while (start >= 0 && (!lines[start] || /^\s/.test(lines[start]))) start--;
  if (start < 0 || !/^∷ API Error: /.test(lines[start])) return null;
  const text = lines.slice(start, prompt - 1).join("\n").replace(/^∷ /, "");
  if (!/Details: `?\[[\w-]+\]`?(?:\s+Message ID: [\w-]+)?\s*$/.test(text)) return null;
  if (!text.includes("https://www.anthropic.com/legal/aup") && !text.includes("https://support.claude.com/en/articles/16049681")) return null;
  return stoppedModel(text);
}
