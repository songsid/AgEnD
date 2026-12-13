import { expect, it } from "vitest";
import { HubSecretMask } from "../src/hub-secret-mask.js";

const value = "測試 A+B?xyz/";
it("continues masking later turns and delayed publications in this session only", () => {
  const mask = new HubSecretMask();
  const queued = mask.delivery();
  mask.remember("A/token", [value]);
  const bytes = Buffer.from(value);
  const later = mask.delivery();
  for (const form of [value, bytes.toString("base64"), bytes.toString("hex"), bytes.toString("hex").toUpperCase(),
    encodeURIComponent(value), new URLSearchParams({ v: value }).toString().slice(2)]) {
    expect(later.redact("prefix " + form + " suffix")).toBe("prefix «…» suffix");
  }
  expect(queued.redact(value)).toBe("«…»");
  expect(new HubSecretMask().delivery().redact(value)).toBe(value);
  mask.remember("A/token", ["replacement"]);
  mask.remember("B/token", ["other-value"]);
  mask.deleted("A/token");
  expect(later.redact(value + " replacement")).toBe("«…» «…»");
  expect(mask.delivery().redact(value + " other-value")).toBe(value + " «…»");
  mask.restart();
  expect(mask.delivery().redact("other-value")).toBe("other-value");
  expect(later.redact(value)).toBe("«…»");
});

it("checks the complete attachment across byte boundaries and refuses opaque content", () => {
  const mask = new HubSecretMask();
  mask.remember("token", [value]);
  const delivery = mask.delivery();
  const chunks = [...Buffer.from(value)].map(b => Buffer.from([b]));
  expect(delivery.attachment(value + ".txt", chunks, true)).toEqual({ name: "«…».txt", bytes: Buffer.from("«…»") });
  for (const byte of [0, 255]) expect(() => delivery.attachment("a", [Buffer.from([byte])], true)).toThrow("refused");
  expect(() => delivery.attachment("file", chunks, false)).toThrow("refused");
  mask.restart();
  expect(() => delivery.attachment("file", chunks, false)).toThrow("refused");
  expect(mask.delivery().attachment("file", chunks, false).bytes.toString()).toBe(value);
});

it("covers overlapping values and counts the eight-character threshold in code points", () => {
  const mask = new HubSecretMask();
  mask.remember("token", ["😀".repeat(7)]);
  expect(mask.delivery().redact("😀".repeat(7))).toBe("😀".repeat(7));
  expect(() => mask.delivery().attachment("x", [], false)).toThrow("refused");
  mask.remember("token", ["abcdefgh", "defghijk", "😀".repeat(8)]);
  expect(mask.delivery().redact("abcdefghijk " + "😀".repeat(8))).toBe("«…» «…»");
});

it("masks lowercase percent escapes without lowercasing literal text", () => {
  const mask = new HubSecretMask();
  mask.remember("A/token", [value]);
  expect(mask.delivery().redact(encodeURIComponent(value).replace(/%../g, s => s.toLowerCase()))).toBe("«…»");
});

it("masks values embedded at every Base64 byte alignment in either alphabet", () => {
  const mask = new HubSecretMask();
  const token = "fixture-🦊-長い-value";
  mask.remember("A/token", [token]);
  const d = mask.delivery();
  for (const prefix of ["", "a", "u:", "user:", '{"token":"']) {
    for (const suffix of ["", "\n", '"}', "zz"]) {
      for (const format of ["base64", "base64url"] as const) {
        const encoded = Buffer.from(prefix + token + suffix).toString(format);
        const result = d.redact("Basic " + encoded);
        expect(result).toContain("«…»");
        expect(result.length).toBeLessThan(encoded.length);
      }
    }
  }
});
