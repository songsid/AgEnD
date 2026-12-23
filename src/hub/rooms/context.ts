import type Database from "better-sqlite3";
import type { HubCore } from "../http/core.js";
import type { HubRoomContextRow, HubTx } from "../types.js";
import type { RoomPostRow } from "./agents.js";
import { createHash } from "node:crypto";
import { HubProtocolError } from "../validation.js";
export const boundedRoomText = (value: string, bytes: number): string => {
  if (Buffer.byteLength(value) <= bytes) return value;
  let out = "", used = 0;
  for (const c of value) { const n = Buffer.byteLength(c); if (used + n > bytes) break; out += c; used += n; }
  return out;
};
/** The replied-to post, while both sides of the ask may see it: in this room, not deleted, posted at or after `floor`. */
export function visibleReplyTarget(db: Database.Database, post: { room_id: string; reply_to: string | null }, floor: number): { id: string } | undefined {
  return post.reply_to ? db.prepare("SELECT * FROM hub_room_posts WHERE id=? AND room_id=? AND sequence>=? AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=hub_room_posts.id),sequence)>=? AND deleted_at IS NULL").get(post.reply_to, post.room_id, floor, floor) as { id: string } | undefined : undefined;
}
export function roomContext(core: HubCore, db: Database.Database, post: { id: string; room_id: string; sequence: number; reply_to: string | null }, floor: number, after = 0, includeFileCount = false): HubRoomContextRow[] {
  type Row = { id: string; sequence: number; author_name: string; content_ref: string; created_at: number };
  const rows = db.prepare("SELECT * FROM hub_room_posts WHERE room_id=? AND sequence<? AND sequence>=? AND sequence>? AND COALESCE((SELECT audience_sequence FROM hub_room_post_lineage l WHERE l.post_id=hub_room_posts.id),sequence)>=? AND deleted_at IS NULL AND author_kind<>'system' AND (stage IS NULL OR stage='answered') ORDER BY sequence DESC LIMIT 30")
    .all(post.room_id, post.sequence, floor, after, floor) as Row[];
  const anchor = visibleReplyTarget(db, post, floor) as Row | undefined;
  if (anchor && !rows.some(r => r.id === anchor.id)) rows.push(anchor);
  const files = includeFileCount ? core.deps.attachments?.countsForMessages(db, post.room_id, rows.map(row => row.id)) : undefined;
  return rows.sort((a, b) => a.sequence - b.sequence).map(row => {
    const fileCount = files?.get(row.id);
    return { author: boundedRoomText(row.author_name, 256),
      text: boundedRoomText(core.deps.content.get(row.content_ref)?.question ?? "", 2048), at: row.created_at,
      ...(row.id === post.reply_to ? { repliedTo: true as const } : {}), ...(fileCount ? { fileCount } : {}) };
  });
}

/** Context was saved as a wire snapshot. Redact matching historical references in place so neither audit
 * access nor a queued delivery can expose the old quote. Older snapshots identify context rows by author and time. */
export function redactSavedRoomContext(core: HubCore, db: Database.Database, tx: HubTx, post: RoomPostRow): void {
  const redact = core.deps.content.redactRoomContext;
  if (!redact) throw new HubProtocolError("unavailable");
  const name = boundedRoomText(post.author_name, 256);
  const rewrite = (ref: string, isParent: boolean) => {
    const bytes = core.deps.content.get(ref)?.question;
    if (bytes === undefined) return;
    const saved = JSON.parse(bytes) as { text: string; context: HubRoomContextRow[]; attachments?: unknown[] };
    const context = saved.context.filter(row => row.author !== name || row.at !== post.created_at);
    if (!isParent && context.length === saved.context.length) return;
    if (isParent) {
      saved.text = "";
      delete saved.attachments;
    }
    const next = JSON.stringify({ ...saved, context });
    redact.call(core.deps.content, tx, ref, next);
    return createHash("sha256").update(next).digest("hex");
  };
  const deliveries = db.prepare(`SELECT d.id,d.parent_id,d.payload_ref FROM hub_room_deliveries d JOIN hub_room_posts parent ON parent.id=d.parent_id
      WHERE d.room_id=? AND parent.sequence>=?`).all(post.room_id, post.sequence) as { id: string; parent_id: string; payload_ref: string }[];
  const updateDelivery = db.prepare(`UPDATE hub_room_deliveries SET payload_digest=?,
    payload_redacted=CASE WHEN state='sent' OR sent_epoch<>0 THEN 1 ELSE payload_redacted END WHERE id=?`);
  for (const row of deliveries) {
    const digest = rewrite(row.payload_ref, row.parent_id === post.id);
    if (digest) updateDelivery.run(digest, row.id);
  }
  const assistants = db.prepare(`SELECT a.id,a.parent_id,a.payload_ref FROM hub_room_assistant_calls a JOIN hub_room_posts parent ON parent.id=a.parent_id
      WHERE a.room_id=? AND parent.sequence>=?`).all(post.room_id, post.sequence) as { id: string; parent_id: string; payload_ref: string }[];
  const updateAssistant = db.prepare("UPDATE hub_room_assistant_calls SET payload_digest=? WHERE id=?");
  for (const row of assistants) {
    const digest = rewrite(row.payload_ref, row.parent_id === post.id);
    if (digest) updateAssistant.run(digest, row.id);
  }
}
