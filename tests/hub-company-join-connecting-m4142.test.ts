/**
 * M-4142: every company join raised the member side's "pairing" hold for one network round trip. The join turns membership
 * on (enableMembership) before the Hub's ack makes its journal "active", and until then currentBinding() is null, so the
 * member factory threw hub-member-pairing. With the dashboard tab hidden behind the sign-in tab, Needs you sent a desktop
 * notification: "Hub 未在執行：這個機群與 Hub 的配對不存在或無效。請重新與 Hub 配對。" A join that is still connecting is not a
 * failure: no item. A held, expired or never-acknowledged join still shows it, with the member side's own reason and words.
 *
 * The join is the real CompanyJoinController on a scripted Hub client (the harness of hub-company-join-local.test.ts),
 * paused at the Hub's ack.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { CompanyJoinController } from "../src/hub/join/local.js";
import { companyJoinConnecting, currentLocalJoinId, readLocalJoin } from "../src/hub/join/local-journal.js";
import { currentBinding } from "../src/hub/member/pairing-api.js";
import { provisionHubIdentity } from "../src/hub/tls.js";
import { sha256 } from "../src/hub/identity.js";
import { companyIdentityDigest } from "../src/hub/join/protocol.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { setLocale, t } from "../src/locale.js";
import { FleetManager } from "../src/fleet-manager.js";
import { writeJoinPrivate } from "../src/hub/join/private.js";

const homes: string[] = [];
afterEach(() => { vi.restoreAllMocks(); setLocale("en"); for (const p of homes.splice(0)) rmSync(p, { force: true, recursive: true }); });
const home = () => { const p = mkdtempSync(join(tmpdir(), "agend-m4142-")); chmodSync(p, 0o700); homes.push(p); return p; };

/** A company join whose Hub answers "ack" only when the test says so (or fails it). */
async function world() {
  const directory = home(), hubHome = home(), identity = await provisionHubIdentity({ home: hubHome, memberOrigin: "https://hub.example.test:9443" });
  const { hubId, spkiSha256, issuerPublicKey } = identity;
  const hub = { hubId, spkiSha256, issuerPublicKey, memberOrigin: "https://hub.example.test:9443", webOrigin: "https://hub.example.test" };
  const metadata = { v: 1 as const, hub, identityDigest: companyIdentityDigest(hub), certificatePem: readFileSync(join(hubHome, "hub/keys/tls-cert.pem"), "utf8"), features: ["company-join-v1"] };
  let remote = "pending", now = Date.now(), enabled = false;
  let ackGate: { resolve: () => void; reject: (e: Error) => void } | null = null;
  let gateReached: () => void = () => {};
  const ackReached = new Promise<void>(r => { gateReached = r; });
  const owner = { realm: "corp", objectId: randomUUID() }, credential = "a".repeat(64);
  const session = { ownerKey: {}, sessionId: "b".repeat(64), authorityEpoch: 1, hostHere: true, current: () => true };
  const authority = { session, confirmedCurrent: () => true };
  const client = { discover: vi.fn(async () => metadata), command: vi.fn(async (binding: any, purpose: string) => {
    const status = { state: remote, reason: null, issued: ["issued", "acknowledged"].includes(remote), fleetId: remote === "pending" ? null : binding.fleetId,
      generation: remote === "pending" ? null : 1, outerDeadline: now + 600_000, redeemDeadline: now + 60_000, deliveryDeadline: now + 120_000 };
    if (purpose === "push") return { requestId: binding.requestId, expiresAt: now + 600_000, browserAction: hub.webOrigin + "/hub/join/open" };
    if (purpose === "redeem") { remote = "issued"; return { ...status, state: "issued", issued: true, fleetId: binding.fleetId, generation: 1, owner, credential, hub, certificatePem: metadata.certificatePem }; }
    if (purpose === "ack") {
      await new Promise<void>((resolve, reject) => { ackGate = { resolve, reject }; gateReached(); });
      remote = "acknowledged"; return { ...status, state: remote };
    }
    return status;
  }) };
  const activate = vi.fn();
  const controller = new CompanyJoinController({ home: directory, client, now: () => now, schedule: false,
    snapshot: () => ({ membership: enabled, binding: (() => { try { return sha256(readFileSync(join(directory, "hub-member/state.json"), "utf8")); } catch { return null; } })() }),
    link: () => "offline" as const, activate,
    enableMembership: (current: () => boolean, accept: () => void) => { if (!current()) throw Error("lost"); enabled = true; accept(); } } as any);
  return {
    directory, controller, session, activate, now: () => now, advance: (ms: number) => { now += ms; },
    start: () => controller.start({ address: hub.webOrigin, label: "My Fleet", fleetOrigin: "http://127.0.0.1:4444" }, authority),
    ready: () => { remote = "identity-approved"; },
    /** Runs the join (redeem, profile saved, membership on, journal "durable") on to the Hub's ack, where it waits. */
    toAck: (id: string) => controller.status(id, session),
    /** Resolves once the join waits for the Hub's ack. */
    reached: ackReached,
    ack: () => ackGate!.resolve(), failAck: () => ackGate!.reject(new Error("the Hub went away")),
    enabled: () => enabled,
  };
}

