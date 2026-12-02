import { describe, it, expect, vi } from "vitest";
import { createHubHeadDecode } from "../src/hub/head-decode.js";

describe("M3932 pure head decode slot", () => {
  const parser = () => vi.fn((raw: string, id: string) => {
    const v = JSON.parse(raw) as { id: string; revision: number };
    if (v.id !== id || !Number.isSafeInteger(v.revision)) throw Error("invalid");
    return v.revision;
  });
  it("keys a hit on exact freshly supplied bytes and requested id", () => {
    const decode = parser(), slot = createHubHeadDecode(decode);
    const raw = '{"id":"a","revision":1}';
    expect(slot.revision(raw, "a")).toBe(1); expect(slot.revision(raw, "a")).toBe(1);
    expect(decode).toHaveBeenCalledTimes(1);
    const changed = '{"id":"a","revision":2}';
    expect(slot.revision(changed, "a")).toBe(2);
    expect(() => slot.revision(changed, "b")).toThrow("invalid");
    expect(decode).toHaveBeenCalledTimes(3);
  });
  it("refuses same-length malformed bytes instead of lending an old success", () => {
    const decode = parser(), slot = createHubHeadDecode(decode);
    const raw = '{"id":"a","revision":1}', bad = raw.slice(0, -1) + '!';
    expect(raw.length).toBe(bad.length); expect(slot.revision(raw, "a")).toBe(1);
    expect(() => slot.revision(bad, "a")).toThrow();
    expect(slot.revision(raw, "a")).toBe(1); expect(decode).toHaveBeenCalledTimes(3);
  });
  it("never caches a failure", () => {
    const decode = parser(), slot = createHubHeadDecode(decode);
    for (let i=0;i<2;i++) expect(() => slot.revision("malformed", "a")).toThrow();
    expect(decode).toHaveBeenCalledTimes(2);
  });
  it("expires at 120s from insertion without renewing the age on a hit", () => {
    let now = 0; const decode = parser(), slot = createHubHeadDecode(decode, () => now), raw = '{"id":"a","revision":1}';
    expect(slot.revision(raw,"a")).toBe(1); now=119_999; expect(slot.revision(raw,"a")).toBe(1);
    expect(decode).toHaveBeenCalledTimes(1); now=120_000; expect(slot.revision(raw,"a")).toBe(1);
    expect(decode).toHaveBeenCalledTimes(2); now=0; expect(slot.revision(raw,"a")).toBe(1); expect(decode).toHaveBeenCalledTimes(3);
  });
  it("retains only scalar validation, with no caller-owned object to mutate", () => {
    let object = { id: "a", revision: 1 };
    const decode = vi.fn(() => object.revision), slot = createHubHeadDecode(decode);
    expect(slot.revision("fresh bytes", "a")).toBe(1); object.revision = 99;
    expect(slot.revision("fresh bytes", "a")).toBe(1); expect(decode).toHaveBeenCalledTimes(1);
  });
  it("clears on writes and close; a new instance starts with a miss", () => {
    const decode=parser(), raw='{"id":"a","revision":1}', slot=createHubHeadDecode(decode);
    slot.revision(raw,"a"); slot.clear(); slot.revision(raw,"a"); expect(decode).toHaveBeenCalledTimes(2);
    slot.close(); slot.revision(raw,"a"); slot.revision(raw,"a"); expect(decode).toHaveBeenCalledTimes(4);
    createHubHeadDecode(decode).revision(raw,"a"); expect(decode).toHaveBeenCalledTimes(5);
  });
});
