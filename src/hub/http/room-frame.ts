import { isDeepStrictEqual } from "node:util";
import type { RoomEvent } from "../rooms/types.js";

type Body = Record<string, unknown>;

/** One slot for one publication. Only the pending deliveries hold its key. A new
 * publish of the same event object must never find an earlier encoding. */
const encodings = new WeakMap<object, { body: Body; json: string }>();

function encode(dispatch: object, body: Body): string {
  const old = encodings.get(dispatch);
  // A receipt, deletion or other change may land between two paced deliveries.
  // Compare a value snapshot, even when the producer reused the object.
  if (old && isDeepStrictEqual(old.body, body)) return old.json;
  const json = JSON.stringify(body);
  encodings.set(dispatch, { body: structuredClone(body), json });
  return json;
}

function messageShape(data: Body, unread: boolean): boolean {
  const keys = Object.keys(data);
  return keys.length === (unread ? 3 : 2) && keys[0] === "roomId" && keys[1] === "message" && (!unread || keys[2] === "unread");
}

function frame(type: RoomEvent["type"], json: string): string {
  return `event: ${type}\ndata: ${json}\n\n`;
}

/** Only called after projection. Never reuse a viewer's room summary, unread
 * count, pins or owner-only message variant. A direct publication addresses
 * exactly one person and still projects separately for each authorized tab. */
export function roomFrame(event: RoomEvent, data: Body, combined: boolean, dispatch?: object): string {
  const { type, roomId } = event;
  const share = dispatch && !event.removedPerson && data.roomId === roomId;
  if (share && (type === "message.added" || type === "message.updated") && data.message &&
      (event.audiencePerson || data.message === event.data.message) &&
      messageShape(data, !!event.includeUnread)) {
    const json = encode(dispatch, { roomId, message: data.message });
    if (!event.includeUnread) return frame(type, json);
    if (combined && Number.isSafeInteger(data.unread)) {
      return frame(type, json.slice(0, -1) + `,"unread":${data.unread}}`);
    }
    if (!combined) return frame(type, json) + frame("unread.changed", JSON.stringify({ roomId, unread: data.unread }));
  }
  if (event.includeUnread && (!data.message || !combined)) {
    const { unread, ...messageData } = data;
    const count = frame("unread.changed", JSON.stringify({ roomId, unread }));
    return data.message ? frame(type, JSON.stringify(messageData)) + count : count;
  }
  if (share && data === event.data && (type === "presence.changed" || type === "member.changed")) {
    return frame(type, encode(dispatch, data));
  }
  return frame(type, JSON.stringify(data));
}
