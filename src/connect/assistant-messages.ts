/** #5422. One binary WebSocket message = uint32 BE JSON length, UTF-8 header,
 * then file bytes in descriptor order. Names are display labels, never paths.
 * The transport does not publish files or confer any human authority. */
import { z } from "zod";
import type { InboxPosition } from "../muse-door-inbox.js";

export const MESSAGE_PROTOCOL = "agend.messages.v1";
export const MESSAGE_BYTES = 25 * 1024 * 1024;
/** Files on one message to or from the owner's assistant: this protocol's own limit, not the web chat's. */
export const ASSISTANT_FILES_MAX = 5;
const HEADER_BYTES = 128 * 1024; // Includes up to 16,384 JSON-escaped characters.
export const MAX_MESSAGE_FRAME = 4 + HEADER_BYTES + MESSAGE_BYTES;

const label = z.string().min(1).max(255).regex(/^[^/\\\x00-\x1f\x7f]+$/).refine(s => s !== "." && s !== "..");
const fields = {
  id: z.uuid(),
  text: z.string().max(16_384),
  files: z.array(z.strictObject({ name: label, bytes: z.number().int().positive().max(MESSAGE_BYTES) })).max(ASSISTANT_FILES_MAX),
};
const request = z.strictObject({ ...fields, type: z.enum(["send_message", "post"]), target: label });
const delivery = z.strictObject({ ...fields, type: z.literal("delivery"), source: z.enum(["agent", "room"]),
  sender: label, epoch: z.uuid(), seq: z.number().int().positive() });
type WithFiles<T> = Omit<T, "files"> & { files: { name: string; data: Buffer }[] };
export type AssistantRequest = WithFiles<z.infer<typeof request>>;
export type AssistantDelivery = WithFiles<z.infer<typeof delivery>>;

function check(header: z.infer<typeof request> | z.infer<typeof delivery>, bytes: number) {
  if ((!header.text.trim() && !header.files.length) || bytes > MESSAGE_BYTES ||
      header.files.reduce((n, f) => n + f.bytes, 0) !== bytes) throw new Error("invalid-message");
}

export function encodeMessage(message: AssistantDelivery | AssistantRequest): Buffer {
  const files = message.files.map(f => ({ name: f.name, bytes: f.data.length }));
  const header = (message.type === "delivery" ? delivery : request).parse({ ...message, files });
  const bytes = message.files.reduce((n, f) => n + f.data.length, 0);
  check(header, bytes);
  const json = Buffer.from(JSON.stringify(header));
  if (json.length > HEADER_BYTES) throw new Error("invalid-header");
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(json.length);
  return Buffer.concat([prefix, json, ...message.files.map(f => f.data)]);
}

export function decodeMessage(frame: Buffer, direction: "request"): AssistantRequest;
export function decodeMessage(frame: Buffer, direction: "delivery"): AssistantDelivery;
export function decodeMessage(frame: Buffer, direction: "request" | "delivery") {
  if (frame.length < 4 || frame.length > MAX_MESSAGE_FRAME) throw new Error("invalid-frame");
  const size = frame.readUInt32BE();
  let offset = 4 + size;
  if (size > HEADER_BYTES || offset > frame.length) throw new Error("invalid-header");
  const json = new TextDecoder("utf-8", { fatal: true }).decode(frame.subarray(4, offset));
  // Bound work before validating individual descriptors and collecting errors.
  const parsed = JSON.parse(json);
  if (!Array.isArray(parsed?.files) || parsed.files.length > ASSISTANT_FILES_MAX) throw new Error("invalid-header");
  const header = (direction === "delivery" ? delivery : request).parse(parsed);
  check(header, frame.length - offset);
  return { ...header, files: header.files.map(({ name, bytes }) => {
    const data = frame.subarray(offset, offset + bytes);
    offset += bytes;
    return { name, data };
  }) };
}

/** Fleet supplies the owner-bound mailbox. One pending delivery per socket.
 * A handler must recheck current() before every side effect and deduplicate
 * retries by owner and request id. This interface never receives the bearer. */
export interface AssistantMailbox {
  position(tokenId: string): InboxPosition;
  next(tokenId: string, cursor: InboxPosition, ticketEpoch: string): {
    epoch: string; oldest: number; high: number;
    type: "gap" | "page"; delivery?: AssistantDelivery;
  };
  acknowledge(tokenId: string, position: InboxPosition): void;
  receive(tokenId: string, request: AssistantRequest, current: () => boolean): Promise<"accepted" | "refused" | "uncertain">;
}
