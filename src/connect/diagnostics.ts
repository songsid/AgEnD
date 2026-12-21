import { createHash } from "node:crypto";

export interface AssistantLog { info(line: string): void }
type Event = "request" | "ticket" | "connect" | "disconnect" | "queued" | "sent" | "acked" | "replay" | "gap" | "wait_start" | "wait_end";
interface Fields {
  bytes?: number; agent?: string; epoch?: string; seq?: number; connection?: number;
  after?: number; high?: number; oldest?: number; waitMs?: number; wait?: number;
  outcome?: "accepted" | "uncertain" | "granted" | "refused" | "reply" | "timeout" | "empty" | "busy" | "aborted" | "error";
  reason?: "gateway" | "headers" | "auth" | "body" | "closed" | "changed" | "selection" | "limit" | "unavailable"
    | "authorized" | "ticket" | "expired" | "protocol" | "peer" | "socket" | "invalid_ack" | "gap" | "backpressure"
    | "resume_timeout" | "pong_timeout" | "revoked" | "removed" | "shutdown" | "subscription" | "invalidated";
}

function short(value?: string) {
  return value === undefined ? undefined : createHash("sha256").update(value).digest("hex").slice(0, 12);
}

// The daemon's pretty transport expands object fields onto extra lines. Keep the
// payload on the message line and explicitly pick fields, never a frame or error.
export function assistantLog(log: AssistantLog | undefined, event: Event, f: Fields) {
  if (!log) return;
  try {
    const { bytes, outcome, reason, connection, seq, after, high, oldest, wait, waitMs } = f;
    log.info("assistant-inbox " + JSON.stringify({ event, bytes, outcome, reason, connection,
      agent: short(f.agent), epoch: short(f.epoch), seq, after, high, oldest, wait, waitMs }));
  } catch { /* Diagnostics must not interrupt delivery. */ }
}
export type AssistantReason = NonNullable<Fields["reason"]>;
