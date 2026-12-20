import type { RoomEvent } from "./types.js";

// Count routed people, a lower bound on deliveries. Extra tabs on one account
// never force snapshot work on small rooms or the direct path.
const MIN_SHARED_VIEWERS = 8;

function freezeTree(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeTree(child);
}

export interface RoomDispatch {
  readonly event: RoomEvent;
  frame?: string;
}

/** The producer may reuse its object. Give just this publication a private
 * immutable revision. Nothing holds its encoded bytes beyond the queued work. */
export function prepareRoomDispatch(source: RoomEvent, viewers: number): RoomDispatch | undefined {
  if (viewers < MIN_SHARED_VIEWERS || source.audiencePerson || source.removedPerson || source.readPerson ||
      source.data.roomId !== source.roomId) return;
  switch (source.type) {
    case "message.added":
    case "message.updated":
      if (!source.data.message) return;
      if (source.includeUnread) {
        const keys = Object.keys(source.data);
        if (keys.length !== 2 || keys[0] !== "roomId" || keys[1] !== "message") return;
      }
      break;
    case "presence.changed":
    case "member.changed":
      if (source.includeUnread) return;
      break;
    default: return;
  }
  const event = structuredClone(source);
  freezeTree(event);
  return { event };
}

/** Called only after the tab's current projection. An owner action, tombstone
 * or hidden answer must take the independent encoder, even on a cache hit. */
export function sharedRoomFrame(dispatch: RoomDispatch, event: RoomEvent, data: Record<string, unknown>, combined: boolean): string | undefined {
  if (event !== dispatch.event) return;
  if (event.includeUnread) {
    if (!data.message || data.message !== event.data.message ||
        data.roomId !== event.roomId || !Number.isSafeInteger(data.unread)) return;
    const keys = Object.keys(data);
    if (keys.length !== 3 || keys[0] !== "roomId" || keys[1] !== "message" || keys[2] !== "unread") return;
  } else if (data !== event.data) return;
  const frame = dispatch.frame ??= `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
  if (!event.includeUnread) return frame;
  if (combined) return frame.slice(0, -3) + `,"unread":${data.unread}}\n\n`;
  return frame + `event: unread.changed\ndata: ${JSON.stringify({ roomId: event.roomId, unread: data.unread })}\n\n`;
}
