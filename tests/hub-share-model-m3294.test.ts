import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { parseMemberFrame, parseServerFrame, HUB_OPTIONAL_CAPABILITIES } from "../src/hub/protocol.js";
import { hubWelcomeCapabilities } from "../src/hub/server.js";

const envelope = (type: string, payload: unknown) => JSON.stringify({ v: 1, type, requestId: randomUUID(), linkEpoch: 1, payload });
const catalog = () => ({ revision: "a".repeat(64), enabled: true, requests: false, agents: [
  { instance: "Docs", displayName: "Docs helper", description: "Answers document questions.", avatar: { emoji: "📚", color: "#123456" }, kind: "agent", general: false, shareable: true },
  { instance: "Support", displayName: "Support room", description: "", avatar: null, kind: "classic-room", general: false, shareable: true },
] });
it("accepts a bounded owner catalog without adding to the member hello", () => {
  expect(() => parseMemberFrame(envelope("agent.catalog", catalog()))).not.toThrow();
  expect(HUB_OPTIONAL_CAPABILITIES).not.toContain("agent-catalog-v1");
  expect(HUB_OPTIONAL_CAPABILITIES).not.toContain("exposure-request-v1");
});
it("rejects hidden configuration, duplicate names, oversized rows and an off catalog carrying agents", () => {
  for (const body of [
    { ...catalog(), agents: [{ ...catalog().agents[0], folder: "/private" }] },
    { ...catalog(), agents: [catalog().agents[0], catalog().agents[0]] },
    { ...catalog(), agents: [{ ...catalog().agents[0], description: "a".repeat(513) }] },
    { ...catalog(), enabled: false },
    { ...catalog(), agents: [{ ...catalog().agents[0], shareable: false }] },
  ]) expect(() => parseMemberFrame(envelope("agent.catalog", body))).toThrow();
  expect(() => parseMemberFrame(envelope("agent.catalog", { ...catalog(), enabled: false, requests: false, agents: [] }))).not.toThrow();
});
it("does not enlarge an old member's strict welcome with the new offer",()=>{
  const configured=[...HUB_OPTIONAL_CAPABILITIES,"room-ask-v1","room-post-v1","fleet-info-v1","fleet-recommendation-v1","room-context-v1","fleet-update-v1","room-mention-feedback-v1","agent-catalog-v1"];
  const legacy=hubWelcomeCapabilities(configured,[...HUB_OPTIONAL_CAPABILITIES,"room-ask-v1","room-post-v1"]);
  expect(legacy).not.toContain("agent-catalog-v1");expect(legacy.length).toBeLessThanOrEqual(16);
  expect(hubWelcomeCapabilities(configured,[...HUB_OPTIONAL_CAPABILITIES,"fleet-update-v1"])).toContain("agent-catalog-v1");
});

it("keeps request pointers out of the catalog-only shape", () => {
  const old = catalog(), modern = { ...old, requests: true, agents: old.agents.map(row => ({ ...row, exposure: null })) };
  expect(() => parseMemberFrame(envelope("agent.catalog", modern))).not.toThrow();
  expect(() => parseMemberFrame(envelope("agent.catalog", { ...modern, requests: false }))).toThrow();
  expect(() => parseMemberFrame(envelope("agent.catalog", { ...old, requests: true }))).toThrow();
  expect(() => parseServerFrame(envelope("agent.catalog-refresh", {}))).not.toThrow();
  expect(hubWelcomeCapabilities(["exposure-request-v1"], ["fleet-update-v1"])).toEqual([]);
});

it("rejects the five retired sharing frames even with formerly valid payloads", () => {
  const request = { by: { realm: "corp", objectId: randomUUID() }, catalogRevision: "a".repeat(64),
    share: ["Docs"], stop: [], createdAt: 100, expiresAt: 600100 };
  expect.soft(() => parseServerFrame(envelope("exposure.request", request))).toThrow();
  for (const type of ["exposure.request-ack", "exposure.undo-result"])
    expect.soft(() => parseServerFrame(envelope(type, { ok: true }))).toThrow();
  expect.soft(() => parseMemberFrame(envelope("exposure.request-result", {
    noticeAt: 1, undoUntil: 86400001, results: [{ instance: "Docs", ok: false, code: "limit" }],
  }))).toThrow();
  expect.soft(() => parseMemberFrame(envelope("exposure.undo", {
    originalRequestId: randomUUID(), noticeAt: 1, results: [{ index: 0, ok: false, code: "limit" }],
  }))).toThrow();
});
it("rejects the unused pushed revoke frame", () => {
  expect(() => parseServerFrame(envelope("revoke", { revocationVersion: 2, reasonCode: "revoked",
    scope: { kind: "fleet", fleetId: randomUUID() } }))).toThrow();
});