const PAIRING = { side: "member" as const, code: "hub-member-pairing" as const, detail: "raw", since: 20 };

describe("M-4142: a company join that is still connecting is not a failure", () => {
  it("between enable and the Hub's ack: membership is on and no binding exists (the pairing hold) — that is 'connecting'", async () => {
    const w = await world(), first = await w.start(); w.ready();
    const done = w.toAck(first.operationId);
    await w.reached;
    expect(readLocalJoin(w.directory, first.operationId).stage).toBe("durable");
    // The transient itself: the member side has nothing to build for, so it holds "pairing".
    expect(w.enabled()).toBe(true);
    expect(currentBinding(w.directory)).toBeNull();
    expect(companyJoinConnecting(w.directory, w.now())).toBe(true);
    // The ack arrives: the journal is active, the binding exists, and the join is no longer "connecting".
    w.ack(); await done;
    expect(readLocalJoin(w.directory, first.operationId).stage).toBe("active");
    expect(w.activate).toHaveBeenCalledOnce();
    expect(currentBinding(w.directory)).not.toBeNull();
    expect(companyJoinConnecting(w.directory, w.now())).toBe(false);
    w.controller.close();
  });

  it("an ack that fails holds the join: not connecting any more (the item shows)", async () => {
    const w = await world(), first = await w.start(); w.ready();
    const done = w.toAck(first.operationId);
    await w.reached;
    expect(companyJoinConnecting(w.directory, w.now())).toBe(true);
    w.failAck(); await done;
    expect(readLocalJoin(w.directory, first.operationId).stage).toBe("held");
    expect(currentBinding(w.directory)).toBeNull();
    expect(companyJoinConnecting(w.directory, w.now())).toBe(false);
    w.controller.close();
  });

  it("an ack that never comes: past the operation's deadline it is not connecting (the item shows)", async () => {
    const w = await world(), first = await w.start(); w.ready();
    void w.toAck(first.operationId);
    await w.reached;
    expect(companyJoinConnecting(w.directory, w.now())).toBe(true);
    const { deadline } = readLocalJoin(w.directory, first.operationId);
    expect(companyJoinConnecting(w.directory, deadline - 1)).toBe(true);
    expect(companyJoinConnecting(w.directory, deadline)).toBe(false);
    w.controller.close();
  });

  it("no company join at all (a code pairing, or nothing saved): not connecting", () => {
    const d = home();
    expect(currentLocalJoinId(d)).toBeNull();
    expect(companyJoinConnecting(d, Date.now())).toBe(false);
  });

  it("through the real FleetManager: no item while the join connects; the held join's item, with the member side's words", async () => {
    const w = await world(), first = await w.start(); w.ready();
    const done = w.toAck(first.operationId);
    await w.reached;
    expect(companyJoinConnecting(w.directory, w.now())).toBe(true);
    setLocale("en");
    const fm = new FleetManager(w.directory) as any;
    fm.fleetConfig = { defaults: {}, instances: {} };
    try {
      await fm.hubRuntimeCreated();                              // what raises the holds also wires the check
      fm.hubHolds = [PAIRING];
      fm.startNeedsYou();
      expect(fm.needsYouItems().filter((i: { type: string }) => i.type === "hub")).toEqual([]);
      w.failAck(); await done;
      fm.needsYou.poke();
      await new Promise(r => setTimeout(r, 50));
      expect(fm.needsYouItems().filter((i: { type: string }) => i.type === "hub")).toMatchObject([
        { type: "hub", reason: "hub_member_unavailable", detail: t("hub.hold.hub-member-pairing"), since: 20 },
      ]);
    } finally {
      await fm.stopNeedsYou();
      await fm.hubRuntime?.stop?.();
      w.controller.close();
    }
  });
});

/** The hub items the real FleetManager's Needs you shows for these holds, in this home (S-288). */
async function hubItems(dir: string, holds: unknown[]) {
  setLocale("en");
  const fm = new FleetManager(dir) as any;
  fm.fleetConfig = { defaults: {}, instances: {} };
  try {
    await fm.hubRuntimeCreated();
    fm.hubHolds = holds;
    fm.startNeedsYou();
    return fm.needsYouItems().filter((i: { type: string }) => i.type === "hub");
  } finally {
    await fm.stopNeedsYou();
    await fm.hubRuntime?.stop?.();
  }
}
const STATE = "hub-member/state.json";
const rewriteState = (dir: string, edit: (s: Record<string, any>) => Record<string, any>) =>
  writeJoinPrivate(dir, STATE, JSON.stringify(edit(JSON.parse(readFileSync(join(dir, STATE), "utf8")))), () => true);

