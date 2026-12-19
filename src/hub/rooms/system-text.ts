import type Database from "better-sqlite3";

/**
 * M-4810: a system post's line in English, from its event, never from stored content. System posts do not bind their
 * text (the leader, 12-19: their meaning is the `system` event, and binding would retain content no one reads), so a
 * real Hub reads that content back as nothing. The posting code and every reader use these same lines, so an agent's
 * history (and an AI app's read) says what happened instead of an empty text. The web words events from `system`.
 */
export type MentionStopReason = "all" | "ambiguous" | "depth" | "rate" | "capacity";
export const systemLines = {
  roomCreated: (name: string) => `${name} created this room.`,
  memberJoined: (name: string) => `${name} joined this room.`,
  adminJoined: (name: string) => `${name} joined as a room manager.`,
  appRateLimited: (name: string) => `${name}'s AI app was slowed down.`,
  pollClosed: (votes?: number) => votes === undefined ? "Poll closed" : `Poll closed · ${votes} voted`,
  mentionStopped: (reason: MentionStopReason, name: string, retryAt?: number | null) =>
    reason === "all" ? "Agents can't use @All agents. This message was not sent to other agents."
    : reason === "ambiguous" ? `More than one member is named "${name}", so this mention was not delivered.`
    : reason === "depth" ? "Agents have asked each other several times in a row, so this stops here. They can ask each other again after a person writes in the room."
    : reason === "capacity" ? "The Hub is busy, so this mention was not delivered."
    : `${name} is posting too often, so this mention was not delivered. It can try again after ${new Date(retryAt!).toISOString()}.`,
};

/** The line for a system post whose content is not readable; undefined for kinds that bind their own text. */
export function systemPostLine(db: Database.Database, row: { id: string; author_kind: string; author_id: string; author_name: string }): string | undefined {
  if (row.author_kind !== "system") return undefined;
  switch (row.author_id) {
    case "room-created": return systemLines.roomCreated(row.author_name);
    case "member-joined": return systemLines.memberJoined(row.author_name);
    case "admin-joined": return systemLines.adminJoined(row.author_name);
    case "app-rate-limited": return systemLines.appRateLimited(row.author_name);
    case "poll-closed": return systemLines.pollClosed();
    case "agent-mention-stopped": {
      const stop = db.prepare("SELECT reason,name,retry_at FROM hub_room_agent_stops WHERE post_id=?").get(row.id) as
        { reason: MentionStopReason; name: string; retry_at: number | null } | undefined;
      return stop ? systemLines.mentionStopped(stop.reason, stop.name, stop.retry_at) : undefined;
    }
    default: return undefined;   // purpose-changed, office-changed, office-style-changed bind their text; secret-sent is never shown to agents
  }
}
