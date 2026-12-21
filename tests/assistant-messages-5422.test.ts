import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeMessage, encodeMessage, MESSAGE_BYTES } from "../src/connect/assistant-messages.js";

const request = { id: randomUUID(), type: "send_message" as const, target: "agent", text: "hello", files: [] };
function wire(header: unknown, data = Buffer.alloc(0)) {
  const json = Buffer.from(JSON.stringify(header));
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(json.length);
  return Buffer.concat([prefix, json, data]);
}

describe("assistant message envelopes", () => {
  it("preserves binary attachment boundaries and permits a files-only send", () => {
    const value = { ...request, text: "", files: [
      { name: "測試", data: Buffer.from([0, 255]) }, { name: "b", data: Buffer.from("hello") },
    ] };
    const frame = encodeMessage(value);
    expect(decodeMessage(frame, "request")).toEqual(value);
    expect(() => decodeMessage(frame, "delivery")).toThrow();
    expect(() => decodeMessage(frame.subarray(0, -1), "request")).toThrow();
    expect(() => decodeMessage(Buffer.concat([frame, Buffer.from([0])]), "request")).toThrow();
  });

  it("bounds text, descriptor count and aggregate size on send and receive", () => {
    expect(encodeMessage({ ...request, text: "字".repeat(16384) })).toBeDefined();
    const file = { name: "f", data: Buffer.alloc(1) };
    const large = { ...file, data: Buffer.alloc(MESSAGE_BYTES / 5 + 1) };
    for (const value of [{ ...request, text: " " }, { ...request, text: "x".repeat(16385) },
      { ...request, files: Array(6).fill(file) }, { ...request, files: Array(5).fill(large) }]) {
      expect(() => encodeMessage(value)).toThrow();
      const header = { ...value, files: value.files.map(f => ({ name: f.name, bytes: f.data.length })) };
      expect(() => decodeMessage(wire(header, Buffer.alloc(value.files.length * (value.files[0]?.data.length ?? 0))), "request")).toThrow();
    }
  });

  it("rejects malformed lengths, invalid UTF-8, forged authority, and path labels", () => {
    const bad = wire(request);
    bad[bad.indexOf("hello")] = 255;
    for (const frame of [Buffer.alloc(3), Buffer.alloc(4, 255), bad, wire({ ...request, approved: true }),
      wire({ ...request, sender: "owner" }), wire({ ...request, type: "approve" }),
      ...["a/b", "..", ".", "a\\b", "a\n"].map(name =>
        wire({ ...request, files: [{ name, bytes: 1 }] }, Buffer.alloc(1)))]) {
      expect(() => decodeMessage(frame, "request")).toThrow();
    }
  });
});
