/** Local cancellation and strict profile/journal settlement must win independently of the short Settings transaction. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { signCompanyInvitation } from "../src/hub/join/invitation.js";
import { parseCompanyAddress, signCompanyDescriptor } from "../src/hub/join/descriptor.js";
import { createPrivateKey } from "node:crypto";
import { ENROLMENT_CODE, normalEnrolmentCode, CompanyJoinController } from "../src/hub/join/local.js";
import { CompanyJoinClockError, CompanyJoinRemoteError, CompanyJoinReachError } from "../src/hub/join/client.js";
import { companyBindingSettled, currentLocalJoinId, LOCAL_JOIN_RETENTION_MS, localJoinPath, readLocalJoin, saveLocalJoin, type LocalJoinJournal } from "../src/hub/join/local-journal.js";
import { currentBinding, createHubMemberPairingApi } from "../src/hub/member/pairing-api.js";
import { provisionHubIdentity } from "../src/hub/tls.js";
import { sha256, issuerKeyId } from "../src/hub/identity.js";
import { acceptHubRelocation, promoteHubRelocation, relocationDigest, signHubRelocation } from "../src/hub/member-origin.js";
import { signHubWebOrigin } from "../src/hub/web-origin.js";
import { CompanyIdentityChanged, CompanyTrustStore } from "../src/hub/join/trust.js";
import { companyIdentityDigest } from "../src/hub/join/protocol.js";
import { createJoinPrivate, writeJoinPrivate } from "../src/hub/join/private.js";
import { HubMemberProfileStore } from "../src/hub/profile.js";
import { readHubOwnerName } from "../src/hub/display-name.js";
import Database from "better-sqlite3";
import { createHubMemberFactory, memberSet, withdrawMemberExposuresOffline } from "../src/hub/compose/member.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { createHubAudit } from "../src/hub/audit/index.js";
import { HubExposureStore, publishExposure } from "../src/hub/member/exposures.js";
import { HubFileVersionFloor } from "../src/hub/version-floor.js";
const homes: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const p of homes.splice(0)) rmSync(p, { force: true, recursive: true }); });
const home = () => { const p = mkdtempSync(join(tmpdir(), "agend-local-join-")); chmodSync(p, 0o700); homes.push(p); return p; };
async function world() {
  const directory = home(), hubHome = home(), identity = await provisionHubIdentity({ home: hubHome, memberOrigin: "https://hub.example.test:9443" });
  const { hubId, spkiSha256, issuerPublicKey } = identity;
  const hub = { hubId, spkiSha256, issuerPublicKey, memberOrigin: "https://hub.example.test:9443", webOrigin: "https://hub.example.test" };
  const metadata = { v: 1 as const, hub, identityDigest: companyIdentityDigest(hub), certificatePem: readFileSync(join(hubHome, "hub/keys/tls-cert.pem"), "utf8"), features: ["company-join-v1"] };
  let alive = true, confirmed = true, stamp = "initial", enabled = false, remote = "pending", now = Date.now(), settleFailure = false, obstruction: string | null = null;
  const owner = { realm: "corp", objectId: randomUUID() }, credential = "a".repeat(64), calls: string[] = [];
  const session = { ownerKey: {}, sessionId: "b".repeat(64), authorityEpoch: 1, hostHere: true, current: () => alive };
  const authority = { session, confirmedCurrent: () => confirmed };
  const client = { discover: vi.fn(async () => metadata), command: vi.fn(async (binding: any, purpose: string) => {
    calls.push(purpose);
    const status = { state: remote, reason: remote === "pending" ? obstruction : null, issued: ["issued", "acknowledged"].includes(remote), fleetId: remote === "pending" ? null : binding.fleetId,
      generation: remote === "pending" ? null : 1, outerDeadline: now + 600_000, redeemDeadline: now + 60_000, deliveryDeadline: now + 120_000 };
    if (purpose === "push") return { requestId: binding.requestId, expiresAt: now + 600_000, browserAction: hub.webOrigin + "/hub/join/open" };
    if (purpose === "redeem") { remote = "issued"; return { ...status, state: "issued", issued: true, fleetId: binding.fleetId, generation: 1, owner, credential, hub, certificatePem: metadata.certificatePem }; }
    if (purpose === "ack") { remote = "acknowledged"; return { ...status, state: remote }; }
    if (purpose === "cancel") { remote = "undeliverable"; return { ...status, state: remote }; }
    return status;
  }) };
  const activate = vi.fn(), log = vi.fn();
  const options = { home: directory, client, log, now: () => now, schedule: false as const, snapshot: () => ({ membership: enabled, binding: stamp === "replacement" ? "e".repeat(64) : (() => { try { return sha256(readFileSync(join(directory, "hub-member/state.json"), "utf8")); } catch { return null; } })() }),
    link: () => "offline" as const, activate,
    enableMembership: (current: () => boolean, accept: () => void) => { if (!current()) throw Error("lost"); if (settleFailure) throw Error("disk"); enabled = true; stamp = "enabled"; accept(); } };
  const controller = new CompanyJoinController(options);
  const start = () => controller.start({ address: hub.webOrigin, label: "My Fleet", fleetOrigin: "http://127.0.0.1:4444" }, authority);
  return { directory, hubHome, metadata, calls, client, session, authority, controller, options, activate, log, start,
    ready: () => { remote = "identity-approved"; }, lose: () => { alive = false; }, deny: () => { confirmed = false; }, replace: () => { stamp = "replacement"; },
    diskFailure: (value: boolean) => { settleFailure = value; }, obstruct: (r: string | null) => { obstruction = r; }, advance: (ms: number) => { now += ms; }, enabled: () => enabled };
}
describe("Fleet local company join", () => {
  it.each([false, true])("an expired unissued abandonment allows a new session to Start without cleanup (restart %s)", async restart => {
    const w = await world(), first = await w.start();
    w.advance(600_000);
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ reason: "expired", issued: false, outcomeKnown: true });
    const abandoned = readLocalJoin(w.directory, first.operationId);
    if (restart) w.controller.close();
    const controller = restart ? new CompanyJoinController(w.options) : w.controller;
    const other = { ...w.session, ownerKey: {}, sessionId: "c".repeat(64) };
    const next = await controller.start({ address: w.metadata.hub.webOrigin, label: "Retry Fleet", fleetOrigin: "http://127.0.0.1:4444" }, { ...w.authority, session: other });
    expect(next).toMatchObject({ state: "awaiting-sign-in", issued: false }); expect(next.operationId).not.toBe(first.operationId);
    expect(currentLocalJoinId(w.directory)).toBe(next.operationId);
    expect(readLocalJoin(w.directory, first.operationId)).toEqual(abandoned);
    await expect(controller.resume(first.operationId, w.authority)).rejects.toThrow();
    expect(() => controller.bridge(first.operationId, w.session)).toThrow();
    w.ready(); expect(await controller.status(next.operationId, other)).toMatchObject({ state: "saved" });
    expect(w.calls.filter(c => c === "push")).toHaveLength(2); expect(w.calls.filter(c => c === "redeem")).toHaveLength(1);
    expect(w.activate).toHaveBeenCalledOnce(); controller.close();
  });
  it("an expired pending journal also permits Start before any timer has recorded the expiry", async () => {
    const w = await world(), first = await w.start(); w.advance(600_000);
    expect(readLocalJoin(w.directory, first.operationId).stage).toBe("pending");
    expect(await w.start()).toMatchObject({ state: "awaiting-sign-in" }); expect(w.calls).toEqual(["push", "push"]);
  });
  it("the original session sees an expired never-issued operation as ended, so the existing Start form is reachable", async () => {
    const w = await world(), first = await w.start(); w.advance(600_000);
    expect(w.controller.current(w.session)).toMatchObject({ operationId: first.operationId, state: "ended", reason: "expired", issued: false, outcomeKnown: true });
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "ended", reason: "expired" });
  });
  it("a live in-flight Start still blocks another session before and after its Hub push settles", async () => {
    const w = await world(); let release!: () => void, entered!: () => void;
    const held = new Promise<void>(r => { release = r; }), seen = new Promise<void>(r => { entered = r; });
    const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === "push") { entered(); await held; } return (original as any)(...args); });
    const first = w.start(); await seen;
    const other = { ...w.authority, session: { ...w.session, ownerKey: {}, sessionId: "c".repeat(64) } };
    const attempt = () => w.controller.start({ address: w.metadata.hub.webOrigin, label: "Other Fleet", fleetOrigin: "http://127.0.0.1:4444" }, other);
    try { await expect(attempt()).rejects.toThrow(); } finally { release(); }
    const pending = await first; await expect(attempt()).rejects.toThrow();
    expect(w.calls).toEqual(["push"]); expect(currentLocalJoinId(w.directory)).toBe(pending.operationId);
  });
  it("expiry never clears an unknown issuance result after a lost credential reply", async () => {
    const w = await world(), first = await w.start(); w.ready();
    const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { const result = await (original as any)(...args); if (args[1] === "redeem") throw Error("lost issued reply"); return result; });
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "held", issued: false, outcomeKnown: false });
    w.advance(600_000);
    expect(w.controller.current(w.session)).toMatchObject({ state: "held", outcomeKnown: false });
    await expect(w.start()).rejects.toThrow(); w.controller.close();
    const restarted = new CompanyJoinController(w.options);
    await expect(restarted.start({ address: w.metadata.hub.webOrigin, label: "Retry Fleet", fleetOrigin: "http://127.0.0.1:4444" }, w.authority)).rejects.toThrow();
    expect(w.calls.filter(c => c === "push")).toHaveLength(1); expect(w.calls).not.toContain("ack"); expect(w.activate).not.toHaveBeenCalled(); restarted.close();
  });
  it("a late status from the expired operation cannot redeem or overwrite its fresh replacement", async () => {
    const w = await world(), first = await w.start(); let release!: () => void, entered!: () => void;
    const held = new Promise<void>(r => { release = r; }), seen = new Promise<void>(r => { entered = r; });
    const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { const result = await (original as any)(...args); if (args[1] === "status") { entered(); await held; return { ...result, state: "identity-approved" }; } return result; });
    const old = w.controller.status(first.operationId, w.session); await seen; w.advance(600_000);
    const next = await w.start(); release(); await old;
    expect(currentLocalJoinId(w.directory)).toBe(next.operationId);
    expect(w.controller.current(w.session)).toMatchObject({ operationId: next.operationId, state: "awaiting-sign-in" });
    expect(w.calls).not.toContain("redeem"); expect(w.calls).not.toContain("ack"); expect(w.activate).not.toHaveBeenCalled();
  });
  it("expiry does not relabel an issued active binding or an explicit unissued cancellation", async () => {
    const w = await world(), first = await w.start(); w.ready();
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "saved", issued: true });
    w.advance(600_000); expect(w.controller.current(w.session)).toMatchObject({ state: "saved", issued: true });
    await expect(w.start()).rejects.toThrow();
    const other = await world(), cancelled = await other.start();
    await other.controller.cancel(cancelled.operationId, other.session); other.advance(600_000);
    expect(other.controller.current(other.session)).toMatchObject({ state: "cancelled", reason: "cancelled", issued: false, outcomeKnown: true });
  });
  it("a shared Hub/Fleet hostname refuses before discovery, a TOFU pin or a remote push", async () => {
    const w = await world();
    await expect(w.controller.start({ address: w.metadata.hub.webOrigin, label: "My Fleet", fleetOrigin: "https://hub.example.test:7443" }, w.authority)).rejects.toThrow();
    expect(w.client.discover).not.toHaveBeenCalled(); expect(w.calls).toEqual([]);
    expect(existsSync(join(w.directory, "hub-member"))).toBe(false);
  });
  it("a pending journal from an older build cannot revive a same-hostname browser handoff", async () => {
    const w = await world(), pending = await w.start(), r = readLocalJoin(w.directory, pending.operationId);
    r.binding.fleetOrigin = "https://hub.example.test:7443";
    writeJoinPrivate(w.directory, `hub-member/company-joins/${r.operationId}.json`, JSON.stringify(r), () => true);
    expect(() => w.controller.bridge(r.operationId, w.session)).toThrow(); expect(w.calls).toEqual(["push"]);
  });
  it("an existing or unfinished legacy binding refuses before discovery or a new Hub reservation", async () => {
    const w = await world();
    createJoinPrivate(w.directory, "hub-member/state.json", JSON.stringify({ hubId: w.metadata.hub.hubId }));
    await expect(w.start()).rejects.toThrow();
    expect(w.client.discover).not.toHaveBeenCalled(); expect(w.calls).toEqual([]);
  });
  it("an orphan pending profile also refuses before any new reservation", async () => {
    const w = await world(); createJoinPrivate(w.directory, `hub-member/${w.metadata.hub.hubId}/pending.json`, "{}");
    await expect(w.start()).rejects.toThrow(); expect(w.client.discover).not.toHaveBeenCalled(); expect(w.calls).toEqual([]);
  });
  it("the existing exact disconnect and Start over allow a new explicitly requested join, never automatic reuse", async () => {
    const w = await world(), first = await w.start(); w.ready(); await w.controller.status(first.operationId, w.session);
    const pairing = createHubMemberPairingApi({ home: w.directory }), shown = pairing.view();
    expect(shown.state).toBe("paired"); if (shown.state !== "paired") throw Error("Expected settled binding");
    await pairing.disconnect({ hubId: shown.hub.hubId, binding: shown.binding });
    await expect(w.start()).rejects.toThrow(); pairing.cancel(); expect(currentBinding(w.directory)).toBeNull();
    const next = await w.start(); expect(next.operationId).not.toBe(first.operationId); w.ready();
    expect(await w.controller.status(next.operationId, w.session)).toMatchObject({ state: "saved" });
    expect(w.calls.filter(x => x === "push")).toHaveLength(2);
  });
  it("saves the exact profile and journal before proof ACK, then activates once without exposing any secret", async () => {
    const w = await world(), pending = await w.start(); w.ready();
    const view = await w.controller.status(pending.operationId, w.session);
    expect(view).toMatchObject({ state: "saved", link: "offline" }); expect(w.enabled()).toBe(true);
    expect(w.calls).toEqual(["push", "status", "redeem", "ack"]); expect(w.activate).toHaveBeenCalledOnce();
    expect(currentBinding(w.directory)).toEqual({ hubId: w.metadata.hub.hubId });
    const journal = readLocalJoin(w.directory, pending.operationId); expect(journal.stage).toBe("active");
    expect(JSON.stringify(view)).not.toMatch(/credential|privateKey|verifier|stateHash|BEGIN PRIVATE/);
    expect(await w.controller.status(pending.operationId, w.session)).toMatchObject({ state: "saved" }); expect(w.activate).toHaveBeenCalledOnce();
  });
  it("UI status reads share the bounded backend polling window instead of multiplying directory/status work", async () => {
    const w = await world(), pending = await w.start(); await w.controller.status(pending.operationId, w.session); w.ready();
    await w.controller.status(pending.operationId, w.session); await w.controller.status(pending.operationId, w.session);
    expect(w.calls.filter(c => c === "status")).toHaveLength(1); expect(w.calls).not.toContain("redeem");
    w.advance(1751); expect(await w.controller.status(pending.operationId, w.session)).toMatchObject({ state: "saved" });
  });
  it.each(["requester", "confirmer", "binding"])("a changed %s fences the original operation before credential persistence", async kind => {
    const w = await world(), pending = await w.start(); w.ready();
    if (kind === "requester") w.lose(); else if (kind === "confirmer") w.deny(); else w.replace();
    await w.controller.status(pending.operationId, w.session).catch(() => null);
    expect(w.calls).not.toContain("redeem"); expect(w.calls).not.toContain("ack"); expect(currentBinding(w.directory)).toBeNull(); expect(w.activate).not.toHaveBeenCalled();
  });
  it("a different cookie session cannot read, bridge or cancel an owned operation", async () => {
    const w = await world(), pending = await w.start(), other = { ...w.session, ownerKey: {}, sessionId: "c".repeat(64) };
    await expect(w.controller.status(pending.operationId, other)).rejects.toThrow();
    expect(() => w.controller.bridge(pending.operationId, other)).toThrow();
    await expect(w.controller.cancel(pending.operationId, other)).rejects.toThrow(); expect(w.calls).not.toContain("cancel");
  });
  it("profile saved but membership/journal failure remains held and unconnectable; exact recovery never enrolls twice", async () => {
    const w = await world(), pending = await w.start(); w.ready(); w.diskFailure(true);
    expect(await w.controller.status(pending.operationId, w.session)).toMatchObject({ state: "held" });
    expect(currentBinding(w.directory)).toBeNull(); expect(w.calls).not.toContain("ack"); expect(w.activate).not.toHaveBeenCalled();
    w.diskFailure(false); await w.controller.resume(pending.operationId, w.authority);
    expect(await w.controller.status(pending.operationId, w.session)).toMatchObject({ state: "saved" });
    expect(w.calls.filter(x => x === "push")).toHaveLength(1); expect(w.calls.filter(x => x === "redeem")).toHaveLength(2);
  });
  it("cancel wins while an issued credential response is held and never ACKs or activates a late result", async () => {
    const w = await world(), pending = await w.start(); w.ready();
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(r => { release = r; }), seen = new Promise<void>(r => { entered = r; });
    const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { const result = await (original as any)(...args); if (args[1] === "redeem") { entered(); await held; } return result; });
    const poll = w.controller.status(pending.operationId, w.session); await seen;
    await w.controller.cancel(pending.operationId, w.session); release(); await poll;
    expect(w.calls).not.toContain("ack"); expect(currentBinding(w.directory)).toBeNull(); expect(w.activate).not.toHaveBeenCalled();
  });
  it("a restarted controller reopens only the same host-owned operation and key; no fresh enrollment", async () => {
    const w = await world(), pending = await w.start(); w.ready(); w.controller.close();
    const next = new CompanyJoinController(w.options);
    expect(await next.status(pending.operationId, { ...w.session, ownerKey: {} })).toMatchObject({ state: "saved" });
    expect(w.calls.filter(x => x === "push")).toHaveLength(1);
  });
  it.each(["marker", "profile", "membership", "ack"])("recovers the exact owned %s crash window without another enrollment", async phase => {
    const w = await world(), pending = await w.start(); w.ready();
    const original = w.client.command.getMockImplementation()!, enable = w.options.enableMembership;
    if (phase === "marker" || phase === "profile") {
      const save = HubMemberProfileStore.prototype.saveProfile;
      vi.spyOn(HubMemberProfileStore.prototype, "saveProfile").mockImplementation(function (this: HubMemberProfileStore, ...args) {
        if (phase === "profile") save.apply(this, args);
        w.controller.close(); throw Error("crash after " + phase);
      });
    } else if (phase === "membership") {
      const enable = w.options.enableMembership;
      w.options.enableMembership = (current, _accept) => enable(current, () => { w.controller.close(); throw Error("crash after membership rename"); });
    } else w.client.command.mockImplementation(async (...args: any[]) => {
      const result = await (original as any)(...args); if (args[1] === "ack") { w.controller.close(); throw Error("lost ACK response and restart"); } return result;
    });
    await w.controller.status(pending.operationId, w.session);
    expect(currentBinding(w.directory)).toBeNull(); expect(w.activate).not.toHaveBeenCalled();
    vi.restoreAllMocks(); w.client.command.mockImplementation(original);
    const next = new CompanyJoinController({ ...w.options, enableMembership: enable });
    expect(await next.status(pending.operationId, { ...w.session, ownerKey: {} })).toMatchObject({ state: "saved" });
    expect(w.calls.filter(x => x === "push")).toHaveLength(1); expect(w.activate).toHaveBeenCalledOnce();
    expect(currentBinding(w.directory)).toEqual({ hubId: w.metadata.hub.hubId }); expect(w.enabled()).toBe(true);
  });
  it("a nonhost restart read asks for fresh local confirmation without permanently revoking the same operation", async () => {
    const w = await world(); w.session.hostHere = false; const pending = await w.start(); w.ready(); w.controller.close();
    const next = new CompanyJoinController(w.options);
    expect(await next.status(pending.operationId, w.session)).toMatchObject({ state: "held", reason: "confirmation-required" });
    expect(w.calls).not.toContain("redeem");
    expect(await next.resume(pending.operationId, w.authority)).toMatchObject({ state: "saved" });
    expect(w.calls.filter(x => x === "push")).toHaveLength(1);
  });
  it("#6243: over the fixed link, after a restart the attempt waits for a new confirmation and goes on only for that link's own address", async () => {
    const w = await world(), LINK = "https://agend.example.com", session = { ...w.session, hostHere: false, overLink: true as const, fleetOrigin: LINK }, authority = { ...w.authority, session };
    const pending = await w.controller.start({ address: w.metadata.hub.webOrigin, label: "My Fleet", fleetOrigin: LINK }, authority); w.ready(); w.controller.close();
    const next = new CompanyJoinController(w.options);
    expect(await next.status(pending.operationId, session)).toMatchObject({ state: "held", reason: "confirmation-required" }); expect(w.calls).not.toContain("redeem");
    const moved = { ...session, fleetOrigin: "https://other.example.com" };
    await expect(next.resume(pending.operationId, { ...authority, session: moved })).rejects.toThrow(); expect(w.calls).not.toContain("redeem");
    expect(await next.resume(pending.operationId, authority)).toMatchObject({ state: "saved" }); expect(w.calls.filter(x => x === "push")).toHaveLength(1);
  });
  it("#6243: a link session doesn't take over an attempt that returns to the AgEnD computer, and opens no Hub page for it; it may cancel it", async () => {
    const w = await world(), pending = await w.start(), session = { ...w.session, hostHere: false, overLink: true as const, fleetOrigin: "https://agend.example.com" };
    expect(() => w.controller.bridge(pending.operationId, session)).toThrow(); expect(w.controller.bridge(pending.operationId, w.session)).toMatchObject({ requestId: expect.any(String) });
    w.controller.close(); const next = new CompanyJoinController(w.options), held = { ...session, sessionId: "c".repeat(64) }; expect(await next.status(pending.operationId, { ...w.session, hostHere: false })).toMatchObject({ state: "held" });
    await expect(next.resume(pending.operationId, { ...w.authority, session: held })).rejects.toThrow(); expect(readLocalJoin(w.directory, pending.operationId).sessionId).toBe(w.session.sessionId);
    expect(await next.cancel(pending.operationId, held)).toMatchObject({ state: "cancelled" });
  });
  it("#6243: the link closes, or its browser is no longer verified, during the sign-in: the attempt ends and can't be resumed", async () => {
    const w = await world(), LINK = "https://agend.example.com"; let live = true; const session = { ...w.session, hostHere: false, overLink: true as const, fleetOrigin: LINK, current: () => live }, authority = { ...w.authority, session };
    const pending = await w.controller.start({ address: w.metadata.hub.webOrigin, label: "My Fleet", fleetOrigin: LINK }, authority); w.ready(); live = false;
    await expect(w.controller.status(pending.operationId, session)).rejects.toThrow(); await expect(w.controller.resume(pending.operationId, authority)).rejects.toThrow(); expect(w.calls).not.toContain("redeem");
  });
  it("a lost issuance reply and lost cancellation retain an unknown outcome until the exact tombstone is read", async () => {
    const w = await world(), pending = await w.start(); w.ready();
    const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => {
      if (args[1] === "cancel") throw Error("offline");
      const result = await (original as any)(...args); if (args[1] === "redeem") throw Error("response dropped after commit"); return result;
    });
    expect(await w.controller.status(pending.operationId, w.session)).toMatchObject({ state: "held", issued: false, outcomeKnown: false });
    expect(await w.controller.cancel(pending.operationId, w.session)).toMatchObject({ state: "cancelled", outcomeKnown: false });
    await expect(w.start()).rejects.toThrow();
    expect(await w.controller.status(pending.operationId, w.session)).toMatchObject({ state: "cancelled", issued: true, outcomeKnown: true });
    await expect(w.start()).rejects.toThrow(); expect(w.calls.filter(x => x === "push")).toHaveLength(1);
    expect(w.calls).not.toContain("ack"); expect(currentBinding(w.directory)).toBeNull();
  });
});

describe("M-2921 (Hub UX U1): an enrolment code, and what the connected card shows", () => {
  it("a code goes in the push (without its dash) only when the Hub takes one; otherwise refused before any pin or journal", async () => {
    const w = await world();
    const pushes: any[] = []; const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === "push") pushes.push(args[2]); return (original as any)(...args); });
    const refuse = w.controller.start({ address: w.metadata.hub.webOrigin, label: "Coded", fleetOrigin: "http://127.0.0.1:4444", code: "ABCD-EF23" }, w.authority);
    await expect(refuse).rejects.toMatchObject({ code: "incompatible" });
    expect(existsSync(join(w.directory, "hub-member/company-trust"))).toBe(false);
    expect(currentLocalJoinId(w.directory)).toBeNull();
    w.metadata.features.push("enrolment-code-v1");
    await w.controller.start({ address: w.metadata.hub.webOrigin, label: "Coded", fleetOrigin: "http://127.0.0.1:4444", code: "ABCD-EF23" }, w.authority);
    expect(pushes.at(-1)).toMatchObject({ label: "Coded", code: "ABCDEF23" });
    w.controller.close();
  });
  it("B1 alphabet: Crockford base32 in any case, 0 and 1 allowed, I/L/O/U refused (no aliases); pushed as 8 uppercase characters", () => {
    for (const ok of ["ABCD-EF01", "abcdef01", "0000-1111", "VWXY-Z789"]) expect(ENROLMENT_CODE.test(ok)).toBe(true);
    for (const bad of ["ABCI-EF23", "ABCL-EF23", "ABCO-EF23", "ABCU-EF23", "ABCD-EF2", "ABCD--EF23", "ABCD EF23"]) expect(ENROLMENT_CODE.test(bad)).toBe(false);
    expect(normalEnrolmentCode("abcd-ef01")).toBe("ABCDEF01");
  });
  it("a code with a letter outside the alphabet is invalid; a code together with an invitation is invalid; neither leaves a pin or a journal", async () => {
    const w = await world(); w.metadata.features.push("enrolment-code-v1");
    await expect(w.controller.start({ address: w.metadata.hub.webOrigin, label: "Coded", fleetOrigin: "http://127.0.0.1:4444", code: "ABCO-EF23" }, w.authority)).rejects.toMatchObject({ code: "invalid" });
    const at = Date.now(), claims = { v: 2 as const, id: randomUUID(), hub: w.metadata.hub, owner: { realm: "corp", objectId: randomUUID() },
      approvedBy: { realm: "corp", objectId: randomUUID() }, nonce: "c".repeat(64), createdAt: at, expiresAt: at + 600_000 };
    const signed = signCompanyInvitation(claims, createPrivateKey(readFileSync(join(w.hubHome, "hub/keys/issuer-key.pem"))));
    const invited = `${w.metadata.hub.webOrigin}/join-info#invite=${signed}`;
    expect(parseCompanyAddress(invited).invitation).toBe(signed);                     // a real invitation: the refusal is the code's
    await expect(w.controller.start({ address: invited, label: "Coded", fleetOrigin: "http://127.0.0.1:4444", code: "ABCD-EF23" }, w.authority)).rejects.toMatchObject({ code: "invalid" });
    expect(existsSync(join(w.directory, "hub-member/company-trust"))).toBe(false);
    expect(currentLocalJoinId(w.directory)).toBeNull();
    w.controller.close();
  });
  it("redeem asks for the display fields; the card's record holds the label, the address, the Hub's name and the owner's label", async () => {
    const w = await world();
    const original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => {
      const result = await (original as any)(...args);
      return args[1] === "redeem" && args[5]?.display ? { ...result, hubName: "Acme Hub", ownerLabel: "王小明" } : result;
    });
    const first = await w.start(); w.ready();
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "saved", issued: true });
    expect((w.client.command.mock.calls as any[][]).find(c => c[1] === "redeem")?.[5]).toEqual({ display: true, check: expect.any(Function) });
    expect(w.controller.display()).toEqual({ v: 1, webOrigin: w.metadata.hub.webOrigin, label: "My Fleet", hubName: "Acme Hub", ownerLabel: "王小明" });
    expect(readHubOwnerName(w.directory, new HubMemberProfileStore(w.directory, w.metadata.hub.hubId).readProfile())).toBe("王小明");   // M-5957
    w.controller.close();
  });
  it("an older Hub (no display fields in its answer): the record keeps the label and the address, the rest null", async () => {
    const w = await world();
    const first = await w.start(); w.ready();
    await w.controller.status(first.operationId, w.session);
    expect(w.controller.display()).toEqual({ v: 1, webOrigin: w.metadata.hub.webOrigin, label: "My Fleet", hubName: null, ownerLabel: null });
    expect(readHubOwnerName(w.directory, new HubMemberProfileStore(w.directory, w.metadata.hub.hubId).readProfile())).toBeNull();
    w.controller.close();
  });
});

describe("M-2921 (spec 1.3, O1): the connected card's reconnect and 「移除這個連接」", () => {
  async function joined(features: string[] = [], during?: (w: any) => void) {
    const w = await world(); w.metadata.features.push(...features);
    const first = await w.start(); w.ready();
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "saved", issued: true });
    const order: string[] = [];
    const pairing = createHubMemberPairingApi({ home: w.directory, fence: () => order.push("fence"), withdrawAll: () => { order.push("withdraw"); },
      leave: async () => { order.push("leave"); during?.(w); return true; }, link: () => "online" });
    const shown = pairing.boundHub()!;
    expect(shown.binding).toMatch(/^[a-f0-9]{64}$/);
    const pushes: any[] = [], original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === "push") pushes.push(args[2]); return (original as any)(...args); });
    return { ...w, pairing, shown: shown as { hubId: string; binding: string }, order, pushes };
  }
  it("reconnect: leave, fence, tombstone, start over, then one start for the saved address and label — asking the Hub to retire the old Fleet", async () => {
    const w = await joined(["join-supersedes-v1", "member-leave-v1"]);
    const profile = JSON.parse(readFileSync(join(w.directory, "hub-member", w.shown.hubId, "pairing.json"), "utf8"));
    const handoffId = randomUUID();
    const op = await w.controller.reconnect({ ...w.shown, address: w.metadata.hub.webOrigin, fleetOrigin: "http://127.0.0.1:4444", handoffId }, w.authority, w.pairing);
    expect(op).toMatchObject({ operationId: expect.any(String), handoffId });
    expect(w.order).toEqual(["leave", "fence", "withdraw"]);
    expect(w.pushes.at(-1)).toMatchObject({ label: "My Fleet", supersedes: { fleetId: profile.fleetId, credential: profile.credential } });
    w.controller.close();
  });
  it("an interrupted Reconnect retains only its identity and profile digests, and refuses a changed target", async () => {
    const w = await joined(["join-supersedes-v1"]);
    w.client.discover.mockRejectedValueOnce(Error("unreachable"));
    await expect(w.controller.reconnect({ ...w.shown, address: w.metadata.hub.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing)).rejects.toThrow();
    const path = join(w.directory, "hub-member/state.json");
    const state = JSON.parse(readFileSync(path, "utf8"));
    expect(state.retryReconnect).toEqual({ hubId: w.shown.hubId, profile: state.retired[0].profile, identity: expect.stringMatching(/^[0-9a-f]{64}$/) });
    state.retryReconnect.identity = "0".repeat(64);
    writeJoinPrivate(w.directory, "hub-member/state.json", JSON.stringify(state), () => true);
    await expect(w.start()).rejects.toThrow();
    expect(w.pushes).toHaveLength(0);
  });
  it("an older Hub (no join-supersedes-v1): the push carries no supersedes (its push schema is strict)", async () => {
    const w = await joined();
    await w.controller.reconnect({ ...w.shown, address: w.metadata.hub.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing);
    expect(w.pushes.at(-1)).not.toHaveProperty("supersedes");
    w.controller.close();
  });
  it("only for exactly the pairing and the address the card showed; nothing is done otherwise", async () => {
    const w = await joined(["join-supersedes-v1"]);
    const tries = [{ ...w.shown, binding: "0".repeat(64), address: w.metadata.hub.webOrigin }, { ...w.shown, hubId: randomUUID(), address: w.metadata.hub.webOrigin },
      { ...w.shown, address: "https://other.example.test" }];
    for (const t of tries) {
      await expect(w.controller.reconnect({ ...t, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing)).rejects.toMatchObject({ code: "conflict" });
      await expect(w.controller.remove(t, w.authority, w.pairing)).rejects.toMatchObject({ code: "conflict" });
    }
    expect(w.order).toEqual([]);
    expect(w.pairing.view().state).not.toBe("unpaired");
    w.deny();
    await expect(w.controller.remove({ ...w.shown, address: w.metadata.hub.webOrigin }, w.authority, w.pairing)).rejects.toMatchObject({ code: "denied" });
    expect(w.order).toEqual([]);
    w.controller.close();
  });
  it.each(["reconnect", "remove"] as const)("#3675 r1 P2: %s — the confirmation withdrawn during the leave wait: no fence, tombstone, start over or start", async step => {
    const w = await joined(["join-supersedes-v1", "member-leave-v1"], world => world.deny());
    const calls = w.calls.length;
    const run = step === "reconnect" ? w.controller.reconnect({ ...w.shown, address: w.metadata.hub.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing)
      : w.controller.remove({ ...w.shown, address: w.metadata.hub.webOrigin }, w.authority, w.pairing);
    await expect(run).rejects.toMatchObject({ code: "denied" });
    expect(w.order).toEqual(["leave"]);
    expect(w.pairing.view().state).not.toBe("unpaired");
    expect(w.pairing.disconnected(w.shown.hubId)).toBe(false);
    expect(w.calls.length).toBe(calls);
    w.controller.close();
  });
  it("remove: leave, fence, tombstone, start over — unpaired, the old binding retired; no start", async () => {
    const w = await joined(["member-leave-v1"]);
    const calls = w.calls.length;
    expect(await w.controller.remove({ ...w.shown, address: w.metadata.hub.webOrigin }, w.authority, w.pairing)).toEqual({ left: true });
    expect(w.order).toEqual(["leave", "fence", "withdraw"]);
    expect(w.pairing.view()).toEqual({ state: "unpaired" });
    expect(w.pairing.disconnected(w.shown.hubId)).toBe(true);
    expect(w.calls.length).toBe(calls);
    w.controller.close();
  });
  // S-1496: what the held card promises ("Then share your agents again."), through the real Reconnect, sign-in and member state.
  it.skipIf(process.platform === "win32")("a connection the Hub ended, then reconnected: a new Fleet identity that shares nothing until its owner shares again", async () => {
    const w = await world(); w.metadata.features.push("join-supersedes-v1");
    const first = await w.start(); w.ready();
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "saved" });
    const hubId = w.metadata.hub.hubId, profiles = new HubMemberProfileStore(w.directory, hubId), old = profiles.readProfile();
    const compose = async () => (await createHubMemberFactory({ home: w.directory, components: MEMBER_COMPONENTS, boundHub: () => hubId,
      agents: () => [], representative: { deliver: async () => { throw Error("no input in fixture"); }, agentToken: () => null, attachReports: () => {} },
      attachExposures: () => {}, attachAttention: () => {}, pokeAttention: () => {}, linkState: () => {}, report: () => {}, log: () => {} })({}, () => true)).close();
    const states = (set: ReturnType<typeof memberSet>) => {
      const db = new Database(join(w.directory, set.database), { readonly: true });
      try { return (db.prepare("SELECT json_extract(committed,'$.exposure.state') AS state FROM hub_exposures").all() as { state: string }[]).map(r => r.state); } finally { db.close(); }
    };
    await compose();
    const scoped = memberSet(hubId, old), set = existsSync(join(w.directory, scoped.database)) ? scoped : memberSet(hubId);
    const db = new Database(join(w.directory, set.database));
    publishExposure(new HubExposureStore(db, { floor: new HubFileVersionFloor(w.directory, set.floors[2]!), views: new Map(),
      audit: createHubAudit({ db, contentKey: Buffer.from(readFileSync(join(w.directory, set.keys[1]!), "utf8").trim(), "base64") }),
      binding: () => ({ owner: old.owner, fleetId: old.fleetId }) }),
      { agent: "fixture", providerId: "agent", displayName: "Fixture", dataViewId: "agent", allowedTools: [], expectedRevision: 0 },
      c => ({ ok: true, policyDigest: c.exposure.policyDigest, exposureRevision: c.exposure.revision }));
    db.close();
    expect(states(set)).toEqual(["published"]);
    const pairing = createHubMemberPairingApi({ home: w.directory, hold: () => "revoked", link: () => "offline", withdrawAll: async () => { await withdrawMemberExposuresOffline(w.directory, hubId); } });
    expect(pairing.view()).toMatchObject({ state: "held", hold: "revoked" });
    const shown = pairing.boundHub() as { hubId: string; binding: string };
    const again = await w.controller.reconnect({ hubId: shown.hubId, binding: shown.binding, address: w.metadata.hub.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, pairing);
    expect(states(set)).toEqual(["withdrawn"]);
    w.ready();
    expect(await w.controller.status(again.operationId, w.session)).toMatchObject({ state: "saved" });
    const next = profiles.readProfile();
    expect(next.fleetId).not.toBe(old.fleetId);
    await compose();
    expect(states(memberSet(hubId, next))).toEqual([]);
    w.controller.close();
  });
  /** M-2901: the Hub's pages moved (#3428): same Hub, keys and member address, a new web address. */
  const NEW_WEB = "https://hub-new.example.test";
  async function moved(statement: "issuer" | "other" | null) {
    const w = await joined(["join-supersedes-v1", "member-leave-v1"]);
    const profile = new HubMemberProfileStore(w.directory, w.shown.hubId).readProfile(), oldWeb = w.metadata.hub.webOrigin;
    if (statement) {
      const key = statement === "issuer" ? createPrivateKey(readFileSync(join(w.hubHome, "hub/keys/issuer-key.pem"), "utf8")) : generateKeyPairSync("ed25519").privateKey;
      // Written as the member keeps it (a forged one too, bypassing save's own check: the read must refuse it).
      writeFileSync(join(w.directory, "hub-member", profile.hub.hubId, "web-origin.json"), JSON.stringify(signHubWebOrigin({ hubId: profile.hub.hubId,
        issuerKeyId: issuerKeyId(key), fleetId: profile.fleetId, memberOrigin: profile.hub.memberOrigin }, NEW_WEB, 1, key)), { mode: 0o600 });
    }
    w.metadata.hub.webOrigin = NEW_WEB; w.metadata.identityDigest = companyIdentityDigest(w.metadata.hub);
    w.client.discover.mockClear();
    return { ...w, oldWeb, profile };
  }
  it("M-2901: after the Hub's address changed, the card shows the new one and Reconnect re-joins there — the same Hub, never 'a different identity'", async () => {
    const w = await moved("issuer"), pushes = w.pushes.length, handoffId = randomUUID();
    expect(w.controller.display()).toMatchObject({ webOrigin: NEW_WEB, label: "My Fleet" });
    expect(w.pairing.view()).toMatchObject({ state: "paired", hub: { webOrigin: NEW_WEB } });
    const op = await w.controller.reconnect({ ...w.shown, address: NEW_WEB, fleetOrigin: "http://127.0.0.1:4444", handoffId }, w.authority, w.pairing);
    expect(op).toMatchObject({ operationId: expect.any(String), handoffId });
    expect(w.client.discover.mock.calls.map(c => (c as unknown[])[0])).toEqual([NEW_WEB]);
    expect(w.pushes.length).toBe(pushes + 1);                                                   // past the identity pin, to the Hub
    expect(w.pushes.at(-1)).toMatchObject({ supersedes: { fleetId: w.profile.fleetId, credential: w.profile.credential } });
    expect(existsSync(join(w.directory, new CompanyTrustStore(w.directory).path(NEW_WEB)))).toBe(true);
    w.controller.close();
  });
  it("M-2901: an older tab that sends the saved address still names this connection; Reconnect goes to the new address; Remove takes either", async () => {
    const w = await moved("issuer");
    await w.controller.reconnect({ ...w.shown, address: w.oldWeb, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing);
    expect(w.client.discover.mock.calls.map(c => (c as unknown[])[0])).toEqual([NEW_WEB]);
    w.controller.close();
    for (const address of [NEW_WEB, "saved"]) {
      const v = await moved("issuer");
      expect(await v.controller.remove({ ...v.shown, address: address === "saved" ? v.oldWeb : address }, v.authority, v.pairing)).toEqual({ left: true });
      v.controller.close();
    }
  });
  it.each([["no statement", null], ["a statement another key signed", "other"]] as const)("M-2901: %s — the card keeps the saved address; nothing pins the moved Hub on its own", async (_name, statement) => {
    const w = await moved(statement), pushes = w.pushes.length;
    expect(w.controller.display()).toMatchObject({ webOrigin: w.oldWeb });
    expect(w.pairing.view()).toMatchObject({ hub: { webOrigin: w.oldWeb } });
    await expect(w.controller.reconnect({ ...w.shown, address: NEW_WEB, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing)).rejects.toMatchObject({ code: "conflict" });
    // The saved address now answers as another identity (this test's Hub moved without telling): refused before any push or pin.
    await expect(w.controller.reconnect({ ...w.shown, address: w.oldWeb, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing)).rejects.toThrow();
    expect(w.pushes.length).toBe(pushes);
    expect(existsSync(join(w.directory, new CompanyTrustStore(w.directory).path(NEW_WEB)))).toBe(false);
    w.controller.close();
  });

  /** #3429: the Hub's MEMBER address moved (same Hub ID, member key, issuer key and web address); its signed descriptor. */
  const NEW_MEMBER = "https://hub.example.test:9555";
  async function memberMoved(opts: { descriptor?: "issuer" | "none" | "old" | "other-key"; change?: Partial<Record<"spkiSha256" | "hubId", string>>; newIssuer?: boolean; during?: (w: any, old: any) => void } = {}) {
    const w = await joined(["join-supersedes-v1", "member-leave-v1"]);
    const issuer = createPrivateKey(readFileSync(join(w.hubHome, "hub/keys/issuer-key.pem"), "utf8"));
    const old = { ...w.metadata.hub }, store = new CompanyTrustStore(w.directory), pinBefore = store.pinBytes(old.webOrigin);
    const other = generateKeyPairSync("ed25519");
    Object.assign(w.metadata.hub, { memberOrigin: NEW_MEMBER }, opts.change ?? {},
      opts.newIssuer ? { issuerPublicKey: other.publicKey.export({ type: "spki", format: "pem" }).toString() } : {});
    w.metadata.identityDigest = companyIdentityDigest(w.metadata.hub);
    const kind = opts.descriptor ?? "issuer";
    // "other-key": the right tuple, signed by a key that is not the issuer's (signed by hand: the product signer refuses).
    if (kind === "other-key") (w.metadata as any).descriptor = { v: 1, hub: { ...w.metadata.hub }, fingerprint: w.metadata.identityDigest,
      signature: sign(null, Buffer.from(JSON.stringify(["agend-hub-company-descriptor-v1", w.metadata.identityDigest])), other.privateKey).toString("base64url") };
    else if (kind !== "none") (w.metadata as any).descriptor = kind === "old" ? signCompanyDescriptor(old, issuer)
      : signCompanyDescriptor({ ...w.metadata.hub }, opts.newIssuer ? other.privateKey : issuer);
    const original = w.client.discover.getMockImplementation()!;
    w.client.discover.mockImplementation(async (...args: any[]) => { const v = await (original as any)(...args); opts.during?.(w, old); return v; });
    w.client.discover.mockClear();
    return { ...w, old, store, pinBefore, pushesBefore: w.pushes.length };
  }
  const reconnect = (w: any) => w.controller.reconnect({ ...w.shown, address: w.old.webOrigin, fleetOrigin: "http://127.0.0.1:4444" }, w.authority, w.pairing);
  it.each([false, true])("a confirmed retry follows the issuer-signed member move after interrupted discovery (already pinned=%s)", async alreadyPinned => {
    const w = await memberMoved();
    try {
      w.client.discover.mockRejectedValueOnce(Error("synthetic discovery interruption"));
      await expect(reconnect(w)).rejects.toThrow();
      expect(w.pairing.boundHub()).toBeNull();
      expect(w.pushes).toHaveLength(w.pushesBefore);
      if (alreadyPinned) w.store.repair(w.metadata.hub, w.metadata.identityDigest, () => true);
      await w.start();
      const retired = JSON.parse(readFileSync(join(w.directory, "hub-member", w.shown.hubId, "pairing.json"), "utf8"));
      expect(w.pushes.at(-1)?.supersedes).toEqual({ fleetId: retired.fleetId, credential: retired.credential });
      expect(JSON.parse(w.store.pinBytes(w.old.webOrigin)!).fingerprint).toBe(w.metadata.identityDigest);
    } finally { w.controller.close(); }
  });
  it("a retry anchors the next member move to the previously confirmed relocation", async () => {
    const w = await memberMoved();
    try {
      const store = new HubMemberProfileStore(w.directory, w.shown.hubId);
      const profile = store.readProfile(), profileDigest = store.profileDigest()!;
      const issuer = createPrivateKey(readFileSync(join(w.hubHome, "hub/keys/issuer-key.pem")));
      const prior = "https://hub.example.test:9500";
      const statement = signHubRelocation({ hubId: w.shown.hubId, issuerKeyId: issuerKeyId(issuer), fleetId: profile.fleetId },
        { from: w.old.memberOrigin, to: prior, spkiSha256: w.old.spkiSha256, revision: 1 }, issuer);
      const context = { home: w.directory, profile, profileDigest, current: () => true, record: () => {} };
      acceptHubRelocation({ ...context, webOrigins: [], log: () => {} }, statement);
      promoteHubRelocation({ ...context, webOrigin: w.old.webOrigin, trust: w.store }, relocationDigest(statement));
      expect(JSON.parse(w.store.pinBytes(w.old.webOrigin)!).hub.memberOrigin).toBe(prior);

      w.client.discover.mockRejectedValueOnce(Error("synthetic discovery interruption"));
      await expect(reconnect(w)).rejects.toThrow();
      await w.start();
      expect(JSON.parse(w.store.pinBytes(w.old.webOrigin)!).hub.memberOrigin).toBe(NEW_MEMBER);
      expect(w.pushes.at(-1)?.supersedes).toEqual({ fleetId: profile.fleetId, credential: profile.credential });
    } finally { w.controller.close(); }
  });
  it("a retry preserves the explicit identity in a company link across a signed member move", async () => {
    const w = await memberMoved();
    try {
      w.client.discover.mockRejectedValueOnce(Error("synthetic discovery interruption"));
      await expect(reconnect(w)).rejects.toThrow();
      const issuer = createPrivateKey(readFileSync(join(w.hubHome, "hub/keys/issuer-key.pem")));
      const descriptor = signCompanyDescriptor(w.old, issuer);
      const address = w.old.webOrigin + "/join-info#hub=" + Buffer.from(JSON.stringify(descriptor)).toString("base64url");
      expect(parseCompanyAddress(address).expected).toBe(companyIdentityDigest(w.old));
      await expect(w.controller.start({ address, label: "Fleet", fleetOrigin: "http://127.0.0.1:4444" }, w.authority))
        .rejects.toBeInstanceOf(CompanyIdentityChanged);
      expect(w.store.pinBytes(w.old.webOrigin)).toBe(w.pinBefore);
      expect(w.pushes).toHaveLength(w.pushesBefore);
    } finally { w.controller.close(); }
  });
  it("a retry refuses a pin repaired to the signed destination during discovery", async () => {
    let repaired: string | null = null;
    const w = await memberMoved({ during(v) {
      const store = new CompanyTrustStore(v.directory);
      store.repair(v.metadata.hub, v.metadata.identityDigest, () => true);
      repaired = store.pinBytes(v.metadata.hub.webOrigin);
    } });
    try {
      w.client.discover.mockRejectedValueOnce(Error("synthetic discovery interruption"));
      await expect(reconnect(w)).rejects.toThrow();
      await expect(w.start()).rejects.toBeInstanceOf(CompanyIdentityChanged);
      expect(repaired).not.toBeNull();
      expect(repaired).not.toBe(w.pinBefore);
      expect(w.store.pinBytes(w.old.webOrigin)).toBe(repaired);
      expect(w.pushes).toHaveLength(w.pushesBefore);
    } finally { w.controller.close(); }
  });
  it.each([
    { descriptor: "none" as const }, { descriptor: "other-key" as const },
    { newIssuer: true }, { change: { spkiSha256: "f".repeat(64) } },
  ])("a retry refuses an unproven member move (%j) before sending the retired credential", async opts => {
    const w = await memberMoved(opts);
    try {
      w.client.discover.mockRejectedValueOnce(Error("synthetic discovery interruption"));
      await expect(reconnect(w)).rejects.toThrow();
      await expect(w.start()).rejects.toThrow();
      expect(w.store.pinBytes(w.old.webOrigin)).toBe(w.pinBefore);
      expect(w.pushes).toHaveLength(w.pushesBefore);
    } finally { w.controller.close(); }
  });
  it("#3429: the Hub's member address moved — Reconnect asks for the signed descriptor, follows it, and re-pins exactly that identity", async () => {
    const w = await memberMoved();
    expect(w.pinBefore).not.toBeNull();
    await reconnect(w);
    expect((w.client.discover.mock.calls[0] as unknown[])[2]).toEqual({ descriptor: true, operationId: expect.any(String) });
    expect(w.pushes.length).toBe(w.pushesBefore + 1);                                           // past the identity check, to the Hub
    const pin = JSON.parse(w.store.pinBytes(w.old.webOrigin)!);
    expect(pin).toEqual({ v: 1, hub: w.metadata.hub, fingerprint: companyIdentityDigest(w.metadata.hub) });
    w.controller.close();
  });
  it.each([
    ["no descriptor", { descriptor: "none" as const }],
    ["the descriptor of the old identity", { descriptor: "old" as const }],
    ["a descriptor another key signed", { descriptor: "other-key" as const }],
    ["a new member key (SPKI)", { change: { spkiSha256: "f".repeat(64) } }],
    ["a new issuer key (a descriptor it signed itself)", { newIssuer: true }],
    ["another Hub ID", { change: { hubId: randomUUID() } }],
  ])("#3429: %s — refused as a changed identity; the pin is untouched; nothing is pushed", async (_n, opts) => {
    const w = await memberMoved(opts);
    await expect(reconnect(w)).rejects.toThrow();
    expect(w.store.pinBytes(w.old.webOrigin)).toBe(w.pinBefore);
    expect(w.pushes.length).toBe(w.pushesBefore);
    w.controller.close();
  });
  it("#3429: the pin changed while Reconnect was discovering (another repair, a join): nothing is written over it", async () => {
    let raced = "";
    const w = await memberMoved({ during: (v: any, old: any) => {
      const suffix = new CompanyTrustStore(v.directory).path(old.webOrigin);
      raced = JSON.stringify({ v: 1, hub: { ...old }, fingerprint: companyIdentityDigest(old) }) + " ";
      writeJoinPrivate(v.directory, suffix, raced, () => true);
    } });
    await expect(reconnect(w)).rejects.toThrow();
    expect(w.store.pinBytes(w.old.webOrigin)).toBe(raced);
    expect(w.pushes.length).toBe(w.pushesBefore);
    w.controller.close();
  });
  it("#3429: the confirmation is withdrawn after discovery: nothing is written, nothing pushed", async () => {
    const w = await memberMoved({ during: (v: any) => v.deny() });
    await expect(reconnect(w)).rejects.toThrow();
    expect(w.store.pinBytes(w.old.webOrigin)).toBe(w.pinBefore);
    expect(w.pushes.length).toBe(w.pushesBefore);
    w.controller.close();
  });
  it("#3429: only Reconnect follows: a plain Start at the moved Hub still stops at the saved pin", async () => {
    const w = await memberMoved();
    await w.controller.remove({ ...w.shown, address: w.old.webOrigin }, w.authority, w.pairing);
    const before = w.store.pinBytes(w.old.webOrigin);
    await expect(w.start()).rejects.toBeInstanceOf(CompanyIdentityChanged);                     // the saved pin's own refusal
    expect(w.store.pinBytes(w.old.webOrigin)).toBe(before);
    w.controller.close();
  });
});

describe("M-2921: the Hub's refusals of a pending request show on the Fleet card", () => {
  it.each(["offer-pending", "limit-reached", "denied", "backpressure"])("%s: shown while the Hub says so, cleared when it is approved; the same request goes on", async (why) => {
    const w = await world(), first = await w.start();
    w.obstruct(why); w.advance(2_000);
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "awaiting-sign-in", waiting: why });
    w.obstruct(null); w.advance(2_000);
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "awaiting-sign-in", waiting: null });
    w.obstruct(why); w.advance(2_000); await w.controller.status(first.operationId, w.session);
    w.obstruct(null); w.ready(); w.advance(2_000);
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "saved", issued: true, waiting: null });
    w.controller.close();
  });
  it("an unknown reason on a pending request is not shown (only the four S1 names)", async () => {
    const w = await world(), first = await w.start();
    w.obstruct("something-new"); w.advance(2_000);
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "awaiting-sign-in", waiting: null });
    w.controller.close();
  });
});


