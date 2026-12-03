import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { parseStrictJson } from "../src/hub/validation.js";
import { parseMemberFrame, parseServerFrame, encodeMemberFrame, encodeServerFrame, HUB_CAPABILITIES, HUB_WELCOME_MAX, HUB_WELCOME_WIDE_MAX } from "../src/hub/protocol.js";
const hello = () => ({ v: 1, type: "hello", requestId: randomUUID(), linkEpoch: 0, payload: { supportedVersions: [1], capabilities: [...HUB_CAPABILITIES], memberBootId: randomUUID() } } as const);
const helloWithCapabilities = (count: number) => {
  const frame = hello();
  return { ...frame, payload: { ...frame.payload, capabilities: [...HUB_CAPABILITIES,
    ...Array.from({ length: count - HUB_CAPABILITIES.length }, (_, i) => `future-feature-${i}`)] } };
};
const welcomeWithCapabilities = (count?: number) => ({ v: 1 as const, type: "welcome" as const, requestId: randomUUID(), linkEpoch: 1,
  payload: { selectedVersion: 1 as const, hubId: randomUUID(), fleetId: randomUUID(), linkEpoch: 1, revocationVersion: 0,
    ...(count === undefined ? {} : { capabilities: Array.from({ length: count }, (_, i) => `hub-feature-${i}`) }) } });
describe("Hub P1 closed protocol", () => {
  it("round trips content-free policy progress only in the member direction", () => {
    for (const scope of ["room", "direct"] as const) {
      const frame = {v:1 as const, type:"sharing-policy.wait" as const, requestId:randomUUID(), linkEpoch:2,
        payload:{scope, exposureId:randomUUID(), messageId:randomUUID(), waiting:true}};
      expect(parseMemberFrame(encodeMemberFrame(frame))).toEqual(frame);
      expect(() => parseServerFrame(JSON.stringify(frame))).toThrow();
      expect(() => parseMemberFrame(JSON.stringify({...frame,payload:{...frame.payload,text:"private"}}))).toThrow();
    }
  });
  // M-3940: members read up to HUB_WELCOME_WIDE_MAX; the Hub keeps an older member (no welcome-caps-v2) at HUB_WELCOME_MAX.
  it("lets members receive 64 welcome capabilities, refusing 65", () => {
    for (const count of [undefined, 0, 16, 17, HUB_WELCOME_MAX, HUB_WELCOME_MAX + 1, HUB_WELCOME_WIDE_MAX]) {
      const frame = welcomeWithCapabilities(count);
      expect(parseServerFrame(JSON.stringify(frame))).toEqual(frame);
    }
    expect(() => parseServerFrame(JSON.stringify(welcomeWithCapabilities(HUB_WELCOME_WIDE_MAX + 1)))).toThrow();
  });
  it("keeps the Hub sending at most 16 welcome capabilities for older members", () => {
    for (const count of [undefined, 0, 16]) {
      const frame = welcomeWithCapabilities(count);
      expect(JSON.parse(encodeServerFrame(frame))).toEqual(frame);
    }
    for (const count of [17, 32]) expect(() => encodeServerFrame(welcomeWithCapabilities(count))).toThrow();
  });
  it("lets the Hub receive 32 hello capabilities, refusing 33", () => {
    for (const count of [16, 17, 32]) {
      const frame = helloWithCapabilities(count);
      expect(parseMemberFrame(JSON.stringify(frame))).toEqual(frame);
    }
    expect(() => parseMemberFrame(JSON.stringify(helloWithCapabilities(33)))).toThrow();
  });
  it("permits32 member hello capabilities for the explicit phase3 offer", () => {
    const frame = helloWithCapabilities(16);
    expect(JSON.parse(encodeMemberFrame(frame))).toEqual(frame);
    expect(() => encodeMemberFrame(helloWithCapabilities(17))).not.toThrow();
    expect(() => encodeMemberFrame(helloWithCapabilities(32))).not.toThrow();
    expect(() => encodeMemberFrame(helloWithCapabilities(33))).toThrow();
  });
  it("accepts bounded scalar JSON and a member hello, with no server-direction fallback", () => {
    const frame = hello(); expect(parseMemberFrame(JSON.stringify(frame))).toEqual(frame);
    expect(parseMemberFrame(encodeMemberFrame(frame))).toEqual(frame);
    expect(() => parseServerFrame(JSON.stringify(frame))).toThrow();
    expect(parseStrictJson('{"nested":[1,0.5,true,null,{"escaped":"\\\"/"}]}')).toEqual({ nested: [1, 0.5, true, null, { escaped: '"/' }] });
  });
  it.each([
    '{"v":1,"v":1}', '{"outer":{"key":1,"\\u006bey":2}}', '{"x":1,"x":2}',
    '{"s":"\\ud800"}', '{"n":1e400}', '{"n":9007199254740992}', '{"n":NaN}',
    '{"x":1,}', '[1,]', '[] false', '{"x":01}', '{"x":"unterminated}',
    '["raw\nnewline"]', '{"x":undefined}', '{"x":truefalse}',
  ])("refuses ambiguous or unsafe JSON: %s", input => expect(() => parseStrictJson(input)).toThrow());
  it("rejects invalid UTF8, literal unpaired surrogates, excessive nesting and size", () => {
    expect(() => parseStrictJson(Buffer.from([0x22, 0xc0, 0xaf, 0x22]))).toThrow();
    expect(() => parseStrictJson('"\ud800"')).toThrow();
    expect(() => parseStrictJson("[".repeat(34) + "0" + "]".repeat(34))).toThrow();
    expect(() => parseStrictJson('"' + "x".repeat(256 * 1024) + '"')).toThrow();
  });
  it.each([
    (f: any) => { f.authority = "web-verified"; }, (f: any) => { f.payload.person = { realm: "local" }; },
    (f: any) => { f.v = 2; }, (f: any) => { f.linkEpoch = -1; }, (f: any) => { f.requestId = "admin"; },
    (f: any) => { f.payload.supportedVersions = [Number.MAX_SAFE_INTEGER + 1]; },
    (f: any) => { f.payload.memberBootId = f.payload.memberBootId.toUpperCase(); },
  ])("rejects unnegotiated fields and malformed identities", mutate => {
    const frame = structuredClone(hello()); mutate(frame); expect(() => parseMemberFrame(JSON.stringify(frame))).toThrow();
  });
  it("requires the exact phase fields and limits machine exposure enumeration", () => {
    const frame = { v: 1, type: "authorize.request", requestId: randomUUID(), linkEpoch: 1,
      payload: { messageId: randomUUID(), operationId: randomUUID(), exposureRevision: 1, phase: "tool" } };
    expect(() => parseMemberFrame(JSON.stringify(frame))).toThrow();
    const snapshot = { ...frame, type: "exposure.snapshot", payload: { revision: 1, exposures: Array(65).fill({}) } };
    expect(() => parseMemberFrame(JSON.stringify(snapshot))).toThrow();
    const revoke = { ...frame, type: "revoke", payload: { revocationVersion: 2, reasonCode: "revoked", scope: {} } };
    expect(() => parseServerFrame(JSON.stringify(revoke))).toThrow();
  });
});
