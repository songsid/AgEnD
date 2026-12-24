import { randomUUID } from "node:crypto";
import type { RoomEvent } from "../rooms/types.js";

const WINDOW = 30_000;
const MAX_EVENTS = 256, MAX_BYTES = 256 * 1024;
const STREAM_EVENTS = 32, STREAM_BYTES = 32 * 1024;
const MAX_CURSORS = 4096, STREAM_CURSORS = 64;

interface Scope {
  epoch: symbol;
  identity: string;
  deadline: number;
}
interface Cursor {
  scope: Scope;
  at: number;
  sequence: number;
}
interface Entry {
  event: RoomEvent;
  bytes: number;
  at: number;
  sequence: number;
}

// Keep routing keys only. In particular, never hold the producer's message,
// cached projection, authority callback or shared serialized frame.
function reference(source: RoomEvent): RoomEvent {
  const { type, roomId, audiencePerson, removedPerson, readPerson, includeUnread, sequence } = source;
  const data: Record<string, unknown> = { roomId };
  if (type === "message.added" || type === "message.updated") {
    const id = audiencePerson ? source.data.messageId : (source.data.message as { id?: string })?.id;
    if (typeof id !== "string") throw Error("Missing post reference");
    data.messageId = id;
    if (source.data.parent) {
      const parent = (source.data.parent as { id?: string }).id;
      if (typeof parent !== "string") throw Error("Missing parent reference");
      data.parentId = parent;
    }
    if (source.data.missNotice === true) data.missNotice = true;   // S-679
  }
  if (type === "presence.changed") {
    if (typeof source.data.memberId !== "string") throw Error("Missing member reference");
    data.memberId = source.data.memberId;
  }
  if (removedPerson) data.removed = true;
  return { type, roomId, data, audiencePerson, removedPerson, readPerson, includeUnread, sequence };
}

/** One journal per HTTP mount. Cursor lookup is never a permission check. */
export class RoomReplay {
  private readonly entries: Entry[] = [];
  private readonly cursors = new Map<string, Cursor>();
  private bytes = 0;
  private generation = Symbol();
  sequence = 0;

  constructor(private readonly now: () => number) {}

  gap() {
    this.generation = Symbol();
    this.entries.length = this.bytes = 0;
    this.cursors.clear();
  }

  private trim(now: number) {
    while (this.entries.length && (this.entries.length > MAX_EVENTS || this.bytes > MAX_BYTES ||
      now - this.entries[0].at >= WINDOW)) this.bytes -= this.entries.shift()!.bytes;
    for (const [key, cursor] of this.cursors) {
      if (this.cursors.size <= MAX_CURSORS && now - cursor.at < WINDOW) break;
      this.cursors.delete(key);
    }
  }

  record(source: RoomEvent) {
    try {
      const at = this.now(), event = reference(source);
      const bytes = Buffer.byteLength(JSON.stringify(event));
      this.entries.push({ event, at, sequence: ++this.sequence, bytes });
      this.bytes += bytes;
      this.trim(at);
    } catch { this.gap(); }
  }

  open(scope: Scope, last: string | undefined, visible: (event: RoomEvent) => boolean) {
    // Bound variable-length scope metadata as well as the fixed-size UUID slots.
    if (Buffer.byteLength(scope.identity) > 4096) return;
    const generation = this.generation, through = this.sequence, at = this.now();
    this.trim(at);
    const previous = last && this.cursors.get(last);
    const pending: RoomEvent[] = [];
    let complete = false;
    if (previous && previous.scope.epoch === scope.epoch && previous.scope.identity === scope.identity &&
        previous.scope.deadline > at && previous.at <= at && at - previous.at < WINDOW &&
        previous.sequence >= (this.entries[0]?.sequence ?? through + 1) - 1) {
      let bytes = 0;
      complete = true;
      for (const entry of this.entries) {
        if (entry.sequence <= previous.sequence || !visible(entry.event)) continue;
        bytes += entry.bytes;
        if (entry.event.removedPerson || pending.length >= STREAM_EVENTS || bytes > STREAM_BYTES) {
          complete = false;
          break;
        }
        pending.push(entry.event);
      }
    }
    const previousAt = previous ? previous.at : -Infinity;
    const keys: string[] = [];
    const current = () => this.generation === generation && this.now() < scope.deadline;
    return {
      pending: complete ? pending : undefined, through,
      timely: () => current() && this.now() - previousAt < WINDOW,
      // Standalone SSE blocks update Last-Event-ID only AFTER every frame in
      // a split post/unread pair. The resume signal itself never has an id.
      checkpoint: (sequence: number) => {
        if (!current()) return "";
        const key = randomUUID(), now = this.now();
        this.cursors.set(key, { scope, sequence, at: now });
        keys.push(key);
        if (keys.length > STREAM_CURSORS) this.cursors.delete(keys.shift()!);
        this.trim(now);
        return `id: ${key}\n\n`;
      },
    };
  }
}