// alpha.2 rehearsal (pass 2) findings 3 and 4: a refused or held attempt no longer blocks every new one for its 10 minutes
// with no word, and another admin session can see it and recover or cancel it. The fences stay: no Start while an attempt
// may still issue, and nothing in flight is taken from its own tab.
describe("alpha.2 findings 3/4: a held attempt, a new Start and another session", () => {
  const coded = (w: any, authority = w.authority) => w.controller.start({ address: w.metadata.hub.webOrigin, label: "Coded", fleetOrigin: "http://127.0.0.1:4444", code: "C43Z-G5XW" }, authority);
  async function refused(cancel: (original: any, args: any[]) => unknown) {
    const w = await world(); w.metadata.features.push("enrolment-code-v1");
    const original = w.client.command.getMockImplementation()!;
    let refuse = true;
    w.client.command.mockImplementation(async (...args: any[]) => {
      if (args[1] === "push" && refuse) { refuse = false; throw new CompanyJoinRemoteError("denied"); }
      if (args[1] === "cancel") return cancel(original, args);
      return (original as any)(...args);
    });
    const first = await coded(w);
    return { w, first };
  }
  const notFound = () => { throw new CompanyJoinRemoteError("not-found"); };
  // S-362: the member port not answering the push is held with its own reason, and the view names the member address.
  it.each([["the member port", new CompanyJoinReachError("member-unreachable"), "member-unreachable"], ["anything else unreachable", new CompanyJoinReachError("unreachable"), "unavailable"]])(
    "%s not reached on push: held with reason %s, the member address in the view", async (_n, error, reason) => {
      const w = await world(), original = w.client.command.getMockImplementation()!;
      w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === "push") throw error; return (original as any)(...args); });
      const first = await w.controller.start({ address: w.metadata.hub.webOrigin, label: "Laptop", fleetOrigin: "http://127.0.0.1:4444" }, w.authority);
      expect(first).toMatchObject({ state: "held", reason, issued: false, memberOrigin: w.metadata.hub.memberOrigin, hubOrigin: w.metadata.hub.webOrigin });
      // The Fleet log says why (beta.3 logged only "applied"): reason, class and kind, nothing more.
      expect(w.log).toHaveBeenCalledWith("held", { operationId: first.operationId, reason, stage: "held", error: "CompanyJoinReachError", kind: error.kind, code: "unavailable" });
      expect(JSON.stringify(w.log.mock.calls.filter(c => c[0] === "held"))).not.toContain(w.metadata.hub.memberOrigin);
      // M-4266: and Start itself is logged accepted, with the state it left the attempt in.
      expect(w.log).toHaveBeenCalledWith("start", { operationId: first.operationId, via: "start", outcome: "accepted", state: "held", reason });
      w.controller.close();
    });
  // #4987 r1 F1: a clock refusal on the first push's challenge sent no proof — start again (no -recover); on a later
  // command the Hub may hold the request — -recover, so Recover stays (the jump case: tests/hub-company-join-clock.test.ts).
  it.each([["push", 360_400, "clock-behind-360"], ["status", -301_600, "clock-ahead-302-recover"]] as const)("a clock refusal on %s (%i ms): held as %s", async (purpose, offsetMs, reason) => {
    const w = await world(), original = w.client.command.getMockImplementation()!;
    w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === purpose) throw new CompanyJoinClockError(offsetMs); return (original as any)(...args); });
    const first = await w.controller.start({ address: w.metadata.hub.webOrigin, label: "Laptop", fleetOrigin: "http://127.0.0.1:4444" }, w.authority);
    const held = purpose === "push" ? first : await w.controller.status(first.operationId, w.session);
    expect(held).toMatchObject({ state: "held", reason, issued: false });
    expect(w.log).toHaveBeenCalledWith("held", expect.objectContaining({ operationId: first.operationId, reason, error: "CompanyJoinClockError" }));
    w.controller.close();
  });
  // #4977 r1 P2 / r2: after the push went through, the member port failing is not "nothing reached the Hub" — the Hub may
  // have issued. The attempt is held with its own reason (the address named, Recover kept), never cancel-and-start.
  it.each(["status", "redeem"])("the member port failing on a later %s keeps the ordinary hold and recovery", async purpose => {
    const w = await world(), original = w.client.command.getMockImplementation()!;
    const first = await w.start(); expect(first).toMatchObject({ state: "awaiting-sign-in" });
    if (purpose === "redeem") w.ready();
    let fail = true;
    w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === purpose && fail) throw new CompanyJoinReachError("member-unreachable"); return (original as any)(...args); });
    const held = await w.controller.status(first.operationId, w.session);
    expect(held).toMatchObject({ state: "held", reason: "member-unreachable-recover", memberOrigin: w.metadata.hub.memberOrigin });
    expect(w.log).toHaveBeenCalledWith("held", expect.objectContaining({ operationId: first.operationId, reason: "member-unreachable-recover", kind: "member-unreachable" }));
    fail = false; w.ready();
    expect(await w.controller.resume(first.operationId, w.authority)).not.toMatchObject({ reason: "member-unreachable" });
    w.controller.close();
  });
  // #4977 r3: "expired" only for a row this session could recover; another session's pending attempt or a held row that is
  // not the current one stays refused as before (denied), resuming nothing.
  it.each(["another session's pending attempt", "another session's held row that is not the current one"])("Recover past the deadline on %s: denied", async which => {
    const w = await world(), original = w.client.command.getMockImplementation()!, foreign = { ...w.authority, session: { ...w.session, ownerKey: {}, sessionId: "c".repeat(64) } };
    const first = await w.start(); expect(first).toMatchObject({ state: "awaiting-sign-in" });
    if (which.includes("held row")) {
      w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === "status") throw new CompanyJoinReachError("member-unreachable"); return (original as any)(...args); });
      await w.controller.status(first.operationId, w.session);
      w.client.command.mockImplementation(original as any);
      const second = await w.start(); expect(second.operationId).not.toBe(first.operationId);
      saveLocalJoin(w.directory, { ...readLocalJoin(w.directory, first.operationId), stage: "held", reason: "member-unreachable-recover" }, () => true);
      expect(currentLocalJoinId(w.directory)).toBe(second.operationId);
    }
    w.advance(600_000);
    const calls = w.client.command.mock.calls.length;
    await expect(w.controller.resume(first.operationId, foreign)).rejects.toMatchObject({ code: "denied" });
    expect(w.client.command.mock.calls.length).toBe(calls);
    w.controller.close();
  });
  // #4977 (leader): opening a blocked port can take longer than the attempt's 10 minutes. Recover after that says "expired"
  // (its words name the next step), not a bare refusal — for this session and for another one (the member's 403).
  it.each([["this session", true], ["another session", true], ["this session", false]] as const)("Recover after the deadline from %s (outcome known: %s) answers expired, resumes nothing", async (who, known) => {
    const w = await world(), original = w.client.command.getMockImplementation()!;
    const first = await w.start();
    w.client.command.mockImplementation(async (...args: any[]) => { if (args[1] === "status") throw new CompanyJoinReachError("member-unreachable"); return (original as any)(...args); });
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "held", reason: "member-unreachable-recover" });
    if (!known) saveLocalJoin(w.directory, { ...readLocalJoin(w.directory, first.operationId), outcomeKnown: false }, () => true);   // a lost reply
    w.advance(600_000);
    const session = who === "this session" ? w.session : { ...w.session, sessionId: "f".repeat(64) };
    const calls = w.client.command.mock.calls.length;
    await expect(w.controller.resume(first.operationId, { ...w.authority, session })).rejects.toMatchObject({ code: "expired" });
    expect(w.client.command.mock.calls.length).toBe(calls);
    expect(w.controller.current(w.session)).toMatchObject({ reason: "expired", outcomeKnown: known });   // the card no longer offers Recover
    w.controller.close();
  });
  it("an ended join code: the attempt is held with its own reason (code-denied), issued nothing", async () => {
    const { w, first } = await refused(notFound);
    expect(first).toMatchObject({ state: "held", reason: "code-denied", issued: false, outcomeKnown: true });
    w.controller.close();
  });
  it("a new Start retires the refused attempt when the Hub has no such request, then pushes once more", async () => {
    const { w, first } = await refused(notFound);
    const next = await coded(w);
    expect(next).toMatchObject({ state: "awaiting-sign-in" }); expect(next.operationId).not.toBe(first.operationId);
    expect(readLocalJoin(w.directory, first.operationId)).toMatchObject({ stage: "cancelled", reason: "superseded", issued: false });
    expect(w.client.command.mock.calls.filter((c: any[]) => c[1] === "cancel")).toHaveLength(1);
    w.controller.close();
  });
  it("…and when the Hub's cancel answers issued:false", async () => {
    const { w, first } = await refused((original, args) => (original as any)(...args));
    expect(await coded(w)).toMatchObject({ state: "awaiting-sign-in" });
    expect(readLocalJoin(w.directory, first.operationId)).toMatchObject({ stage: "cancelled", reason: "superseded", outcomeKnown: true });
    w.controller.close();
  });
  it.each([["the Hub says it issued", (original: any, args: any[]) => (original as any)(...args).then((v: any) => ({ ...v, state: "issued", issued: true }))],
    ["the Hub can't be reached", () => { throw new Error("unreachable"); }],
    ["the Hub answers another refusal", () => { throw new CompanyJoinRemoteError("unavailable"); }]])("the fence stays when %s: Start refused, the held attempt unchanged", async (_n, cancel) => {
    const { w, first } = await refused(cancel as never);
    const before = readLocalJoin(w.directory, first.operationId);
    await expect(coded(w)).rejects.toMatchObject({ code: "conflict" });
    expect(readLocalJoin(w.directory, first.operationId)).toEqual(before);
    expect(currentLocalJoinId(w.directory)).toBe(first.operationId);
    w.controller.close();
  });
  it("an issued or unknown-outcome held attempt is never retired by a Start (no cancel is even asked)", async () => {
    const { w, first } = await refused(notFound);
    const { saveLocalJoin } = await import("../src/hub/join/local-journal.js");
    saveLocalJoin(w.directory, { ...readLocalJoin(w.directory, first.operationId), outcomeKnown: false }, () => true);
    await expect(coded(w)).rejects.toMatchObject({ code: "conflict" });
    expect(w.client.command.mock.calls.filter((c: any[]) => c[1] === "cancel")).toHaveLength(0);
    w.controller.close();
  });
  // Fable #3758 r1 (L3): a held attempt that already issued a Fleet credential is never retired — even when the Hub says
  // it has no such request (cleaned up after issue, a Hub reset): a second enrolment must stay impossible.
  it("an issued held attempt is never retired, even when the Hub's cancel answers not-found", async () => {
    const { w, first } = await refused(notFound);
    const { saveLocalJoin } = await import("../src/hub/join/local-journal.js");
    saveLocalJoin(w.directory, { ...readLocalJoin(w.directory, first.operationId), issued: true, outcomeKnown: true }, () => true);
    const before = readLocalJoin(w.directory, first.operationId);
    await expect(coded(w)).rejects.toMatchObject({ code: "conflict" });
    expect(readLocalJoin(w.directory, first.operationId)).toEqual(before);
    expect(readLocalJoin(w.directory, first.operationId)).toMatchObject({ stage: "held", issued: true });
    w.controller.close();
  });
  const other = (w: any) => ({ ...w.session, ownerKey: {}, sessionId: "c".repeat(64) });
  it("another admin session sees the blocking held attempt (flagged foreign, no handoff), and nothing once it no longer blocks", async () => {
    const { w, first } = await refused(notFound);
    expect(w.controller.current(other(w))).toMatchObject({ operationId: first.operationId, state: "held", reason: "code-denied", foreign: true, handoffId: null });
    expect(w.controller.current(w.session)).toMatchObject({ operationId: first.operationId, handoffId: first.handoffId });
    expect((w.controller.current(w.session) as { foreign?: boolean } | null)?.foreign).toBeUndefined();
    await w.controller.cancel(first.operationId, w.session);
    expect(w.controller.current(other(w))).toBeNull();
    w.controller.close();
  });
  it("another session cancels the held attempt (it is re-bound to that session); a new session's Start then proceeds", async () => {
    const { w, first } = await refused(() => { throw new Error("unreachable"); });
    const s2 = other(w);
    expect(await w.controller.cancel(first.operationId, s2)).toMatchObject({ state: "cancelled" });
    expect(readLocalJoin(w.directory, first.operationId)).toMatchObject({ stage: "cancelled", sessionId: s2.sessionId });
    expect(await coded(w, { ...w.authority, session: s2 })).toMatchObject({ state: "awaiting-sign-in" });
    w.controller.close();
  });
  it("another confirmed session can Recover a held attempt (finding 4: completion failed, unavailable)", async () => {
    const w = await world(), first = await w.start();
    const { saveLocalJoin } = await import("../src/hub/join/local-journal.js");
    saveLocalJoin(w.directory, { ...readLocalJoin(w.directory, first.operationId), stage: "held", reason: "unavailable" }, () => true);
    w.controller.close();
    const controller = new CompanyJoinController(w.options), s2 = other(w);
    expect(controller.current(s2)).toMatchObject({ state: "held", reason: "unavailable", foreign: true });
    w.ready();
    expect(await controller.resume(first.operationId, { ...w.authority, session: s2 })).toMatchObject({ operationId: first.operationId, state: "saved" });
    expect(readLocalJoin(w.directory, first.operationId).sessionId).toBe(s2.sessionId);
    controller.close();
  });
  // Fable #3758 r1 (A3): an unconfirmed session's Recover takes nothing over — no re-binding, no hostConfirmed written.
  it("another session's unconfirmed Recover is refused before any re-binding: the journal's session and host flag are unchanged", async () => {
    const w = await world(), first = await w.start();
    const { saveLocalJoin } = await import("../src/hub/join/local-journal.js");
    saveLocalJoin(w.directory, { ...readLocalJoin(w.directory, first.operationId), stage: "held", reason: "unavailable", hostConfirmed: false }, () => true);
    const before = readLocalJoin(w.directory, first.operationId), s2 = { ...other(w), hostHere: true, authorityEpoch: 7 };
    await expect(w.controller.resume(first.operationId, { session: s2, confirmedCurrent: () => false })).rejects.toMatchObject({ code: "denied" });
    const after = readLocalJoin(w.directory, first.operationId);
    expect([after.sessionId, after.authorityEpoch, after.hostConfirmed]).toEqual([before.sessionId, before.authorityEpoch, false]);
    w.controller.close();
  });
  it("an attempt still in flight is never taken from its own tab: another session's cancel and resume are refused", async () => {
    const w = await world(), first = await w.start(), s2 = other(w);
    expect(w.controller.current(s2)).toMatchObject({ state: "awaiting-sign-in", foreign: true, handoffId: null });
    await expect(w.controller.cancel(first.operationId, s2)).rejects.toMatchObject({ code: "denied" });
    await expect(w.controller.resume(first.operationId, { ...w.authority, session: s2 })).rejects.toMatchObject({ code: "denied" });
    expect(readLocalJoin(w.directory, first.operationId)).toMatchObject({ stage: "pending", sessionId: w.session.sessionId });
    w.controller.close();
  });
});