/** S-288 (Fable's #4790 review): each of these, while a join's journal is still durable, must show the item. */
describe("M-4142: only the join's own marker makes it 'connecting'", () => {
  it("a state.json with no companyJoin marker (a Fleet paired by code) is not connecting: its pairing hold shows", async () => {
    const w = await world(), first = await w.start(); w.ready();
    void w.toAck(first.operationId);
    await w.reached;
    expect(readLocalJoin(w.directory, first.operationId).stage).toBe("durable");   // a live journal is still on disk
    rewriteState(w.directory, ({ companyJoin: _gone, ...rest }) => rest);
    expect(companyJoinConnecting(w.directory, w.now())).toBe(false);
    expect(await hubItems(w.directory, [PAIRING])).toMatchObject([{ reason: "hub_member_unavailable", id: "hub-hold:member:hub-member-pairing:20" }]);
    w.controller.close();
  });

  it.each(["profileDigest", "journalCommitId"])("a marker whose %s is not the journal's is not connecting", async (field) => {
    const w = await world(), first = await w.start(); w.ready();
    void w.toAck(first.operationId);
    await w.reached;
    expect(companyJoinConnecting(w.directory, w.now())).toBe(true);
    rewriteState(w.directory, (st) => ({ ...st, companyJoin: { ...st.companyJoin, [field]: field === "profileDigest" ? "f".repeat(64) : randomUUID() } }));
    expect(companyJoinConnecting(w.directory, w.now())).toBe(false);
    expect(await hubItems(w.directory, [PAIRING])).toHaveLength(1);
    w.controller.close();
  });

  it.each(["service-unavailable", "hub-provider-unavailable", "hub-incomplete"])("while a join connects, another member hold (%s) still shows", async (code) => {
    const w = await world(), first = await w.start(); w.ready();
    void w.toAck(first.operationId);
    await w.reached;
    expect(companyJoinConnecting(w.directory, w.now())).toBe(true);
    expect(await hubItems(w.directory, [{ side: "member", code, detail: "raw", since: 30 }])).toMatchObject([{ id: `hub-hold:member:${code}:30`, reason: "hub_member_unavailable" }]);
    expect(await hubItems(w.directory, [PAIRING])).toEqual([]);                    // the pairing hold alone is the join's
    w.controller.close();
  });
});

describe("M-4142: the member side's own reason and words", () => {
  it("member holds read 'Hub connection not ready'; 'Hub not running' stays the server side's", () => {
    const items = deriveNeedsYou({ prompts: [], instances: [], deliveries: [], ownerOf: () => undefined,
      hubHolds: [{ side: "server", code: "hub-incomplete", detail: "x", since: 1 }, PAIRING] });
    expect(items.filter(i => i.type === "hub").map(i => [i.id, i.reason])).toEqual([
      ["hub-hold:server:hub-incomplete:1", "hub_unavailable"], ["hub-hold:member:hub-member-pairing:20", "hub_member_unavailable"]]);
    setLocale("zh-TW");
    expect(t("needs.reason.hub_member_unavailable")).toBe("Hub 連線未就緒");
    expect(t("needs.reason.hub_unavailable")).toBe("Hub 未在執行");
    setLocale("en");
    expect(t("needs.reason.hub_member_unavailable")).toBe("Hub connection not ready");
    expect(t("needs.reason.hub_unavailable")).toBe("Hub not running");
  });

  it("the pairing hold says Fleet and 連接 and points to Settings → Hub (no 機群, no 配對)", () => {
    setLocale("zh-TW");
    const zh = t("hub.hold.hub-member-pairing");
    expect(zh).toBe("這個 Fleet 與 Hub 的連接不存在或無效。請到「設定 → Hub」重新連接。");
    expect(zh).not.toMatch(/機群|配對/);
    setLocale("en");
    const en = t("hub.hold.hub-member-pairing");
    expect(en).toBe("This Fleet's connection to the Hub is missing or invalid. Connect it again in Settings → Hub.");
    expect(en).not.toMatch(/\bpair/i);
  });

  it("the web labels the member reason in both languages (the page and the Needs-you panel)", () => {
    for (const file of ["src/ui/shared/app-i18n.js", "src/ui/panel-needs.js"]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).toContain('needs_reason_hub_member_unavailable: "Hub connection not ready"');
      expect(text, file).toContain('needs_reason_hub_member_unavailable: "Hub 連線未就緒"');
    }
  });
});