describe("M-5639: local company joins open-only 1,024 limit and 30-day retention", () => {
  const seedJournal = (home: string, template: LocalJoinJournal, over: Partial<LocalJoinJournal> = {}): string => {
    const id = over.operationId ?? randomUUID();
    const createdAt = over.createdAt ?? template.createdAt;
    const deadline = over.deadline ?? createdAt + 600_000;
    const record: LocalJoinJournal = {
      ...template,
      ...over,
      operationId: id,
      handoffId: randomUUID(),
      createdAt,
      deadline,
      binding: { ...template.binding, operationId: id, requestId: randomUUID(), fleetId: randomUUID() },
      journalCommitId: over.journalCommitId ?? randomUUID(),
    };
    const path = join(home, localJoinPath(id));
    writeFileSync(path, JSON.stringify(record), { mode: 0o600 });
    return id;
  };

  it("fills hub-member/company-joins with 1,024 recent finished records and a new Start still succeeds", async () => {
    const w = await world();
    const first = await w.start();
    await w.controller.cancel(first.operationId, w.session);
    const template = readLocalJoin(w.directory, first.operationId);
    for (let i = 1; i < 1024; i++) {
      const stage = i % 3 === 0 ? "ended" : i % 3 === 1 ? "cancelled" : "pending";
      const createdAt = stage === "pending" ? template.createdAt - 600_000 : template.createdAt;
      seedJournal(w.directory, template, { stage, issued: false, outcomeKnown: true, createdAt, deadline: createdAt + 600_000 });
    }
    const dir = join(w.directory, "hub-member/company-joins");
    expect(readdirSync(dir)).toHaveLength(1024);

    const next = await w.start();
    expect(next).toMatchObject({ state: "awaiting-sign-in" });
    // All 1,024 finished records are within 30 days, so none are pruned yet; total is 1,025.
    expect(readdirSync(dir)).toHaveLength(1025);
    w.controller.close();
  }, 60_000);

  it("deletes unprotected finished records strictly older than 30 days while preserving boundary, unresolved issuance/recovery, binding proof, and corrupt files", async () => {
    const w = await world();
    const first = await w.start();
    await w.controller.cancel(first.operationId, w.session);
    const template = readLocalJoin(w.directory, first.operationId);
    const t0 = template.createdAt;

    // Advance 30 days + 1ms from t0 so records at t0 are strictly past 30 days.
    w.advance(LOCAL_JOIN_RETENTION_MS + 1);
    const now = t0 + LOCAL_JOIN_RETENTION_MS + 1;

    // 1. Expired finished cancelled record + display sidecar -> deleted.
    const expiredCancelled = seedJournal(w.directory, template, { stage: "cancelled", issued: false, outcomeKnown: true, createdAt: t0, deadline: t0 + 600_000 });
    const displayDir = join(w.directory, "hub-member/company-display");
    mkdirSync(displayDir, { recursive: true, mode: 0o700 });
    const expiredSidecar = join(displayDir, `op-${expiredCancelled}.json`);
    writeFileSync(expiredSidecar, JSON.stringify({ v: 1, webOrigin: template.binding.hub.webOrigin, label: "Old", hubName: null, ownerLabel: null }), { mode: 0o600 });

    // 2. Expired finished retired active record (not current binding) -> deleted.
    const expiredRetiredActive = seedJournal(w.directory, template, { stage: "active", issued: true, outcomeKnown: true, profileDigest: "d".repeat(64), createdAt: t0, deadline: t0 + 600_000 });

    // 3. Exact 30-day boundary finished record -> KEPT.
    const exactBoundary = seedJournal(w.directory, template, { stage: "ended", issued: false, outcomeKnown: true, createdAt: now - LOCAL_JOIN_RETENTION_MS, deadline: now - LOCAL_JOIN_RETENTION_MS + 600_000 });

    // 4. Unresolved unknown outcome (lost redeem/cancel reply) >30 days old -> KEPT.
    const unresolvedUnknown = seedJournal(w.directory, template, { stage: "held", issued: false, outcomeKnown: false, createdAt: t0 - 86_400_000, deadline: t0 - 86_400_000 + 600_000 });

    // 5. Unresolved issued recovery record (issued: true, stage: "held") >30 days old -> KEPT.
    const unresolvedIssued = seedJournal(w.directory, template, { stage: "held", issued: true, outcomeKnown: true, createdAt: t0 - 86_400_000, deadline: t0 - 86_400_000 + 600_000 });

    // 6. Corrupt JSON file -> KEPT (fail closed).
    const corruptId = randomUUID();
    const corruptPath = join(w.directory, localJoinPath(corruptId));
    writeFileSync(corruptPath, "{not-valid-json", { mode: 0o600 });

    const next = await w.start();
    expect(next).toMatchObject({ state: "awaiting-sign-in" });

    expect(existsSync(join(w.directory, localJoinPath(expiredCancelled)))).toBe(false);
    expect(existsSync(expiredSidecar)).toBe(false);
    expect(existsSync(join(w.directory, localJoinPath(expiredRetiredActive)))).toBe(false);
    // first was company-join-current and >30d finished, so once superseded by next it is also pruned.
    expect(existsSync(join(w.directory, localJoinPath(first.operationId)))).toBe(false);

    expect(existsSync(join(w.directory, localJoinPath(exactBoundary)))).toBe(true);
    expect(existsSync(join(w.directory, localJoinPath(unresolvedUnknown)))).toBe(true);
    expect(existsSync(join(w.directory, localJoinPath(unresolvedIssued)))).toBe(true);
    expect(existsSync(corruptPath)).toBe(true);
    w.controller.close();
  });

  it("never deletes an active binding proof referenced by hub-member/state.json past 30 days even when prune runs", async () => {
    const w = await world();
    const first = await w.start();
    w.ready();
    expect(await w.controller.status(first.operationId, w.session)).toMatchObject({ state: "saved", issued: true });
    const statePath = join(w.directory, "hub-member/state.json");
    const state = JSON.parse(readFileSync(statePath, "utf8")) as { hubId: string; companyJoin: { operationId: string; profileDigest: string; journalCommitId: string } };
    expect(state.companyJoin.operationId).toBe(first.operationId);

    // Advance past 30 days and verify companyBindingSettled still holds.
    w.advance(LOCAL_JOIN_RETENTION_MS + 86_400_000);
    const store = new HubMemberProfileStore(w.directory, state.hubId);
    const liveDigest = store.profileDigest();
    expect(companyBindingSettled(w.directory, state.companyJoin, state.hubId, liveDigest)).toBe(true);

    // Even if another join starts while state.companyJoin still points to first.operationId (e.g. partial retire),
    // pruneAndCountOpenJoins and prior-journal cleanup MUST keep first.operationId intact.
    writeFileSync(statePath, JSON.stringify({ companyJoin: state.companyJoin, retired: [{ hubId: state.hubId, profile: liveDigest }] }), { mode: 0o600 });
    const second = await w.start();
    expect(second).toMatchObject({ state: "awaiting-sign-in" });
    expect(existsSync(join(w.directory, localJoinPath(first.operationId)))).toBe(true);
    expect(companyBindingSettled(w.directory, state.companyJoin, state.hubId, liveDigest)).toBe(true);
    w.controller.close();
  });

  it("still refuses with backpressure at 1,024 open records and unblocks once one finishes", async () => {
    const w = await world();
    const first = await w.start();
    await w.controller.cancel(first.operationId, w.session);
    const template = readLocalJoin(w.directory, first.operationId);
    const openIds: string[] = [];
    for (let i = 0; i < 1024; i++) {
      // Half live pending (deadline in future), half unresolved unknown outcome (past deadline).
      const id = i % 2 === 0
        ? seedJournal(w.directory, template, { stage: "pending", issued: false, outcomeKnown: true, createdAt: template.createdAt, deadline: template.createdAt + 600_000 })
        : seedJournal(w.directory, template, { stage: "held", issued: false, outcomeKnown: false, createdAt: template.createdAt - 86_400_000, deadline: template.createdAt - 86_400_000 + 600_000 });
      openIds.push(id);
    }

    await expect(w.start()).rejects.toMatchObject({ code: "backpressure" });

    // Finish one open record -> open count drops to 1,023 -> Start succeeds!
    const finishedOne = readLocalJoin(w.directory, openIds[0]!);
    saveLocalJoin(w.directory, { ...finishedOne, stage: "cancelled", issued: false, outcomeKnown: true }, () => true);
    expect(await w.start()).toMatchObject({ state: "awaiting-sign-in" });
    w.controller.close();
  }, 60_000);
});
